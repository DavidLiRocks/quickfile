//! Per-document, bounded save transactions; rename is the irreversible commit point.
use super::{text_read::*, *};
use crate::error::ReaderError;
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
    #[cfg(test)]
    fault: Option<&'static str>,
    #[cfg(all(test, windows))]
    before_commit: Option<Box<dyn FnOnce() + Send>>,
    #[cfg(all(test, windows))]
    after_commit: Option<Box<dyn FnOnce() + Send>>,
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
            .take(MAX_TEXT + 1)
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
fn save_read_error(code: String) -> String {
    #[cfg(windows)]
    if code == "FILE_IN_USE" {
        return "SAVE_SHARING_VIOLATION".into();
    }
    code
}
impl Transaction {
    fn finish(&mut self, result: SaveResult) -> SaveResult {
        self.temp.take();
        self.touched = Instant::now();
        self.result = result.clone();
        result
    }
    fn expire(&mut self) {
        if self.result.pending() && self.touched.elapsed() >= IDLE {
            self.finish(failed(&self.request, "SAVE_EXPIRED"));
        }
    }
}
impl SaveState {
    fn reap(&mut self) {
        self.conflicts
            .retain(|_, grant| grant.created.elapsed() < IDLE);
        let mut terminal = Vec::new();
        for (token, job) in &self.jobs {
            if let Ok(mut tx) = job.try_lock() {
                tx.expire();
                if !tx.result.pending() {
                    terminal.push((token.clone(), tx.touched));
                }
            }
        }
        terminal.sort_by_key(|(_, at)| *at);
        let overflow = terminal.len().saturating_sub(64);
        for (index, (token, at)) in terminal.into_iter().enumerate() {
            if index < overflow || at.elapsed() >= RESULT_TTL {
                self.jobs.remove(&token);
                self.operations.retain(|_, saved| saved != &token);
                self.document_jobs.retain(|_, saved| saved != &token);
            }
        }
    }
}
impl Broker {
    pub(super) fn document_save_pending(&self, id: &str) -> Result<bool, String> {
        let state = self.saves.state.lock().map_err(|_| "INTERNAL")?;
        let Some(job) = state
            .document_jobs
            .get(id)
            .and_then(|token| state.jobs.get(token))
        else {
            return Ok(false);
        };
        let pending = match job.try_lock() {
            Ok(tx) => tx.result.pending(),
            Err(_) => true,
        };
        Ok(pending)
    }
    fn save_job(&self, token: &str) -> Result<Arc<Mutex<Transaction>>, String> {
        let mut state = self.saves.state.lock().map_err(|_| "INTERNAL")?;
        state.reap();
        state.jobs.get(token).cloned().ok_or("TOKEN_EXPIRED".into())
    }
    pub fn begin_document_save(&self, request: SaveBeginRequest) -> Result<SaveResult, String> {
        if request.save_operation_id.is_empty()
            || request.save_operation_id.len() > 128
            || request.byte_length > MAX_TEXT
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
        // Fast idempotent retry before touching the filesystem.
        let existing = {
            let mut state = self.saves.state.lock().map_err(|_| "INTERNAL")?;
            state.reap();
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
            self.reconcile_save_owner(&mut tx);
            return Ok(tx.result.clone());
        }
        // Serialize the save reservation with native adopt/registration CAS.
        let gate = self.document_gate(&request.document_id)?;
        let _guard = gate.lock().map_err(|_| "INTERNAL")?;
        let doc = self.authorize(&request.document_id, &request.registration_id)?;
        if doc.kind == "pdf" {
            return Err("FORMAT_READ_ONLY".into());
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
                Ok(Staging { file, path, transaction })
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
                Ok(Staging { parent, name, file, remove: true })
            }
        })();
        let job = {
            let mut state = self.saves.state.lock().map_err(|_| "INTERNAL")?;
            state.reap();
            if let Some(token) = state.operations.get(&key) {
                let job = state.jobs.get(token).ok_or("INTERNAL")?.clone();
                drop(state);
                let mut tx = job.lock().map_err(|_| "INTERNAL")?;
                if tx.request != request {
                    return Err("OPERATION_REUSED".into());
                }
                self.reconcile_save_owner(&mut tx);
                return Ok(tx.result.clone());
            }
            if state.jobs.len() >= 192 {
                return Err("SAVE_LIMIT".into());
            }
            if let Some(token) = state.document_jobs.get(&request.document_id) {
                let previous = state.jobs.get(token).ok_or("INTERNAL")?;
                match previous.try_lock() {
                    Ok(tx) if tx.result.pending() => return Err("SAVE_BUSY".into()),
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
                #[cfg(test)]
                fault: None,
                #[cfg(all(test, windows))]
                before_commit: None,
                #[cfg(all(test, windows))]
                after_commit: None,
            }));
            state.document_jobs.insert(key.0.clone(), token.clone());
            state.operations.insert(key, token.clone());
            state.jobs.insert(token, job.clone());
            job
        };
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
        let job = self.save_job(token)?;
        let mut tx = job.lock().map_err(|_| "INTERNAL")?;
        // A save token may always abort its own uncommitted staging, even if a
        // later native registration superseded the initiating owner.
        tx.expire();
        if tx.result.pending() {
            let result = SaveResult::Aborted {
                document_id: tx.request.document_id.clone(),
                save_operation_id: tx.request.save_operation_id.clone(),
            };
            return Ok(tx.finish(result));
        }
        Ok(tx.result.clone())
    }
    pub fn get_document_save_result(
        &self,
        id: &str,
        owner: &str,
        operation: &str,
    ) -> Result<SaveResult, String> {
        let job = {
            let mut state = self.saves.state.lock().map_err(|_| "INTERNAL")?;
            state.reap();
            state
                .operations
                .get(&(id.into(), operation.into()))
                .and_then(|token| state.jobs.get(token))
                .cloned()
        };
        let Some(job) = job else {
            self.authorize(id, owner)?;
            return Ok(SaveResult::Unknown {
                document_id: id.into(),
                save_operation_id: operation.into(),
            });
        };
        let mut tx = job.lock().map_err(|_| "INTERNAL")?;
        // The exact recorded (document, initiating owner, operation) authorizes
        // observation only. Re-registration cannot hide a committed result or
        // leave a revoked pending transaction permanently uncertain.
        if tx.request.registration_id != owner {
            self.authorize(id, owner)?;
        }
        self.reconcile_save_owner(&mut tx);
        Ok(tx.result.clone())
    }
    fn reconcile_save_owner(&self, tx: &mut Transaction) {
        tx.expire();
        if tx.result.pending() {
            if let Err(code) = self.authorize(&tx.request.document_id, &tx.request.registration_id)
            {
                let result = failed(&tx.request, &code);
                tx.finish(result);
            }
        }
    }
    pub fn commit_document_save(&self, token: &str) -> Result<SaveResult, String> {
        let job = self.save_job(token)?;
        let document_id = {
            let mut tx = job.lock().map_err(|_| "INTERNAL")?;
            self.reconcile_save_owner(&mut tx);
            if !tx.result.pending() {
                return Ok(tx.result.clone());
            }
            tx.request.document_id.clone()
        };
        // Begin and commit take the document gate before the transaction lock.
        let gate = self.document_gate(&document_id)?;
        let _guard = gate.lock().map_err(|_| "INTERNAL")?;
        let mut tx = job.lock().map_err(|_| "INTERNAL")?;
        self.reconcile_save_owner(&mut tx);
        if !tx.result.pending() {
            return Ok(tx.result.clone());
        }
        let outcome = self.commit_transaction(&mut tx);
        let result = match outcome {
            Ok(result) => result,
            Err(code) => failed(&tx.request, &code),
        };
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
            .take(MAX_TEXT + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "SAVE_WRITE_FAILED")?;
        validate_text(&bytes)?;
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
            disk.identity == tx.expected.identity
                && disk.size == tx.expected.size
                && disk.sha256 == tx.expected.sha256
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
        windows::preserve_metadata(&source, temp)?;
        #[cfg(test)]
        if tx.fault == Some("flush") {
            return Err("SAVE_FLUSH_FAILED".into());
        }
        temp.file.sync_all().map_err(|_| "SAVE_FLUSH_FAILED")?;
        temp.verify_bytes(received, &tx.request.sha256)?;
        // Rehash immediately before rename, after all staging IO and metadata work.
        let (_, _, final_disk) = doc.capture().map_err(save_read_error)?;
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
        #[cfg(test)]
        if tx.fault == Some("rename") {
            return Err("SAVE_REPLACE_FAILED".into());
        }
        // Only the short rename + in-memory authorization update holds the registry lock.
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        if inner
            .documents
            .get(&doc.id)
            .is_none_or(|d| d.registration_id != doc.owner)
        {
            return Err("REGISTRATION_EXPIRED".into());
        }
        temp.verify_name()?;
        let current = doc.open().map_err(save_read_error)?;
        let current_stamp = super::active_document::disk_version(&crate::immutable_snapshot::SnapshotVersion {
            file: native_fs::FileStamp::of(&current).map_err(|_| "FILE_CHANGED")?,
            sha256: String::new(),
        });
        if current_stamp.identity != final_disk.identity
            || current_stamp.size != final_disk.size
            || current_stamp.modified_ns != final_disk.modified_ns
            || current_stamp.change != final_disk.change
        {
            drop(inner);
            let (_, _, disk) = doc.capture().map_err(save_read_error)?;
            return Ok(conflict(&tx.request, disk));
        }
        #[cfg(unix)]
        {
            temp.parent
                .rename(&temp.name, &temp.parent, &doc.name)
                .map_err(|_| "SAVE_REPLACE_FAILED")?;
            temp.remove = false;
        }
        #[cfg(windows)]
        let suppress_outcome = {
            #[cfg(test)]
            {
                tx.fault == Some("publish-unknown")
            }
            #[cfg(not(test))]
            {
                false
            }
        };
        #[cfg(windows)]
        let (file, verified_after_error) = match windows::publish(
            &doc,
            tx.temp.take().ok_or("INTERNAL")?,
            source,
            || {
                #[cfg(test)]
                {
                    if let Some(before_commit) = tx.before_commit.take() {
                        before_commit();
                    }
                    if tx.fault == Some("publish") {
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
                    if matches!(tx.fault, Some("publish-ack" | "publish-unknown")) {
                        return Err(std::io::Error::other(
                            "injected publication acknowledgement loss",
                        ));
                    }
                }
                Ok(())
            },
            suppress_outcome,
        )? {
            windows::Publication::Committed { file, verified_after_error } => {
                (file, verified_after_error)
            }
            windows::Publication::Unknown { file } => match doc.capture_version() {
                Ok((_, _, version))
                    if version.file.identity == file.identity
                        && version.sha256 == tx.request.sha256 =>
                {
                    (version.file, true)
                }
                _ => {
                    return Ok(SaveResult::Unknown {
                        document_id: doc.id,
                        save_operation_id: tx.request.save_operation_id.clone(),
                    });
                }
            },
        };
        let base_version = Uuid::new_v4().to_string();
        // Metadata/read failures after rename must never turn this into failed/aborted.
        let mut warning = None;
        #[cfg(unix)]
        let committed_version = match native_fs::FileStamp::of(&temp.file) {
            Ok(file) => Some(crate::immutable_snapshot::SnapshotVersion {
                file,
                sha256: tx.request.sha256.clone(),
            }),
            Err(_) => {
                warning = Some("COMMITTED_BASELINE_UNAVAILABLE_RELOAD_REQUIRED".into());
                None
            }
        };
        #[cfg(windows)]
        let committed_version = {
            if verified_after_error {
                warning = Some("COMMITTED_VERIFIED_AFTER_REPLACE_ERROR".into());
            }
            let sha256 = tx.request.sha256.clone();
            // A write immediately after commit must still be visible to the
            // listener. Only use a refreshed stamp for our exact candidate.
            let verified = doc
                .capture_version()
                .ok()
                .map(|(_, _, version)| version)
                .filter(|version| version.file.identity == file.identity && version.sha256 == sha256);
            Some(verified.unwrap_or(crate::immutable_snapshot::SnapshotVersion { file, sha256 }))
        };
        let mut disk_revision = None;
        inner.leases.retain(|_, lease| lease.document_id != doc.id);
        inner
            .text
            .reads
            .retain(|_, read| read.document_id != doc.id);
        inner
            .text
            .bases
            .retain(|_, base| base.document_id != doc.id);
        if let Some(committed) = committed_version {
            let mut version = super::active_document::disk_version(&committed);
            version.size = received;
            if let Some(document) = inner.documents.get_mut(&doc.id) {
                document.identity = version.identity;
            }
            inner.active.remove_document(&doc.id);
            disk_revision = Some(inner.active.revision(&doc.id, committed).0);
            inner.text.bases.insert(
                base_version.clone(),
                Baseline {
                    document_id: doc.id.clone(),
                    owner: doc.owner,
                    version,
                    retained: true,
                },
            );
        }
        drop(inner);
        #[cfg(unix)]
        if temp
            .parent
            .try_clone()
            .map(Dir::into_std_file)
            .and_then(|dir| dir.sync_all())
            .is_err()
        {
            warning = Some("COMMITTED_DIRECTORY_SYNC_FAILED".into());
        }
        #[cfg(test)]
        if tx.fault == Some("after-rename") {
            warning = Some("COMMITTED_TEST_ACK_LOSS".into());
        }
        Ok(SaveResult::Committed {
            disk_revision,
            document_id: doc.id,
            save_operation_id: tx.request.save_operation_id.clone(),
            buffer_revision: tx.request.buffer_revision,
            base_version,
            sha256: tx.request.sha256.clone(),
            durability_warning: warning,
        })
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
