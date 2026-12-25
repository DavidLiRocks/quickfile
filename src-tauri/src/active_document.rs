//! Broker's production active-document protocol. Slow snapshot IO is outside the
//! registry mutex; ownership mutation and operation receipts share one gate.
use super::{
    text_read::{AuthorizedDocument, Baseline, DiskVersion},
    *,
};
use crate::{
    active_watch::{ActiveFileWatchService, AuthorizedWatchTarget, WatchError},
    contracts03::*,
    immutable_snapshot::{
        AuthorizedSnapshotSource, FileStamp, ImmutableSnapshot, ImmutableSnapshotStorage,
        SnapshotKind, SnapshotVersion, MAX_BACKINGS, MAX_BACKING_BYTES,
    },
    probe_receipts::{ProbeBegin, ProbeReceiptStore, ReceiptTicket, TransferBegin},
};
use serde::de::DeserializeOwned;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

const PROBE_TTL: Duration = Duration::from_secs(30);
pub(super) struct SnapshotRead {
    pub document_id: String,
    pub snapshot: Arc<ImmutableSnapshot>,
}
#[derive(Clone)]
struct Candidate {
    request: ProbeRequest,
    probe_token: Id,
    disk_revision: Id,
    lease: ProbeLease,
    snapshot: Arc<ImmutableSnapshot>,
    source: Arc<AuthorizedSnapshotSource>,
    created: Instant,
    identity_changed: bool,
}
struct Preparation {
    request: ProbeRequest,
    created: Instant,
    cancel: Arc<AtomicBool>,
}
struct Revision {
    version: SnapshotVersion,
    revision: Id,
}
#[derive(Default)]
pub(super) struct ActiveDocumentState {
    pub reads: HashMap<String, SnapshotRead>,
    candidate: Option<Candidate>,
    preparing: Option<Preparation>,
    revisions: HashMap<String, Revision>,
    // A probe can advance revisions before the reader accepts its candidate.
    pub(super) live_pdfs: HashMap<String, document_history::LivePdf>,
    receipts: ProbeReceiptStore,
}
impl ActiveDocumentState {
    fn cleanup(&mut self, current: Option<&WatchHandle>) {
        if self
            .preparing
            .as_ref()
            .is_some_and(|p| p.created.elapsed() >= PROBE_TTL || current != Some(&p.request.handle))
        {
            if let Some(p) = self.preparing.take() {
                p.cancel.store(true, Ordering::Release);
            }
        }
        if self
            .candidate
            .as_ref()
            .is_some_and(|p| p.created.elapsed() >= PROBE_TTL || current != Some(&p.request.handle))
        {
            if let Some(p) = self.candidate.take() {
                self.reads.remove(&p.lease.read_token.0);
            }
        }
        self.receipts.cleanup();
    }
    pub(super) fn remove_document(&mut self, id: &str) {
        drop(self.detach_document(id));
    }
    pub(super) fn detach_document(&mut self, id: &str) -> Vec<Arc<ImmutableSnapshot>> {
        let mut snapshots = Vec::new();
        if self
            .preparing
            .as_ref()
            .is_some_and(|p| p.request.handle.document_id.0 == id)
        {
            if let Some(p) = self.preparing.take() {
                p.cancel.store(true, Ordering::Release);
            }
        }
        if self
            .candidate
            .as_ref()
            .is_some_and(|p| p.request.handle.document_id.0 == id)
        {
            if let Some(candidate) = self.candidate.take() {
                snapshots.push(candidate.snapshot);
            }
        }
        snapshots.extend(self.reads.extract_if(|_, read| read.document_id == id)
            .map(|(_, read)| read.snapshot));
        self.revisions.remove(id);
        self.live_pdfs.remove(id);
        // Terminal receipts deliberately survive document removal/re-registration.
        snapshots
    }
    pub(super) fn revision(&mut self, document: &str, version: SnapshotVersion) -> Id {
        if let Some(prior) = self
            .revisions
            .get(document)
            .filter(|prior| prior.version == version)
        {
            return prior.revision.clone();
        }
        let revision = Id(Uuid::new_v4().to_string());
        self.revisions.insert(
            document.into(),
            Revision {
                version,
                revision: revision.clone(),
            },
        );
        revision
    }
}
pub fn contract_error(code: &str, operation: &str) -> ContractError {
    ContractError {
        code: code.into(),
        scope: Scope::Document,
        message_key: format!("error.{}", code.to_ascii_lowercase()),
        retryable: true,
        operation_id: operation.into(),
        detail: None,
    }
}
fn validate<T: Serialize + DeserializeOwned>(value: &T, contract: Contract) -> Result<(), String> {
    if !contract.validate()
        || serde_json::from_value::<T>(
            serde_json::to_value(value).map_err(|_| "IPC_PAYLOAD_INVALID")?,
        )
        .is_err()
    {
        return Err("IPC_PAYLOAD_INVALID".into());
    }
    Ok(())
}
pub(super) fn source(doc: &AuthorizedDocument) -> Result<AuthorizedSnapshotSource, String> {
    snapshot_source(doc, SnapshotKind::document(doc.kind))
}
fn snapshot_source(doc: &AuthorizedDocument, kind: SnapshotKind) -> Result<AuthorizedSnapshotSource, String> {
    AuthorizedSnapshotSource::from_authorized_parent(
        doc.parent.try_clone().map_err(|error| crate::error::io_code(&error, "FILE_FORBIDDEN"))?,
        doc.path.parent().ok_or("FILE_FORBIDDEN")?.to_owned(),
        doc.name.clone(),
        kind,
    )
    .map_err(|e| e.0.into())
}
pub(super) fn disk_version(version: &SnapshotVersion) -> DiskVersion {
    let ns =
        (version.file.modified.0 as i128 * 1_000_000_000 + version.file.modified.1 as i128).max(0);
    DiskVersion {
        size: version.file.size,
        modified_ns: ns.to_string(),
        sha256: version.sha256.clone(),
        identity: version.file.identity,
        change: version.file.changed,
    }
}
impl Candidate {
    fn result(&self) -> ProbeResult {
        ProbeResult::Candidate {
            stamp: self.request.handle.clone(),
            probe_token: self.probe_token.clone(),
            disk_revision: self.disk_revision.clone(),
            identity_changed: self.identity_changed,
            content_sha256: Hash(self.snapshot.version().sha256.clone()),
            expires_in_ms: Counter(
                PROBE_TTL.saturating_sub(self.created.elapsed()).as_millis() as u64
            ),
            lease: self.lease.clone(),
        }
    }
}
impl Broker {
    pub fn start_active_watch(
        &self,
        emit: impl Fn(FileChangeHint) + Send + Sync + 'static,
    ) -> Result<Arc<ActiveFileWatchService>, String> {
        let resolver = self.clone();
        let cleanup = self.clone();
        let service = Arc::new(
            ActiveFileWatchService::new_with_tick(
                move |binding| {
                    let doc = resolver
                        .authorize(&binding.document_id.0, &binding.registration_id.0)
                        .map_err(|_| WatchError("REGISTRATION_EXPIRED"))?;
                    AuthorizedWatchTarget::from_authorized_parent(doc.path, &doc.parent)
                },
                emit,
                move |control| {
                    if let Ok(mut inner) = cleanup.inner.try_lock() {
                        inner
                            .active
                            .cleanup(control.snapshot.as_ref().map(|s| &s.binding));
                    }
                },
            )
            .map_err(|e| e.0.to_owned())?,
        );
        *self.watch.lock().map_err(|_| "INTERNAL")? = Arc::downgrade(&service);
        Ok(service)
    }
    pub(crate) fn watch_service(&self) -> Result<Arc<ActiveFileWatchService>, String> {
        self.watch
            .lock()
            .map_err(|_| "INTERNAL")?
            .upgrade()
            .ok_or("WATCH_UNAVAILABLE".into())
    }
    pub fn set_active_watch(
        &self,
        request: SetActiveWatchRequest,
    ) -> Result<SetWatchResult, String> {
        self.watch_service()?
            .set_active_watch(request)
            .map_err(|e| e.0.into())
    }
    pub fn get_active_watch_state(&self) -> Result<WatchControlState, String> {
        self.watch_service()?
            .get_active_watch_state()
            .map_err(|e| e.0.into())
    }
    pub(super) fn snapshot_storage(&self) -> Result<ImmutableSnapshotStorage, String> {
        let mut slot = self.snapshot_storage.lock().map_err(|_| "INTERNAL")?;
        if let Some(storage) = slot.as_ref() {
            return Ok(storage.clone());
        }
        let parent = Dir::open_ambient_dir(std::env::temp_dir(), cap_std::ambient_authority())
            .map_err(|_| "SNAPSHOT_STORAGE")?;
        let storage = ImmutableSnapshotStorage::create_in(parent, MAX_BACKING_BYTES, MAX_BACKINGS)
            .map_err(|e| e.0.to_owned())?;
        *slot = Some(storage.clone());
        Ok(storage)
    }
    pub(super) fn record_revision(
        &self,
        document: &str,
        file: &File,
        disk: &DiskVersion,
    ) -> Result<Id, String> {
        let version = SnapshotVersion {
            file: FileStamp::of(file).map_err(|_| "FILE_CHANGED")?,
            sha256: disk.sha256.clone(),
        };
        Ok(self
            .inner
            .lock()
            .map_err(|_| "INTERNAL")?
            .active
            .revision(document, version))
    }
    fn current_watch(&self, expected: &WatchHandle) -> Result<WatchSnapshot, String> {
        self.get_active_watch_state()?
            .snapshot
            .filter(|s| &s.binding == expected)
            .ok_or("PROBE_STALE".into())
    }
    pub fn probe_active_document(&self, request: ProbeRequest) -> Result<ProbeResult, String> {
        validate(&request, Contract::ProbeRequest(request.clone()))?;
        let gate = self.document_gate(&request.handle.document_id.0)?;
        let _guard = gate.lock().map_err(|_| "INTERNAL")?;
        self.current_watch(&request.handle)?;
        let doc = self.authorize(
            &request.handle.document_id.0,
            &request.handle.registration_id.0,
        )?;
        // A background probe must never opt a small document into a full large preview.
        let large = doc.kind == "html" && self.inner.lock().map_err(|_| "INTERNAL")?
            .active.revisions.get(&doc.id).is_some_and(|prior| {
                prior.version.file.size > MAX_HTML_EDIT
                    && request.displayed_disk_revision.as_ref() == Some(&prior.revision)
            });
        let kind = if large { SnapshotKind::LargeHtml } else { SnapshotKind::document(doc.kind) };
        let prepared_source = match snapshot_source(&doc, kind) {
            Ok(source) => Arc::new(source),
            Err(code) => {
                return Ok(ProbeResult::Unavailable {
                    stamp: request.handle.clone(),
                    error: contract_error(&code, &request.request_id.0),
                })
            }
        };
        let (created, cancel) = {
            let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
            inner.active.cleanup(Some(&request.handle));
            if let Some(candidate) = inner.active.candidate.as_ref() {
                if candidate.request.request_id == request.request_id {
                    if serde_json::to_value(&candidate.request).ok()
                        != serde_json::to_value(&request).ok()
                    {
                        return Err("OPERATION_REUSED".into());
                    }
                    return Ok(candidate.result());
                }
                return Err("PROBE_LIMIT".into());
            }
            if inner.active.preparing.is_some() {
                return Err("PROBE_LIMIT".into());
            }
            let created = Instant::now();
            let cancel = Arc::new(AtomicBool::new(false));
            inner.active.preparing = Some(Preparation {
                request: request.clone(),
                created,
                cancel: cancel.clone(),
            });
            (created, cancel)
        };
        let captured = self.snapshot_storage().and_then(|storage| {
            storage
                .capture(&prepared_source, &cancel)
                .map(Arc::new)
                .map_err(|e| e.0.into())
        });
        // HTML can cross the edit limit in either direction. Only re-enable
        // editing when the live file still matches this immutable candidate.
        let writable = captured
            .as_ref()
            .ok()
            .filter(|_| doc.kind == "html" || cfg!(windows) && doc.kind != "pdf")
            .and_then(|snapshot| {
                if snapshot.byte_length() > doc.edit_limit() {
                    return Some(false);
                }
                let file = doc.open().ok()?;
                let stamp = FileStamp::of(&file).ok()?;
                (stamp == snapshot.version().file).then(|| doc.writable(&file))
            });
        let current = self.current_watch(&request.handle);
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        let valid = inner.active.preparing.as_ref().is_some_and(|p| {
            p.request.request_id == request.request_id && !p.cancel.load(Ordering::Acquire)
        });
        if valid {
            inner.active.preparing.take();
        }
        if !valid || current.is_err() || created.elapsed() >= PROBE_TTL {
            return Err("PROBE_STALE".into());
        }
        Self::check_text_owner(
            &inner,
            &request.handle.document_id.0,
            &request.handle.registration_id.0,
        )?;
        let snapshot = match captured {
            Ok(snapshot) => snapshot,
            Err(code) => {
                return Ok(ProbeResult::Unavailable {
                    stamp: request.handle,
                    error: contract_error(&code, &request.request_id.0),
                })
            }
        };
        let document = inner
            .documents
            .get(&request.handle.document_id.0)
            .ok_or("DOCUMENT_NOT_REGISTERED")?;
        let identity_changed = document.identity != snapshot.version().file.identity;
        let equal_displayed_bytes = inner
            .active
            .revisions
            .get(&request.handle.document_id.0)
            .is_some_and(|prior| {
                request.displayed_disk_revision.as_ref() == Some(&prior.revision)
                    && prior.version.file.identity == snapshot.version().file.identity
                    && prior.version.sha256 == snapshot.version().sha256
            });
        let revision = inner
            .active
            .revision(&request.handle.document_id.0, snapshot.version().clone());
        if !identity_changed
            && !request.force_candidate
            && (request.displayed_disk_revision.as_ref() == Some(&revision)
                || equal_displayed_bytes)
        {
            return Ok(ProbeResult::Unchanged {
                stamp: request.handle,
                disk_revision: revision,
                writable,
            });
        }
        let lease = ProbeLease {
            kind: if doc.kind == "pdf" {
                LeaseKind::Pdf
            } else {
                LeaseKind::Text
            },
            read_token: Id(Uuid::new_v4().to_string()),
            base_version: if doc.kind == "pdf" {
                None
            } else {
                Some(Id(Uuid::new_v4().to_string()))
            },
            generation: request.generation.clone(),
            byte_length: Counter(snapshot.byte_length()),
            writable,
        };
        let candidate = Candidate {
            request,
            probe_token: Id(Uuid::new_v4().to_string()),
            disk_revision: revision,
            lease: lease.clone(),
            snapshot: snapshot.clone(),
            source: prepared_source,
            created,
            identity_changed,
        };
        inner.active.reads.insert(
            lease.read_token.0.clone(),
            SnapshotRead {
                document_id: candidate.request.handle.document_id.0.clone(),
                snapshot,
            },
        );
        let result = candidate.result();
        inner.active.candidate = Some(candidate);
        Ok(result)
    }
    fn fail_probe_ticket(&self, ticket: &ReceiptTicket, code: &str, operation: &str) {
        if let Ok(mut inner) = self.inner.lock() {
            let _ = inner
                .active
                .receipts
                .fail_probe(ticket, contract_error(code, operation));
        }
    }
    pub fn adopt_document_probe(
        &self,
        request: AdoptProbeRequest,
    ) -> Result<AdoptProbeResult, String> {
        validate(&request, Contract::Adopt(request.clone()))?;
        let ticket = {
            let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
            match inner
                .active
                .receipts
                .begin_adopt(&request)
                .map_err(|e| e.0.to_owned())?
            {
                ProbeBegin::Reserved(ticket) => Arc::new(ticket),
                ProbeBegin::Result(result) => {
                    return match *result {
                        ProbeOperationResult::Adopted { result, .. } => Ok(result),
                        ProbeOperationResult::Failed { error, .. } => Err(error.code),
                        _ => Err("OPERATION_PENDING".into()),
                    }
                }
            }
        };
        let result = self.adopt_reserved(&request, ticket.clone());
        if let Err(code) = &result {
            self.fail_probe_ticket(&ticket, code, &request.operation_id.0);
        }
        result
    }
    fn adopt_reserved(
        &self,
        request: &AdoptProbeRequest,
        ticket: Arc<ReceiptTicket>,
    ) -> Result<AdoptProbeResult, String> {
        let candidate = self
            .inner
            .lock()
            .map_err(|_| "INTERNAL")?
            .active
            .candidate
            .as_ref()
            .filter(|p| {
                p.probe_token == request.probe_token
                    && p.request.handle == request.expected
                    && p.disk_revision == request.disk_revision
                    && p.created.elapsed() < PROBE_TTL
            })
            .cloned()
            .ok_or("PROBE_STALE")?;
        candidate
            .snapshot
            .revalidate(&candidate.source, &AtomicBool::new(false))
            .map_err(|e| e.0.to_owned())?;
        let gate = self.document_gate(&request.expected.document_id.0)?;
        let _guard = gate.lock().map_err(|_| "INTERNAL")?;
        if self.document_save_pending(&request.expected.document_id.0)? {
            return Err("SAVE_BUSY".into());
        }
        candidate
            .source
            .verify_current(&candidate.snapshot.version().file)
            .map_err(|e| e.0.to_owned())?;
        let next_registration = if candidate.identity_changed {
            Id(Uuid::new_v4().to_string())
        } else {
            request.expected.registration_id.clone()
        };
        let broker = self.clone();
        let captured = candidate.clone();
        let original = request.clone();
        let result = self
            .watch_service()?
            .commit_probe_adoption(
                request.clone(),
                next_registration,
                candidate.lease.clone(),
                move |result| {
                    captured
                        .source
                        .verify_current(&captured.snapshot.version().file)
                        .map_err(|e| WatchError(e.0))?;
                    let mut inner = broker.inner.lock().map_err(|_| WatchError("INTERNAL"))?;
                    let Inner {
                        documents,
                        text,
                        active,
                        ..
                    } = &mut *inner;
                    let document = documents
                        .get_mut(&original.expected.document_id.0)
                        .filter(|d| d.registration_id == original.expected.registration_id.0)
                        .ok_or(WatchError("REGISTRATION_EXPIRED"))?;
                    if active.candidate.as_ref().is_none_or(|p| {
                        p.probe_token != captured.probe_token || p.created.elapsed() >= PROBE_TTL
                    }) {
                        return Err(WatchError("PROBE_STALE"));
                    }
                    if let Some(old) = original.transfer_baseline.as_ref() {
                        if old.previous_registration_id != original.expected.registration_id
                            || text.bases.get(&old.base_version.0).is_none_or(|b| {
                                b.document_id != original.expected.document_id.0
                                    || b.owner != old.previous_registration_id.0
                                    || !b.retained
                            })
                        {
                            return Err(WatchError("BASE_EXPIRED"));
                        }
                    }
                    if captured.lease.base_version.is_some() && text.bases.len() >= 512 {
                        return Err(WatchError("BASE_LIMIT"));
                    }
                    let receipt = active
                        .receipts
                        .commit_adopt(&ticket, result.clone(), || {
                            if let Some(old) = original.transfer_baseline.as_ref() {
                                // Validated above; no changes precede this transaction.
                                text.bases
                                    .get_mut(&old.base_version.0)
                                    .expect("validated baseline")
                                    .owner = result.binding.registration_id.0.clone();
                            }
                            if let Some(base) = captured.lease.base_version.as_ref() {
                                text.bases.insert(
                                    base.0.clone(),
                                    Baseline {
                                        document_id: original.expected.document_id.0.clone(),
                                        owner: result.binding.registration_id.0.clone(),
                                        version: disk_version(captured.snapshot.version()),
                                        retained: true,
                                    },
                                );
                            }
                            document.registration_id = result.binding.registration_id.0.clone();
                            document.identity = captured.snapshot.version().file.identity;
                            active.candidate.take();
                            Ok(())
                        })
                        .map_err(|e| WatchError(e.0))?;
                    if !matches!(receipt, ProbeOperationResult::Adopted { .. }) {
                        return Err(WatchError("PROBE_STALE"));
                    }
                    Ok(())
                },
            )
            .map_err(|e| e.0.to_owned())?;
        // Only adopted PDFs enter history. Probes can be rejected or superseded.
        if matches!(candidate.lease.kind, LeaseKind::Pdf) && self.history.is_some() {
            let binding = &result.binding;
            if let Ok(doc) = self.authorize(&binding.document_id.0, &binding.registration_id.0) {
                self.observe_pdf(&doc, &candidate.snapshot, &result.disk_revision.0);
            }
        }
        Ok(result)
    }
    pub fn release_document_probe(
        &self,
        request: ReleaseProbeRequest,
    ) -> Result<ProbeOperationResult, String> {
        validate(&request, Contract::Release(request.clone()))?;
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        let active = &mut inner.active;
        let ticket = match active
            .receipts
            .begin_release(&request)
            .map_err(|e| e.0.to_owned())?
        {
            ProbeBegin::Reserved(ticket) => ticket,
            ProbeBegin::Result(result) => return Ok(*result),
        };
        if active.candidate.as_ref().is_some_and(|p| {
            p.probe_token == request.probe_token
                && p.request.handle.document_id != request.document_id
        }) {
            return active
                .receipts
                .fail_probe(
                    &ticket,
                    contract_error("OPERATION_FORBIDDEN", &request.operation_id.0),
                )
                .map_err(|e| e.0.into());
        }
        active
            .receipts
            .commit_release(&ticket, || {
                if active
                    .candidate
                    .as_ref()
                    .is_some_and(|p| p.probe_token == request.probe_token)
                {
                    if let Some(candidate) = active.candidate.take() {
                        active.reads.remove(&candidate.lease.read_token.0);
                    }
                }
                // Adopted candidates are gone. Their read/base resources belong to
                // TextSession/RendererHost and a late release is deliberately inert.
                Ok(())
            })
            .map_err(|e| e.0.into())
    }
    pub fn get_document_probe_result(
        &self,
        request: OperationQuery,
    ) -> Result<ProbeOperationResult, String> {
        self.inner
            .lock()
            .map_err(|_| "INTERNAL")?
            .active
            .receipts
            .query_probe(&request)
            .map_err(|e| e.0.into())
    }
    pub fn transfer_text_baseline_v03(
        &self,
        request: TransferBaselineRequest,
    ) -> Result<TransferBaselineResult, String> {
        validate(&request, Contract::TransferBaseline(request.clone()))?;
        let ticket = {
            let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
            match inner
                .active
                .receipts
                .begin_transfer(&request)
                .map_err(|e| e.0.to_owned())?
            {
                TransferBegin::Reserved(ticket) => ticket,
                TransferBegin::Result(result) => return Ok(result),
            }
        };
        let gate = self.document_gate(&request.document_id.0)?;
        let _guard = gate.lock().map_err(|_| "INTERNAL")?;
        if self.document_save_pending(&request.document_id.0)? {
            return self
                .inner
                .lock()
                .map_err(|_| "INTERNAL")?
                .active
                .receipts
                .fail_transfer(
                    &ticket,
                    contract_error("SAVE_BUSY", &request.operation_id.0),
                )
                .map_err(|e| e.0.into());
        }
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        let Inner {
            documents,
            text,
            active,
            ..
        } = &mut *inner;
        let valid = documents
            .get(&request.document_id.0)
            .is_some_and(|d| d.registration_id == request.registration_id.0)
            && text.bases.get(&request.base_version.0).is_some_and(|b| {
                b.document_id == request.document_id.0
                    && b.owner == request.previous_registration_id.0
                    && b.retained
            });
        if !valid {
            return active
                .receipts
                .fail_transfer(
                    &ticket,
                    contract_error("BASE_EXPIRED", &request.operation_id.0),
                )
                .map_err(|e| e.0.into());
        }
        active
            .receipts
            .commit_transfer(&ticket, || {
                text.bases
                    .get_mut(&request.base_version.0)
                    .expect("validated baseline")
                    .owner = request.registration_id.0;
                Ok(())
            })
            .map_err(|e| e.0.into())
    }
    pub fn get_text_baseline_transfer_result(
        &self,
        request: OperationQuery,
    ) -> Result<TransferBaselineResult, String> {
        self.inner
            .lock()
            .map_err(|_| "INTERNAL")?
            .active
            .receipts
            .query_transfer(&request)
            .map_err(|e| e.0.into())
    }
    pub fn get_text_baseline_owner(
        &self,
        request: BaselineOwnerQuery,
    ) -> Result<BaselineOwnerState, String> {
        validate(&request, Contract::BaselineOwnerQuery(request.clone()))?;
        let inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        let base = inner.text.bases.get(&request.base_version.0);
        if base.is_some_and(|b| b.document_id != request.document_id.0) {
            return Err("OPERATION_FORBIDDEN".into());
        }
        Ok(BaselineOwnerState {
            document_id: request.document_id,
            base_version: request.base_version,
            owner_registration_id: base.map(|b| Id(b.owner.clone())),
        })
    }
}
