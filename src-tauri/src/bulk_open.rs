//! Mount as `broker::bulk_open` (one declaration owned by the Broker integrator).
//! Provisional registrations live outside Broker.documents. Only an ACK may
//! install them, after an all-or-nothing CAS under the actual Broker lock.
#[cfg(target_os = "macos")]
use super::recent_generated::RecentFile;
use super::{Broker, RegisteredDocument, RegisteredDto};
use crate::contracts03::{
    bulk::{
        BatchTiming, BulkAck, BulkDocument, BulkFailure, BulkFingerprint, BulkProgress,
        BulkSegment, BulkSuccess, CancelBatch,
    },
    ContractError, Counter, Hash, Id, Scope,
};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    path::{Path, PathBuf},
    sync::{Arc, Condvar, Mutex, OnceLock},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use uuid::Uuid;
use crate::bulk_retirement::{RetireOpenBatch,RetireReply};

pub const SEGMENT_SIZE: usize = 256;
pub const MAX_INPUTS: usize = 10_000;
pub const MAX_BATCHES: usize = 64;
pub const MAX_ACTIVE_BATCHES: usize = 8;
pub const MAX_OPERATIONS: usize = 4096;
pub const MAX_QUEUED_PATH_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_RETAINED_INPUTS: usize = 20_000;
pub const MAX_REPLAY_BYTES: usize = 32 * 1024 * 1024;
pub const IDLE_NS: u64 = 30_000_000_000;
pub const RECEIPT_NS: u64 = 300_000_000_000;
type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Copy, Debug)]
pub enum Origin {
    Picker,
    #[cfg_attr(not(any(test, target_os = "macos")), allow(dead_code))]
    Finder,
    #[cfg(windows)]
    Explorer,
    Drop,
    #[allow(dead_code)] // Reserved frozen native origin; restore metadata stays separate.
    Session,
    #[allow(dead_code)] // Single-link authorization still uses its existing Broker gate.
    Link,
}
impl Origin {
    fn name(self) -> &'static str {
        match self {
            Self::Picker => "picker",
            Self::Finder => "finder",
            #[cfg(windows)]
            Self::Explorer => "explorer",
            Self::Drop => "drop",
            Self::Session => "session",
            Self::Link => "link",
        }
    }
}
pub trait Clock: Send + Sync {
    fn now_ns(&self) -> u64;
    fn id(&self) -> &str;
}
pub struct NativeClock {
    anchor: Instant,
    id: String,
}
impl NativeClock {
    pub fn shared() -> Arc<Self> {
        static CLOCK: OnceLock<Arc<NativeClock>> = OnceLock::new();
        CLOCK
            .get_or_init(|| {
                Arc::new(Self {
                    anchor: Instant::now(),
                    id: format!("quickfile-bulk-monotonic:{}", Uuid::new_v4()),
                })
            })
            .clone()
    }
}
impl Clock for NativeClock {
    fn now_ns(&self) -> u64 {
        self.anchor.elapsed().as_nanos().min(u64::MAX as u128) as u64
    }
    fn id(&self) -> &str {
        &self.id
    }
}
/// Capture in the native confirmed-picker/Finder/drop callback BEFORE any
/// canonicalization, reserve, validation or registration. Not an IPC input.
#[derive(Clone)]
pub struct IntentStamp {
    event_id: Option<Uuid>,
    origin: Origin,
    clock_id: String,
    started_ns: u64,
    #[cfg(windows)]
    pub delivery: Option<crate::windows_instance::Delivery>,
}
impl IntentStamp {
    /// Available before application state/JS recovery is ready, so cold Finder
    /// delivery includes startup/queue delay in the same native clock domain.
    pub fn capture(origin: Origin) -> Self {
        let clock = NativeClock::shared();
        Self {
            event_id: None,
            origin,
            clock_id: clock.id().into(),
            started_ns: clock.now_ns(),
            #[cfg(windows)]
            delivery: None,
        }
    }
    #[cfg(target_os = "macos")]
    pub fn capture_with_id(origin: Origin, event_id: Uuid) -> Self {
        Self { event_id: Some(event_id), ..Self::capture(origin) }
    }

}

