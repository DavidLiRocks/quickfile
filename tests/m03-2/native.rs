//! Real OS notifications against isolated fixtures. No injected events.
use crate::{
    active_watch::{
        watch_trace_elapsed, ActiveFileWatchService, AuthorizedWatchTarget, WatchError,
        RECEIPT_CAPACITY,
    },
    contracts03::*,
};
use std::{
    collections::HashMap,
    fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, AtomicUsize, Ordering},
        mpsc, Arc,
    },
    thread,
    time::{Duration, Instant},
};

fn id() -> Id {
    Id(uuid::Uuid::new_v4().to_string())
}
fn binding(document: char, epoch: u64) -> ActiveBinding {
    ActiveBinding {
        document_id: Hash(document.to_string().repeat(64)),
        registration_id: id(),
        activation_epoch: Counter(epoch),
    }
}
fn request(binding: &ActiveBinding) -> SetActiveWatchRequest {
    SetActiveWatchRequest {
        operation_id: id(),
        activation_epoch: binding.activation_epoch.clone(),
        binding: Some(binding.clone()),
        expected: None,
    }
}
fn same_value<T: serde::Serialize>(a: &T, b: &T) -> bool {
    serde_json::to_value(a).unwrap() == serde_json::to_value(b).unwrap()
}

fn run_isolated_watch_test(name: &str, sample: &str, trace: &[(&str, &str)]) -> bool {
    const CHILD: &str = "QF_M03_2_WATCH_CHILD";
    if std::env::var(CHILD).as_deref() == Ok(name) {
        return false;
    }
    // Sample in a dedicated process so these measurements do not share native
    // notification streams or descriptor counts with the rest of the test suite.
    let mut child = std::process::Command::new(std::env::current_exe().unwrap());
    child
        .args([
            "--exact",
            &format!("m03_watch_tests::{name}"),
            "--nocapture",
        ])
        .env(CHILD, name)
        .envs(trace.iter().copied());
    let output = child.output().unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        output.status.success() && stdout.contains(sample),
        "isolated watch test did not pass: {}\n{stdout}\n{stderr}",
        output.status
    );
    print!("{stdout}");
    true
}

struct Fixtures {
    root: PathBuf,
}
impl Fixtures {
    fn new() -> Self {
        let root =
            PathBuf::from(std::env::var_os("QF_M03_2_FS_ROOT").expect("runner-owned test root"))
                .join(id().0);
        fs::create_dir_all(&root).unwrap();
        Self {
            root: root.canonicalize().unwrap(),
        }
    }
    fn file(&self, name: &str) -> PathBuf {
        let p = self.root.join(name);
        fs::write(&p, b"old bytes").unwrap();
        p
    }
}
impl Drop for Fixtures {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}
struct Harness {
    service: ActiveFileWatchService,
    hints: mpsc::Receiver<FileChangeHint>,
    resolves: Arc<AtomicUsize>,
}
impl Harness {
    fn new(entries: &[(&ActiveBinding, PathBuf)]) -> Self {
        Self::with_hint_observer(entries, |_| {})
    }
    fn with_hint_observer(
        entries: &[(&ActiveBinding, PathBuf)],
        observe: impl Fn(&FileChangeHint) + Send + Sync + 'static,
    ) -> Self {
        let paths: HashMap<_, _> = entries
            .iter()
            .map(|(b, p)| {
                (
                    (b.document_id.0.clone(), b.registration_id.0.clone()),
                    p.clone(),
                )
            })
            .collect();
        let resolves = Arc::new(AtomicUsize::new(0));
        let counted = resolves.clone();
        let (tx, hints) = mpsc::channel();
        let service = ActiveFileWatchService::new(
            move |b| {
                counted.fetch_add(1, Ordering::SeqCst);
                let path = paths
                    .get(&(b.document_id.0.clone(), b.registration_id.0.clone()))
                    .ok_or(WatchError("DOCUMENT_NOT_REGISTERED"))?;
                AuthorizedWatchTarget::from_authorized_path(path.clone())
            },
            move |hint| {
                observe(&hint);
                let _ = tx.send(hint);
            },
        )
        .unwrap();
        Self {
            service,
            hints,
            resolves,
        }
    }
    fn activate(&self, b: &ActiveBinding) -> WatchHandle {
        let reply = self.service.set_active_watch(request(b)).unwrap();
        assert!(matches!(reply.status, SetWatchStatus::Applied));
        let handle = reply.control.snapshot.unwrap().binding;
        self.wait(&handle, 0);
        handle
    }
    fn snapshot(&self) -> WatchSnapshot {
        self.service
            .get_active_watch_state()
            .unwrap()
            .snapshot
            .unwrap()
    }
    fn wait(&self, handle: &WatchHandle, after: u64) -> WatchSnapshot {
        let deadline = Instant::now() + Duration::from_secs(4);
        loop {
            let snapshot = self.snapshot();
            if snapshot.binding == *handle && snapshot.sequence.0 > after {
                return snapshot;
            }
            assert!(
                Instant::now() < deadline,
                "native event timeout: {:?}",
                snapshot
            );
            thread::sleep(Duration::from_millis(15));
        }
    }
    fn quiet(&self) -> u64 {
        // FSEvents can deliver a target's pre-subscription create/metadata batch
        // late. Wait for stable native state before attributing a later wake to
        // the next deliberate fixture action; this is not a product timing test.
        let deadline = Instant::now() + Duration::from_secs(4);
        let mut sequence = self.snapshot().sequence.0;
        let mut stable_since = Instant::now();
        loop {
            thread::sleep(Duration::from_millis(40));
            let current = self.snapshot().sequence.0;
            if current != sequence {
                sequence = current;
                stable_since = Instant::now();
            }
            if stable_since.elapsed() >= Duration::from_millis(1500) {
                return sequence;
            }
            assert!(Instant::now() < deadline, "native state never quiesced");
        }
    }
}

