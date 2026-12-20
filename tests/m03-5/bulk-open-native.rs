//! Actual production Broker + real temporary files. No fake registration backend.
use crate::broker::{
    bulk_open::*,
    Broker,
};
#[cfg(unix)]
use crate::broker::save::{SaveBeginRequest, SaveResult};
use crate::contracts03::{
    bulk::{BulkAck, BulkProgress, CancelBatch},
    Counter, Id,
};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Barrier,
    },
    thread,
    time::Duration,
};
use uuid::Uuid;

struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("qf-bulk-fs-{}", Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
    fn file(&self, name: &str) -> PathBuf {
        let path = self.0.join(name);
        fs::write(&path, b"original text\n").unwrap();
        path
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
struct ManualClock(AtomicU64);
impl ManualClock {
    fn new() -> Self {
        Self(AtomicU64::new(100))
    }
    fn advance(&self, ns: u64) {
        self.0.fetch_add(ns, Ordering::SeqCst);
    }
}
impl Clock for ManualClock {
    fn now_ns(&self) -> u64 {
        self.0.load(Ordering::SeqCst)
    }
    fn id(&self) -> &str {
        "native-test-manual-monotonic"
    }
}
struct Fixture {
    root: Temp,
    broker: Arc<Broker>,
    port: Arc<BrokerRegistrationPort>,
    service: Arc<BulkOpenService>,
    clock: Arc<ManualClock>,
}
impl Fixture {
    fn new() -> Self {
        let broker = Arc::new(Broker::default());
        let port = Arc::new(BrokerRegistrationPort::new(broker.clone()));
        let clock = Arc::new(ManualClock::new());
        Self {
            root: Temp::new(),
            broker,
            port: port.clone(),
            service: Arc::new(BulkOpenService::with_clock(port, clock.clone())),
            clock,
        }
    }
    fn begin(&self, paths: Vec<PathBuf>) -> BulkProgress {
        self.service
            .begin(self.service.capture_intent(Origin::Finder), paths)
            .unwrap()
    }
}
fn ack(batch: &str, index: u64) -> BulkAck {
    BulkAck {
        batch_id: Id(batch.into()),
        segment_index: Counter(index),
        operation_id: Id(Uuid::new_v4().to_string()),
    }
}
fn cancel(batch: &str) -> CancelBatch {
    CancelBatch {
        batch_id: Id(batch.into()),
        operation_id: Id(Uuid::new_v4().to_string()),
    }
}
fn readable(broker: &Broker, id: &str, owner: &str) {
    let lease = broker.begin_text_read(id, owner, 1).unwrap();
    assert_eq!(
        broker.read(&lease.read_token, 0, lease.size_bytes).unwrap(),
        b"original text\n"
    );
    broker.end(&lease.read_token);
}
#[cfg(unix)]
fn save_result(broker: &Broker, id: &str, owner: &str, base: &str) -> SaveResult {
    let bytes = b"saved dirty draft after cancellation\n";
    let result = broker
        .begin_document_save(SaveBeginRequest {
            document_id: id.into(),
            registration_id: owner.into(),
            save_operation_id: Uuid::new_v4().to_string(),
            buffer_revision: 7,
            base_version: base.into(),
            byte_length: bytes.len() as u64,
            sha256: crate::broker::text_read::sha256(bytes),
            overwrite_conflict_token: None,
        })
        .unwrap();
    let SaveResult::Pending { save_token, .. } = result else {
        panic!("save failed: {result:?}");
    };
    broker
        .write_document_save_chunk(&save_token, 0, bytes)
        .unwrap();
    broker.commit_document_save(&save_token).unwrap()
}
#[cfg(unix)]
fn save_with_baseline(broker: &Broker, id: &str, owner: &str, base: &str, path: &Path) {
    let result = save_result(broker, id, owner, base);
    assert!(
        matches!(
            result,
            SaveResult::Committed {
                buffer_revision: 7,
                ..
            }
        ),
        "{result:?}"
    );
    assert_eq!(
        fs::read(path).unwrap(),
        b"saved dirty draft after cancellation\n"
    );
}

#[test]
fn finder_batch_registers_htm_aliases_as_readable_html() {
    let f = Fixture::new();
    let names = ["sample.html", "sample.htm", "uppercase.HTM"];
    let source = "<!doctype html><meta charset=\"utf-8\"><h1>示例</h1>";
    let paths = names.map(|name| {
        let path = f.root.0.join(name);
        fs::write(&path, source).unwrap();
        path
    });

    let progress = f.begin(Vec::from(paths));
    let id = &progress.batch_id.0;
    let segment = f.service.get_segment(id, 0).unwrap();
    assert!(segment.failures.is_empty());
    assert_eq!(segment.successes.len(), names.len());
    let receipt = f.service.ack(ack(id, 0)).unwrap();
    assert_eq!(receipt.status, "completed");
    assert_eq!(receipt.accepted_count.0, names.len() as u64);

    for (row, name) in segment.successes.iter().zip(names) {
        let document = &row.document;
        assert_eq!(document.display_name, name);
        assert_eq!(document.kind, "html");
        let lease = f
            .broker
            .begin_text_read(&document.id.0, &document.registration_id.0, 1)
            .unwrap();
        assert_eq!(
            f.broker
                .read(&lease.read_token, 0, lease.size_bytes)
                .unwrap(),
            source.as_bytes()
        );
        f.broker.end(&lease.read_token);
    }
}

#[test]
fn provisional_new_registration_is_unreadable_until_ack_and_lost_ack_is_idempotent() {
    let f = Fixture::new();
    let path = f.root.file("中文 📄.md");
    let progress = f.begin(vec![path]);
    let id = &progress.batch_id.0;
    let segment = f.service.get_segment(id, 0).unwrap();
    let document = &segment.successes[0].document;
    assert!(segment.done);
    assert_eq!(f.service.get_state(id).unwrap().status, "active");
    assert_eq!(f.service.get_state(id).unwrap().accepted_count.0, 0);
    assert!(!f.broker.contains(&document.id.0));
    assert_eq!(
        f.broker.begin(&document.id.0, 1).unwrap_err(),
        "DOCUMENT_NOT_REGISTERED"
    );
    assert_eq!(
        serde_json::to_value(f.service.get_segment(id, 0).unwrap()).unwrap(),
        serde_json::to_value(&segment).unwrap()
    );
    assert_eq!(f.port.pending_count(), 1);
    let request = ack(id, 0);
    let receipt = f.service.ack(request.clone()).unwrap();
    assert_eq!(receipt.status, "completed");
    assert_eq!(receipt.accepted_count.0, 1);
    assert_eq!(f.port.pending_count(), 0);
    assert_eq!(
        serde_json::to_value(f.service.ack(request.clone()).unwrap()).unwrap(),
        serde_json::to_value(&receipt).unwrap()
    );
    let mut changed = request;
    changed.segment_index = Counter(1);
    assert_eq!(f.service.ack(changed).unwrap_err(), "OPERATION_REUSED");
    assert_eq!(f.service.ack(ack(id, 0)).unwrap().accepted_count.0, 1);
    assert_eq!(f.service.cancel(cancel(id)).unwrap().status, "completed");
    readable(&f.broker, &document.id.0, &document.registration_id.0);
    f.clock.advance(RECEIPT_NS - 1);
    assert_eq!(
        serde_json::to_value(f.service.get_segment(id, 0).unwrap()).unwrap(),
        serde_json::to_value(&segment).unwrap()
    );
    f.clock.advance(1);
    assert_eq!(f.service.get_segment(id, 0).unwrap_err(), "BATCH_UNKNOWN");
    readable(&f.broker, &document.id.0, &document.registration_id.0);
}

#[test]
fn preexisting_dirty_same_path_cancel_and_duplicate_ack_preserve_baseline_and_real_save() {
    let f = Fixture::new();
    let path = f.root.file("dirty.md");
    let old = f.broker.register_document(&path).unwrap();
    let lease = f
        .broker
        .begin_text_read(&old.id, &old.registration_id, 1)
        .unwrap();
    f.broker
        .retain_text_baseline(&old.id, &old.registration_id, &lease.base_version)
        .unwrap();
    f.broker.end(&lease.read_token);
    let a = f.begin(vec![path.clone(), path.clone()]);
    let b = f.begin(vec![path.clone()]);
    let a_segment = f.service.get_segment(&a.batch_id.0, 0).unwrap();
    let b_segment = f.service.get_segment(&b.batch_id.0, 0).unwrap();
    for row in a_segment.successes.iter().chain(&b_segment.successes) {
        assert_eq!(row.document.registration_id.0, old.registration_id);
        assert_eq!(row.document.file_ref.0, old.file_ref);
    }
    f.service.ack(ack(&a.batch_id.0, 0)).unwrap();
    f.service.cancel(cancel(&b.batch_id.0)).unwrap();
    assert_eq!(
        f.service.ack(ack(&b.batch_id.0, 0)).unwrap().status,
        "cancelled"
    );
    readable(&f.broker, &old.id, &old.registration_id);
    assert_eq!(f.port.pending_count(), 0);
    #[cfg(unix)]
    save_with_baseline(
        &f.broker,
        &old.id,
        &old.registration_id,
        &lease.base_version,
        &path,
    );
}

#[test]
#[cfg(unix)]
fn opening_a_symlink_reuses_the_live_owner_of_its_canonical_path() {
    let f = Fixture::new();
    let path = f.root.file("canonical.md");
    let original = f.broker.register_document(&path).unwrap();
    let alias = f.root.0.join("alias.md");
    std::os::unix::fs::symlink(&path, &alias).unwrap();

    let batch = f.begin(vec![alias, path]);
    let segment = f.service.get_segment(&batch.batch_id.0, 0).unwrap();
    assert_eq!(segment.successes.len(), 2);
    for row in &segment.successes {
        assert_eq!(row.document.id.0, original.id);
        assert_eq!(row.document.registration_id.0, original.registration_id);
        assert_eq!(row.document.file_ref.0, original.file_ref);
    }
    f.service.ack(ack(&batch.batch_id.0, 0)).unwrap();
    readable(&f.broker, &original.id, &original.registration_id);
}

#[test]
fn cold_native_intent_can_be_stamped_before_service_exists_and_discovered_after_a_lost_wake() {
    let stamp = IntentStamp::capture(Origin::Finder);
    thread::sleep(Duration::from_millis(2));
    let f = Fixture::new();
    let service = BulkOpenService::new(f.port.clone());
    let batch = service.begin(stamp, vec![f.root.file("cold.md")]).unwrap();
    let discovered = service.list_batches().unwrap();
    assert_eq!(discovered.len(), 1);
    assert_eq!(discovered[0].batch_id.0, batch.batch_id.0);
    assert_eq!(discovered[0].timing.clock_id, NativeClock::shared().id());
    assert!(
        NativeClock::shared().now_ns() - batch.timing.started_ns.parse::<u64>().unwrap()
            >= 2_000_000
    );
}

#[test]
fn two_new_batches_same_path_first_ack_wins_and_loser_cancel_cannot_release_winner() {
    let f = Fixture::new();
    let path = f.root.file("shared.md");
    let a = f.begin(vec![path.clone()]);
    let b = f.begin(vec![path.clone()]);
    let a_document = f.service.get_segment(&a.batch_id.0, 0).unwrap().successes[0]
        .document
        .clone();
    let b_document = f.service.get_segment(&b.batch_id.0, 0).unwrap().successes[0]
        .document
        .clone();
    assert_ne!(a_document.registration_id.0, b_document.registration_id.0);
    f.service.ack(ack(&a.batch_id.0, 0)).unwrap();
    let lease = f
        .broker
        .begin_text_read(&a_document.id.0, &a_document.registration_id.0, 1)
        .unwrap();
    f.broker
        .retain_text_baseline(
            &a_document.id.0,
            &a_document.registration_id.0,
            &lease.base_version,
        )
        .unwrap();
    f.broker.end(&lease.read_token);
    let losing_ack = ack(&b.batch_id.0, 0);
    assert_eq!(
        f.service.ack(losing_ack.clone()).unwrap_err(),
        "BULK_REGISTRATION_CONFLICT"
    );
    f.service.cancel(cancel(&b.batch_id.0)).unwrap();
    assert_eq!(
        f.service.ack(losing_ack).unwrap_err(),
        "BULK_REGISTRATION_CONFLICT"
    );
    assert_eq!(
        f.service.ack(ack(&b.batch_id.0, 0)).unwrap().status,
        "cancelled"
    );
    readable(&f.broker, &a_document.id.0, &a_document.registration_id.0);
    assert!(f
        .broker
        .begin_text_read(&b_document.id.0, &b_document.registration_id.0, 2)
        .is_err());
    #[cfg(unix)]
    save_with_baseline(
        &f.broker,
        &a_document.id.0,
        &a_document.registration_id.0,
        &lease.base_version,
        &path,
    );
}

#[test]
fn two_new_batches_cancel_first_then_other_ack_is_safe_in_both_orders() {
    for reverse in [false, true] {
        let f = Fixture::new();
        let path = f.root.file("same.md");
        let a = f.begin(vec![path.clone()]);
        let b = f.begin(vec![path]);
        let a_document = f.service.get_segment(&a.batch_id.0, 0).unwrap().successes[0]
            .document
            .clone();
        let b_document = f.service.get_segment(&b.batch_id.0, 0).unwrap().successes[0]
            .document
            .clone();
        let (loser, winner, document) = if reverse {
            (&b, &a, a_document)
        } else {
            (&a, &b, b_document)
        };
        f.service.cancel(cancel(&loser.batch_id.0)).unwrap();
        f.service.ack(ack(&winner.batch_id.0, 0)).unwrap();
        f.service.cancel(cancel(&loser.batch_id.0)).unwrap();
        readable(&f.broker, &document.id.0, &document.registration_id.0);
    }
}

#[test]
fn whole_segment_cas_failure_does_not_partially_install_new_files_or_change_latest_owner() {
    let f = Fixture::new();
    let existing = f.root.file("existing.md");
    let new = f.root.file("new.md");
    let old = f.broker.register_document(&existing).unwrap();
    let batch = f.begin(vec![new.clone(), existing.clone()]);
    let segment = f.service.get_segment(&batch.batch_id.0, 0).unwrap();
    let latest = f.broker.register_document(&existing).unwrap();
    assert_ne!(old.registration_id, latest.registration_id);
    assert_eq!(
        f.service.ack(ack(&batch.batch_id.0, 0)).unwrap_err(),
        "BULK_REGISTRATION_CONFLICT"
    );
    assert!(!f.broker.contains(&segment.successes[0].document.id.0));
    f.service.cancel(cancel(&batch.batch_id.0)).unwrap();
    readable(&f.broker, &latest.id, &latest.registration_id);
}

#[test]
fn thousand_distinct_real_files_use_local_255_0_231_and_global_255_256_999_without_reregister() {
    let f = Fixture::new();
    let paths: Vec<_> = (0..1000)
        .map(|i| f.root.file(&format!("{i:04}.md")))
        .collect();
    let batch = f.begin(paths);
    let mut accepted = Vec::new();
    for index in 0..4 {
        let segment = f.service.get_segment(&batch.batch_id.0, index).unwrap();
        assert!(segment.validate());
        assert_eq!(segment.global_input_offset.0, index * 256);
        assert_eq!(segment.successes[0].input_index.0, 0);
        assert!(f.port.pending_count() <= 256);
        let last = segment.successes.last().unwrap();
        assert_eq!(last.input_index.0, if index == 3 { 231 } else { 255 });
        accepted.extend(segment.successes.iter().map(|row| row.document.clone()));
        let request = ack(&batch.batch_id.0, index);
        f.service.ack(request.clone()).unwrap();
        f.service.ack(request).unwrap();
        assert_eq!(
            serde_json::to_value(f.service.get_segment(&batch.batch_id.0, index).unwrap()).unwrap(),
            serde_json::to_value(&segment).unwrap()
        );
        assert_eq!(f.port.pending_count(), 0);
    }
    assert_eq!(
        f.service
            .get_state(&batch.batch_id.0)
            .unwrap()
            .accepted_count
            .0,
        1000
    );
    assert_eq!(accepted.len(), 1000);
    for i in [255, 256, 999] {
        readable(&f.broker, &accepted[i].id.0, &accepted[i].registration_id.0);
    }
}

#[test]
fn ten_thousand_input_protocol_boundary_is_39_times_256_plus_16_not_a_scale_benchmark() {
    let f = Fixture::new();
    let path = f.root.file("repeat.md");
    let batch = f.begin(vec![path; 10000]);
    for index in 0..40 {
        let segment = f.service.get_segment(&batch.batch_id.0, index).unwrap();
        assert_eq!(segment.input_count.0, if index == 39 { 16 } else { 256 });
        assert_eq!(
            segment.global_input_offset.0 + segment.successes.last().unwrap().input_index.0,
            if index == 39 { 9999 } else { index * 256 + 255 }
        );
        assert_eq!(f.port.pending_count(), 1);
        f.service.ack(ack(&batch.batch_id.0, index)).unwrap();
    }
    assert_eq!(
        f.service
            .get_state(&batch.batch_id.0)
            .unwrap()
            .accepted_count
            .0,
        10000
    );
}

#[test]
fn real_missing_unsupported_directory_and_too_large_failures_keep_input_positions_and_counts() {
    let f = Fixture::new();
    let valid = f.root.file("valid.md");
    let unsupported = f.root.file("invalid.exe");
    let large = f.root.file("large.md");
    fs::OpenOptions::new()
        .write(true)
        .open(&large)
        .unwrap()
        .set_len(5 * 1024 * 1024 + 1)
        .unwrap();
    let batch = f.begin(vec![
        valid,
        f.root.0.join("missing.md"),
        unsupported,
        f.root.0.clone(),
        large,
    ]);
    let segment = f.service.get_segment(&batch.batch_id.0, 0).unwrap();
    assert!(segment.validate());
    assert_eq!(segment.successes.len(), 1);
    assert_eq!(
        segment
            .failures
            .iter()
            .map(|row| row.input_index.0)
            .collect::<Vec<_>>(),
        [1, 2, 3, 4]
    );
    assert_eq!(
        f.service
            .get_state(&batch.batch_id.0)
            .unwrap()
            .failed_count
            .0,
        0
    );
    let done = f.service.ack(ack(&batch.batch_id.0, 0)).unwrap();
    assert_eq!(done.failed_count.0, 4);
    assert_eq!(done.accepted_count.0, 1);
}

#[test]
fn cancel_after_first_ack_keeps_accepted_and_releases_only_new_pending_registrations() {
    let f = Fixture::new();
    let paths: Vec<_> = (0..300).map(|i| f.root.file(&format!("{i}.md"))).collect();
    let batch = f.begin(paths);
    let first = f.service.get_segment(&batch.batch_id.0, 0).unwrap();
    f.service.ack(ack(&batch.batch_id.0, 0)).unwrap();
    let pending = f.service.get_segment(&batch.batch_id.0, 1).unwrap();
    let cancelled = f.service.cancel(cancel(&batch.batch_id.0)).unwrap();
    assert_eq!(cancelled.accepted_count.0, 256);
    assert_eq!(cancelled.next_segment_index.0, 1);
    assert_eq!(f.port.pending_count(), 0);
    assert_eq!(
        serde_json::to_value(f.service.get_segment(&batch.batch_id.0, 0).unwrap()).unwrap(),
        serde_json::to_value(&first).unwrap()
    );
    assert_eq!(
        f.service.get_segment(&batch.batch_id.0, 1).unwrap_err(),
        "BATCH_CANCELLED"
    );
    for row in &pending.successes {
        assert!(!f.broker.contains(&row.document.id.0));
    }
    readable(
        &f.broker,
        &first.successes[255].document.id.0,
        &first.successes[255].document.registration_id.0,
    );
}

#[test]
fn unclaimed_ingress_survives_expiry_and_resumes_in_arrival_order() {
    let f = Fixture::new();
    let ingress = crate::bulk_ingress::BulkIngress::default();
    ingress.attach(f.service.clone()).unwrap();
    for (index, name) in ["first.md", "second.md"].iter().enumerate() {
        ingress
            .enqueue(f.service.capture_intent(Origin::Finder), vec![f.root.file(name)])
            .unwrap();
        f.clock.advance(IDLE_NS * (index as u64 + 2));
        f.service.reap_expired().unwrap();
    }
    let (batches, failures) = ingress.discover().unwrap();
    assert!(failures.is_empty());
    assert_eq!(batches.len(), 2);
    for (batch, name) in batches.iter().zip(["first.md", "second.md"]) {
        assert_eq!(batch.status, "active");
        let id = &batch.batch_id.0;
        let segment = f.service.get_segment(id, 0).unwrap();
        assert_eq!(segment.successes[0].document.display_name, name);
        assert_eq!(f.service.ack(ack(id, 0)).unwrap().status, "completed");
    }
}

#[test]
fn repeated_pull_and_query_do_not_extend_thirty_second_idle_or_five_minute_receipts() {
    let f = Fixture::new();
    let path = f.root.file("expiry.md");
    let batch = f.begin(vec![path]);
    f.service.get_segment(&batch.batch_id.0, 0).unwrap();
    f.clock.advance(IDLE_NS - 1);
    f.service.get_segment(&batch.batch_id.0, 0).unwrap();
    f.service.get_state(&batch.batch_id.0).unwrap();
    f.clock.advance(1);
    assert_eq!(
        f.service.get_state(&batch.batch_id.0).unwrap().status,
        "cancelled"
    );
    assert_eq!(f.port.pending_count(), 0);
    let request = cancel(&batch.batch_id.0);
    f.service.cancel(request.clone()).unwrap();
    f.clock.advance(RECEIPT_NS - 1);
    f.service.cancel(request.clone()).unwrap();
    f.clock.advance(1);
    assert_eq!(
        f.service.get_state(&batch.batch_id.0).unwrap_err(),
        "BATCH_UNKNOWN"
    );
    assert_eq!(f.service.cancel(request).unwrap_err(), "BATCH_UNKNOWN");
}

#[test]
fn background_reaper_releases_real_staging_without_frontend_query_and_drop_keeps_committed() {
    let f = Fixture::new();
    let path = f.root.file("timer.md");
    let batch = f.begin(vec![path]);
    f.service.get_segment(&batch.batch_id.0, 0).unwrap();
    let reaper = f.service.spawn_reaper(Duration::from_millis(5)).unwrap();
    f.clock.advance(IDLE_NS);
    for _ in 0..200 {
        if f.port.pending_count() == 0 {
            break;
        }
        thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(f.port.pending_count(), 0);
    drop(reaper);
    let next = f.begin(vec![f.root.file("committed.md")]);
    let doc = f
        .service
        .get_segment(&next.batch_id.0, 0)
        .unwrap()
        .successes[0]
        .document
        .clone();
    f.service.ack(ack(&next.batch_id.0, 0)).unwrap();
    drop(f.service);
    readable(&f.broker, &doc.id.0, &doc.registration_id.0);
}

struct GatePort {
    real: Arc<BrokerRegistrationPort>,
    entered: Barrier,
    resume: Barrier,
}
impl RegistrationPort for GatePort {
    fn open_batch(&self, id: &str) -> std::result::Result<(), String> {
        self.real.open_batch(id)
    }
    fn stage(&self, id: &str, path: &Path) -> std::result::Result<StageTicket, String> {
        let result = self.real.stage(id, path);
        self.entered.wait();
        self.resume.wait();
        result
    }
    fn stage_session(&self, id: &str, path: &Path) -> std::result::Result<StageTicket, String> {
        self.entered.wait();
        self.resume.wait();
        self.real.stage_session(id, path)
    }
    fn commit(&self, id: &str, tickets: &[StageTicket]) -> std::result::Result<(), String> {
        self.real.commit(id, tickets)
    }
    fn abort(&self, id: &str) -> std::result::Result<(), String> {
        self.real.abort(id)
    }
    fn forget(&self, id: &str) -> std::result::Result<(), String> {
        self.real.forget(id)
    }
}
#[test]
fn session_access_prompt_is_not_idle_but_unacknowledged_results_still_expire() {
    let f = Fixture::new();
    let gate = Arc::new(GatePort {
        real: f.port.clone(),
        entered: Barrier::new(2),
        resume: Barrier::new(2),
    });
    let service = Arc::new(BulkOpenService::with_clock(gate.clone(), f.clock.clone()));
    for commit in [true, false] {
        let path = f.root.file(if commit { "allowed.md" } else { "abandoned.md" }).canonicalize().unwrap();
        let batch = service.begin(service.capture_intent(Origin::Session), vec![path]).unwrap();
        let id = batch.batch_id.0;
        let running = service.clone();
        let worker_id = id.clone();
        let worker = thread::spawn(move || running.get_segment(&worker_id, 0));
        gate.entered.wait();
        f.clock.advance(250_000_000_000); // macOS waits for the user to grant Downloads access
        service.reap_expired().unwrap();
        gate.resume.wait();
        let segment = worker.join().unwrap().unwrap();
        let doc = &segment.successes[0].document;
        assert!(!f.broker.contains(&doc.id.0));
        if commit {
            assert_eq!(service.ack(ack(&id, 0)).unwrap().status, "completed");
            readable(&f.broker, &doc.id.0, &doc.registration_id.0);
        } else {
            f.clock.advance(IDLE_NS);
            assert_eq!(service.get_state(&id).unwrap().status, "cancelled");
            assert_eq!(f.port.pending_count(), 0);
        }
    }
}
#[test]
fn cancel_during_real_stage_revokes_tickets_and_serializes_global_registration_window() {
    let f = Fixture::new();
    let gate = Arc::new(GatePort {
        real: f.port.clone(),
        entered: Barrier::new(2),
        resume: Barrier::new(2),
    });
    let service = Arc::new(BulkOpenService::with_clock(gate.clone(), f.clock.clone()));
    let wakes = Arc::new(AtomicU64::new(0));
    let count = wakes.clone();
    service
        .on_worker_available(move || {
            count.fetch_add(1, Ordering::SeqCst);
        })
        .unwrap();
    let first = service
        .begin(
            service.capture_intent(Origin::Drop),
            vec![f.root.file("inflight.md")],
        )
        .unwrap();
    let second = service
        .begin(
            service.capture_intent(Origin::Finder),
            vec![f.root.file("queued.md")],
        )
        .unwrap();
    let worker_service = service.clone();
    let id = first.batch_id.0.clone();
    let worker = thread::spawn(move || worker_service.get_segment(&id, 0));
    gate.entered.wait();
    assert_eq!(f.port.pending_count(), 1);
    assert_eq!(
        service.get_segment(&second.batch_id.0, 0).unwrap_err(),
        "BATCH_BUSY"
    );
    assert_eq!(
        service.cancel(cancel(&first.batch_id.0)).unwrap().status,
        "cancelled"
    );
    assert_eq!(f.port.pending_count(), 0);
    assert_eq!(
        service.ack(ack(&first.batch_id.0, 0)).unwrap().status,
        "cancelled"
    );
    gate.resume.wait();
    assert_eq!(worker.join().unwrap().unwrap_err(), "BATCH_CANCELLED");
    assert_eq!(
        wakes.load(Ordering::SeqCst),
        1,
        "actual worker release emits an internal ready wake after cancellation"
    );
    assert_eq!(
        service.get_segment(&second.batch_id.0, 1).unwrap_err(),
        "SEGMENT_OUT_OF_ORDER"
    );
}

#[test]
fn native_stamp_precedes_queue_validation_and_preserves_origin_clock_and_all_paths() {
    let f = Fixture::new();
    let stamp = f.service.capture_intent(Origin::Picker);
    f.clock.advance(1234);
    let batch = f
        .service
        .begin(stamp, vec![f.root.file("timed.md")])
        .unwrap();
    assert_eq!(batch.timing.started_ns, "100");
    assert_eq!(batch.origin, "picker");
    assert_eq!(batch.timing.clock_id, f.clock.id());
    let path = f.root.file("too-many.md");
    assert_eq!(
        f.service
            .begin(f.service.capture_intent(Origin::Drop), vec![path; 10001])
            .unwrap_err(),
        "BATCH_INPUT_LIMIT"
    );
    assert_eq!(
        f.service.get_segment(&batch.batch_id.0, 1).unwrap_err(),
        "SEGMENT_OUT_OF_ORDER"
    );
}

#[test]
fn bounded_active_and_retained_capacity_never_evicts_uncertain_or_unexpired_batches() {
    {
        let q = Fixture::new();
        let path = q.root.file("queued-capacity.md");
        let a = q.begin(vec![path.clone(); 10000]);
        q.begin(vec![path.clone(); 10000]);
        assert_eq!(
            q.service
                .begin(q.service.capture_intent(Origin::Finder), vec![path.clone()])
                .unwrap_err(),
            "BATCH_CAPACITY"
        );
        q.service.cancel(cancel(&a.batch_id.0)).unwrap();
        assert!(q
            .service
            .begin(q.service.capture_intent(Origin::Finder), vec![path; 10000])
            .is_ok());
    }
    let f = Fixture::new();
    let path = f.root.file("capacity.md");
    let mut active = Vec::new();
    for _ in 0..MAX_ACTIVE_BATCHES {
        active.push(f.begin(vec![path.clone()]));
    }
    assert_eq!(
        f.service
            .begin(f.service.capture_intent(Origin::Finder), vec![path.clone()])
            .unwrap_err(),
        "BATCH_CAPACITY"
    );
    for batch in active {
        f.service.cancel(cancel(&batch.batch_id.0)).unwrap();
    }
    for _ in MAX_ACTIVE_BATCHES..MAX_BATCHES {
        let batch = f.begin(vec![path.clone()]);
        f.service.cancel(cancel(&batch.batch_id.0)).unwrap();
    }
    assert_eq!(
        f.service
            .begin(f.service.capture_intent(Origin::Finder), vec![path.clone()])
            .unwrap_err(),
        "BATCH_CAPACITY"
    );
    f.clock.advance(RECEIPT_NS);
    assert!(f
        .service
        .begin(f.service.capture_intent(Origin::Finder), vec![path])
        .is_ok());
}

#[test]
fn broker_clone_adapter_commits_into_the_same_real_state_without_changing_existing_handler_types() {
    let f = Fixture::new();
    let shared_clone = Arc::new(f.broker.as_ref().clone());
    let runtime = BulkOpenRuntime::new(shared_clone).unwrap();
    let batch = runtime
        .service
        .begin(
            runtime.service.capture_intent(Origin::Session),
            vec![f.root.file("clone.md").canonicalize().unwrap()],
        )
        .unwrap();
    let document = runtime
        .service
        .get_segment(&batch.batch_id.0, 0)
        .unwrap()
        .successes[0]
        .document
        .clone();
    runtime.service.ack(ack(&batch.batch_id.0, 0)).unwrap();
    readable(&f.broker, &document.id.0, &document.registration_id.0);
}

#[test]
fn concurrent_ack_cancel_has_one_linearized_outcome_and_late_retries_never_remove_accepted_owner() {
    let f = Fixture::new();
    for round in 0..32 {
        let batch = f.begin(vec![f.root.file(&format!("race-{round}.md"))]);
        let document = f
            .service
            .get_segment(&batch.batch_id.0, 0)
            .unwrap()
            .successes[0]
            .document
            .clone();
        let barrier = Arc::new(Barrier::new(3));
        let a_service = f.service.clone();
        let a_barrier = barrier.clone();
        let request = ack(&batch.batch_id.0, 0);
        let retry = request.clone();
        let a = thread::spawn(move || {
            a_barrier.wait();
            a_service.ack(request).unwrap()
        });
        let b_service = f.service.clone();
        let b_barrier = barrier.clone();
        let request = cancel(&batch.batch_id.0);
        let b = thread::spawn(move || {
            b_barrier.wait();
            b_service.cancel(request).unwrap()
        });
        barrier.wait();
        let a = a.join().unwrap();
        let b = b.join().unwrap();
        let final_state = f.service.get_state(&batch.batch_id.0).unwrap();
        assert_eq!(a.status, b.status);
        assert_eq!(a.status, final_state.status);
        f.service.ack(retry).unwrap();
        f.service.cancel(cancel(&batch.batch_id.0)).unwrap();
        if final_state.status == "completed" {
            readable(&f.broker, &document.id.0, &document.registration_id.0);
        } else {
            assert_eq!(final_state.status, "cancelled");
            assert!(!f.broker.contains(&document.id.0));
        }
    }
}

#[test]
fn full_operation_ledger_refuses_new_ack_before_commit_and_never_evicts_retained_receipts() {
    let f = Fixture::new();
    let first = f.begin(vec![f.root.file("receipt.md")]);
    f.service.get_segment(&first.batch_id.0, 0).unwrap();
    let original = ack(&first.batch_id.0, 0);
    f.service.ack(original.clone()).unwrap();
    for _ in 1..MAX_OPERATIONS {
        f.service.ack(ack(&first.batch_id.0, 0)).unwrap();
    }
    let next = f.begin(vec![f.root.file("pending-capacity.md")]);
    let document = f
        .service
        .get_segment(&next.batch_id.0, 0)
        .unwrap()
        .successes[0]
        .document
        .clone();
    assert_eq!(
        f.service.ack(ack(&next.batch_id.0, 0)).unwrap_err(),
        "OPERATION_CAPACITY"
    );
    assert!(!f.broker.contains(&document.id.0));
    assert_eq!(f.port.pending_count(), 1);
    assert_eq!(f.service.ack(original).unwrap().status, "completed");
}

#[test]
fn session_tombstone_changed_after_stage_is_a_conflict_not_an_unconditional_restore() {
    let f = Fixture::new();
    let path = f.root.file("tombstone.md").canonicalize().unwrap();
    let id = f.broker.identity(&path);
    f.broker.reserve_missing(&id, &path, "markdown").unwrap();
    let batch = f.begin(vec![path]);
    f.service.get_segment(&batch.batch_id.0, 0).unwrap();
    f.broker.release_owned(&id, None);
    assert_eq!(
        f.service.ack(ack(&batch.batch_id.0, 0)).unwrap_err(),
        "BULK_REGISTRATION_CONFLICT"
    );
    f.service.cancel(cancel(&batch.batch_id.0)).unwrap();
    assert!(!f.broker.contains(&id));
}

#[test]
fn real_native_stamp_includes_work_after_confirmation_before_queue_and_registration() {
    let f = Fixture::new();
    let service = BulkOpenService::new(f.port.clone());
    let clock = NativeClock::shared();
    let before = clock.now_ns();
    let stamp = service.capture_intent(Origin::Picker);
    thread::sleep(Duration::from_millis(5));
    let after = clock.now_ns();
    let batch = service
        .begin(stamp, vec![f.root.file("native-clock.md")])
        .unwrap();
    let start = batch.timing.started_ns.parse::<u64>().unwrap();
    assert!(start >= before && start <= after);
    assert!(after - start >= 5_000_000);
    assert_eq!(batch.timing.clock_id, clock.id());
    assert_eq!(batch.origin, "picker");
}

#[test]
#[cfg(unix)]
fn real_permission_denial_does_not_touch_a_previous_registration_or_retained_baseline() {
    use std::os::unix::fs::PermissionsExt;
    let f = Fixture::new();
    let path = f.root.file("permission.md");
    let old = f.broker.register_document(&path).unwrap();
    let lease = f
        .broker
        .begin_text_read(&old.id, &old.registration_id, 1)
        .unwrap();
    f.broker
        .retain_text_baseline(&old.id, &old.registration_id, &lease.base_version)
        .unwrap();
    f.broker.end(&lease.read_token);
    fs::set_permissions(&path, fs::Permissions::from_mode(0o000)).unwrap();
    let batch = f.begin(vec![path.clone()]);
    let segment = f.service.get_segment(&batch.batch_id.0, 0).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
    assert_eq!(segment.successes.len(), 0);
    assert_eq!(segment.failures[0].error.code, "FILE_FORBIDDEN");
    f.service.cancel(cancel(&batch.batch_id.0)).unwrap();
    readable(&f.broker, &old.id, &old.registration_id);
    // Preserve the ORIGINAL owner/baseline. Legacy save may reject changed ctime;
    // current content-version save may correctly commit identical disk bytes.
    // Neither policy may turn this into REGISTRATION_EXPIRED/BASE_EXPIRED.
    f.broker
        .retain_text_baseline(&old.id, &old.registration_id, &lease.base_version)
        .unwrap();
    let result = save_result(
        &f.broker,
        &old.id,
        &old.registration_id,
        &lease.base_version,
    );
    println!("PERMISSION_ONLY_SAVE_ACTUAL: {result:?}");
    match result {
        SaveResult::Conflict { .. } => assert_eq!(fs::read(&path).unwrap(), b"original text\n"),
        SaveResult::Committed {
            buffer_revision: 7, ..
        } => assert_eq!(
            fs::read(&path).unwrap(),
            b"saved dirty draft after cancellation\n"
        ),
        other => panic!("original baseline/owner not preserved: {other:?}"),
    }
}

#[test]
fn native_ingress_retains_all_1000_paths_as_256_chunks_before_ready_without_registration() {
    let f = Fixture::new();
    let ingress = crate::bulk_ingress::BulkIngress::default();
    let paths: Vec<_> = (0..1000)
        .map(|i| f.root.file(&format!("cold-{i}.md")))
        .collect();
    let id = f.broker.identity(&paths[0].canonicalize().unwrap());
    ingress
        .enqueue(f.service.capture_intent(Origin::Finder), paths)
        .unwrap();
    assert_eq!(ingress.pending_layout(), vec![vec![256, 256, 256, 232]]);
    assert!(!f.broker.contains(&id));
    assert!(ingress.discover().unwrap().0.is_empty());
    f.clock.advance(2_000_000_000);
    ingress.attach(f.service.clone()).unwrap();
    assert!(ingress.pending_layout().is_empty());
    let discovered = ingress.discover().unwrap().0;
    assert_eq!(discovered.len(), 1);
    assert_eq!(discovered[0].total_inputs.0, 1000);
    assert_eq!(discovered[0].timing.started_ns, "100");
    assert!(!f.broker.contains(&id));
    for index in 0..4 {
        let segment = f
            .service
            .get_segment(&discovered[0].batch_id.0, index)
            .unwrap();
        assert_eq!(segment.global_input_offset.0, index * 256);
        f.service
            .ack(ack(&discovered[0].batch_id.0, index))
            .unwrap();
    }
    assert_eq!(ingress.discover().unwrap().0[0].accepted_count.0, 1000);
    assert!(f.broker.contains(&id));
}
#[test]
fn native_ingress_cold_drop_10000_is_40_chunks_and_capacity_failure_is_retained_atomic() {
    let f = Fixture::new();
    let ingress = crate::bulk_ingress::BulkIngress::default();
    let path = f.root.file("cold-drop.md");
    ingress
        .enqueue(
            f.service.capture_intent(Origin::Drop),
            vec![path.clone(); 10000],
        )
        .unwrap();
    let layout = ingress.pending_layout();
    assert_eq!(layout[0].len(), 40);
    assert_eq!(layout[0][39], 16);
    for _ in 1..8 {
        ingress
            .enqueue(f.service.capture_intent(Origin::Drop), vec![path.clone()])
            .unwrap();
    }
    assert_eq!(
        ingress
            .enqueue(f.service.capture_intent(Origin::Drop), vec![path.clone()])
            .unwrap_err(),
        "BATCH_CAPACITY"
    );
    assert_eq!(ingress.pending_layout().len(), 8);
    assert!(ingress
        .discover()
        .unwrap()
        .1
        .contains(&"BATCH_CAPACITY".to_string()));
    assert_eq!(
        ingress
            .enqueue(f.service.capture_intent(Origin::Drop), vec![path; 10001])
            .unwrap_err(),
        "BATCH_INPUT_LIMIT"
    );
    assert_eq!(ingress.pending_layout().len(), 8);
}

#[test]
fn expired_retained_inflight_worker_releases_slot_and_internal_wake_before_next_real_batch() {
    let f = Fixture::new();
    let gate = Arc::new(GatePort {
        real: f.port.clone(),
        entered: Barrier::new(2),
        resume: Barrier::new(2),
    });
    let service = Arc::new(BulkOpenService::with_clock(gate.clone(), f.clock.clone()));
    let wakes = Arc::new(AtomicU64::new(0));
    let count = wakes.clone();
    service
        .on_worker_available(move || {
            count.fetch_add(1, Ordering::SeqCst);
        })
        .unwrap();
    let first = service
        .begin(
            service.capture_intent(Origin::Finder),
            vec![f.root.file("forgotten-worker.md")],
        )
        .unwrap();
    let running = service.clone();
    let id = first.batch_id.0.clone();
    let first_worker = thread::spawn(move || running.get_segment(&id, 0));
    gate.entered.wait();
    f.clock.advance(IDLE_NS);
    assert_eq!(
        service.get_state(&first.batch_id.0).unwrap().status,
        "cancelled"
    );
    f.clock.advance(RECEIPT_NS);
    assert_eq!(
        service.get_state(&first.batch_id.0).unwrap().status,
        "cancelled",
        "inflight worker retains terminal identity until release"
    );
    let second = service
        .begin(
            service.capture_intent(Origin::Finder),
            vec![f.root.file("next-worker.md")],
        )
        .unwrap();
    assert_eq!(
        service.get_segment(&second.batch_id.0, 0).unwrap_err(),
        "BATCH_BUSY"
    );
    gate.resume.wait();
    assert_eq!(first_worker.join().unwrap().unwrap_err(), "BATCH_CANCELLED");
    assert_eq!(
        service.get_state(&first.batch_id.0).unwrap_err(),
        "BATCH_UNKNOWN"
    );
    assert_eq!(wakes.load(Ordering::SeqCst), 1);
    let running = service.clone();
    let id = second.batch_id.0.clone();
    let second_worker = thread::spawn(move || running.get_segment(&id, 0));
    gate.entered.wait();
    gate.resume.wait();
    let segment = second_worker.join().unwrap().unwrap();
    service.ack(ack(&second.batch_id.0, 0)).unwrap();
    let document = &segment.successes[0].document;
    readable(&f.broker, &document.id.0, &document.registration_id.0);
    assert_eq!(wakes.load(Ordering::SeqCst), 2);
    assert_eq!(f.port.pending_count(), 0);
}