#[derive(Clone)]
pub struct StageTicket {
    token: String,
    pub document: BulkDocument,
}
/// Native-only transaction boundary. No path or staged token becomes a readable
/// main-Broker capability before commit. Implementations must atomically validate
/// ALL expected owners before changing ANY main registration.
pub trait RegistrationPort: Send + Sync {
    fn open_batch(&self, batch: &str) -> Result<()>;
    fn stage(&self, batch: &str, path: &Path) -> Result<StageTicket>;
    fn stage_session(&self, _batch: &str, _path: &Path) -> Result<StageTicket> {
        Err("SESSION_STAGE_UNSUPPORTED".into())
    }
    #[cfg(target_os = "macos")]
    fn stage_recent(&self, _batch: &str, _file: &RecentFile) -> Result<StageTicket> {
        Err("OPERATION_FORBIDDEN".into())
    }
    fn commit(&self, batch: &str, tickets: &[StageTicket]) -> Result<()>;
    fn abort(&self, batch: &str) -> Result<()>;
    fn forget(&self, batch: &str) -> Result<()>;
}
enum Expected {
    Existing {
        registration: String,
        file_ref: String,
    },
    Absent {
        missing: Option<(PathBuf, String)>,
    },
}
struct Prepared {
    document: BulkDocument,
    raw: RegisteredDocument,
    expected: Expected,
}
#[derive(Default)]
struct RegistryBatch {
    closed: bool,
    entries: HashMap<String, Prepared>,
    by_path: HashMap<PathBuf, String>,
}
/// Uses the production Broker for real FS/type/size/permission validation, in an
/// isolated staging Broker. Existing/dirty registrations and baselines are never
/// renewed while preparing. The raw directory capability moves at ACK only.
pub struct PreviewAdmission<'a>(#[allow(dead_code)] std::sync::MutexGuard<'a, HashMap<String, RegistryBatch>>);
pub struct BrokerRegistrationPort {
    broker: Arc<Broker>,
    batches: Mutex<HashMap<String, RegistryBatch>>,
}
impl BrokerRegistrationPort {
    pub fn preview_admission(&self) -> std::result::Result<PreviewAdmission<'_>, String> {
        let batches = self.batches.lock().map_err(|_| "INTERNAL")?;
        if batches.values().any(|batch| !batch.closed) { return Err("BATCH_BUSY".into()); }
        Ok(PreviewAdmission(batches))
    }
    pub fn new(broker: Arc<Broker>) -> Self {
        Self {
            broker,
            batches: Mutex::new(HashMap::new()),
        }
    }
    #[cfg(test)]
    pub fn pending_count(&self) -> usize {
        self.batches
            .lock()
            .unwrap()
            .values()
            .map(|batch| batch.entries.len())
            .sum()
    }
}
impl BrokerRegistrationPort {
    fn stage_path(&self, batch: &str, path: &Path, restoring: bool) -> Result<StageTicket> {
        self.stage_with(
            batch,
            restoring.then_some(path),
            |staging| staging.register_path(path, restoring),
            |_| Ok(()),
        )
    }

