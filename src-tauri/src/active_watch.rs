//! Single active-document native notification service. No file-read or save authority.
//!
//! The main-window IPC adapter must resolve a validated registration through Broker;
//! paths never enter the wire API. This module deliberately has no Tauri dependency.
use crate::contracts03::{
    ActiveBinding, AdoptProbeRequest, AdoptProbeResult, Contract, Counter, FileChangeHint, Hint,
    Id, ProbeLease, SetActiveWatchRequest, SetWatchResult, SetWatchStatus, WatchControlState,
    WatchHandle, WatchSnapshot, WatchState, MAX_SAFE_INTEGER,
};
use crate::native_fs;
use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::{
    collections::HashMap,
    fs,
    path::{Component, Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, SyncSender, TrySendError},
        Arc, Mutex,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

pub const COMMAND_CAPACITY: usize = 16;
pub const RECEIPT_CAPACITY: usize = 512;
const RECEIPT_TTL: Duration = Duration::from_secs(300);
const DEBOUNCE: Duration = Duration::from_millis(200);
const MAX_WAIT: Duration = Duration::from_secs(1);

#[cfg(test)]
pub(crate) fn watch_trace_elapsed() -> Duration {
    static START: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
    START.get_or_init(Instant::now).elapsed()
}

/// Safe codes only: the Tauri adapter maps these to document-scoped ReaderError.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WatchError(pub &'static str);
type Reply<T> = Result<T, WatchError>;

fn parent_identity(path: &Path) -> Reply<native_fs::FileIdentity> {
    let directory = native_fs::open_canonical_directory(path).map_err(|_| WatchError("WATCH_UNAVAILABLE"))?;
    native_fs::identity(&directory).map_err(|_| WatchError("WATCH_UNAVAILABLE"))
}

/// Private native target, obtained only after registration ownership validation.
/// Captures the authorized parent identity; never canonicalizes/follows a new leaf.
#[derive(Clone, Debug)]
pub struct AuthorizedWatchTarget {
    path: PathBuf,
    parent: PathBuf,
    identity: native_fs::FileIdentity,
}
impl AuthorizedWatchTarget {
    #[cfg(test)]
    pub fn from_authorized_path(path: PathBuf) -> Reply<Self> {
        let parent = path.parent().ok_or(WatchError("DOCUMENT_NOT_REGISTERED"))?;
        let identity = parent_identity(parent)?;
        Self::with_parent_identity(path, identity)
    }
    /// The expected parent must be taken from the authorized directory handle.
    pub(crate) fn from_authorized_parent(path: PathBuf, parent: &cap_std::fs::Dir) -> Reply<Self> {
        let parent = parent.try_clone().map_err(|_| WatchError("WATCH_UNAVAILABLE"))?.into_std_file();
        let identity = native_fs::identity(&parent).map_err(|_| WatchError("WATCH_UNAVAILABLE"))?;
        Self::with_parent_identity(path, identity)
    }
    fn with_parent_identity(path: PathBuf, identity: native_fs::FileIdentity) -> Reply<Self> {
        if !path.is_absolute()
            || path
                .components()
                .any(|c| match c {
                    #[cfg(windows)]
                    Component::Prefix(_) => false,
                    Component::RootDir | Component::Normal(_) => false,
                    _ => true,
                })
            || path.file_name().is_none()
        {
            return Err(WatchError("DOCUMENT_NOT_REGISTERED"));
        }
        let parent = path
            .parent()
            .ok_or(WatchError("DOCUMENT_NOT_REGISTERED"))?
            .to_owned();
        let target = Self { path, parent, identity };
        target.validate_parent()?;
        Ok(target)
    }
    fn validate_parent(&self) -> Reply<()> {
        if parent_identity(&self.parent)? != self.identity
            || fs::canonicalize(&self.parent).map_err(|_| WatchError("WATCH_UNAVAILABLE"))?
                != self.parent
        {
            return Err(WatchError("WATCH_UNAVAILABLE"));
        }
        Ok(())
    }
    fn hint(&self) -> Reply<Hint> {
        self.validate_parent()?;
        match fs::symlink_metadata(&self.path) {
            Ok(meta) if native_fs::regular_file(&meta) => Ok(Hint::Changed),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Hint::Missing),
            _ => Err(WatchError("WATCH_UNAVAILABLE")),
        }
    }
}