#[test]
fn subscription_forces_check_and_plain_write_has_authoritative_query() {
    let f = Fixtures::new();
    let path = f.file("中文 🧪.md");
    let a = binding('a', 1);
    let h = Harness::new(&[(&a, path.clone())]);
    let handle = h.activate(&a);
    let hint = h.hints.recv_timeout(Duration::from_secs(2)).unwrap();
    assert_eq!(hint.binding, handle);
    assert!(hint.sequence.0 >= 1);
    let before = h.quiet();
    fs::write(&path, b"new bytes").unwrap();
    // Do not consume the event channel: query alone recovers a lost IPC wake.
    let next = h.wait(&handle, before);
    assert!(matches!(next.state, WatchState::Watching));
    assert!(matches!(next.latest_hint, Some(Hint::Changed)));
}

#[test]
fn atomic_replace_delete_recreate_and_empty_file_use_parent_watch() {
    let f = Fixtures::new();
    let path = f.file("a.md");
    let a = binding('a', 1);
    let h = Harness::new(&[(&a, path.clone())]);
    let handle = h.activate(&a);
    let before = h.quiet();
    let temp = f.file("replacement.tmp");
    fs::rename(temp, &path).unwrap();
    assert!(matches!(
        h.wait(&handle, before).latest_hint,
        Some(Hint::Changed)
    ));
    let before = h.quiet();
    fs::remove_file(&path).unwrap();
    let missing = h.wait(&handle, before);
    assert!(matches!(missing.latest_hint, Some(Hint::Missing)));
    assert!(matches!(missing.state, WatchState::Watching));
    let before = missing.sequence.0;
    fs::write(&path, b"").unwrap();
    assert!(matches!(
        h.wait(&handle, before).latest_hint,
        Some(Hint::Changed)
    ));
}

#[test]
fn same_size_restored_mtime_write_still_wakes_native_check() {
    use std::fs::{File, FileTimes};
    let f = Fixtures::new();
    let path = f.file("same.txt");
    let a = binding('a', 1);
    let old_time = fs::metadata(&path).unwrap().modified().unwrap();
    let h = Harness::new(&[(&a, path.clone())]);
    let handle = h.activate(&a);
    let before = h.quiet();
    fs::write(&path, b"new bytes").unwrap();
    File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_times(FileTimes::new().set_modified(old_time))
        .unwrap();
    assert_eq!(fs::metadata(&path).unwrap().modified().unwrap(), old_time);
    assert!(matches!(
        h.wait(&handle, before).state,
        WatchState::Watching
    ));
}

