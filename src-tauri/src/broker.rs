#[cfg(unix)]
use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::{Dir, OpenOptions};
#[cfg(unix)]
use cap_std::ambient_authority;
use crate::native_fs::{self, FileIdentity};
use serde::Serialize;
use std::{
    collections::HashMap,
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::Mutex,
    time::UNIX_EPOCH,
};
use uuid::Uuid;
#[path = "links.rs"]
mod links;
#[path = "registry.rs"]
mod registry;
#[path = "resources.rs"]
mod resources;
#[path = "share_file.rs"]
mod share_file;
pub use links::LinkDescriptor;
pub use registry::{RegisteredDto, RegistrationBatch};
#[cfg(test)]
pub use registry::{RegistrationFailure, RegistrationSuccess};
pub use resources::ResourceDescriptor;
#[path = "active_document.rs"]
pub mod active_document;
#[path = "save.rs"]
pub mod save;
#[path = "document_history.rs"]
pub mod document_history;
#[path = "text_read.rs"]
pub mod text_read;
#[cfg(target_os = "macos")]
#[path = "list_search.rs"]
pub mod list_search;
#[path = "bulk_open.rs"]
pub mod bulk_open;
#[cfg(target_os = "macos")]
#[path = "recent_generated.rs"]
pub mod recent_generated;

pub const MAX_RANGE: u64 = 1024 * 1024;
#[derive(Clone)]
pub struct Broker {
    inner: std::sync::Arc<Mutex<Inner>>,
    salt: Vec<u8>,
    saves: std::sync::Arc<save::SaveService>,
    history: Option<document_history::DocumentHistory>,
    watch: std::sync::Arc<Mutex<std::sync::Weak<crate::active_watch::ActiveFileWatchService>>>,
    snapshot_storage:
        std::sync::Arc<Mutex<Option<crate::immutable_snapshot::ImmutableSnapshotStorage>>>,
}
#[derive(Default)]
struct Inner {
    active: active_document::ActiveDocumentState,
    documents: HashMap<String, RegisteredDocument>,
    leases: HashMap<String, Lease>,
    missing: HashMap<String, (PathBuf, String)>,
    scopes: HashMap<String, ResourceScope>,
    text: text_read::TextState,
    drops: HashMap<String, (std::time::Instant, RegistrationBatch)>,
}
struct RegisteredDocument {
    path: std::path::PathBuf,
    parent: Dir,
    name: std::ffi::OsString,
    kind: &'static str,
    file_ref: String,
    registration_id: String,
    identity: FileIdentity,
}
struct Lease {
    snapshot: std::sync::Arc<crate::immutable_snapshot::ImmutableSnapshot>,
    document_id: String,
    scope: ResourceScope,
}
struct ResourceScope {
    document_id: String,
    root: Dir,
    root_path: PathBuf,
    resources: HashMap<String, resources::Resource>,
    resource_bytes: u64,
    links: HashMap<String, links::LinkTarget>,
    gestures: HashMap<String, (String, std::time::Instant)>,
}
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ReadLeaseDto {
    pub read_token: String,
    pub document_id: String,
    pub generation: u64,
    pub kind: String,
    pub size_bytes: u64,
    pub modified_ms: u128,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub disk_revision: String,
    pub resource_root_label: String,
}

fn open_registered(document: &RegisteredDocument) -> Result<File, String> {
    // Fix the authorized parent with a directory capability, and reject a link
    // in the final component in the same operation that opens the file.
    let file = native_fs::open_relative_file(&document.parent, Path::new(&document.name))
        .map_err(|error| crate::error::io_code(&error, "FILE_NOT_FOUND"))?;
    #[cfg(windows)]
    if native_fs::final_path(&file).map_err(|_| "FILE_FORBIDDEN")? != document.path {
        return Err("FILE_REPLACED".into());
    }
    let metadata = file.metadata().map_err(|_| "FILE_FORBIDDEN")?;
    validate_document_metadata(native_fs::regular_file(&metadata), metadata.len(), document.kind)?;
    Ok(file)
}

