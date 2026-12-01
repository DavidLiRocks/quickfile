use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt};
use cap_std::{
    ambient_authority,
    fs::{Dir, OpenOptions},
};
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
pub use links::LinkDescriptor;
pub use registry::{RegisteredDto, RegistrationBatch};
#[cfg(any(test, feature = "native-02"))]
pub use registry::{RegistrationFailure, RegistrationSuccess};
pub use resources::ResourceDescriptor;
#[cfg(any(test, feature = "native-02"))]
#[path = "save.rs"]
pub mod save;
#[cfg(any(test, feature = "native-02"))]
#[path = "text_read.rs"]
pub mod text_read;

pub const MAX_RANGE: u64 = 1024 * 1024;
pub struct Broker {
    inner: Mutex<Inner>,
    salt: Vec<u8>,
    #[cfg(any(test, feature = "native-02"))]
    saves: save::SaveService,
}
#[derive(Default)]
struct Inner {
    documents: HashMap<String, RegisteredDocument>,
    leases: HashMap<String, Lease>,
    missing: HashMap<String, (PathBuf, String)>,
    scopes: HashMap<String, ResourceScope>,
    #[cfg(any(test, feature = "native-02"))]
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
}
struct Lease {
    file: File,
    size: u64,
    modified: std::time::SystemTime,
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
    pub resource_root_label: String,
}

fn open_registered(document: &RegisteredDocument) -> Result<File, String> {
    let mut options = OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    #[cfg(unix)]
    {
        use cap_std::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK | libc::O_NOCTTY);
    }
    // Fix the authorized parent with a directory capability, and reject a link
    // in the final component in the same operation that opens the file.
    let file = document
        .parent
        .open_with(&document.name, &options)
        .map_err(|_| "FILE_FORBIDDEN")?
        .into_std();
    let metadata = file.metadata().map_err(|_| "FILE_FORBIDDEN")?;
    if !metadata.is_file() {
        return Err("FORMAT_INVALID".into());
    }
    let limit = if document.kind == "pdf" {
        100 * 1024 * 1024
    } else {
        5 * 1024 * 1024
    };
    if metadata.len() > limit {
        return Err("FILE_TOO_LARGE".into());
    }
    Ok(file)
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
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        let document = inner.documents.get(id).ok_or("DOCUMENT_NOT_REGISTERED")?;
        let file = open_registered(document)?;
        let meta = file.metadata().map_err(|_| "FILE_FORBIDDEN")?;
        let kind = document.kind;
        let limit = if kind == "pdf" {
            100 * 1024 * 1024
        } else {
            5 * 1024 * 1024
        };
        if meta.len() > limit {
            return Err("FILE_TOO_LARGE".into());
        }
        let modified = meta.modified().map_err(|_| "FILE_FORBIDDEN")?;
        let resource_root_label = document
            .path
            .parent()
            .and_then(Path::file_name)
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        let root = document.parent.try_clone().map_err(|_| "FILE_FORBIDDEN")?;
        let root_path = document.path.parent().ok_or("FORMAT_INVALID")?.to_owned();
        let dto = ReadLeaseDto {
            read_token: Uuid::new_v4().to_string(),
            document_id: id.into(),
            generation,
            kind: kind.into(),
            size_bytes: meta.len(),
            modified_ms: modified
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis(),
            resource_root_label,
        };
        inner.leases.insert(
            dto.read_token.clone(),
            Lease {
                file,
                size: meta.len(),
                modified,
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
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        #[cfg(any(test, feature = "native-02"))]
        if let Some(lease) = inner.text.reads.get(token) {
            let end = offset.checked_add(length).ok_or("RANGE_INVALID")?;
            return lease
                .bytes
                .get(offset as usize..end as usize)
                .map(<[u8]>::to_vec)
                .ok_or("RANGE_INVALID".into());
        }
        let lease = inner.leases.get_mut(token).ok_or("TOKEN_EXPIRED")?;
        if offset.checked_add(length).ok_or("RANGE_INVALID")? > lease.size {
            return Err("RANGE_INVALID".into());
        }
        let meta = lease.file.metadata().map_err(|_| "FILE_CHANGED")?;
        if meta.len() != lease.size || meta.modified().ok() != Some(lease.modified) {
            return Err("FILE_CHANGED".into());
        }
        lease
            .file
            .seek(SeekFrom::Start(offset))
            .map_err(|_| "FILE_CHANGED")?;
        let mut bytes = vec![0; length as usize];
        lease
            .file
            .read_exact(&mut bytes)
            .map_err(|_| "FILE_CHANGED")?;
        let after = lease.file.metadata().map_err(|_| "FILE_CHANGED")?;
        if after.len() != lease.size || after.modified().ok() != Some(lease.modified) {
            return Err("FILE_CHANGED".into());
        }
        Ok(bytes)
    }
    pub fn end(&self, token: &str) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.leases.remove(token);
            #[cfg(any(test, feature = "native-02"))]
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
        assert_eq!(
            broker.read(&lease.read_token, 0, 1).unwrap_err(),
            "FILE_CHANGED"
        );
        broker.end(&lease.read_token);
        broker.end(&lease.read_token);
        assert_eq!(
            broker.read(&lease.read_token, 0, 1).unwrap_err(),
            "TOKEN_EXPIRED"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn registered_name_rejects_non_regular_replacements() {
        let dir = std::env::temp_dir().join(format!("fast-file-broker-{}", Uuid::new_v4()));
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
        let dir = std::env::temp_dir().join(format!("fast-file-broker-{}", Uuid::new_v4()));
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
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn registration_checks_capacity_and_format() {
        let dir = std::env::temp_dir().join(format!("fast-file-broker-{}", Uuid::new_v4()));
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