    fn stage_with(
        &self,
        batch: &str,
        restored_path: Option<&Path>,
        prepare: impl FnOnce(&Broker) -> Result<RegisteredDto>,
        validate_existing: impl FnOnce(&RegisteredDocument) -> Result<()>,
    ) -> Result<StageTicket> {
        {
            let batches = self.batches.lock().map_err(|_| "INTERNAL")?;
            if batches.get(batch).is_none_or(|b| b.closed) {
                return Err("BATCH_CANCELLED".into());
            }
        }
        // No service/registry/main Broker lock spans path resolution.
        let staging = Broker::with_salt(self.broker.salt.clone());
        let dto = prepare(&staging)?;
        let raw = staging
            .inner
            .lock()
            .map_err(|_| "INTERNAL")?
            .documents
            .remove(&dto.id)
            .ok_or("INTERNAL")?;
        if restored_path.is_some_and(|path| raw.path != path) {
            return Err("FILE_FORBIDDEN".into());
        }
        let mut batches = self.batches.lock().map_err(|_| "INTERNAL")?;
        let state = batches
            .get_mut(batch)
            .filter(|b| !b.closed)
            .ok_or("BATCH_CANCELLED")?;
        if let Some(token) = state.by_path.get(&raw.path) {
            return Ok(StageTicket {
                token: token.clone(),
                document: state.entries.get(token).ok_or("INTERNAL")?.document.clone(),
            });
        }
        if state.entries.len() >= SEGMENT_SIZE {
            return Err("SEGMENT_CAPACITY".into());
        }
        let main = self.broker.inner.lock().map_err(|_| "INTERNAL")?;
        // Live registrations are keyed by the canonical path hash. Staging
        // uses the same salt, and owner reuse still requires an exact path match.
        let existing = main.documents.get(&dto.id).filter(|saved| saved.path == raw.path);
        if let Some(saved) = existing {
            validate_existing(saved)?;
        }
        let (owner, file_ref, expected) = match existing {
            Some(saved) => (
                saved.registration_id.clone(),
                saved.file_ref.clone(),
                Expected::Existing {
                    registration: saved.registration_id.clone(),
                    file_ref: saved.file_ref.clone(),
                },
            ),
            None => (
                dto.registration_id,
                dto.file_ref,
                Expected::Absent {
                    missing: main.missing.get(&dto.id).cloned(),
                },
            ),
        };
        let document = BulkDocument {
            id: Hash(dto.id),
            registration_id: Id(owner),
            file_ref: Id(file_ref),
            display_name: dto.display_name,
            display_path: dto.display_path,
            kind: dto.kind,
            language: dto.language,
            fingerprint: BulkFingerprint {
                size: Counter(dto.fingerprint.size),
                modified_ms: dto.fingerprint.modified_ms,
            },
        };
        // Reuse the frozen decoder for native-created values as well.
        serde_json::from_value::<BulkDocument>(
            serde_json::to_value(&document).map_err(|_| "INTERNAL")?,
        )
        .map_err(|_| "FORMAT_INVALID")?;
        if document.display_name.is_empty()
            || document.display_name.encode_utf16().count() > 1024
            || document.display_path.encode_utf16().count() > 8192
        {
            return Err("FORMAT_INVALID".into());
        }
        let token = Uuid::new_v4().to_string();
        state.by_path.insert(raw.path.clone(), token.clone());
        state.entries.insert(
            token.clone(),
            Prepared {
                document: document.clone(),
                raw,
                expected,
            },
        );
        Ok(StageTicket { token, document })
    }
}
impl RegistrationPort for BrokerRegistrationPort {
    fn open_batch(&self, batch: &str) -> Result<()> {
        let mut batches = self.batches.lock().map_err(|_| "INTERNAL")?;
        if batches.len() >= MAX_BATCHES || batches.contains_key(batch) {
            return Err("BATCH_CAPACITY".into());
        }
        batches.insert(batch.into(), RegistryBatch::default());
        Ok(())
    }
    fn stage(&self, batch: &str, path: &Path) -> Result<StageTicket> {
        self.stage_path(batch, path, false)
    }
    fn stage_session(&self, batch: &str, path: &Path) -> Result<StageTicket> {
        self.stage_path(batch, path, true)
    }
    #[cfg(target_os = "macos")]
    fn stage_recent(&self, batch: &str, file: &RecentFile) -> Result<StageTicket> {
        self.stage_with(
            batch,
            None,
            |staging| staging.register_recent_document(file),
            |saved| {
                if file.parent_matches(&saved.parent)? { Ok(()) } else { Err("FILE_CHANGED".into()) }
            },
        )
    }
    fn commit(&self, batch: &str, tickets: &[StageTicket]) -> Result<()> {
        let mut batches = self.batches.lock().map_err(|_| "INTERNAL")?;
        let state = batches
            .get_mut(batch)
            .filter(|b| !b.closed)
            .ok_or("BATCH_CANCELLED")?;
        let tokens: HashSet<_> = tickets.iter().map(|ticket| ticket.token.as_str()).collect();
        let mut main = self.broker.inner.lock().map_err(|_| "INTERNAL")?;
        for token in &tokens {
            let staged = state.entries.get(*token).ok_or("STAGE_UNKNOWN")?;
            let current = main.documents.get(&staged.document.id.0);
            let matches = match &staged.expected {
                Expected::Existing {
                    registration,
                    file_ref,
                } => current.is_some_and(|saved| {
                    saved.path == staged.raw.path
                        && saved.kind == staged.raw.kind
                        && saved.registration_id == *registration
                        && saved.file_ref == *file_ref
                }),
                Expected::Absent { missing } => {
                    current.is_none()
                        && main.missing.get(&staged.document.id.0) == missing.as_ref()
                }
            };
            if !matches {
                return Err("BULK_REGISTRATION_CONFLICT".into());
            }
        }
        main.documents
            .try_reserve(tokens.len())
            .map_err(|_| "REGISTRATION_CAPACITY")?;
        // All CAS checks succeeded. Remaining steps neither read disk nor fail.
        for token in tokens {
            let staged = state.entries.remove(token).ok_or("INTERNAL")?;
            state.by_path.remove(&staged.raw.path);
            if matches!(staged.expected, Expected::Absent { .. }) {
                main.missing.remove(&staged.document.id.0);
                main.documents.insert(staged.document.id.0, staged.raw);
            }
            // Existing entries keep the exact owner, fileRef, baseline and leases.
        }
        Ok(())
    }
    fn abort(&self, batch: &str) -> Result<()> {
        let mut batches = self.batches.lock().map_err(|_| "INTERNAL")?;
        let state = batches.get_mut(batch).ok_or("BATCH_UNKNOWN")?;
        state.closed = true;
        state.entries.clear();
        state.by_path.clear();
        Ok(())
    }
    fn forget(&self, batch: &str) -> Result<()> {
        self.batches.lock().map_err(|_| "INTERNAL")?.remove(batch);
        Ok(())
    }
}

struct Pending {
    segment: BulkSegment,
    tickets: Vec<StageTicket>,
    bytes: usize,
}
#[derive(Clone)]
enum BulkInput {
    Path(PathBuf),
    #[cfg(target_os = "macos")]
    Recent(Box<RecentFile>),
}

impl BulkInput {
    fn path_bytes(&self) -> usize {
        match self {
            Self::Path(path) => path.as_os_str().as_encoded_bytes().len(),
            #[cfg(target_os = "macos")]
            Self::Recent(file) => file.path_bytes(),
        }
    }
}

