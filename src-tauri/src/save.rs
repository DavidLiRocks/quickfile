//! Per-document, bounded save transactions; rename is the irreversible commit point.
use super::{text_read::*, *};
use crate::error::ReaderError;
use crate::immutable_snapshot::SnapshotVersion;
use serde::{Deserialize, Serialize};
use std::{
    io::Write,
    sync::Arc,
    time::{Duration, Instant},
};

#[cfg(windows)]
#[path = "save_windows.rs"]
mod windows;
#[cfg(windows)]
pub(super) use windows::check_write_access;

const IDLE: Duration = Duration::from_secs(60);
const RESULT_TTL: Duration = Duration::from_secs(15 * 60);
const SAVE_JOB_LIMIT: usize = 192;
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveBeginRequest {
    pub document_id: String,
    pub registration_id: String,
    pub save_operation_id: String,
    pub buffer_revision: u64,
    pub base_version: String,
    pub byte_length: u64,
    pub sha256: String,
    pub overwrite_conflict_token: Option<String>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(
    tag = "status",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SaveResult {
    Pending {
        document_id: String,
        save_operation_id: String,
        save_token: String,
        received_bytes: u64,
    },
    Committed {
        #[serde(skip_serializing_if = "Option::is_none")]
        disk_revision: Option<String>,
        document_id: String,
        save_operation_id: String,
        buffer_revision: u64,
        base_version: String,
        sha256: String,
        durability_warning: Option<String>,
    },
    Conflict {
        document_id: String,
        save_operation_id: String,
        conflict_token: String,
        disk: DiskVersion,
    },
    Failed {
        document_id: String,
        save_operation_id: String,
        error: ReaderError,
    },
    Aborted {
        document_id: String,
        save_operation_id: String,
    },
    Unknown {
        document_id: String,
        save_operation_id: String,
    },
    Unconfirmed {
        document_id: String,
        save_operation_id: String,
    },
}
impl SaveResult {
    fn pending(&self) -> bool {
        matches!(self, Self::Pending { .. })
    }
}
#[derive(Default)]
pub(super) struct SaveService {
    state: Mutex<SaveState>,
}
#[derive(Default)]
struct SaveState {
    jobs: HashMap<String, Arc<Mutex<Transaction>>>,
    operations: HashMap<(String, String), String>,
    conflicts: HashMap<String, ConflictGrant>,
    document_jobs: HashMap<String, String>,
    ended_before_begin: HashMap<(String, String), (String, Instant)>,
}
struct ConflictGrant {
    document_id: String,
    owner: String,
    base: String,
    disk: DiskVersion,
    created: Instant,
}
struct Transaction {
    request: SaveBeginRequest,
    expected: DiskVersion,
    temp: Option<Staging>,
    result: SaveResult,
    touched: Instant,
    #[cfg(windows)]
    publication: Option<UnsettledSave>,
    #[cfg(test)]
    fault: Option<&'static str>,
    #[cfg(all(test, windows))]
    before_commit: Option<Box<dyn FnOnce() + Send>>,
    #[cfg(all(test, windows))]
    after_commit: Option<Box<dyn FnOnce() + Send>>,
    #[cfg(all(test, windows))]
    before_verification: Option<Box<dyn FnOnce() + Send>>,
}
#[cfg(windows)]
struct UnsettledSave {
    publication: windows::UnconfirmedPublication,
    original: DiskVersion,
}
struct Staging {
    #[cfg(unix)]
    parent: Dir,
    #[cfg(unix)]
    name: String,
    file: File,
    #[cfg(unix)]
    remove: bool,
    #[cfg(windows)]
    path: PathBuf,
    // Close the staged file before closing its transaction on early returns.
    #[cfg(windows)]
    transaction: windows::SaveTransaction,
}
impl Staging {
    #[cfg(windows)]
    fn verify_name(&self) -> Result<(), String> {
        self.transaction.verify_name(&self.path, &self.file)
    }
    #[cfg(unix)]
    fn verify_name(&self) -> Result<(), String> {
        let named = {
            use cap_std::fs::OpenOptionsExt;
            let mut options = OpenOptions::new();
            options.read(true).follow(FollowSymlinks::No);
            options.custom_flags(libc::O_NONBLOCK | libc::O_NOCTTY);
            self.parent
                .open_with(&self.name, &options)
                .map_err(|_| "SAVE_STAGING_REPLACED")?
                .into_std()
        };
        if !native_fs::regular_file(&named.metadata().map_err(|_| "SAVE_STAGING_REPLACED")?)
            || native_fs::identity(&named).map_err(|_| "SAVE_STAGING_REPLACED")?
                != native_fs::identity(&self.file).map_err(|_| "SAVE_STAGING_REPLACED")?
        {
            return Err("SAVE_STAGING_REPLACED".into());
        }
        Ok(())
    }
    fn verify_bytes(&mut self, length: u64, expected_sha256: &str) -> Result<(), String> {
        self.verify_name()?;
        self.file
            .seek(SeekFrom::Start(0))
            .map_err(|_| "SAVE_WRITE_FAILED")?;
        let mut bytes = Vec::with_capacity(length as usize);
        Read::by_ref(&mut self.file)
            .take(length + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "SAVE_WRITE_FAILED")?;
        if bytes.len() as u64 != length || sha256(&bytes) != expected_sha256 {
            return Err("SAVE_DIGEST_MISMATCH".into());
        }
        self.verify_name()
    }
}
#[cfg(unix)]
impl Drop for Staging {
    fn drop(&mut self) {
        if self.remove && self.verify_name().is_ok() {
            // A substituted directory entry belongs to someone else. Never unlink it.
            let _ = self.parent.remove_file(&self.name);
        }
    }
}
fn failed(request: &SaveBeginRequest, code: &str) -> SaveResult {
    SaveResult::Failed {
        document_id: request.document_id.clone(),
        save_operation_id: request.save_operation_id.clone(),
        error: ReaderError::new(code, "document", &request.save_operation_id),
    }
}
fn conflict(request: &SaveBeginRequest, disk: DiskVersion) -> SaveResult {
    SaveResult::Conflict {
        document_id: request.document_id.clone(),
        save_operation_id: request.save_operation_id.clone(),
        conflict_token: Uuid::new_v4().to_string(),
        disk,
    }
}
fn unconfirmed(id: &str, operation: &str) -> SaveResult {
    SaveResult::Unconfirmed {
        document_id: id.into(),
        save_operation_id: operation.into(),
    }
}

fn same_bytes_and_file(first: &DiskVersion, second: &DiskVersion) -> bool {
    first.identity == second.identity && first.size == second.size && first.sha256 == second.sha256
}

fn retains_save_baseline(inner: &Inner, request: &SaveBeginRequest) -> bool {
    inner
        .text
        .bases
        .get(&request.base_version)
        .is_some_and(|base| {
            base.document_id == request.document_id
                && base.owner == request.registration_id
                && base.retained
        })
}
fn save_read_error(code: String) -> String {
    #[cfg(windows)]
    if code == "FILE_IN_USE" {
        return "SAVE_SHARING_VIOLATION".into();
    }
    code
}
impl Transaction {
    fn blocks_document(&self) -> bool {
        #[cfg(windows)]
        if self.publication.is_some() {
            return true;
        }
        self.result.pending()
    }

    fn finish(&mut self, result: SaveResult) -> SaveResult {
        self.temp.take();
        if !matches!(
            (&self.result, &result),
            (SaveResult::Unknown { .. }, SaveResult::Unknown { .. })
        ) {
            self.touched = Instant::now();
        }
        self.result = result.clone();
        result
    }

    fn expire_upload(&mut self) -> Option<Staging> {
        if self.result.pending() && self.touched.elapsed() >= IDLE {
            self.touched = Instant::now();
            self.result = failed(&self.request, "SAVE_EXPIRED");
            return self.temp.take();
        }
        None
    }
}

#[derive(Default)]
struct RetiredSaves {
    staging: Vec<Staging>,
    jobs: Vec<Arc<Mutex<Transaction>>>,
    #[cfg(windows)]
    publications: Vec<UnsettledSave>,
}

#[derive(Clone, Copy)]
enum SaveAction {
    Observe,
    Commit,
    End,
}

impl SaveState {
    fn reap(&mut self, inner: &Inner, admitting: bool) -> RetiredSaves {
        let mut retired = RetiredSaves::default();
        self.ended_before_begin
            .retain(|_, (_, at)| at.elapsed() < RESULT_TTL);
        self.conflicts
            .retain(|_, grant| grant.created.elapsed() < IDLE);
        let mut terminal = Vec::new();
        for (token, job) in &self.jobs {
            if let Ok(mut tx) = job.try_lock() {
                if let Some(stage) = tx.expire_upload() {
                    retired.staging.push(stage);
                }
                #[cfg(windows)]
                if tx.touched.elapsed() >= RESULT_TTL {
                    if let Some(publication) = tx.publication.take() {
                        tx.result =
                            unconfirmed(&tx.request.document_id, &tx.request.save_operation_id);
                        tx.touched = Instant::now();
                        retired.publications.push(publication);
                    }
                }
                // The live baseline is the native proof of a successful save.
                // Keep its receipt usable even after the ordinary replay TTL.
                let live_receipt = matches!(&tx.result, SaveResult::Committed { base_version, .. }
                    if inner.text.bases.get(base_version).is_some_and(|base| base.retained));
                if !tx.blocks_document() && !live_receipt {
                    terminal.push((token.clone(), tx.touched));
                }
            }
        }
        terminal.sort_by_key(|(_, at)| *at);
        let mut overflow = terminal.len().saturating_sub(64);
        if admitting {
            overflow = overflow.max(self.jobs.len().saturating_sub(SAVE_JOB_LIMIT - 1));
        }
        for (index, (token, at)) in terminal.into_iter().enumerate() {
            if index < overflow || at.elapsed() >= RESULT_TTL {
                if let Some(job) = self.jobs.remove(&token) {
                    retired.jobs.push(job);
                }
                self.operations.retain(|_, saved| saved != &token);
                self.document_jobs.retain(|_, saved| saved != &token);
            }
        }
        retired
    }
}
impl Broker {
    fn reap_saves(&self) -> Result<(), String> {
        let retired = {
            let mut state = self.saves.state.lock().map_err(|_| "INTERNAL")?;
            let inner = self.inner.lock().map_err(|_| "INTERNAL")?;
            state.reap(&inner, false)
        };
        // Closing a staged file or a KTM handle can do filesystem work.
        drop(retired);
        Ok(())
    }

    pub(super) fn document_save_pending(&self, id: &str) -> Result<bool, String> {
        self.reap_saves()?;
        let state = self.saves.state.lock().map_err(|_| "INTERNAL")?;
        let Some(job) = state
            .document_jobs
            .get(id)
            .and_then(|token| state.jobs.get(token))
        else {
            return Ok(false);
        };
        let pending = match job.try_lock() {
            Ok(tx) => tx.blocks_document(),
            Err(_) => true,
        };
        Ok(pending)
    }
    fn save_job(&self, token: &str) -> Result<Arc<Mutex<Transaction>>, String> {
        self.reap_saves()?;
        let state = self.saves.state.lock().map_err(|_| "INTERNAL")?;
        state.jobs.get(token).cloned().ok_or("TOKEN_EXPIRED".into())
    }
    pub fn begin_document_save(&self, request: SaveBeginRequest) -> Result<SaveResult, String> {
        if request.save_operation_id.is_empty()
            || request.save_operation_id.len() > 128
            || request.byte_length > crate::contracts03::MAX_HTML_EDIT
            || request.sha256.len() != 64
            || !request
                .sha256
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        {
            return Err("SAVE_INVALID".into());
        }
        let key = (
            request.document_id.clone(),
            request.save_operation_id.clone(),
        );
        // Recovery, registration and publication share this document's lane.
        let gate = self.document_gate(&request.document_id)?;
        let _guard = gate.lock().map_err(|_| "INTERNAL")?;
        self.reap_saves()?;
        // Fast idempotent retry before creating a new staging file.
        let existing = {
            let state = self.saves.state.lock().map_err(|_| "INTERNAL")?;
            if let Some((owner, _)) = state.ended_before_begin.get(&key) {
                return if *owner == request.registration_id {
                    Ok(unconfirmed(
                        &request.document_id,
                        &request.save_operation_id,
                    ))
                } else {
                    Err("OPERATION_REUSED".into())
                };
            }
            state
                .operations
                .get(&key)
                .and_then(|token| state.jobs.get(token))
                .cloned()
        };
        if let Some(job) = existing {
            let mut tx = job.lock().map_err(|_| "INTERNAL")?;
            if tx.request != request {
                return Err("OPERATION_REUSED".into());
            }
            return self.settle_save(&mut tx, SaveAction::Observe);
        }
        let doc = self.authorize(&request.document_id, &request.registration_id)?;
        if doc.kind == "pdf" {
            return Err("FORMAT_READ_ONLY".into());
        }
        if request.byte_length > doc.edit_limit() {
            return Err("SAVE_INVALID".into());
        }
        let prepared = (|| -> Result<Staging, String> {
            let source = doc.open().map_err(save_read_error)?;
            #[cfg(unix)]
            if !doc.writable(&source) {
                return Err("FILE_FORBIDDEN".into());
            }
            #[cfg(windows)]
            windows::check_write_access(&doc, &source)?;
            let name = format!(".quickfile-save-{}.tmp", Uuid::new_v4());
            #[cfg(windows)]
            {
                let path = doc.path.with_file_name(name);
                let transaction = windows::SaveTransaction::new(&source)?;
                let file = transaction.create_staging(&doc, &path)?;
                Ok(Staging {
                    file,
                    path,
                    transaction,
                })
            }
            #[cfg(unix)]
            {
                use cap_std::fs::OpenOptionsExt;
                let parent = doc.parent.try_clone().map_err(|_| "SAVE_CREATE_FAILED")?;
                let mut options = OpenOptions::new();
                options
                    .write(true)
                    .read(true)
                    .create_new(true)
                    .mode(0o600)
                    .follow(FollowSymlinks::No);
                let file = parent
                    .open_with(&name, &options)
                    .map_err(|_| "SAVE_CREATE_FAILED")?
                    .into_std();
                Ok(Staging {
                    parent,
                    name,
                    file,
                    remove: true,
                })
            }
        })();
        let retired;
        let job = {
            let mut state = self.saves.state.lock().map_err(|_| "INTERNAL")?;
            // Admission and eviction share the lock so other documents cannot
            // take the slot between pruning and inserting this operation.
            retired = if state.jobs.len() >= SAVE_JOB_LIMIT {
                let inner = self.inner.lock().map_err(|_| "INTERNAL")?;
                Some(state.reap(&inner, true))
            } else {
                None
            };
            if state.jobs.len() >= SAVE_JOB_LIMIT {
                return Err("SAVE_LIMIT".into());
            }
            if let Some(token) = state.document_jobs.get(&request.document_id) {
                let previous = state.jobs.get(token).ok_or("INTERNAL")?;
                match previous.try_lock() {
                    Ok(tx) if tx.blocks_document() => return Err("SAVE_BUSY".into()),
                    Err(_) => return Err("SAVE_BUSY".into()),
                    _ => {}
                }
            }
            let inner = self.inner.lock().map_err(|_| "INTERNAL")?;
            if inner
                .documents
                .get(&request.document_id)
                .is_none_or(|document| document.registration_id != request.registration_id)
            {
                return Err("REGISTRATION_EXPIRED".into());
            }
            let baseline = inner
                .text
                .bases
                .get(&request.base_version)
                .filter(|base| {
                    base.document_id == request.document_id && base.owner == request.registration_id
                })
                .cloned()
                .ok_or("BASE_EXPIRED")?;
            drop(inner);
            let expected = if let Some(token) = &request.overwrite_conflict_token {
                let grant = state.conflicts.remove(token).ok_or("CONFLICT_EXPIRED")?;
                if grant.document_id != request.document_id
                    || grant.owner != request.registration_id
                    || grant.base != request.base_version
                    || grant.created.elapsed() >= IDLE
                {
                    return Err("CONFLICT_EXPIRED".into());
                }
                grant.disk
            } else {
                baseline.version.clone()
            };
            let token = Uuid::new_v4().to_string();
            let result = SaveResult::Pending {
                document_id: request.document_id.clone(),
                save_operation_id: request.save_operation_id.clone(),
                save_token: token.clone(),
                received_bytes: 0,
            };
            let (temp, result) = match prepared {
                Ok(temp) => (Some(temp), result),
                Err(code) => (None, failed(&request, &code)),
            };
            let job = Arc::new(Mutex::new(Transaction {
                request,
                expected,
                temp,
                result,
                touched: Instant::now(),
                #[cfg(windows)]
                publication: None,
                #[cfg(test)]
                fault: None,
                #[cfg(all(test, windows))]
                before_commit: None,
                #[cfg(all(test, windows))]
                after_commit: None,
                #[cfg(all(test, windows))]
                before_verification: None,
            }));
            state.document_jobs.insert(key.0.clone(), token.clone());
            state.operations.insert(key, token.clone());
            state.jobs.insert(token, job.clone());
            job
        };
        drop(retired);
        let tx = job.lock().map_err(|_| "INTERNAL")?;
        Ok(tx.result.clone())
    }
    pub fn write_document_save_chunk(
        &self,
        token: &str,
        offset: u64,
        bytes: &[u8],
    ) -> Result<SaveResult, String> {
        let job = self.save_job(token)?;
        let mut tx = job.lock().map_err(|_| "INTERNAL")?;
        self.reconcile_save_owner(&mut tx);
        let SaveResult::Pending { received_bytes, .. } = tx.result else {
            return Ok(tx.result.clone());
        };
        if tx.temp.is_none() {
            return Err("SAVE_INITIALIZING".into());
        }
        if bytes.is_empty()
            || bytes.len() as u64 > MAX_RANGE
            || offset != received_bytes
            || offset
                .checked_add(bytes.len() as u64)
                .is_none_or(|end| end > tx.request.byte_length)
        {
            return Err("SAVE_CHUNK_INVALID".into());
        }
        #[cfg(test)]
        if tx.fault == Some("chunk") {
            let result = failed(&tx.request, "SAVE_WRITE_FAILED");
            return Ok(tx.finish(result));
        }
        if tx
            .temp
            .as_mut()
            .ok_or("INTERNAL")?
            .file
            .write_all(bytes)
            .is_err()
        {
            let result = failed(&tx.request, "SAVE_WRITE_FAILED");
            return Ok(tx.finish(result));
        }
        if let SaveResult::Pending { received_bytes, .. } = &mut tx.result {
            *received_bytes += bytes.len() as u64;
        }
        tx.touched = Instant::now();
        Ok(tx.result.clone())
    }
    pub fn abort_document_save(&self, token: &str) -> Result<SaveResult, String> {
        self.save_action_for_token(token, SaveAction::End)
    }
    pub fn get_document_save_result(
        &self,
        id: &str,
        owner: &str,
        operation: &str,
    ) -> Result<SaveResult, String> {
        self.save_result_for_operation(id, owner, operation, SaveAction::Observe)
    }

    pub fn end_document_save(
        &self,
        id: &str,
        owner: &str,
        operation: &str,
    ) -> Result<SaveResult, String> {
        if operation.is_empty() || operation.len() > 128 {
            return Err("SAVE_INVALID".into());
        }
        self.save_result_for_operation(id, owner, operation, SaveAction::End)
    }

    fn save_result_for_operation(
        &self,
        id: &str,
        owner: &str,
        operation: &str,
        action: SaveAction,
    ) -> Result<SaveResult, String> {
        let gate = self.document_gate(id)?;
        let _guard = gate.lock().map_err(|_| "INTERNAL")?;
        self.reap_saves()?;
        let key = (id.into(), operation.into());
        let job = {
            let state = self.saves.state.lock().map_err(|_| "INTERNAL")?;
            if state
                .ended_before_begin
                .get(&key)
                .is_some_and(|(saved, _)| saved == owner)
            {
                return Ok(unconfirmed(id, operation));
            }
            state
                .operations
                .get(&key)
                .and_then(|token| state.jobs.get(token))
                .cloned()
        };
        let Some(job) = job else {
            {
                let inner = self.inner.lock().map_err(|_| "INTERNAL")?;
                if let Err(code) = Self::check_text_owner(&inner, id, owner) {
                    // An old buffer still owning an exact retained baseline can
                    // end a forgotten operation without reading the new owner.
                    if !inner.documents.contains_key(id)
                        || !inner.text.bases.values().any(|base| {
                            base.document_id == id && base.owner == owner && base.retained
                        })
                    {
                        return Err(code);
                    }
                }
            }
            if matches!(action, SaveAction::End) {
                // An end request can arrive before a delayed begin IPC.
                let mut state = self.saves.state.lock().map_err(|_| "INTERNAL")?;
                let ended = &mut state.ended_before_begin;
                if !ended.contains_key(&key) && ended.len() >= 64 {
                    if let Some(oldest) = ended
                        .iter()
                        .min_by_key(|(_, (_, at))| *at)
                        .map(|(key, _)| key.clone())
                    {
                        ended.remove(&oldest);
                    }
                }
                ended
                    .entry(key)
                    .or_insert_with(|| (owner.into(), Instant::now()));
                return Ok(unconfirmed(id, operation));
            }
            return Ok(SaveResult::Unknown {
                document_id: id.into(),
                save_operation_id: operation.into(),
            });
        };
        let mut tx = job.lock().map_err(|_| "INTERNAL")?;
        // Observing a receipt is allowed for the current registration too.
        // Ending an old attempt requires its initiating owner or save token.
        if tx.request.registration_id != owner {
            if matches!(action, SaveAction::End) {
                return Err("REGISTRATION_EXPIRED".into());
            }
            self.authorize(id, owner)?;
        }
        self.settle_save(&mut tx, action)
    }

    fn reconcile_save_owner(&self, tx: &mut Transaction) {
        drop(tx.expire_upload());
        if tx.result.pending() {
            let owner = self
                .inner
                .lock()
                .map_err(|_| "INTERNAL".to_owned())
                .and_then(|inner| {
                    Self::check_text_owner(
                        &inner,
                        &tx.request.document_id,
                        &tx.request.registration_id,
                    )
                });
            if let Err(code) = owner {
                let result = failed(&tx.request, &code);
                tx.finish(result);
            }
        }
    }
    pub fn commit_document_save(&self, token: &str) -> Result<SaveResult, String> {
        self.save_action_for_token(token, SaveAction::Commit)
    }

    fn save_action_for_token(&self, token: &str, action: SaveAction) -> Result<SaveResult, String> {
        let job = self.save_job(token)?;
        let document_id = job
            .lock()
            .map_err(|_| "INTERNAL")?
            .request
            .document_id
            .clone();
        let gate = self.document_gate(&document_id)?;
        let _guard = gate.lock().map_err(|_| "INTERNAL")?;
        let mut tx = job.lock().map_err(|_| "INTERNAL")?;
        self.settle_save(&mut tx, action)
    }

    fn settle_save(&self, tx: &mut Transaction, action: SaveAction) -> Result<SaveResult, String> {
        let ending = matches!(action, SaveAction::End);
        // The bearer may still abort its own private upload after re-registration.
        if ending {
            drop(tx.expire_upload());
            if tx.result.pending() {
                return Ok(tx.finish(SaveResult::Aborted {
                    document_id: tx.request.document_id.clone(),
                    save_operation_id: tx.request.save_operation_id.clone(),
                }));
            }
        } else {
            self.reconcile_save_owner(tx);
        }
        let result = if matches!(action, SaveAction::Commit) && tx.result.pending() {
            self.commit_transaction(tx)
                .unwrap_or_else(|code| failed(&tx.request, &code))
        } else {
            #[cfg(windows)]
            if tx.publication.is_some() {
                let result = self.verify_publication(tx, ending);
                return self.finish_save(tx, result);
            }
            return Ok(tx.result.clone());
        };
        self.finish_save(tx, result)
    }

    fn finish_save(&self, tx: &mut Transaction, result: SaveResult) -> Result<SaveResult, String> {
        if let SaveResult::Conflict {
            conflict_token,
            disk,
            ..
        } = &result
        {
            // State only try-locks transactions. Publish the grant before
            // query/replay can hand its token to the caller.
            let grant = ConflictGrant {
                document_id: tx.request.document_id.clone(),
                owner: tx.request.registration_id.clone(),
                base: tx.request.base_version.clone(),
                disk: disk.clone(),
                created: Instant::now(),
            };
            self.saves
                .state
                .lock()
                .map_err(|_| "INTERNAL")?
                .conflicts
                .insert(conflict_token.clone(), grant);
        }
        Ok(tx.finish(result))
    }
    fn commit_transaction(&self, tx: &mut Transaction) -> Result<SaveResult, String> {
        let doc = self.authorize(&tx.request.document_id, &tx.request.registration_id)?;
        let received = match tx.result {
            SaveResult::Pending { received_bytes, .. } => received_bytes,
            _ => return Err("INTERNAL".into()),
        };
        if received != tx.request.byte_length {
            return Err("SAVE_INCOMPLETE".into());
        }
        let temp = tx.temp.as_mut().ok_or("INTERNAL")?;
        temp.verify_name()?;
        temp.file
            .seek(SeekFrom::Start(0))
            .map_err(|_| "SAVE_WRITE_FAILED")?;
        let mut bytes = Vec::with_capacity(received as usize);
        Read::by_ref(&mut temp.file)
            .take(received + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "SAVE_WRITE_FAILED")?;
        decode_bounded_text(&bytes, doc.edit_limit())?;
        if bytes.len() as u64 != received || sha256(&bytes) != tx.request.sha256 {
            return Err("SAVE_DIGEST_MISMATCH".into());
        }
        let (source, _, disk) = doc.capture().map_err(save_read_error)?;
        #[cfg(unix)]
        if !doc.writable(&source) {
            return Err("FILE_FORBIDDEN".into());
        }
        let expected_matches = if tx.request.overwrite_conflict_token.is_some() {
            disk == tx.expected
        } else {
            same_bytes_and_file(&disk, &tx.expected)
        };
        if !expected_matches {
            return Ok(conflict(&tx.request, disk));
        }
        #[cfg(windows)]
        let source = temp.transaction.lock_source(&doc, &source)?;
        #[cfg(test)]
        if tx.fault == Some("metadata") {
            return Err("SAVE_METADATA_FAILED".into());
        }
        #[cfg(unix)]
        preserve_metadata(&source, &temp.file)?;
        #[cfg(windows)]
        windows::preserve_metadata(&source, temp, doc.edit_limit())?;
        #[cfg(test)]
        if tx.fault == Some("flush") {
            return Err("SAVE_FLUSH_FAILED".into());
        }
        temp.file.sync_all().map_err(|_| "SAVE_FLUSH_FAILED")?;
        temp.verify_bytes(received, &tx.request.sha256)?;
        // Capture the verified disk bytes after staging IO and metadata work.
        let (_, original, final_disk) = doc.capture().map_err(save_read_error)?;
        if final_disk != disk {
            return Ok(conflict(&tx.request, final_disk));
        }
        #[cfg(windows)]
        if native_fs::identity(&source).map_err(|_| "FILE_CHANGED")? != final_disk.identity {
            return Err("FILE_CHANGED".into());
        }
        #[cfg(unix)]
        if !doc.writable(&source) {
            return Err("FILE_FORBIDDEN".into());
        }
        {
            let inner = self.inner.lock().map_err(|_| "INTERNAL")?;
            Self::check_text_owner(&inner, &doc.id, &doc.owner)?;
        }
        if original != bytes {
            match &self.history {
                Some(history) => {
                    history.archive(
                        &doc.path,
                        &tx.request.save_operation_id,
                        &original,
                        &final_disk.sha256,
                        &tx.request.sha256,
                    )?;
                    temp.verify_bytes(received, &tx.request.sha256)?;
                    // Hash again after the archive IO on platforms where an
                    // external writer can modify the source during that IO.
                    #[cfg(unix)]
                    {
                        let (_, _, disk) = doc.capture().map_err(save_read_error)?;
                        if disk != final_disk {
                            return Ok(conflict(&tx.request, disk));
                        }
                    }
                }
                #[cfg(test)]
                None => {} // Existing Broker-only fixtures have no app data root.
                #[cfg(not(test))]
                None => return Err("SAVE_HISTORY_FAILED".into()),
            }
        }
        // The document gate, not the registry lock, spans publication and IO.
        temp.verify_name()?;
        let current = doc.open().map_err(save_read_error)?;
        let current_stamp = super::active_document::disk_version(&SnapshotVersion {
            file: native_fs::FileStamp::of(&current).map_err(|_| "FILE_CHANGED")?,
            sha256: String::new(),
        });
        if current_stamp.identity != final_disk.identity
            || current_stamp.size != final_disk.size
            || current_stamp.modified_ns != final_disk.modified_ns
            || current_stamp.change != final_disk.change
        {
            let (_, _, disk) = doc.capture().map_err(save_read_error)?;
            return Ok(conflict(&tx.request, disk));
        }
        #[cfg(test)]
        if tx.fault == Some("rename") {
            return Err("SAVE_REPLACE_FAILED".into());
        }
        #[cfg(unix)]
        let (committed, warning) = {
            temp.parent
                .rename(&temp.name, &temp.parent, &doc.name)
                .map_err(|_| "SAVE_REPLACE_FAILED")?;
            temp.remove = false;
            let committed = native_fs::FileStamp::of(&temp.file)
                .ok()
                .map(|file| SnapshotVersion {
                    file,
                    sha256: tx.request.sha256.clone(),
                });
            let mut warning = committed
                .is_none()
                .then_some("COMMITTED_BASELINE_UNAVAILABLE_RELOAD_REQUIRED");
            if temp
                .parent
                .try_clone()
                .map(Dir::into_std_file)
                .and_then(|dir| dir.sync_all())
                .is_err()
            {
                warning = Some("COMMITTED_DIRECTORY_SYNC_FAILED");
            }
            (committed, warning)
        };
        #[cfg(windows)]
        let (committed, warning) = match windows::publish(
            &doc,
            tx.temp.take().ok_or("INTERNAL")?,
            source,
            || {
                #[cfg(test)]
                {
                    if let Some(before_commit) = tx.before_commit.take() {
                        before_commit();
                    }
                    if matches!(tx.fault, Some("publish" | "publish-rollback-unavailable")) {
                        return Err(std::io::Error::other("injected publish failure"));
                    }
                    if tx.fault == Some("atomic-unavailable") {
                        return Err(std::io::Error::from_raw_os_error(
                            windows_sys::Win32::Foundation::ERROR_RM_NOT_ACTIVE as i32,
                        ));
                    }
                }
                Ok(())
            },
            || {
                #[cfg(test)]
                {
                    if let Some(after_commit) = tx.after_commit.take() {
                        after_commit();
                    }
                    if matches!(
                        tx.fault,
                        Some("publish-ack" | "publish-unknown" | "publish-commit-unavailable")
                    ) {
                        return Err(std::io::Error::other(
                            "injected publication acknowledgement loss",
                        ));
                    }
                }
                Ok(())
            },
        )? {
            windows::Publication::Committed(file) => {
                let observed = doc.capture_version().ok().map(|(_, _, version)| version);
                (
                    Some(Self::committed_windows_version(&tx.request, file, observed)),
                    None,
                )
            }
            windows::Publication::Unconfirmed(publication) => {
                tx.publication = Some(UnsettledSave {
                    publication,
                    original: final_disk,
                });
                return Ok(self.verify_publication(tx, false));
            }
        };
        #[cfg(test)]
        let warning = if tx.fault == Some("after-rename") {
            Some("COMMITTED_TEST_ACK_LOSS")
        } else {
            warning
        };
        Ok(self.install_committed_save(&tx.request, committed, None, warning))
    }

    #[cfg(windows)]
    fn verify_publication(&self, tx: &mut Transaction, ending: bool) -> SaveResult {
        use windows::TransactionOutcome::{Committed, RolledBack};
        let pending = tx.publication.take().expect("publication to verify");
        let outcome = pending.publication.disposition();
        #[cfg(test)]
        let outcome = {
            if let Some(before_verification) = tx.before_verification.take() {
                before_verification();
            }
            let first_unavailable = tx.result.pending()
                && matches!(
                    tx.fault,
                    Some("publish-rollback-unavailable" | "publish-commit-unavailable")
                );
            if first_unavailable || tx.fault == Some("publish-unknown") {
                windows::TransactionOutcome::Unknown
            } else {
                outcome
            }
        };
        if matches!(outcome, RolledBack) {
            return failed(&tx.request, pending.publication.error);
        }
        let observed = self
            .authorize(&tx.request.document_id, &tx.request.registration_id)
            .ok()
            .and_then(|doc| doc.capture_version().ok())
            .map(|(_, _, version)| version);
        let reregistered = if observed.is_none() {
            self.observe_reregistered_candidate(&tx.request, &pending.publication.file)
        } else {
            None
        };
        let (matching_registration, observed) = match reregistered {
            Some((owner, version)) => (Some(owner), Some(version)),
            None => (None, observed),
        };
        let exact = observed.as_ref().is_some_and(|version| {
            Self::is_published_candidate(&tx.request, &pending.publication.file, version)
        });
        if matches!(outcome, Committed) || exact {
            let version =
                Self::committed_windows_version(&tx.request, pending.publication.file, observed);
            return self.install_committed_save(
                &tx.request,
                Some(version),
                matching_registration.as_deref(),
                Some("COMMITTED_VERIFIED_AFTER_REPLACE_ERROR"),
            );
        }
        if let Some(version) = observed {
            let disk = super::active_document::disk_version(&version);
            if !same_bytes_and_file(&disk, &pending.original) {
                return conflict(&tx.request, disk);
            }
        }
        if ending {
            // Release the transaction handle. This operation will never submit
            // another replacement, even though its earlier result is unknown.
            return unconfirmed(&tx.request.document_id, &tx.request.save_operation_id);
        }
        tx.publication = Some(pending);
        SaveResult::Unknown {
            document_id: tx.request.document_id.clone(),
            save_operation_id: tx.request.save_operation_id.clone(),
        }
    }

    #[cfg(windows)]
    fn observe_reregistered_candidate(
        &self,
        request: &SaveBeginRequest,
        file: &native_fs::FileStamp,
    ) -> Option<(String, SnapshotVersion)> {
        let owner = {
            let inner = self.inner.lock().ok()?;
            let registered = inner.documents.get(&request.document_id)?;
            if registered.registration_id == request.registration_id
                || registered.identity != file.identity
                || !retains_save_baseline(&inner, request)
            {
                return None;
            }
            registered.registration_id.clone()
        };
        let doc = self.authorize(&request.document_id, &owner).ok()?;
        let (_, _, version) = doc.capture_version().ok()?;
        Self::is_published_candidate(request, file, &version).then_some((owner, version))
    }

    #[cfg(windows)]
    fn is_published_candidate(
        request: &SaveBeginRequest,
        file: &native_fs::FileStamp,
        version: &SnapshotVersion,
    ) -> bool {
        version.file.identity == file.identity && version.sha256 == request.sha256
    }

    #[cfg(windows)]
    fn committed_windows_version(
        request: &SaveBeginRequest,
        file: native_fs::FileStamp,
        observed: Option<SnapshotVersion>,
    ) -> SnapshotVersion {
        // A later outside write can already be at the original path. Retain
        // the committed candidate's own baseline so that write stays visible.
        observed
            .filter(|version| Self::is_published_candidate(request, &file, version))
            .unwrap_or(SnapshotVersion {
                file,
                sha256: request.sha256.clone(),
            })
    }

    fn install_committed_save(
        &self,
        request: &SaveBeginRequest,
        committed: Option<SnapshotVersion>,
        matching_registration: Option<&str>,
        mut warning: Option<&'static str>,
    ) -> SaveResult {
        let base_version = Uuid::new_v4().to_string();
        let mut disk_revision = None;
        let mut retired_leases = Vec::new();
        let mut retired_snapshots = Vec::new();
        let mut installed = false;
        if let Ok(mut inner) = self.inner.lock() {
            let id = &request.document_id;
            let owner = &request.registration_id;
            let same_owner = Self::check_text_owner(&inner, id, owner).is_ok();
            // A re-registration can land between an unknown result and its
            // recovery. Keep the newer registration and its leases intact.
            // The old buffer can transfer its exact retained baseline later.
            let transferable =
                inner.documents.contains_key(id) && retains_save_baseline(&inner, request);
            if same_owner {
                retired_leases.extend(
                    inner
                        .leases
                        .extract_if(|_, lease| lease.document_id == *id)
                        .map(|(_, lease)| lease),
                );
                inner.text.reads.retain(|_, read| read.document_id != *id);
                inner.text.bases.retain(|_, base| base.document_id != *id);
            }
            if let Some(committed) = committed.filter(|_| same_owner || transferable) {
                let version = super::active_document::disk_version(&committed);
                if same_owner {
                    inner
                        .documents
                        .get_mut(id)
                        .expect("validated owner")
                        .identity = version.identity;
                    retired_snapshots = inner.active.detach_document(id);
                    disk_revision = Some(inner.active.revision(id, committed).0);
                } else {
                    inner.text.bases.remove(&request.base_version);
                    if inner.documents.get(id).is_some_and(|doc| {
                        matching_registration == Some(doc.registration_id.as_str())
                            && doc.identity == version.identity
                    }) {
                        disk_revision = Some(inner.active.revision(id, committed).0);
                    }
                }
                inner.text.bases.insert(
                    base_version.clone(),
                    Baseline {
                        document_id: id.clone(),
                        owner: owner.clone(),
                        version,
                        retained: true,
                    },
                );
                installed = true;
            }
        }
        if !installed {
            warning = Some("COMMITTED_BASELINE_UNAVAILABLE_RELOAD_REQUIRED");
        }
        drop((retired_leases, retired_snapshots));
        SaveResult::Committed {
            disk_revision,
            document_id: request.document_id.clone(),
            save_operation_id: request.save_operation_id.clone(),
            buffer_revision: request.buffer_revision,
            base_version,
            sha256: request.sha256.clone(),
            durability_warning: warning.map(str::to_owned),
        }
    }
}
#[cfg(target_os = "macos")]
fn preserve_metadata(source: &File, target: &File) -> Result<(), String> {
    use std::os::unix::{fs::MetadataExt, io::AsRawFd};
    unsafe extern "C" {
        fn fcopyfile(from: i32, to: i32, state: *mut std::ffi::c_void, flags: u32) -> i32;
    }
    // COPYFILE_SECURITY (ACL|STAT) | XATTR; never copy DATA or execute file contents.
    if unsafe {
        fcopyfile(
            source.as_raw_fd(),
            target.as_raw_fd(),
            std::ptr::null_mut(),
            7,
        )
    } != 0
    {
        return Err("SAVE_METADATA_FAILED".into());
    }
    let a = source.metadata().map_err(|_| "SAVE_METADATA_FAILED")?;
    let b = target.metadata().map_err(|_| "SAVE_METADATA_FAILED")?;
    if a.uid() != b.uid() || a.gid() != b.gid() || a.mode() != b.mode() {
        return Err("SAVE_METADATA_FAILED".into());
    }
    Ok(())
}
#[cfg(all(unix, not(target_os = "macos")))]
fn preserve_metadata(_: &File, _: &File) -> Result<(), String> {
    Err("SAVE_METADATA_UNSUPPORTED".into())
}
#[cfg(test)]
#[path = "../../tests/native-02/product_ownership.rs"]
mod product_tests;
#[cfg(all(test, unix))]
#[path = "../../tests/native-02/save.rs"]
mod tests;
#[cfg(all(test, windows))]
#[path = "../../tests/platform/windows-save.rs"]
mod windows_tests;