#[test]
fn sibling_and_nested_files_are_filtered_and_moved_file_is_not_followed() {
    let f = Fixtures::new();
    let path = f.file("a.md");
    let sibling = f.file("b.md");
    fs::create_dir(f.root.join("nested")).unwrap();
    let nested = f.root.join("nested/a.md");
    let a = binding('a', 1);
    let h = Harness::new(&[(&a, path.clone())]);
    let handle = h.activate(&a);
    let before = h.quiet();
    fs::write(sibling, b"other bytes").unwrap();
    fs::write(nested, b"nested").unwrap();
    thread::sleep(Duration::from_millis(700));
    assert_eq!(h.snapshot().sequence.0, before);
    let elsewhere = Fixtures::new();
    let moved = elsewhere.root.join("a.md");
    fs::rename(&path, &moved).unwrap();
    assert!(matches!(
        h.wait(&handle, before).latest_hint,
        Some(Hint::Missing)
    ));
    let after = h.quiet();
    fs::write(moved, b"not watched").unwrap();
    thread::sleep(Duration::from_millis(500));
    assert_eq!(h.snapshot().sequence.0, after);
}

#[cfg(unix)]
#[test]
fn symlink_and_directory_are_unavailable_and_normal_recreation_recovers() {
    let f = Fixtures::new();
    let path = f.file("a.md");
    let outside = Fixtures::new();
    let secret = outside.file("secret.md");
    let a = binding('a', 1);
    let h = Harness::new(&[(&a, path.clone())]);
    let handle = h.activate(&a);
    let before = h.quiet();
    fs::remove_file(&path).unwrap();
    std::os::unix::fs::symlink(secret, &path).unwrap();
    let denied = h.wait(&handle, before);
    assert!(matches!(denied.state, WatchState::Unavailable));
    fs::remove_file(&path).unwrap();
    fs::create_dir(&path).unwrap();
    let before = h.quiet();
    assert!(matches!(h.snapshot().state, WatchState::Unavailable));
    fs::remove_dir(&path).unwrap();
    fs::write(&path, b"back").unwrap();
    assert!(matches!(
        h.wait(&handle, before).state,
        WatchState::Watching
    ));
}

#[test]
fn late_sets_stops_and_operation_replays_never_touch_new_binding() {
    if run_isolated_watch_test(
        "late_sets_stops_and_operation_replays_never_touch_new_binding",
        "binding-switch sequence:",
        &[("QF_M03_2_TIMING", "1"), ("QF_M03_2_TRACE", "1")],
    ) {
        return;
    }
    let f = Fixtures::new();
    let path_a = f.root.join("a.md");
    let path_b = f.file("b.md");
    let a = binding('a', 1);
    let b = binding('b', 3);
    let h = Harness::new(&[(&a, path_a.clone()), (&b, path_b.clone())]);
    let old = h.activate(&a);
    let initial = h.snapshot();
    assert!(matches!(initial.latest_hint, Some(Hint::Missing)));
    // B is already on disk. Observe A's later creation through the native
    // stream before starting B's watch, so the fixture is past setup events.
    fs::write(&path_a, b"old bytes").unwrap();
    let ready = h.wait(&old, initial.sequence.0);
    assert!(matches!(ready.latest_hint, Some(Hint::Changed)));

    let stop = SetActiveWatchRequest {
        operation_id: id(),
        activation_epoch: Counter(2),
        binding: None,
        expected: Some(old.clone()),
    };
    let stopped = h.service.set_active_watch(stop.clone()).unwrap();
    assert!(stopped.control.snapshot.is_none());
    let new = h.activate(&b);
    let replay = h.service.set_active_watch(stop.clone()).unwrap();
    assert!(same_value(&replay, &stopped));
    let late = h.service.set_active_watch(request(&a)).unwrap();
    assert!(matches!(late.status, SetWatchStatus::Stale));
    let wrong_stop = SetActiveWatchRequest {
        operation_id: id(),
        activation_epoch: Counter(99),
        binding: None,
        expected: Some(old),
    };
    assert!(matches!(
        h.service.set_active_watch(wrong_stop).unwrap().status,
        SetWatchStatus::Stale
    ));
    assert_eq!(h.snapshot().binding, new);
    assert_eq!(
        h.service
            .retire_owned(stop.expected.clone().unwrap())
            .unwrap_err(),
        WatchError("WATCH_STALE")
    );
    assert_eq!(h.resolves.load(Ordering::SeqCst), 2);
    let mut reused = stop;
    reused.activation_epoch = Counter(100);
    assert_eq!(
        h.service.set_active_watch(reused).unwrap_err(),
        WatchError("OPERATION_REUSED")
    );
    let before = h.quiet();
    eprintln!("binding-switch A write at {:?}", watch_trace_elapsed());
    fs::write(path_a, b"background A").unwrap();
    thread::sleep(Duration::from_millis(450));
    assert_eq!(h.snapshot().sequence.0, before);
    eprintln!("binding-switch B write at {:?}", watch_trace_elapsed());
    fs::write(path_b, b"foreground B").unwrap();
    let active = h.wait(&new, before);
    assert!(matches!(active.latest_hint, Some(Hint::Changed)));
    println!("binding-switch sequence: {before} -> {}", active.sequence.0);
}