struct Batch {
    progress: BulkProgress,
    paths: VecDeque<BulkInput>,
    path_bytes: usize,
    pending: Option<Pending>,
    last_activity: Option<u64>,
    #[cfg(windows)]
    delivery: Option<crate::windows_instance::Delivery>,
    terminal_at: Option<u64>,
    acknowledgements: HashMap<u64, BulkProgress>,
    replay: HashMap<u64, BulkSegment>,
    metadata_bytes: usize,
    persisted_through:i64,
    persisted_revision:u64,
}
#[derive(Clone, PartialEq, Eq)]
enum Operation {
    Ack(String, u64),
    Cancel(String),
}
impl Operation {
    fn batch(&self) -> &str {
        match self {
            Self::Ack(id, _) | Self::Cancel(id) => id,
        }
    }
}
struct Receipt {
    request: Operation,
    result: Result<BulkProgress>,
}
#[derive(Default)]
struct State {
    batches: HashMap<String, Batch>,
    operations: HashMap<String, Receipt>,
    worker: Option<String>,
    retired: VecDeque<RetireOpenBatch>,
}
pub struct BulkOpenService {
    port: Arc<dyn RegistrationPort>,
    clock: Arc<dyn Clock>,
    state: Mutex<State>,
    worker_available: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
}
struct WorkerSlot<'a> {
    service: &'a BulkOpenService,
    id: &'a str,
}
impl Drop for WorkerSlot<'_> {
    fn drop(&mut self) {
        if let Ok(mut state) = self.service.state.lock() {
            if state.worker.as_deref() == Some(self.id) {
                state.worker = None;
            }
        }
        let notify = self
            .service
            .worker_available
            .lock()
            .ok()
            .and_then(|callback| callback.clone());
        if let Some(notify) = notify {
            notify();
        }
    }
}
impl BulkOpenService {
    pub fn new(port: Arc<dyn RegistrationPort>) -> Self {
        Self::with_clock(port, NativeClock::shared())
    }
    pub fn with_clock(port: Arc<dyn RegistrationPort>, clock: Arc<dyn Clock>) -> Self {
        Self {
            port,
            clock,
            state: Mutex::new(State::default()),
            worker_available: Mutex::new(None),
        }
    }
    pub fn on_worker_available(&self, notify: impl Fn() + Send + Sync + 'static) -> Result<()> {
        *self.worker_available.lock().map_err(|_| "INTERNAL")? = Some(Arc::new(notify));
        Ok(())
    }
    #[allow(dead_code)] // Injectable native probes; production captures before service readiness.
    pub fn capture_intent(&self, origin: Origin) -> IntentStamp {
        IntentStamp {
            event_id: None,
            origin,
            clock_id: self.clock.id().into(),
            started_ns: self.clock.now_ns(),
            #[cfg(windows)]
            delivery: None,
        }
    }
    pub fn begin(&self, stamp: IntentStamp, paths: Vec<PathBuf>) -> Result<BulkProgress> {
        self.begin_inputs(stamp, paths.into_iter().map(BulkInput::Path).collect(), false)
    }

    pub fn defer(&self, stamp: IntentStamp, paths: Vec<PathBuf>) -> Result<BulkProgress> {
        self.begin_inputs(stamp, paths.into_iter().map(BulkInput::Path).collect(), true)
    }

    #[cfg(target_os = "macos")]
    pub fn begin_recent(&self, stamp: IntentStamp, file: RecentFile) -> Result<BulkProgress> {
        self.begin_inputs(stamp, vec![BulkInput::Recent(Box::new(file))], false)
    }

