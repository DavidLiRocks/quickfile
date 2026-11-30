use crate::{broker::Broker, error::ReaderError};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

const MAX_SESSION_BYTES: u64 = 16 * 1024 * 1024;
const MAX_SAFE: u64 = 9_007_199_254_740_991;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Anchor {
    id: Option<String>,
    ratio: f64,
    fallback_ratio: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(tag = "mode", rename_all = "kebab-case", deny_unknown_fields)]
pub enum Zoom {
    FitWidth,
    Fixed { value: f64 },
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ViewState {
    Pdf {
        page: u64,
        page_ratio: f64,
        zoom: Zoom,
    },
    Markdown {
        source_line: u64,
        source_line_ratio: f64,
        source_x: f64,
        preview: Anchor,
        preview_x: f64,
        driver: String,
        sync_enabled: bool,
        split_ratio: f64,
    },
    Html {
        anchor: Anchor,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Layout {
    sidebar_visible: bool,
    outline_visible: bool,
    window_width: f64,
    window_height: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Fingerprint {
    size: u64,
    modified_ms: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionDocument {
    pub id: String,
    pub file_ref: Option<String>,
    pub kind: String,
    pinned_at: Option<f64>,
    pin_order: Option<u64>,
    last_activated_at: f64,
    last_activated_order: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    fingerprint: Option<Fingerprint>,
    view_state: ViewState,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionSnapshot {
    schema_version: u32,
    pub revision: u64,
    pub active_document_id: Option<String>,
    pub documents: Vec<SessionDocument>,
    layout: Layout,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DiskDocument {
    id: String,
    path: PathBuf,
    kind: String,
    pinned_at: Option<f64>,
    pin_order: Option<u64>,
    last_activated_at: f64,
    last_activated_order: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    fingerprint: Option<Fingerprint>,
    view_state: ViewState,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DiskSnapshot {
    schema_version: u32,
    revision: u64,
    active_document_id: Option<String>,
    documents: Vec<DiskDocument>,
    layout: Layout,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoredReference {
    id: String,
    file_ref: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    registration_id: Option<String>,
    display_name: String,
    display_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<ReaderError>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    pub snapshot: SessionSnapshot,
    references: Vec<RestoredReference>,
    #[serde(skip_serializing_if = "Option::is_none")]
    warning: Option<ReaderError>,
}

struct Inner {
    revision: u64,
    restored: bool,
    writable: bool,
    last_content: Option<Vec<u8>>,
}
pub struct SessionStore {
    root: PathBuf,
    inner: Mutex<Inner>,
}

impl SessionSnapshot {
    pub fn empty() -> Self {
        Self {
            schema_version: 1,
            revision: 0,
            active_document_id: None,
            documents: Vec::new(),
            layout: Layout {
                sidebar_visible: true,
                outline_visible: true,
                window_width: 1180.0,
                window_height: 800.0,
            },
        }
    }
    fn validate(&mut self) -> Result<(), String> {
        if self.schema_version != 1 {
            return Err("SESSION_VERSION".into());
        }
        if self.revision > MAX_SAFE {
            return Err("SESSION_CORRUPT".into());
        }
        let mut ids = HashSet::new();
        for doc in &mut self.documents {
            if !valid_id(&doc.id)
                || !ids.insert(doc.id.clone())
                || doc.last_activated_order > MAX_SAFE
                || !finite_nonnegative(doc.last_activated_at)
                || doc.pinned_at.is_some_and(|at| !finite_nonnegative(at))
                || doc
                    .pin_order
                    .is_some_and(|order| order == 0 || order > MAX_SAFE)
                || (doc.pinned_at.is_none() && doc.pin_order.is_some())
                || doc.file_ref.as_ref().is_some_and(|value| !valid_id(value))
            {
                return Err("SESSION_CORRUPT".into());
            }
            if let Some(fp) = &doc.fingerprint {
                if fp.size > MAX_SAFE || !fp.modified_ms.is_finite() {
                    return Err("SESSION_CORRUPT".into());
                }
            }
            match (&doc.kind[..], &mut doc.view_state) {
                (
                    "pdf",
                    ViewState::Pdf {
                        page,
                        page_ratio,
                        zoom,
                    },
                ) => {
                    if *page == 0 || *page > MAX_SAFE {
                        return Err("SESSION_CORRUPT".into());
                    }
                    *page = (*page).min(1000);
                    ratio(page_ratio)?;
                    if let Zoom::Fixed { value } = zoom {
                        if !value.is_finite() {
                            return Err("SESSION_CORRUPT".into());
                        }
                        *value = value.clamp(0.5, 2.0);
                    }
                }
                (
                    "markdown",
                    ViewState::Markdown {
                        source_line,
                        source_line_ratio,
                        source_x,
                        preview,
                        preview_x,
                        driver,
                        split_ratio,
                        ..
                    },
                ) => {
                    if *source_line > MAX_SAFE
                        || !finite_nonnegative(*source_x)
                        || !finite_nonnegative(*preview_x)
                        || !matches!(driver.as_str(), "source" | "preview")
                    {
                        return Err("SESSION_CORRUPT".into());
                    }
                    *source_line = (*source_line).min(49_999);
                    ratio(source_line_ratio)?;
                    ratio(split_ratio)?;
                    validate_anchor(preview)?;
                }
                ("html", ViewState::Html { anchor }) => validate_anchor(anchor)?,
                _ => return Err("SESSION_CORRUPT".into()),
            }
        }
        if self
            .active_document_id
            .as_ref()
            .is_some_and(|id| !ids.contains(id))
            || (!self.documents.is_empty() && self.active_document_id.is_none())
        {
            return Err("SESSION_CORRUPT".into());
        }
        if !self.layout.window_width.is_finite() || !self.layout.window_height.is_finite() {
            return Err("SESSION_CORRUPT".into());
        }
        self.layout.window_width = self.layout.window_width.max(800.0);
        self.layout.window_height = self.layout.window_height.max(560.0);
        if self
            .documents
            .iter()
            .any(|doc| doc.pinned_at.is_some() && doc.pin_order.is_none())
        {
            let mut pins: Vec<_> = self
                .documents
                .iter()
                .filter(|doc| doc.pinned_at.is_some())
                .map(|doc| (doc.id.clone(), doc.pinned_at.unwrap()))
                .collect();
            pins.sort_by(|a, b| a.1.total_cmp(&b.1).then(a.0.cmp(&b.0)));
            for doc in &mut self.documents {
                if let Some(index) = pins.iter().position(|pin| pin.0 == doc.id) {
                    doc.pin_order = Some(index as u64 + 1);
                }
            }
        }
        Ok(())
    }
}

fn valid_id(value: &str) -> bool {
    !value.is_empty() && !value.contains('\0')
}
fn finite_nonnegative(value: f64) -> bool {
    value.is_finite() && value >= 0.0
}
fn ratio(value: &mut f64) -> Result<(), String> {
    if !value.is_finite() {
        return Err("SESSION_CORRUPT".into());
    }
    *value = value.clamp(0.0, 1.0);
    Ok(())
}
fn validate_anchor(anchor: &mut Anchor) -> Result<(), String> {
    if anchor.id.as_ref().is_some_and(|id| !valid_id(id)) {
        return Err("SESSION_CORRUPT".into());
    }
    ratio(&mut anchor.ratio)?;
    ratio(&mut anchor.fallback_ratio)
}

pub fn identity_salt(root: &Path) -> Result<Vec<u8>, String> {
    fs::create_dir_all(root).map_err(|_| "SESSION_WRITE_FAILED")?;
    let path = root.join("identity-salt-v1");
    match fs::read(&path) {
        Ok(bytes) if bytes.len() == 32 => return Ok(bytes),
        Ok(_) => return Err("SESSION_CORRUPT".into()),
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
            return Err("SESSION_WRITE_FAILED".into())
        }
        Err(_) => {}
    }
    let bytes = [
        Uuid::new_v4().as_bytes().as_slice(),
        Uuid::new_v4().as_bytes().as_slice(),
    ]
    .concat();
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path).map_err(|_| "SESSION_WRITE_FAILED")?;
    file.write_all(&bytes)
        .and_then(|()| file.sync_all())
        .map_err(|_| "SESSION_WRITE_FAILED")?;
    Ok(bytes)
}

impl SessionStore {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            inner: Mutex::new(Inner {
                revision: 0,
                restored: false,
                writable: true,
                last_content: None,
            }),
        }
    }
    fn target(&self) -> PathBuf {
        self.root.join("session-v1.json")
    }

    pub fn restore(&self, broker: &Broker) -> Result<RestoreResult, String> {
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        if inner.restored {
            return Err("SESSION_ALREADY_RESTORED".into());
        }
        let loaded = self.read_disk(broker);
        let disk = match loaded {
            Ok(value) => value,
            Err(code) => {
                let timestamp = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis();
                let backup = self.root.join(format!(
                    "session-v1.corrupt-{timestamp}-{}.json",
                    Uuid::new_v4()
                ));
                if fs::rename(self.target(), backup).is_err() {
                    inner.writable = false;
                }
                inner.restored = true;
                return Ok(RestoreResult {
                    snapshot: SessionSnapshot::empty(),
                    references: Vec::new(),
                    warning: Some(ReaderError::new(&code, "session", "session-restore")),
                });
            }
        };
        let Some(disk) = disk else {
            inner.restored = true;
            return Ok(RestoreResult {
                snapshot: SessionSnapshot::empty(),
                references: Vec::new(),
                warning: None,
            });
        };
        let paths: Vec<_> = disk
            .documents
            .iter()
            .map(|doc| (doc.id.clone(), doc.path.clone(), doc.kind.clone()))
            .collect();
        let documents = disk
            .documents
            .into_iter()
            .map(|doc| SessionDocument {
                id: doc.id,
                file_ref: None,
                kind: doc.kind,
                pinned_at: doc.pinned_at,
                pin_order: doc.pin_order,
                last_activated_at: doc.last_activated_at,
                last_activated_order: doc.last_activated_order,
                fingerprint: doc.fingerprint,
                view_state: doc.view_state,
            })
            .collect();
        let mut snapshot = SessionSnapshot {
            schema_version: disk.schema_version,
            revision: disk.revision,
            active_document_id: disk.active_document_id,
            documents,
            layout: disk.layout,
        };
        snapshot.validate()?;
        // Validate the whole disk file before registering a single reference.
        for (id, path, _) in &paths {
            if broker.identity(path) != *id {
                return Err("SESSION_CORRUPT".into());
            }
        }
        let mut references = Vec::new();
        for (doc, (_, path, kind)) in snapshot.documents.iter_mut().zip(paths) {
            let (file_ref, registration_id, error) =
                match broker.restore_binding(&doc.id, &path, &kind) {
                    Ok(binding) => (Some(binding.file_ref), Some(binding.registration_id), None),
                    Err(code) => {
                        broker.reserve_missing(&doc.id, &path, &kind)?;
                        (
                            None,
                            None,
                            Some(ReaderError::new(&code, "document", "session-restore")),
                        )
                    }
                };
            doc.file_ref.clone_from(&file_ref);
            references.push(RestoredReference {
                id: doc.id.clone(),
                file_ref,
                registration_id,
                display_name: path
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
                display_path: path.to_string_lossy().into_owned(),
                error,
            });
        }
        inner.revision = snapshot.revision;
        inner.restored = true;
        Ok(RestoreResult {
            snapshot,
            references,
            warning: None,
        })
    }

    fn read_disk(&self, broker: &Broker) -> Result<Option<DiskSnapshot>, String> {
        let mut file = match File::open(self.target()) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err("SESSION_CORRUPT".into()),
        };
        if file.metadata().map_err(|_| "SESSION_CORRUPT")?.len() > MAX_SESSION_BYTES {
            return Err("SESSION_CORRUPT".into());
        }
        let mut bytes = Vec::new();
        (&mut file)
            .take(MAX_SESSION_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "SESSION_CORRUPT")?;
        if bytes.len() as u64 > MAX_SESSION_BYTES {
            return Err("SESSION_CORRUPT".into());
        }
        let value: serde_json::Value =
            serde_json::from_slice(&bytes).map_err(|_| "SESSION_CORRUPT")?;
        if value
            .get("schemaVersion")
            .and_then(serde_json::Value::as_u64)
            != Some(1)
        {
            return Err("SESSION_VERSION".into());
        }
        let disk: DiskSnapshot = serde_json::from_value(value).map_err(|_| "SESSION_CORRUPT")?;
        for doc in &disk.documents {
            if !doc.path.is_absolute() || broker.identity(&doc.path) != doc.id {
                return Err("SESSION_CORRUPT".into());
            }
        }
        // Validate runtime fields here so every malformed file takes the backup path.
        let mut probe = SessionSnapshot {
            schema_version: disk.schema_version,
            revision: disk.revision,
            active_document_id: disk.active_document_id.clone(),
            layout: disk.layout.clone(),
            documents: disk
                .documents
                .iter()
                .map(|doc| SessionDocument {
                    id: doc.id.clone(),
                    file_ref: None,
                    kind: doc.kind.clone(),
                    pinned_at: doc.pinned_at,
                    pin_order: doc.pin_order,
                    last_activated_at: doc.last_activated_at,
                    last_activated_order: doc.last_activated_order,
                    fingerprint: doc.fingerprint.clone(),
                    view_state: doc.view_state.clone(),
                })
                .collect(),
        };
        probe.validate()?;
        Ok(Some(disk))
    }

    pub fn save(&self, broker: &Broker, mut snapshot: SessionSnapshot) -> Result<u64, String> {
        snapshot.validate()?;
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        if !inner.restored || !inner.writable {
            return Err("SESSION_WRITE_FAILED".into());
        }
        if snapshot.revision < inner.revision || snapshot.revision == 0 {
            return Err("SESSION_REVISION".into());
        }
        let documents = snapshot
            .documents
            .into_iter()
            .map(|doc| {
                let path = broker.binding_path(&doc.id, doc.file_ref.as_deref(), &doc.kind)?;
                Ok(DiskDocument {
                    id: doc.id,
                    path,
                    kind: doc.kind,
                    pinned_at: doc.pinned_at,
                    pin_order: doc.pin_order,
                    last_activated_at: doc.last_activated_at,
                    last_activated_order: doc.last_activated_order,
                    fingerprint: doc.fingerprint,
                    view_state: doc.view_state,
                })
            })
            .collect::<Result<Vec<_>, String>>()?;
        let disk = DiskSnapshot {
            schema_version: 1,
            revision: snapshot.revision,
            active_document_id: snapshot.active_document_id,
            documents,
            layout: snapshot.layout,
        };
        let content = serde_json::to_vec(&disk).map_err(|_| "SESSION_WRITE_FAILED")?;
        if content.len() as u64 > MAX_SESSION_BYTES {
            return Err("SESSION_WRITE_FAILED".into());
        }
        if disk.revision == inner.revision {
            return if inner.last_content.as_ref() == Some(&content) {
                Ok(inner.revision)
            } else {
                Err("SESSION_REVISION".into())
            };
        }
        atomic_write(&self.target(), &content)?;
        inner.revision = disk.revision;
        inner.last_content = Some(content);
        Ok(inner.revision)
    }
}

fn atomic_write(target: &Path, content: &[u8]) -> Result<(), String> {
    let root = target.parent().ok_or("SESSION_WRITE_FAILED")?;
    fs::create_dir_all(root).map_err(|_| "SESSION_WRITE_FAILED")?;
    let temporary = root.join(format!(".session-{}.tmp", Uuid::new_v4()));
    let result = (|| {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temporary)?;
        file.write_all(content)?;
        file.sync_all()?;
        fs::rename(&temporary, target)?;
        File::open(root)?.sync_all()
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result.map_err(|_| "SESSION_WRITE_FAILED".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::Arc;

    fn root() -> PathBuf {
        let root = std::env::temp_dir().join(format!("fast-file-session-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        root
    }
    fn document(root: &Path, broker: &Broker) -> SessionSnapshot {
        let path = root.join("sample.md");
        fs::write(&path, b"# document").unwrap();
        let binding = broker.register_document(&path).unwrap();
        serde_json::from_value(json!({
            "schemaVersion": 1, "revision": 1, "activeDocumentId": binding.id,
            "documents": [{
                "id": binding.id, "fileRef": binding.file_ref, "kind": "markdown",
                "pinnedAt": 10.0, "pinOrder": 1, "lastActivatedAt": 20.0, "lastActivatedOrder": 5,
                "viewState": { "kind": "markdown", "sourceLine": 12, "sourceLineRatio": 0.2, "sourceX": 7.0,
                    "preview": { "id": "heading", "ratio": 0.3, "fallbackRatio": 0.4 }, "previewX": 8.0,
                    "driver": "preview", "syncEnabled": false, "splitRatio": 0.6 }
            }],
            "layout": { "sidebarVisible": false, "outlineVisible": true, "windowWidth": 1180.0, "windowHeight": 800.0 }
        })).unwrap()
    }

    #[test]
    fn real_disk_round_trip_reissues_references_and_retains_missing_then_closes() {
        let root = root();
        let salt = identity_salt(&root).unwrap();
        assert_eq!(salt, identity_salt(&root).unwrap());
        let broker = Broker::with_salt(salt.clone());
        let store = SessionStore::new(root.clone());
        assert!(store
            .restore(&broker)
            .unwrap()
            .snapshot
            .documents
            .is_empty());
        let mut snapshot = document(&root, &broker);
        let original_ref = snapshot.documents[0].file_ref.clone();
        assert_eq!(store.save(&broker, snapshot.clone()).unwrap(), 1);
        let disk = fs::read_to_string(store.target()).unwrap();
        assert!(!disk.contains("fileRef") && !disk.contains("readToken"));
        let next_broker = Broker::with_salt(salt.clone());
        let next_store = SessionStore::new(root.clone());
        let restored = next_store.restore(&next_broker).unwrap();
        assert_ne!(restored.snapshot.documents[0].file_ref, original_ref);
        assert_eq!(
            restored.snapshot.documents[0].view_state,
            snapshot.documents[0].view_state
        );
        assert_eq!(restored.snapshot.documents[0].pinned_at, Some(10.0));
        fs::remove_file(root.join("sample.md")).unwrap();
        let missing_broker = Broker::with_salt(salt);
        let missing_store = SessionStore::new(root.clone());
        let missing = missing_store.restore(&missing_broker).unwrap();
        assert!(missing.snapshot.documents[0].file_ref.is_none());
        assert_eq!(
            missing.references[0].error.as_ref().unwrap().code,
            "FILE_NOT_FOUND"
        );
        snapshot = missing.snapshot;
        snapshot.revision = 2;
        assert_eq!(
            missing_store
                .save(&missing_broker, snapshot.clone())
                .unwrap(),
            2
        );
        snapshot.documents.clear();
        snapshot.active_document_id = None;
        snapshot.revision = 3;
        assert_eq!(missing_store.save(&missing_broker, snapshot).unwrap(), 3);
        assert!(!fs::read_to_string(missing_store.target())
            .unwrap()
            .contains("sample.md"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn low_revision_and_forged_reference_cannot_replace_committed_session() {
        let root = root();
        let broker = Broker::with_salt(vec![9; 32]);
        let store = SessionStore::new(root.clone());
        store.restore(&broker).unwrap();
        let mut snapshot = document(&root, &broker);
        snapshot.revision = 2;
        store.save(&broker, snapshot.clone()).unwrap();
        let committed = fs::read(store.target()).unwrap();
        snapshot.revision = 1;
        assert_eq!(
            store.save(&broker, snapshot.clone()).unwrap_err(),
            "SESSION_REVISION"
        );
        snapshot.revision = 3;
        snapshot.documents[0].file_ref = Some("forged-reference".into());
        assert_eq!(
            store.save(&broker, snapshot).unwrap_err(),
            "DOCUMENT_NOT_REGISTERED"
        );
        assert_eq!(committed, fs::read(store.target()).unwrap());
        assert!(serde_json::from_value::<SessionSnapshot>(
            json!({ "schemaVersion": 1, "path": "/etc/passwd" })
        )
        .is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn single_writer_concurrent_saves_never_regress_disk_revision() {
        let root = root();
        let broker = Arc::new(Broker::with_salt(vec![8; 32]));
        let store = Arc::new(SessionStore::new(root.clone()));
        store.restore(&broker).unwrap();
        let snapshot = document(&root, &broker);
        let barrier = Arc::new(std::sync::Barrier::new(2));
        let threads: Vec<_> = [1, 2]
            .into_iter()
            .map(|revision| {
                let (broker, store, barrier, mut snapshot) = (
                    broker.clone(),
                    store.clone(),
                    barrier.clone(),
                    snapshot.clone(),
                );
                std::thread::spawn(move || {
                    snapshot.revision = revision;
                    barrier.wait();
                    store.save(&broker, snapshot)
                })
            })
            .collect();
        for thread in threads {
            let _ = thread.join().unwrap();
        }
        let disk: DiskSnapshot =
            serde_json::from_slice(&fs::read(store.target()).unwrap()).unwrap();
        assert_eq!(disk.revision, 2);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn corrupt_unknown_and_partial_sessions_are_backed_up_without_overwrite() {
        let root = root();
        for bytes in [b"{partial".as_slice(), br#"{"schemaVersion":99}"#, br#"{"schemaVersion":1,"revision":1,"documents":[],"activeDocumentId":null,"layout":{"sidebarVisible":true,"outlineVisible":false,"windowWidth":800,"windowHeight":600},"body":"injected"}"#] {
            fs::write(root.join("session-v1.json"), bytes).unwrap();
            let store = SessionStore::new(root.clone());
            let restored = store.restore(&Broker::with_salt(vec![1; 32])).unwrap();
            assert!(restored.snapshot.documents.is_empty() && restored.warning.is_some());
            assert!(!store.target().exists());
            assert!(fs::read_dir(&root).unwrap().flatten().any(|entry| fs::read(entry.path()).is_ok_and(|data| data == bytes)));
        }
        assert_eq!(fs::read_dir(&root).unwrap().count(), 3);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn failed_atomic_replace_is_not_acknowledged_and_can_retry() {
        let root = root();
        let broker = Broker::with_salt(vec![5; 32]);
        let store = SessionStore::new(root.clone());
        store.restore(&broker).unwrap();
        let snapshot = document(&root, &broker);
        fs::create_dir(store.target()).unwrap();
        assert_eq!(
            store.save(&broker, snapshot.clone()).unwrap_err(),
            "SESSION_WRITE_FAILED"
        );
        assert_eq!(store.inner.lock().unwrap().revision, 0);
        assert!(!fs::read_dir(&root)
            .unwrap()
            .flatten()
            .any(|entry| entry.file_name().to_string_lossy().ends_with(".tmp")));
        fs::remove_dir(store.target()).unwrap();
        assert_eq!(store.save(&broker, snapshot).unwrap(), 1);
        fs::remove_dir_all(root).unwrap();
    }
}