#[test]
fn a_b_a_gets_new_handle_and_resume_checks_only_current_target() {
    let f = Fixtures::new();
    let pa = f.file("a.md");
    let pb = f.file("b.md");
    let a1 = binding('a', 1);
    let b = binding('b', 2);
    let mut a3 = a1.clone();
    a3.activation_epoch = Counter(3);
    let h = Harness::new(&[(&a1, pa.clone()), (&b, pb.clone())]);
    let old = h.activate(&a1);
    h.activate(&b);
    let new = h.activate(&a3);
    assert_ne!(old.watch_id, new.watch_id);
    assert_eq!(
        h.service.reconcile(old).unwrap_err(),
        WatchError("WATCH_STALE")
    );
    let before = h.quiet();
    let resumed = h.service.reconcile(new.clone()).unwrap();
    assert!(resumed.snapshot.unwrap().sequence.0 > before);
    let before = h.quiet();
    fs::write(pb, b"still background").unwrap();
    thread::sleep(Duration::from_millis(450));
    assert_eq!(h.snapshot().sequence.0, before);
    fs::write(pa, b"active again").unwrap();
    h.wait(&new, before);
}

#[test]
fn continuous_real_writes_are_coalesced_while_writes_continue() {
    if run_isolated_watch_test(
        "continuous_real_writes_are_coalesced_while_writes_continue",
        "continuous-write events=",
        &[("QF_M03_2_TIMING", "1")],
    ) {
        return;
    }
    let f = Fixtures::new();
    let path = f.file("a.md");
    let a = binding('a', 1);
    let emitted = Arc::new(AtomicU64::new(0));
    let observed = emitted.clone();
    let h = Harness::with_hint_observer(&[(&a, path.clone())], move |hint| {
        observed.store(hint.sequence.0, Ordering::Release);
    });
    let handle = h.activate(&a);
    let before = h.quiet();
    h.hints.try_iter().for_each(drop);
    // Keep writing until the watcher emits a hint. The reader may be descheduled
    // after emission and must not prolong the burst by delaying receipt.
    let (keep_writing, stop) = mpsc::channel::<()>();
    let writer_path = path.clone();
    let trace_timing = std::env::var_os("QF_M03_2_TIMING").is_some();
    let began = Instant::now();
    let writer = thread::spawn(move || {
        let interval = Duration::from_millis(45);
        let mut next = began;
        let mut writes = 0;
        let mut longest_gap = Duration::ZERO;
        let mut previous_write = began;
        loop {
            fs::write(&writer_path, format!("{writes:08}")).unwrap();
            writes += 1;
            let completed = Instant::now();
            longest_gap = longest_gap.max(completed.duration_since(previous_write));
            previous_write = completed;
            if trace_timing {
                eprintln!("watch timing write {writes} at {:?}", watch_trace_elapsed());
            }
            // Use scheduled deadlines so a late wake does not shift every
            // later write and stretch the burst across more max-wait periods.
            next += interval;
            thread::sleep(next.saturating_duration_since(Instant::now()));
            if writes >= 32
                && (emitted.load(Ordering::Acquire) > before
                    || matches!(stop.try_recv(), Err(mpsc::TryRecvError::Disconnected)))
            {
                return (writes, longest_gap);
            }
        }
    });
    let first = h.hints.recv_timeout(Duration::from_secs(4));
    let first_wait = began.elapsed();
    drop(keep_writing);
    let (writes, longest_gap) = writer.join().unwrap();
    let first = first.expect("native hint never arrived during continuous writes");
    assert_eq!(first.binding, handle);
    assert!(first.sequence.0 > before);

    let burst_end = h.quiet();
    let events = burst_end - before;
    assert!(
        events <= 4,
        "continuous writes were not merged: {events} burst hints for {writes} writes, first received after {first_wait:?}, longest write gap {longest_gap:?}",
    );
    fs::write(path, b"after the burst").unwrap();
    let later = h.wait(&handle, burst_end);
    assert!(matches!(later.latest_hint, Some(Hint::Changed)));
    println!("continuous-write events={events}");
}