    fn begin_inputs(&self, stamp: IntentStamp, paths: Vec<BulkInput>, deferred: bool) -> Result<BulkProgress> {
        if stamp.clock_id != self.clock.id() || stamp.started_ns > self.clock.now_ns() {
            return Err("CLOCK_MISMATCH".into());
        }
        if paths.is_empty() || paths.len() > MAX_INPUTS {
            return Err("BATCH_INPUT_LIMIT".into());
        }
        let path_bytes = paths
            .iter()
            .try_fold(0usize, |total, path| {
                total.checked_add(path.path_bytes())
            })
            .ok_or("BATCH_CAPACITY")?;
        let mut state = self.state.lock().map_err(|_| "INTERNAL")?;
        self.reap_locked(&mut state)?;
        let id = stamp.event_id.unwrap_or_else(Uuid::new_v4).to_string();
        if let Some(batch) = state.batches.get(&id) {
            return Ok(batch.progress.clone());
        }
        if state.batches.len() >= MAX_BATCHES
            || state
                .batches
                .values()
                .map(|batch| {
                    if batch.progress.status == "active" {
                        batch.progress.total_inputs.0 as usize
                    } else {
                        (batch.progress.accepted_count.0 + batch.progress.failed_count.0) as usize
                    }
                })
                .sum::<usize>()
                .saturating_add(paths.len())
                > MAX_RETAINED_INPUTS
            || state
                .batches
                .values()
                .filter(|b| b.progress.status == "active")
                .count()
                >= MAX_ACTIVE_BATCHES
            || state
                .batches
                .values()
                .map(|b| b.path_bytes)
                .sum::<usize>()
                .saturating_add(path_bytes)
                > MAX_QUEUED_PATH_BYTES
        {
            return Err("BATCH_CAPACITY".into());
        }
        self.port.open_batch(&id)?;
        let progress = BulkProgress {
            batch_id: Id(id.clone()),
            sequence: Counter(0),
            total_inputs: Counter(paths.len() as u64),
            accepted_count: Counter(0),
            failed_count: Counter(0),
            next_segment_index: Counter(0),
            status: "active".into(),
            origin: stamp.origin.name().into(),
            timing: BatchTiming {
                clock_id: stamp.clock_id,
                started_ns: stamp.started_ns.to_string(),
            },
        };
        state.batches.insert(
            id,
            Batch {
                progress: progress.clone(),
                paths: paths.into(),
                path_bytes,
                pending: None,
                last_activity: (!deferred).then(|| self.clock.now_ns()),
                #[cfg(windows)]
                delivery: stamp.delivery,
                terminal_at: None,
                acknowledgements: HashMap::new(),
                replay: HashMap::new(),
                metadata_bytes: 0,
                persisted_through:-1,
                persisted_revision:0,
            },
        );
        Ok(progress)
    }
    pub fn get_state(&self, id: &str) -> Result<BulkProgress> {
        let mut state = self.state.lock().map_err(|_| "INTERNAL")?;
        self.reap_locked(&mut state)?;
        state
            .batches
            .get(id)
            .map(|batch| batch.progress.clone())
            .ok_or("BATCH_UNKNOWN".into())
    }
    /// Native-only cold-delivery discovery. The integration owner can attach
    /// these frozen DTOs to its startup/open-intent discovery response. This
    /// snapshot does not extend TTL or decide front-end navigation precedence.
    pub fn list_batches(&self) -> Result<Vec<BulkProgress>> {
        let mut state = self.state.lock().map_err(|_| "INTERNAL")?;
        self.reap_locked(&mut state)?;
        let mut result: Vec<_> = state
            .batches
            .values()
            .map(|batch| batch.progress.clone())
            .collect();
        result.sort_by(|a, b| {
            a.timing
                .started_ns
                .parse::<u64>()
                .unwrap_or(0)
                .cmp(&b.timing.started_ns.parse::<u64>().unwrap_or(0))
                .then_with(|| a.batch_id.0.cmp(&b.batch_id.0))
        });
        Ok(result)
    }
    pub fn get_segment(&self, id: &str, index: u64) -> Result<BulkSegment> {
        let (paths, total, restoring) = {
            let mut state = self.state.lock().map_err(|_| "INTERNAL")?;
            self.reap_locked(&mut state)?;
            let batch = state.batches.get(id).ok_or("BATCH_UNKNOWN")?;
            // Replay ACKed metadata for lost replies/WebView recovery without
            // re-registering or re-granting an owner. Cancelled pending rows are
            // never cached here. Receipt/terminal retention is not extended.
            if let Some(segment) = batch.replay.get(&index) {
                return Ok(segment.clone());
            }
            if batch.progress.status != "active" {
                return Err(format!("BATCH_{}", batch.progress.status.to_uppercase()));
            }
            if index < batch.progress.next_segment_index.0 {
                return Err("SEGMENT_ACKNOWLEDGED".into());
            }
            if index != batch.progress.next_segment_index.0 {
                return Err("SEGMENT_OUT_OF_ORDER".into());
            }
            if let Some(pending) = &batch.pending {
                return Ok(pending.segment.clone());
            }
            if state.worker.is_some() {
                return Err("BATCH_BUSY".into());
            }
            let paths: Vec<_> = batch.paths.iter().take(SEGMENT_SIZE).cloned().collect();
            let total = batch.progress.total_inputs.0;
            state.worker = Some(id.into());
            let batch = state.batches.get_mut(id).ok_or("INTERNAL")?;
            // An OS intent can remain listed through restore or a modal. Its
            // worker lease starts when a consumer obtains the first segment.
            batch.last_activity.get_or_insert_with(|| self.clock.now_ns());
            batch.progress.sequence.0 += 1;
            let restoring = batch.progress.origin == "session";
            (paths, total, restoring)
        };
        let _worker = WorkerSlot { service: self, id };
        let mut segment = BulkSegment {
            batch_id: Id(id.into()),
            segment_index: Counter(index),
            global_input_offset: Counter(index * SEGMENT_SIZE as u64),
            input_count: Counter(paths.len() as u64),
            total_inputs: Counter(total),
            successes: Vec::new(),
            failures: Vec::new(),
            done: index * SEGMENT_SIZE as u64 + paths.len() as u64 == total,
        };
        let mut tickets = Vec::new();
        for (local, path) in paths.iter().enumerate() {
            if self.get_state(id)?.status != "active" {
                break;
            }
            let staged = match path {
                #[cfg(target_os = "macos")]
                BulkInput::Recent(file) => self.port.stage_recent(id, file),
                BulkInput::Path(path) if restoring => self.port.stage_session(id, path),
                BulkInput::Path(path) => self.port.stage(id, path),
            };
            match staged {
                Ok(ticket) => {
                    segment.successes.push(BulkSuccess {
                        input_index: Counter(local as u64),
                        document: ticket.document.clone(),
                    });
                    tickets.push(ticket);
                }
                Err(code) => segment.failures.push(BulkFailure {
                    input_index: Counter(local as u64),
                    error: ContractError {
                        message_key: format!("error.{}", code.to_lowercase()),
                        retryable: matches!(
                            code.as_str(),
                            "FILE_NOT_FOUND" | "FILE_FORBIDDEN" | "FILE_CHANGED"
                        ),
                        code,
                        scope: Scope::Document,
                        operation_id: format!(
                            "bulk:{id}:{}",
                            index * SEGMENT_SIZE as u64 + local as u64
                        ),
                        detail: None,
                    },
                }),
            }
            let mut state = self.state.lock().map_err(|_| "INTERNAL")?;
            if let Some(batch) = state
                .batches
                .get_mut(id)
                .filter(|batch| batch.progress.status == "active")
            {
                batch.last_activity = Some(self.clock.now_ns());
            }
        }
        let metadata_bytes =
            serde_json::to_vec(&segment).map_or(MAX_REPLAY_BYTES + 1, |bytes| bytes.len());
        let mut state = self.state.lock().map_err(|_| "INTERNAL")?;
        let retained_bytes = state
            .batches
            .values()
            .map(|batch| batch.metadata_bytes)
            .sum::<usize>();
        let batch = state.batches.get_mut(id).ok_or("BATCH_UNKNOWN")?;
        if batch.progress.status != "active" {
            return Err("BATCH_CANCELLED".into());
        }
        if !segment.validate() {
            self.port.abort(id)?;
            terminal(batch, self.clock.now_ns(), BatchEnd::Failed);
            return Err("IPC_PAYLOAD_INVALID".into());
        }
        if retained_bytes.saturating_add(metadata_bytes) > MAX_REPLAY_BYTES {
            self.port.abort(id)?;
            terminal(batch, self.clock.now_ns(), BatchEnd::Failed);
            return Err("BATCH_REPLAY_CAPACITY".into());
        }
        batch.pending = Some(Pending {
            segment: segment.clone(),
            tickets,
            bytes: metadata_bytes,
        });
        batch.metadata_bytes += metadata_bytes;
        batch.last_activity = Some(self.clock.now_ns());
        batch.progress.sequence.0 += 1;
        Ok(segment)
    }
    pub fn ack(&self, request: BulkAck) -> Result<BulkProgress> {
        if !valid_id(&request.batch_id.0)
            || !valid_id(&request.operation_id.0)
            || request.segment_index.0 >= 40
        {
            return Err("IPC_PAYLOAD_INVALID".into());
        }
        self.operation(
            request.operation_id.0,
            Operation::Ack(request.batch_id.0, request.segment_index.0),
            None,
        )
    }
    pub fn cancel(&self, request: CancelBatch) -> Result<BulkProgress> {
        self.cancel_with_close(request, None)
    }
    #[cfg(windows)]
    pub fn cancel_for_close(&self, request: CancelBatch, close: Uuid) -> Result<BulkProgress> {
        self.cancel_with_close(request, Some(close))
    }
    fn cancel_with_close(&self, request: CancelBatch, close: Option<Uuid>) -> Result<BulkProgress> {
        if !valid_id(&request.batch_id.0) || !valid_id(&request.operation_id.0) {
            return Err("IPC_PAYLOAD_INVALID".into());
        }
        self.operation(
            request.operation_id.0,
            Operation::Cancel(request.batch_id.0),
            close,
        )
    }
    /// Exact native atomic-save result, never a renderer-supplied revision.
    /// Bounded per-live-batch prefix proof survives later legitimate removal.
    pub fn record_session_commit(&self,revision:u64,refs:&HashMap<String,String>)->Result<()>{
        let mut state=self.state.lock().map_err(|_|"INTERNAL")?;
        for batch in state.batches.values_mut(){
            let mut index=batch.persisted_through+1;
            while index<batch.progress.next_segment_index.0 as i64{
                let segment=batch.replay.get(&(index as u64)).ok_or("INTERNAL")?;
                if !segment.successes.iter().all(|row|refs.get(&row.document.id.0)==Some(&row.document.file_ref.0)){break;}
                batch.persisted_through=index;batch.persisted_revision=revision;index+=1;
            }
            if batch.persisted_through==batch.progress.next_segment_index.0 as i64-1 {batch.persisted_revision=batch.persisted_revision.max(revision);}
        }
        Ok(())
    }
    pub fn retire(&self, request:RetireOpenBatch, revision:u64, _refs:&HashMap<String,String>)->Result<RetireReply>{
        if !valid_id(&request.batch_id.0)||!valid_id(&request.operation_id.0)||!(-1..40).contains(&request.published_through)||request.committed_revision.0==0{return Err("IPC_PAYLOAD_INVALID".into());}
        let mut state=self.state.lock().map_err(|_|"INTERNAL")?;
        if let Some(old)=state.retired.iter().find(|old|old.operation_id==request.operation_id){if old!=&request{return Err("OPERATION_REUSED".into());}}
        if state.operations.contains_key(&request.operation_id.0){return Err("OPERATION_REUSED".into());}
        if let Some(batch)=state.batches.get(&request.batch_id.0){
            if batch.progress.status=="active"{return Err("BATCH_NOT_TERMINAL".into());}
            if state.worker.as_ref()==Some(&request.batch_id.0){return Err("BATCH_BUSY".into());}
            if request.published_through!=batch.progress.next_segment_index.0 as i64-1{return Err("BULK_PUBLICATION_RECOVERY".into());}
            if revision<request.committed_revision.0{return Err("BULK_SESSION_UNCOMMITTED".into());}
            if batch.persisted_through!=request.published_through||batch.persisted_revision==0{return Err("BULK_SESSION_UNCOMMITTED".into());}
            // Only staging/replay bookkeeping: accepted registry capabilities
            // and dirty baselines remain owned by the already published Store.
            self.port.forget(&request.batch_id.0)?;
            #[cfg(windows)]
            if batch.progress.status == "completed" {
                if let Some(delivery) = &batch.delivery {
                    delivery.delivered();
                }
            }
            state.batches.remove(&request.batch_id.0);
            state.operations.retain(|_,receipt|receipt.request.batch()!=request.batch_id.0);
        }
        if !state.retired.iter().any(|old|old.operation_id==request.operation_id){state.retired.push_back(request.clone());if state.retired.len()>MAX_BATCHES{state.retired.pop_front();}}
        Ok(RetireReply{batch_id:request.batch_id,operation_id:request.operation_id,retired:true})
    }
    fn operation(&self, operation: String, request: Operation, close: Option<Uuid>) -> Result<BulkProgress> {
        let mut state = self.state.lock().map_err(|_| "INTERNAL")?;
        self.reap_locked(&mut state)?;
        if state.retired.iter().any(|receipt|receipt.operation_id.0==operation){return Err("OPERATION_REUSED".into());}
        if let Some(receipt) = state.operations.get(&operation) {
            return if receipt.request == request {
                receipt.result.clone()
            } else {
                Err("OPERATION_REUSED".into())
            };
        }
        if !state.batches.contains_key(request.batch()) {
            return Err("BATCH_UNKNOWN".into());
        }
        if state.operations.len() >= MAX_OPERATIONS {
            return Err("OPERATION_CAPACITY".into());
        }
        let batch = state
            .batches
            .get_mut(request.batch())
            .ok_or("BATCH_UNKNOWN")?;
        let result = (|| {
            if batch.progress.status != "active" {
                return Ok(batch.progress.clone());
            }
            match &request {
                Operation::Cancel(id) => {
                    self.port.abort(id)?;
                    terminal(batch, self.clock.now_ns(), BatchEnd::Cancelled(close));
                }
                Operation::Ack(id, index) => {
                    if let Some(previous) = batch.acknowledgements.get(index) {
                        return Ok(previous.clone());
                    }
                    if *index != batch.progress.next_segment_index.0 {
                        return Err("SEGMENT_OUT_OF_ORDER".into());
                    }
                    let pending = batch.pending.as_ref().ok_or("SEGMENT_NOT_READY")?;
                    self.port.commit(id, &pending.tickets)?;
                    #[cfg(windows)]
                    if let Some(delivery) = &batch.delivery {
                        delivery.acknowledged_segment();
                    }
                    let pending = batch.pending.take().ok_or("INTERNAL")?;
                    batch.progress.accepted_count.0 += pending.segment.successes.len() as u64;
                    batch.progress.failed_count.0 += pending.segment.failures.len() as u64;
                    batch.progress.next_segment_index.0 += 1;
                    batch.progress.sequence.0 += 1;
                    for _ in 0..pending.segment.input_count.0 {
                        if let Some(path) = batch.paths.pop_front() {
                            batch.path_bytes -= path.path_bytes();
                        }
                    }
                    batch.last_activity = Some(self.clock.now_ns());
                    let done = pending.segment.done;
                    batch.replay.insert(*index, pending.segment);
                    if done {
                        terminal(batch, self.clock.now_ns(), BatchEnd::Completed);
                    }
                    batch
                        .acknowledgements
                        .insert(*index, batch.progress.clone());
                }
            }
            Ok(batch.progress.clone())
        })();
        state.operations.insert(
            operation,
            Receipt {
                request,
                result: result.clone(),
            },
        );
        result
    }
    fn reap_locked(&self, state: &mut State) -> Result<()> {
        let now = self.clock.now_ns();
        for (id, batch) in &mut state.batches {
            // Session restore may synchronously wait for a macOS folder consent
            // prompt. The WebView cannot ACK until get_segment returns. Keep
            // explicit cancellation and the normal post-delivery idle deadline.
            let restoring = batch.progress.origin == "session" && state.worker.as_ref() == Some(id);
            if batch.progress.status == "active"
                && !restoring
                && batch.last_activity.is_some_and(|last| now.saturating_sub(last) >= IDLE_NS)
            {
                self.port.abort(id)?;
                terminal(batch, now, BatchEnd::Failed);
            }
        }
        let expired: Vec<_> = state
            .batches
            .iter()
            .filter(|(id, batch)| {
                state.worker.as_ref() != Some(*id)
                    && batch
                        .terminal_at
                        .is_some_and(|at| now.saturating_sub(at) >= RECEIPT_NS)
            })
            .map(|(id, _)| id.clone())
            .collect();
        for id in expired {
            self.port.forget(&id)?;
            state.batches.remove(&id);
            state
                .operations
                .retain(|_, receipt| receipt.request.batch() != id);
        }
        Ok(())
    }
    pub fn reap_expired(&self) -> Result<()> {
        let mut state = self.state.lock().map_err(|_| "INTERNAL")?;
        self.reap_locked(&mut state)
    }
    /// Keep this guard in application state. The timer releases idle provisional
    /// capabilities even if JS stops querying. It never extends a receipt TTL.
    pub fn spawn_reaper(self: &Arc<Self>, interval: Duration) -> Result<Reaper> {
        if interval.is_zero() || interval > Duration::from_secs(1) {
            return Err("REAPER_INTERVAL_INVALID".into());
        }
        let wake = Arc::new((Mutex::new(false), Condvar::new()));
        let thread_wake = wake.clone();
        let service = Arc::downgrade(self);
        let handle = thread::Builder::new()
            .name("qf-bulk-reaper".into())
            .spawn(move || loop {
                let (lock, changed) = &*thread_wake;
                let stopped = match lock.lock() {
                    Ok(value) => value,
                    Err(_) => break,
                };
                let stopped =
                    match changed.wait_timeout_while(stopped, interval, |stopped| !*stopped) {
                        Ok((value, _)) => value,
                        Err(_) => break,
                    };
                if *stopped {
                    break;
                }
                drop(stopped);
                let Some(service) = service.upgrade() else {
                    break;
                };
                let _ = service.reap_expired();
            })
            .map_err(|_| "REAPER_UNAVAILABLE")?;
        Ok(Reaper {
            wake,
            handle: Some(handle),
        })
    }
}
impl Drop for BulkOpenService {
    fn drop(&mut self) {
        if let Ok(state) = self.state.get_mut() {
            for id in state.batches.keys() {
                let _ = self.port.abort(id);
                let _ = self.port.forget(id);
            }
        }
    }
}
pub struct Reaper {
    wake: Arc<(Mutex<bool>, Condvar)>,
    handle: Option<JoinHandle<()>>,
}
/// The managed production entry point retains the expiry timer for its entire
/// lifetime. Current Broker clones share the real registry/save/watch state.
pub struct BulkOpenRuntime {
    pub registration: Arc<BrokerRegistrationPort>,
    pub service: Arc<BulkOpenService>,
    _reaper: Reaper,
}
impl BulkOpenRuntime {
    pub fn new(broker: Arc<Broker>) -> Result<Self> {
        let port = Arc::new(BrokerRegistrationPort::new(broker));
        let service = Arc::new(BulkOpenService::new(port.clone()));
        let reaper = service.spawn_reaper(Duration::from_secs(1))?;
        Ok(Self {
            registration: port,
            service,
            _reaper: reaper,
        })
    }
}
impl Drop for Reaper {
    fn drop(&mut self) {
        if let Ok(mut stopped) = self.wake.0.lock() {
            *stopped = true;
            self.wake.1.notify_all();
        }
        if let Some(handle) = self.handle.take() {
            if handle.thread().id() != thread::current().id() {
                let _ = handle.join();
            }
        }
    }
}
enum BatchEnd {
    Completed,
    Failed,
    Cancelled(Option<Uuid>),
}

fn terminal(batch: &mut Batch, now: u64, end: BatchEnd) {
    let status = match end {
        BatchEnd::Completed => "completed",
        BatchEnd::Failed => {
            #[cfg(windows)]
            if let Some(delivery) = &batch.delivery {
                delivery.failed();
            }
            "cancelled"
        }
        BatchEnd::Cancelled(close) => {
            #[cfg(windows)]
            if let Some(delivery) = &batch.delivery {
                delivery.cancelled(close);
            }
            #[cfg(not(windows))]
            let _ = close;
            "cancelled"
        }
    };
    batch.progress.status = status.into();
    batch.progress.sequence.0 += 1;
    if let Some(pending) = batch.pending.take() {
        batch.metadata_bytes -= pending.bytes;
    }
    batch.paths.clear();
    batch.path_bytes = 0;
    batch.terminal_at = Some(now);
}
fn valid_id(id: &str) -> bool {
    Uuid::parse_str(id).is_ok_and(|uuid| uuid.get_version_num() == 4 && uuid.to_string() == id)
}