type Resolver = dyn Fn(&ActiveBinding) -> Reply<AuthorizedWatchTarget> + Send + Sync;
type HintSink = dyn Fn(FileChangeHint) + Send + Sync;
type Tick = dyn Fn(&WatchControlState) + Send + Sync;
type AdoptCommit = Box<dyn FnOnce(&AdoptProbeResult) -> Reply<()> + Send>;

/// All set/stop decisions and backend changes occur on one actor thread. Call the
/// blocking facade from Tauri's blocking pool, never the UI event loop. The resolver
/// and event sink must be short and must not call back into this service.
pub struct ActiveFileWatchService {
    sender: SyncSender<Command>,
    shutdown: Arc<AtomicBool>,
    resume_pending: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
}
impl ActiveFileWatchService {
    #[cfg(test)]
    pub fn new(
        resolver: impl Fn(&ActiveBinding) -> Reply<AuthorizedWatchTarget> + Send + Sync + 'static,
        emit: impl Fn(FileChangeHint) + Send + Sync + 'static,
    ) -> Reply<Self> {
        Self::new_with_tick(resolver, emit, |_| {})
    }
    pub fn new_with_tick(
        resolver: impl Fn(&ActiveBinding) -> Reply<AuthorizedWatchTarget> + Send + Sync + 'static,
        emit: impl Fn(FileChangeHint) + Send + Sync + 'static,
        tick: impl Fn(&WatchControlState) + Send + Sync + 'static,
    ) -> Reply<Self> {
        let (sender, receiver) = mpsc::sync_channel(COMMAND_CAPACITY);
        let shutdown = Arc::new(AtomicBool::new(false));
        let resume_pending = Arc::new(AtomicBool::new(false));
        let mut actor = Actor {
            receiver,
            sender: sender.clone(),
            shutdown: shutdown.clone(),
            resume_pending: resume_pending.clone(),
            resolver: Arc::new(resolver),
            emit: Arc::new(emit),
            tick: Arc::new(tick),
            control: WatchControlState {
                activation_epoch: Counter(0),
                snapshot: None,
            },
            active: None,
            receipts: HashMap::new(),
        };
        let worker = thread::Builder::new()
            .name("qf-active-watch".into())
            .spawn(move || actor.run())
            .map_err(|_| WatchError("WATCH_UNAVAILABLE"))?;
        Ok(Self {
            sender,
            shutdown,
            resume_pending,
            worker: Some(worker),
        })
    }
    pub fn set_active_watch(&self, request: SetActiveWatchRequest) -> Reply<SetWatchResult> {
        self.request(|reply| Command::Set(request, reply))
    }
    pub fn get_active_watch_state(&self) -> Reply<WatchControlState> {
        self.request(Command::Query)
    }
    /// Resume/retry only this exact binding. Does not allocate another intent epoch,
    /// follow a moved file, or scan background documents. The caller still probes.
    #[cfg(test)]
    pub fn reconcile(&self, expected: WatchHandle) -> Reply<WatchControlState> {
        self.request(|reply| Command::Reconcile(expected, reply))
    }
    /// Native focus/system-wake callback: one atomic pending bit, no blocking or
    /// per-notification task allocation. A full queue still preserves the bit.
    pub fn resume_current_native(&self) {
        self.resume_pending.store(true, Ordering::Release);
        let _ = self.sender.try_send(Command::Wake);
    }
    /// Trusted native owner teardown (registration release/window close). This
    /// is not an IPC mutation or a new user intent, and needs no receipt slot.
    /// Exact-handle CAS prevents late teardown from retiring another activation.
    pub fn retire_owned(&self, expected: WatchHandle) -> Reply<WatchControlState> {
        self.request(|reply| Command::Retire(expected, reply))
    }
    /// Producer holds its document gate and no Broker mutex. Actor verifies the
    /// handle/sequence before the short atomic owner mutation.
    pub fn commit_probe_adoption(
        &self,
        request: AdoptProbeRequest,
        registration_id: Id,
        lease: ProbeLease,
        apply: impl FnOnce(&AdoptProbeResult) -> Reply<()> + Send + 'static,
    ) -> Reply<AdoptProbeResult> {
        self.request(|reply| Command::Adopt {
            request,
            registration_id,
            lease,
            apply: Box::new(apply),
            reply,
        })
    }
    fn request<T>(&self, command: impl FnOnce(mpsc::Sender<Reply<T>>) -> Command) -> Reply<T> {
        let (tx, rx) = mpsc::channel();
        self.sender.try_send(command(tx)).map_err(|e| match e {
            TrySendError::Full(_) => WatchError("WATCH_BUSY"),
            TrySendError::Disconnected(_) => WatchError("WATCH_UNAVAILABLE"),
        })?;
        // A command accepted by the actor is never silently cancelled on timeout.
        rx.recv().map_err(|_| WatchError("WATCH_UNAVAILABLE"))?
    }
}
impl Drop for ActiveFileWatchService {
    fn drop(&mut self) {
        self.shutdown.store(true, Ordering::Release);
        let _ = self.sender.try_send(Command::Wake);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

enum Command {
    Adopt {
        request: AdoptProbeRequest,
        registration_id: Id,
        lease: ProbeLease,
        apply: AdoptCommit,
        reply: mpsc::Sender<Reply<AdoptProbeResult>>,
    },
    Set(SetActiveWatchRequest, mpsc::Sender<Reply<SetWatchResult>>),
    Query(mpsc::Sender<Reply<WatchControlState>>),
    #[cfg(test)]
    Reconcile(WatchHandle, mpsc::Sender<Reply<WatchControlState>>),
    Retire(WatchHandle, mpsc::Sender<Reply<WatchControlState>>),
    Wake,
}
#[derive(Default)]
struct NativeMailbox {
    first: Option<Instant>,
    last: Option<Instant>,
    fault: bool,
    immediate: bool,
}
impl NativeMailbox {
    fn signal(&mut self, now: Instant, fault: bool, immediate: bool) {
        self.first.get_or_insert(now);
        self.last = Some(now);
        self.fault |= fault;
        self.immediate |= immediate;
    }
    fn due(&self) -> Option<Instant> {
        let first = self.first?;
        Some(if self.immediate || self.fault {
            first
        } else {
            (self.last.unwrap_or(first) + DEBOUNCE).min(first + MAX_WAIT)
        })
    }
}
struct Active {
    // Drop synchronously stops the previous native stream before starting another.
    backend: Option<RecommendedWatcher>,
    target: AuthorizedWatchTarget,
    mailbox: Arc<Mutex<NativeMailbox>>,
}
struct Receipt {
    payload: serde_json::Value,
    result: Reply<SetWatchResult>,
    expires: Instant,
}
struct Actor {
    receiver: Receiver<Command>,
    sender: SyncSender<Command>,
    shutdown: Arc<AtomicBool>,
    resume_pending: Arc<AtomicBool>,
    resolver: Arc<Resolver>,
    emit: Arc<HintSink>,
    tick: Arc<Tick>,
    control: WatchControlState,
    active: Option<Active>,
    receipts: HashMap<String, Receipt>,
}
impl Actor {
    fn run(&mut self) {
        while !self.shutdown.load(Ordering::Acquire) {
            if self.resume_pending.swap(false, Ordering::AcqRel) {
                if let Some(binding) = self.control.snapshot.as_ref().map(|s| s.binding.clone()) {
                    let _ = self.reconcile(binding);
                }
            }
            (self.tick)(&self.control);
            self.flush_due();
            let timeout = self
                .active
                .as_ref()
                .and_then(|a| a.mailbox.lock().ok()?.due())
                .map(|at| at.saturating_duration_since(Instant::now()))
                .unwrap_or(Duration::from_secs(1));
            match self.receiver.recv_timeout(timeout) {
                Ok(Command::Adopt {
                    request,
                    registration_id,
                    lease,
                    apply,
                    reply,
                }) => {
                    let result = self.adopt(request, registration_id, lease, apply);
                    let _ = reply.send(result);
                }
                Ok(Command::Set(request, reply)) => {
                    let result = self.set(request);
                    let _ = reply.send(result);
                }
                Ok(Command::Query(reply)) => {
                    let _ = reply.send(Ok(self.control.clone()));
                }
                #[cfg(test)]
                Ok(Command::Reconcile(expected, reply)) => {
                    let result = self.reconcile(expected);
                    let _ = reply.send(result);
                }
                Ok(Command::Retire(expected, reply)) => {
                    let result = self.retire(expected);
                    let _ = reply.send(result);
                }
                Ok(Command::Wake) | Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
        self.active.take(); // Stop native stream/callbacks before joining the actor.
    }
    fn set(&mut self, request: SetActiveWatchRequest) -> Reply<SetWatchResult> {
        // Public DTO newtypes can be constructed in Rust too: validate the full
        // decoded shape/ranges, not just the cross-field semantic predicate.
        let payload =
            serde_json::to_value(&request).map_err(|_| WatchError("IPC_PAYLOAD_INVALID"))?;
        let decoded: SetActiveWatchRequest = serde_json::from_value(payload.clone())
            .map_err(|_| WatchError("IPC_PAYLOAD_INVALID"))?;
        if !Contract::SetWatch(decoded).validate() {
            return Err(WatchError("IPC_PAYLOAD_INVALID"));
        }
        let now = Instant::now();
        self.receipts.retain(|_, r| r.expires > now);
        if let Some(prior) = self.receipts.get(&request.operation_id.0) {
            return if prior.payload == payload {
                prior.result.clone()
            } else {
                Err(WatchError("OPERATION_REUSED"))
            };
        }
        if self.receipts.len() >= RECEIPT_CAPACITY {
            return Err(WatchError("OPERATION_LIMIT"));
        }
        let current = self.control.snapshot.as_ref().map(|s| &s.binding);
        let stop_matches = request.binding.is_some() || request.expected.as_ref() == current;
        let result =
            if request.activation_epoch.0 <= self.control.activation_epoch.0 || !stop_matches {
                Ok(SetWatchResult {
                    operation_id: request.operation_id.clone(),
                    status: SetWatchStatus::Stale,
                    control: self.control.clone(),
                })
            } else {
                self.apply(&request)
            };
        self.receipts.insert(
            request.operation_id.0,
            Receipt {
                payload,
                result: result.clone(),
                expires: Instant::now() + RECEIPT_TTL,
            },
        );
        result
    }
    fn apply(&mut self, request: &SetActiveWatchRequest) -> Reply<SetWatchResult> {
        // Authorization fails without disturbing an existing valid registration.
        let target = request
            .binding
            .as_ref()
            .map(|b| (self.resolver)(b))
            .transpose()?;
        self.active.take();
        self.control.activation_epoch = request.activation_epoch.clone();
        self.control.snapshot = request.binding.as_ref().map(|b| WatchSnapshot {
            binding: WatchHandle {
                document_id: b.document_id.clone(),
                registration_id: b.registration_id.clone(),
                activation_epoch: b.activation_epoch.clone(),
                watch_id: Id(uuid::Uuid::new_v4().to_string()),
            },
            sequence: Counter(0),
            state: WatchState::Watching,
            latest_hint: None,
        });
        if let Some(target) = target {
            let mailbox = Arc::new(Mutex::new(NativeMailbox::default()));
            let backend = start_backend(&target, mailbox.clone(), self.sender.clone());
            let failed = backend.is_err();
            if let Some(snapshot) = self.control.snapshot.as_mut() {
                if failed {
                    snapshot.state = WatchState::Unavailable;
                }
            }
            // Subscribe first, then force an initial reconciliation even when no
            // event arrived. A missed JS event is recoverable via control query.
            mailbox
                .lock()
                .map_err(|_| WatchError("WATCH_UNAVAILABLE"))?
                .signal(Instant::now(), failed, true);
            self.active = Some(Active {
                backend: backend.ok(),
                target,
                mailbox,
            });
        }
        Ok(SetWatchResult {
            operation_id: request.operation_id.clone(),
            status: SetWatchStatus::Applied,
            control: self.control.clone(),
        })
    }
    fn reconcile(&mut self, expected: WatchHandle) -> Reply<WatchControlState> {
        if self.control.snapshot.as_ref().map(|s| &s.binding) != Some(&expected) {
            return Err(WatchError("WATCH_STALE"));
        }
        let active = self.active.as_mut().ok_or(WatchError("WATCH_STALE"))?;
        if active.backend.is_none() {
            active.backend =
                start_backend(&active.target, active.mailbox.clone(), self.sender.clone()).ok();
        }
        active
            .mailbox
            .lock()
            .map_err(|_| WatchError("WATCH_UNAVAILABLE"))?
            .signal(Instant::now(), active.backend.is_none(), true);
        self.flush_due();
        Ok(self.control.clone())
    }
    fn adopt(
        &mut self,
        request: AdoptProbeRequest,
        registration_id: Id,
        lease: ProbeLease,
        apply: AdoptCommit,
    ) -> Reply<AdoptProbeResult> {
        let current = self
            .control
            .snapshot
            .as_ref()
            .ok_or(WatchError("PROBE_STALE"))?;
        if current.binding != request.expected || current.sequence != request.observed_sequence {
            return Err(WatchError("PROBE_STALE"));
        }
        let mut binding = current.binding.clone();
        if binding.registration_id != registration_id {
            binding.registration_id = registration_id;
            binding.watch_id = Id(uuid::Uuid::new_v4().to_string());
        }
        let result = AdoptProbeResult {
            previous: current.binding.clone(),
            binding: binding.clone(),
            probe_token: request.probe_token,
            disk_revision: request.disk_revision,
            lease,
            transferred_baseline: request.transfer_baseline.map(|x| x.base_version),
        };
        apply(&result)?;
        let snapshot = self
            .control
            .snapshot
            .as_mut()
            .ok_or(WatchError("PROBE_STALE"))?;
        if snapshot.binding != binding {
            snapshot.binding = binding;
            snapshot.sequence = Counter(0);
        }
        Ok(result)
    }
    fn retire(&mut self, expected: WatchHandle) -> Reply<WatchControlState> {
        if self.control.snapshot.as_ref().map(|s| &s.binding) != Some(&expected) {
            return Err(WatchError("WATCH_STALE"));
        }
        self.active.take();
        let previous = self
            .control
            .snapshot
            .take()
            .ok_or(WatchError("WATCH_STALE"))?;
        // The wake conveys no authority; a query sees snapshot=null while the
        // global lastAcceptedEpoch remains intact even with no active document.
        (self.emit)(FileChangeHint {
            binding: previous.binding,
            sequence: Counter(previous.sequence.0.saturating_add(1).min(MAX_SAFE_INTEGER)),
        });
        Ok(self.control.clone())
    }
    fn flush_due(&mut self) {
        let Some(active) = self.active.as_mut() else {
            return;
        };
        let fault = {
            let Ok(mut inbox) = active.mailbox.lock() else {
                return;
            };
            if inbox.due().is_none_or(|at| at > Instant::now()) {
                return;
            }
            #[cfg(test)]
            if std::env::var_os("QF_M03_2_TIMING").is_some() {
                eprintln!(
                    "watch timing flush at {:?}, first age {:?}, last age {:?}, fault={}, immediate={}",
                    watch_trace_elapsed(),
                    inbox.first.map(|at| at.elapsed()),
                    inbox.last.map(|at| at.elapsed()),
                    inbox.fault,
                    inbox.immediate,
                );
            }
            let fault = inbox.fault;
            *inbox = NativeMailbox::default();
            fault
        };
        let parent_failed = active.target.validate_parent().is_err();
        let hint = active.target.hint(); // metadata only; never reads/follows leaf.
        let Some(snapshot) = self.control.snapshot.as_mut() else {
            return;
        };
        let unavailable = fault || hint.is_err();
        snapshot.state = if unavailable {
            WatchState::Unavailable
        } else {
            WatchState::Watching
        };
        snapshot.latest_hint = hint.ok();
        if fault || parent_failed {
            // Parent invalidation/backend errors must be visible and retryable.
            // Retain the target but stop a stream that could follow a moved parent.
            active.backend.take();
        }
        if snapshot.sequence.0 == MAX_SAFE_INTEGER {
            snapshot.state = WatchState::Unavailable;
            active.backend.take();
        } else {
            snapshot.sequence.0 += 1;
        }
        (self.emit)(FileChangeHint {
            binding: snapshot.binding.clone(),
            sequence: snapshot.sequence.clone(),
        });
    }
}

fn relevant(event: &Event, target: &AuthorizedWatchTarget) -> bool {
    if event.need_rescan() {
        return true;
    }
    if matches!(event.kind, EventKind::Access(_)) {
        return false;
    }
    event.paths.iter().any(|p| {
        p == &target.path
            || (p == &target.parent
                && matches!(
                    event.kind,
                    EventKind::Remove(_)
                        | EventKind::Modify(notify::event::ModifyKind::Name(_))
                        | EventKind::Any
                ))
    })
}
fn queue_event(
    event: notify::Result<Event>,
    target: &AuthorizedWatchTarget,
    mailbox: &Mutex<NativeMailbox>,
    sender: &SyncSender<Command>,
) {
    #[cfg(test)]
    if std::env::var_os("QF_M03_2_TRACE").is_some() {
        eprintln!(
            "watch-filter target={:?} relevant={} event={event:?}",
            target.path,
            event.as_ref().is_ok_and(|e| relevant(e, target))
        );
    }
    let fault = event.is_err();
    if !fault && !event.as_ref().is_ok_and(|e| relevant(e, target)) {
        return;
    }
    if let Ok(mut pending) = mailbox.lock() {
        let was_empty = pending.first.is_none();
        pending.signal(Instant::now(), fault, false);
        #[cfg(test)]
        if std::env::var_os("QF_M03_2_TIMING").is_some() {
            eprintln!(
                "watch timing callback at {:?}, fault={fault}",
                watch_trace_elapsed(),
            );
        }
        // A full control queue already wakes the actor; retain the one event
        // slot regardless. No event allocates another IO/preparation task.
        if was_empty || fault {
            let _ = sender.try_send(Command::Wake);
        }
    }
}
fn start_backend(
    target: &AuthorizedWatchTarget,
    mailbox: Arc<Mutex<NativeMailbox>>,
    sender: SyncSender<Command>,
) -> Reply<RecommendedWatcher> {
    target.validate_parent()?;
    let filter = target.clone();
    let mut backend = RecommendedWatcher::new(
        move |event: notify::Result<Event>| queue_event(event, &filter, &mailbox, &sender),
        Config::default()
            .with_follow_symlinks(false)
            .with_fsevent_latency(Duration::ZERO),
    )
    .map_err(|_| WatchError("WATCH_UNAVAILABLE"))?;
    backend
        .watch(&target.parent, RecursiveMode::NonRecursive)
        .map_err(|_| WatchError("WATCH_UNAVAILABLE"))?;
    // Check again after subscription so a replaced/moved parent is not accepted.
    target.validate_parent()?;
    Ok(backend)
}

#[cfg(test)]
mod supplemental_boundary_tests {
    // Synthetic notification inputs test the filter/mailbox only. The separate
    // native.rs suite supplies the real OS filesystem evidence.
    use super::*;
    fn target() -> AuthorizedWatchTarget {
        let root = PathBuf::from(std::env::var_os("QF_M03_2_FS_ROOT").unwrap())
            .canonicalize()
            .unwrap();
        AuthorizedWatchTarget::from_authorized_path(root.join("active-�.md")).unwrap()
    }
    #[test]
    fn continuous_notifications_are_due_within_one_second() {
        let start = Instant::now();
        let mut mailbox = NativeMailbox::default();
        mailbox.signal(start, false, false);
        assert_eq!(mailbox.due(), Some(start + Duration::from_millis(200)));

        mailbox.signal(start + Duration::from_millis(150), false, false);
        assert_eq!(mailbox.due(), Some(start + Duration::from_millis(350)));

        for elapsed in (300..=900).step_by(150) {
            mailbox.signal(start + Duration::from_millis(elapsed), false, false);
        }
        assert_eq!(mailbox.due(), Some(start + Duration::from_secs(1)));
    }
    #[test]
    fn rescan_retains_one_slot_when_control_queue_is_full() {
        let target = target();
        let (tx, rx) = mpsc::sync_channel(COMMAND_CAPACITY);
        for _ in 0..COMMAND_CAPACITY {
            tx.try_send(Command::Wake).unwrap();
        }
        let mailbox = Mutex::new(NativeMailbox::default());
        for _ in 0..10_000 {
            let event = Event::new(EventKind::Other)
                .set_flag(notify::event::Flag::Rescan)
                .add_path(PathBuf::from("/unrelated-rescan-root"));
            queue_event(Ok(event), &target, &mailbox, &tx);
        }
        let pending = mailbox.lock().unwrap();
        assert!(pending.first.is_some());
        assert!(pending.due().unwrap() <= pending.first.unwrap() + MAX_WAIT);
        assert_eq!(rx.try_iter().count(), COMMAND_CAPACITY);
    }
    #[cfg(unix)]
    #[test]
    fn invalid_utf8_sibling_does_not_alias_a_lossy_authorized_filename() {
        use std::{ffi::OsString, os::unix::ffi::OsStringExt};
        let target = target();
        let invalid = target
            .parent
            .join(OsString::from_vec(b"active-\xff.md".to_vec()));
        assert_eq!(invalid.to_string_lossy(), target.path.to_string_lossy());
        let event = Event::new(EventKind::Modify(notify::event::ModifyKind::Any)).add_path(invalid);
        assert!(!relevant(&event, &target));
        assert!(relevant(
            &Event::new(EventKind::Any).add_path(target.path.clone()),
            &target
        ));
    }
}