#[test]
fn unauthorized_and_invalid_requests_do_not_replace_watch() {
    let f = Fixtures::new();
    let a = binding('a', 1);
    let h = Harness::new(&[(&a, f.file("a.md"))]);
    let handle = h.activate(&a);
    let b = binding('b', 2);
    assert_eq!(
        h.service.set_active_watch(request(&b)).unwrap_err(),
        WatchError("DOCUMENT_NOT_REGISTERED")
    );
    let mut invalid = request(&a);
    invalid.activation_epoch = Counter(10);
    assert_eq!(
        h.service.set_active_watch(invalid).unwrap_err(),
        WatchError("IPC_PAYLOAD_INVALID")
    );
    let mut huge = a.clone();
    huge.activation_epoch = Counter(MAX_SAFE_INTEGER + 1);
    assert_eq!(
        h.service.set_active_watch(request(&huge)).unwrap_err(),
        WatchError("IPC_PAYLOAD_INVALID")
    );
    assert_eq!(h.snapshot().binding, handle);
}

#[test]
fn receipt_capacity_rejects_new_operations_but_retains_old_exact_results() {
    let f = Fixtures::new();
    let a = binding('a', 1);
    let h = Harness::new(&[(&a, f.file("a.md"))]);
    let first = request(&a);
    let result = h.service.set_active_watch(first.clone()).unwrap();
    for _ in 1..RECEIPT_CAPACITY {
        assert!(matches!(
            h.service.set_active_watch(request(&a)).unwrap().status,
            SetWatchStatus::Stale
        ));
    }
    assert_eq!(
        h.service.set_active_watch(request(&a)).unwrap_err(),
        WatchError("OPERATION_LIMIT")
    );
    assert!(same_value(
        &h.service.set_active_watch(first).unwrap(),
        &result
    ));
    let current = h.snapshot().binding;
    let retired = h.service.retire_owned(current).unwrap();
    assert!(retired.snapshot.is_none());
    assert_eq!(retired.activation_epoch.0, 1);
}

#[test]
fn parent_move_is_unavailable_and_retry_requires_original_parent_identity() {
    let f = Fixtures::new();
    let parent = f.root.join("parent");
    fs::create_dir(&parent).unwrap();
    let path = parent.join("a.md");
    fs::write(&path, b"a").unwrap();
    let a = binding('a', 1);
    let h = Harness::new(&[(&a, path)]);
    let handle = h.activate(&a);
    let before = h.quiet();
    let moved = f.root.join("moved");
    fs::rename(&parent, &moved).unwrap();
    #[cfg(unix)]
    assert!(matches!(
        h.wait(&handle, before).state,
        WatchState::Unavailable
    ));
    #[cfg(windows)]
    {
        let _ = before;
        let state = h.service.reconcile(handle.clone()).unwrap();
        assert!(matches!(state.snapshot.unwrap().state, WatchState::Unavailable));
    }
    fs::create_dir(&parent).unwrap();
    fs::write(parent.join("a.md"), b"unauthorized parent").unwrap();
    let state = h.service.reconcile(handle.clone()).unwrap();
    assert!(matches!(
        state.snapshot.unwrap().state,
        WatchState::Unavailable
    ));
    fs::remove_dir_all(&parent).unwrap();
    fs::rename(moved, parent).unwrap();
    let state = h.service.reconcile(handle).unwrap();
    assert!(matches!(
        state.snapshot.unwrap().state,
        WatchState::Watching
    ));
}

#[cfg(unix)]
fn open_fds() -> usize {
    (0..4096)
        .filter(|fd| unsafe { libc::fcntl(*fd, libc::F_GETFD) } != -1)
        .count()
}