fn validate_document_metadata(is_file: bool, size: u64, kind: &str) -> Result<(), String> {
    if !is_file {
        return Err("FORMAT_INVALID".into());
    }
    let limit = if kind == "pdf" {
        100 * 1024 * 1024
    } else {
        5 * 1024 * 1024
    };
    if size > limit {
        return Err("FILE_TOO_LARGE".into());
    }
    Ok(())
}
impl Inner {
    fn scope_mut(&mut self, token: &str) -> Result<&mut ResourceScope, String> {
        if let Some(scope) = self.scopes.get_mut(token) {
            return Ok(scope);
        }
        self.leases
            .get_mut(token)
            .map(|lease| &mut lease.scope)
            .ok_or("TOKEN_EXPIRED".into())
    }
}
impl Broker {
    #[cfg(any(test, feature = "native-test"))]
    pub fn register(&self, path: &Path) -> Result<String, String> {
        self.register_document(path).map(|document| document.id)
    }
    pub fn begin(&self, id: &str, generation: u64) -> Result<ReadLeaseDto, String> {
        let gate = self.document_gate(id)?;
        let _guard = gate.lock().map_err(|_| "INTERNAL")?;
        let owner = self
            .inner
            .lock()
            .map_err(|_| "INTERNAL")?
            .documents
            .get(id)
            .ok_or("DOCUMENT_NOT_REGISTERED")?
            .registration_id
            .clone();
        let doc = self.authorize(id, &owner)?;
        let source = crate::immutable_snapshot::AuthorizedSnapshotSource::from_authorized_parent(
            doc.parent.try_clone().map_err(|error| crate::error::io_code(&error, "FILE_FORBIDDEN"))?,
            doc.path.parent().ok_or("FILE_FORBIDDEN")?.to_owned(),
            doc.name.clone(),
            if doc.kind == "pdf" {
                crate::immutable_snapshot::SnapshotKind::Pdf
            } else {
                crate::immutable_snapshot::SnapshotKind::Text
            },
        )
        .map_err(|e| e.0.to_owned())?;
        let snapshot = std::sync::Arc::new(
            self.snapshot_storage()?
                .capture(&source, &std::sync::atomic::AtomicBool::new(false))
                .map_err(|e| e.0.to_owned())?,
        );
        let lease = self.lease_snapshot(&doc, generation, snapshot.clone(), false)?;
        if doc.kind == "pdf" {
            self.observe_pdf(&doc, &snapshot, &lease.disk_revision);
        }
        Ok(lease)
    }
    fn lease_snapshot(
        &self,
        doc: &text_read::AuthorizedDocument,
        generation: u64,
        snapshot: std::sync::Arc<crate::immutable_snapshot::ImmutableSnapshot>,
        historical: bool,
    ) -> Result<ReadLeaseDto, String> {
        let id = doc.id.as_str();
        let root = doc.parent.try_clone().map_err(|error| crate::error::io_code(&error, "FILE_FORBIDDEN"))?;
        let root_path = doc.path.parent().ok_or("FORMAT_INVALID")?.to_owned();
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        Self::check_text_owner(&inner, id, &doc.owner)?;
        if inner.leases.len() >= 128 {
            return Err("SNAPSHOT_LIMIT".into());
        }
        let disk_revision = if historical {
            // Keep the file watcher anchored to the live file during preview.
            inner.active.live_pdfs.get(id)
                .map(|live| live.disk_revision.clone())
                .unwrap_or_default()
        } else {
            inner.active.revision(id, snapshot.version().clone()).0
        };
        let version = &snapshot.version().file;
        let modified_ms = (version.modified.0 as i128 * 1000
            + version.modified.1 as i128 / 1_000_000)
            .max(0) as u128;
        let dto = ReadLeaseDto {
            read_token: Uuid::new_v4().to_string(),
            document_id: id.into(),
            generation,
            kind: doc.kind.into(),
            size_bytes: snapshot.byte_length(),
            modified_ms,
            disk_revision,
            resource_root_label: root_path
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default(),
        };
        inner.leases.insert(
            dto.read_token.clone(),
            Lease {
                snapshot,
                document_id: id.into(),
                scope: ResourceScope {
                    document_id: id.into(),
                    root,
                    root_path,
                    resources: HashMap::new(),
                    resource_bytes: 0,
                    links: HashMap::new(),
                    gestures: HashMap::new(),
                },
            },
        );
        Ok(dto)
    }
    pub fn read(&self, token: &str, offset: u64, length: u64) -> Result<Vec<u8>, String> {
        if length > MAX_RANGE {
            return Err("RANGE_LIMIT".into());
        }
        let snapshot = {
            let inner = self.inner.lock().map_err(|_| "INTERNAL")?;
            if let Some(lease) = inner.text.reads.get(token) {
                let end = offset.checked_add(length).ok_or("RANGE_INVALID")?;
                if end > lease.bytes.len() as u64 {
                    return Err("RANGE_INVALID".into());
                }
                return Ok(lease.bytes[offset as usize..end as usize].to_vec());
            }
            if let Some(read) = inner.active.reads.get(token) {
                read.snapshot.clone()
            } else {
                inner
                    .leases
                    .get(token)
                    .ok_or("TOKEN_EXPIRED")?
                    .snapshot
                    .clone()
            }
        };
        // No registry lock is held during backing-file IO. Every range is served
        // by the same sealed snapshot even if the live file is replaced/rewritten.
        if length == 0 && offset <= snapshot.byte_length() {
            return Ok(Vec::new());
        }
        snapshot.read_range(offset, length).map_err(|e| e.0.into())
    }
    pub fn end(&self, token: &str) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.leases.remove(token);
            inner.active.reads.remove(token);
            if let Some(read) = inner.text.reads.remove(token) {
                if inner
                    .text
                    .bases
                    .get(&read.base_version)
                    .is_some_and(|b| !b.retained)
                {
                    inner.text.bases.remove(&read.base_version);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn real_handle_range_and_lifetime() {
        let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("sample.md");
        std::fs::write(&path, b"hello binary").unwrap();
        let broker = Broker::default();
        assert_eq!(
            broker.begin("unregistered-document", 1).unwrap_err(),
            "DOCUMENT_NOT_REGISTERED"
        );
        let id = broker.register(&path).unwrap();
        assert_eq!(broker.register(&path).unwrap(), id);
        let lease = broker.begin(&id, 9).unwrap();
        assert_eq!(broker.read(&lease.read_token, 6, 6).unwrap(), b"binary");
        assert!(broker.read(&lease.read_token, u64::MAX, 1).is_err());
        assert!(broker.read(&lease.read_token, 0, MAX_RANGE + 1).is_err());
        assert_eq!(broker.read(&lease.read_token, 12, 0).unwrap(), b"");
        std::fs::write(&path, b"truncated").unwrap();
        // Every range now belongs to the original immutable snapshot.
        assert_eq!(broker.read(&lease.read_token, 0, 1).unwrap(), b"h");
        broker.end(&lease.read_token);
        broker.end(&lease.read_token);
        assert_eq!(
            broker.read(&lease.read_token, 0, 1).unwrap_err(),
            "TOKEN_EXPIRED"
        );
        drop(broker);
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn registered_name_rejects_non_regular_replacements() {
        let dir = std::env::temp_dir().join(format!("quickfile-broker-{}", Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("sample.md");
        let other = dir.join("other.md");
        std::fs::write(&path, b"registered").unwrap();
        std::fs::write(&other, b"other fixture").unwrap();
        let broker = Broker::default();
        let id = broker.register(&path).unwrap();
        std::fs::remove_file(&path).unwrap();
        std::os::unix::fs::symlink(&other, &path).unwrap();
        assert!(broker.begin(&id, 2).is_err());
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();
        assert!(broker.begin(&id, 3).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn regular_file_replacement_can_be_reloaded() {
        let dir = std::env::temp_dir().join(format!("quickfile-broker-{}", Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("sample.md");
        let replacement = dir.join("replacement.md");
        std::fs::write(&path, b"old").unwrap();
        let broker = Broker::default();
        let id = broker.register(&path).unwrap();
        let old = broker.begin(&id, 1).unwrap();
        std::fs::write(&replacement, b"new content").unwrap();
        std::fs::rename(&replacement, &path).unwrap();
        let new = broker.begin(&id, 2).unwrap();
        assert_eq!(broker.read(&new.read_token, 0, 11).unwrap(), b"new content");
        assert_eq!(broker.read(&old.read_token, 0, 3).unwrap(), b"old");
        drop(broker);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn registration_checks_capacity_and_format() {
        let dir = std::env::temp_dir().join(format!("quickfile-broker-{}", Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let huge = dir.join("huge.md");
        File::create(&huge)
            .unwrap()
            .set_len(5 * 1024 * 1024 + 1)
            .unwrap();
        assert_eq!(
            Broker::default().register(&huge).unwrap_err(),
            "FILE_TOO_LARGE"
        );
        let unsupported = dir.join("sample.bin");
        std::fs::write(&unsupported, b"sample").unwrap();
        assert_eq!(
            Broker::default().register(&unsupported).unwrap_err(),
            "FORMAT_INVALID"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }
}