#[cfg(unix)]
#[test]
fn host_invalid_utf8_filename_capability_and_native_filter() {
    use std::{ffi::OsString, os::unix::ffi::OsStringExt};
    let f = Fixtures::new();
    let path = f.file("active.md");
    let a = binding('a', 1);
    let h = Harness::new(&[(&a, path.clone())]);
    let handle = h.activate(&a);
    let before = h.quiet();
    let sibling = f.root.join(OsString::from_vec(b"sibling-\xff.md".to_vec()));
    match fs::write(&sibling, b"unrelated") {
        Ok(()) => {}
        Err(error) if error.raw_os_error() == Some(libc::EILSEQ) => {
            println!("UNVERIFIED: invalid-utf8-filesystem-paths; host filesystem rejected fixture with EILSEQ");
            return;
        }
        Err(error) => panic!("unexpected fixture failure: {error}"),
    }
    thread::sleep(Duration::from_millis(500));
    assert_eq!(h.snapshot().sequence.0, before);
    fs::write(path, b"active changed").unwrap();
    h.wait(&handle, before);
}

#[test]
fn bounded_control_queue_refuses_excess_work_and_completes_accepted_queries() {
    use crate::active_watch::COMMAND_CAPACITY;
    use std::sync::Mutex;
    let f = Fixtures::new();
    let path = f.file("active.md");
    let a = binding('a', 1);
    let (entered_tx, entered_rx) = mpsc::channel();
    let (continue_tx, continue_rx) = mpsc::channel();
    let continue_rx = Mutex::new(continue_rx);
    let service = Arc::new(
        ActiveFileWatchService::new(
            move |_| {
                entered_tx.send(()).unwrap();
                continue_rx.lock().unwrap().recv().unwrap();
                AuthorizedWatchTarget::from_authorized_path(path.clone())
            },
            |_| {},
        )
        .unwrap(),
    );
    let setting = service.clone();
    let first = thread::spawn(move || setting.set_active_watch(request(&a)));
    entered_rx.recv_timeout(Duration::from_secs(2)).unwrap();
    let (done_tx, done_rx) = mpsc::channel();
    let mut clients = Vec::new();
    for _ in 0..=COMMAND_CAPACITY {
        let client = service.clone();
        let tx = done_tx.clone();
        clients.push(thread::spawn(move || {
            tx.send(client.get_active_watch_state()).unwrap()
        }));
    }
    assert_eq!(
        done_rx
            .recv_timeout(Duration::from_secs(2))
            .unwrap()
            .unwrap_err(),
        WatchError("WATCH_BUSY")
    );
    continue_tx.send(()).unwrap();
    first.join().unwrap().unwrap();
    for client in clients {
        client.join().unwrap();
    }
    for _ in 0..COMMAND_CAPACITY {
        done_rx
            .recv_timeout(Duration::from_secs(2))
            .unwrap()
            .unwrap();
    }
}
#[cfg(unix)]
#[test]
fn repeated_switch_stop_and_service_drop_release_native_descriptors() {
    if run_isolated_watch_test(
        "repeated_switch_stop_and_service_drop_release_native_descriptors",
        "fd-before=",
        &[],
    ) {
        return;
    }
    let f = Fixtures::new();
    let a = binding('a', 1);
    let p = f.file("a.md");
    // Warm CF/FSEvents process-global initialization before taking a baseline.
    {
        let h = Harness::new(&[(&a, p.clone())]);
        h.activate(&a);
    }
    thread::sleep(Duration::from_millis(200));
    let before = open_fds();
    for _ in 0..8 {
        let h = Harness::new(&[(&a, p.clone())]);
        for epoch in 1..=12 {
            let mut b = a.clone();
            b.activation_epoch = Counter(epoch);
            h.service.set_active_watch(request(&b)).unwrap();
        }
        let current = h.snapshot().binding;
        h.service
            .set_active_watch(SetActiveWatchRequest {
                operation_id: id(),
                activation_epoch: Counter(13),
                binding: None,
                expected: Some(current),
            })
            .unwrap();
        assert!(h
            .service
            .get_active_watch_state()
            .unwrap()
            .snapshot
            .is_none());
    }
    thread::sleep(Duration::from_millis(300));
    let after = open_fds();
    println!("fd-before={before} fd-after={after} switches=96 services=8");
    assert!(
        after <= before + 1,
        "native descriptors grew: {before} -> {after}"
    );
}
