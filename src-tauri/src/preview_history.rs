//! Passive, bounded Quick Look inbox. Paths only originate in the extension's
//! private container and confer no authority: normal Broker checks still apply.
use crate::broker::{Broker, RegisteredDto};
use cap_std::{ambient_authority, fs::Dir};
use serde::{Deserialize, Serialize};
use std::{fs::File, io::Read, os::{fd::{AsRawFd, FromRawFd}, unix::fs::MetadataExt}, path::{Path, PathBuf}};
use uuid::Uuid;
const LIMIT: usize = 128;
const BYTES: u64 = 8192;
pub struct PreviewHistory { root: Option<PathBuf> }
#[derive(Deserialize)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
struct Record { schema_version: u32, event_id: String, path: PathBuf, device: String, inode: String, created_at: u64 }
#[derive(Serialize)]
#[serde(rename_all="camelCase")]
pub struct PreviewEvent { event_id: String, document_id: Option<String> }
pub fn valid_id(id: &str) -> bool {
    Uuid::parse_str(id).is_ok_and(|v| v.get_version_num() == 4 && v.to_string() == id)
}
fn open_file(dir: &Dir, name: &str, create: bool) -> Result<File, String> {
    let name = std::ffi::CString::new(name).map_err(|_| "IPC_PAYLOAD_INVALID")?;
    let flags = if create { libc::O_RDWR | libc::O_CREAT } else { libc::O_RDONLY };
    let fd = unsafe { libc::openat(dir.as_raw_fd(), name.as_ptr(), flags | libc::O_CLOEXEC | libc::O_NOFOLLOW | libc::O_NONBLOCK, 0o600) };
    if fd < 0 { return Err("FILE_FORBIDDEN".into()); }
    let file = unsafe { File::from_raw_fd(fd) };
    let m = file.metadata().map_err(|_| "FILE_FORBIDDEN")?;
    if !m.is_file() || m.uid() != unsafe { libc::geteuid() } || m.mode() & 0o077 != 0 || m.nlink() != 1 { return Err("FILE_FORBIDDEN".into()); }
    Ok(file)
}
struct Locked { dir: Dir, _lock: File }
impl PreviewHistory {
    pub fn new(root: Option<PathBuf>) -> Self { Self { root } }
    fn locked(&self) -> Result<Option<Locked>, String> {
        let Some(root) = &self.root else { return Ok(None); };
        // Walk every component without following links. Keep the resulting
        // directory capability even if an ancestor is subsequently renamed.
        use cap_fs_ext::DirExt;
        let mut dir = Dir::open_ambient_dir("/", ambient_authority()).map_err(|_| "FILE_FORBIDDEN")?;
        for part in root.components() {
            let std::path::Component::Normal(part) = part else { continue; };
            dir = match dir.open_dir_nofollow(part) {
                Ok(dir) => dir,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                Err(_) => return Err("FILE_FORBIDDEN".into()),
            };
        }
        let meta = dir.dir_metadata().map_err(|_| "FILE_FORBIDDEN")?;
        use cap_std::fs::MetadataExt;
        if meta.uid() != unsafe { libc::geteuid() } || meta.mode() & 0o077 != 0 { return Err("FILE_FORBIDDEN".into()); }
        let lock = open_file(&dir, ".lock", true)?;
        if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 { return Err("BATCH_BUSY".into()); }
        Ok(Some(Locked { dir, _lock: lock }))
    }
    fn read(dir: &Dir, id: &str) -> Result<Record, String> {
        if !valid_id(id) { return Err("IPC_PAYLOAD_INVALID".into()); }
        let file = open_file(dir, &format!("{id}.json"), false)?;
        if file.metadata().map_err(|_| "FILE_FORBIDDEN")?.len() > BYTES { return Err("FORMAT_INVALID".into()); }
        let mut data = Vec::new(); file.take(BYTES + 1).read_to_end(&mut data).map_err(|_| "FILE_FORBIDDEN")?;
        if data.len() as u64 > BYTES { return Err("FORMAT_INVALID".into()); }
        let record: Record = serde_json::from_slice(&data).map_err(|_| "FORMAT_INVALID")?;
        if record.schema_version != 1 || record.event_id != id || !record.path.is_absolute()
            || record.path.as_os_str().as_encoded_bytes().len() > 4096
            || !matches!(record.path.extension().and_then(|v| v.to_str()).map(str::to_ascii_lowercase).as_deref(), Some("md"|"markdown"|"pdf"))
            || record.created_at > 9_007_199_254_740_991 || record.device.parse::<u64>().is_err() || record.inode.parse::<u64>().is_err() { return Err("FORMAT_INVALID".into()); }
        Ok(record)
    }
    fn path(record: &Record) -> Result<PathBuf, String> {
        let real = record.path.canonicalize().map_err(|_| "FILE_NOT_FOUND")?;
        let meta = real.symlink_metadata().map_err(|_| "FILE_NOT_FOUND")?;
        if !meta.is_file() || meta.dev().to_string() != record.device || meta.ino().to_string() != record.inode { return Err("FILE_REPLACED".into()); }
        Ok(real)
    }
    pub fn next(&self, broker: &Broker) -> Result<Option<PreviewEvent>, String> {
        let Some(locked) = self.locked()? else { return Ok(None); };
        let mut ids = Vec::new();
        for entry in locked.dir.entries().map_err(|_| "FILE_FORBIDDEN")?.take(LIMIT + 3) {
            let name = entry.map_err(|_| "FILE_FORBIDDEN")?.file_name();
            if let Some(id) = name.to_str().and_then(|s| s.strip_suffix(".json")).filter(|id| valid_id(id)) { ids.push(id.to_string()); }
        }
        let mut candidates = Vec::new();
        for id in ids {
            match Self::read(&locked.dir, &id) {
                Ok(record) => candidates.push(record),
                // Corrupt/unsupported records are never registered. Remove only
                // this validated UUID filename, without touching its target.
                Err(_) => { let _ = locked.dir.remove_file(format!("{id}.json")); },
            }
        }
        candidates.sort_by(|a,b| (a.created_at, &a.event_id).cmp(&(b.created_at, &b.event_id)));
        Ok(candidates.into_iter().next().map(|record| PreviewEvent { document_id: Self::path(&record).ok().map(|path| broker.identity(&path)), event_id: record.event_id }))
    }
    pub fn claim(&self, broker: &Broker, id: &str, port: &crate::broker::bulk_open::BrokerRegistrationPort) -> Result<RegisteredDto, String> {
        let locked = self.locked()?.ok_or("FILE_NOT_FOUND")?;
        let record = Self::read(&locked.dir, id)?;
        let path = Self::path(&record)?;
        drop(locked); // No container lock during document IO/registration.
        broker.register_preview_document(&path, (record.device.parse().unwrap(), record.inode.parse().unwrap()), port)
    }
    pub fn ack(&self, id: &str) -> Result<(), String> {
        if !valid_id(id) { return Err("IPC_PAYLOAD_INVALID".into()); }
        let Some(locked) = self.locked()? else { return Ok(()); };
        match locked.dir.remove_file(format!("{id}.json")) {
            Ok(()) => { if unsafe { libc::fsync(locked.dir.as_raw_fd()) } != 0 { return Err("SESSION_WRITE_FAILED".into()); } Ok(()) },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                if unsafe { libc::fsync(locked.dir.as_raw_fd()) } != 0 { return Err("SESSION_WRITE_FAILED".into()); }
                Ok(())
            },
            Err(_) => Err("FILE_FORBIDDEN".into()),
        }
    }
}
// The explicit installer/test identities never consume the user's inbox.
pub fn production_root(home: &Path, identifier: &str) -> Option<PathBuf> {
    if identifier != "dev.quickfile.reader" || cfg!(debug_assertions) || cfg!(feature="native-test") { return None; }
    Some(home.join("Library/Containers/dev.quickfile.reader.quicklook.markdown/Data/Library/Application Support/QuickFile/PreviewInbox-v1"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::PermissionsExt};
    struct Fixture { root: PathBuf, inbox: PreviewHistory, file: PathBuf, broker: Broker }
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("quickfile-preview-history-{}", Uuid::new_v4()));
            fs::create_dir(&root).unwrap(); fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
            let root = root.canonicalize().unwrap();
            let file = root.join("document.md"); fs::write(&file, "# preview").unwrap();
            Self { inbox: PreviewHistory::new(Some(root.clone())), root, file, broker: Broker::default() }
        }
        fn claim(&self, id: &str) -> Result<RegisteredDto, String> {
            self.inbox.claim(&self.broker, id, &crate::broker::bulk_open::BrokerRegistrationPort::new(std::sync::Arc::new(self.broker.clone())))
        }
        fn event(&self) -> String {
            let id = Uuid::new_v4().to_string(); let m = self.file.metadata().unwrap();
            let bytes = serde_json::to_vec(&serde_json::json!({"schemaVersion":1,"eventId":id,"path":self.file,"device":m.dev().to_string(),"inode":m.ino().to_string(),"createdAt":1})).unwrap();
            let path = self.root.join(format!("{id}.json")); fs::write(&path, bytes).unwrap(); fs::set_permissions(path, fs::Permissions::from_mode(0o600)).unwrap(); id
        }
    }
    impl Drop for Fixture { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.root); } }
    #[test]
    fn record_persists_across_consumer_restart_and_uses_normal_access_checks() {
        let f = Fixture::new(); let id = f.event();
        let reopened = PreviewHistory::new(Some(f.root.clone()));
        let event = reopened.next(&f.broker).unwrap().unwrap(); assert_eq!(event.event_id, id);
        let doc = f.claim(&id).unwrap(); assert_eq!(Some(doc.id), event.document_id);
        reopened.ack(&id).unwrap(); assert!(reopened.next(&f.broker).unwrap().is_none()); reopened.ack(&id).unwrap();
    }
    #[test]
    fn passive_claim_never_replaces_existing_registration_owner() {
        let f = Fixture::new(); let old = f.broker.register_document(&f.file).unwrap(); let id = f.event();
        let claim = f.claim(&id).unwrap();
        assert_eq!(claim.registration_id, old.registration_id); assert_eq!(claim.file_ref, old.file_ref);
        assert!(f.broker.begin_text_read(&old.id, &old.registration_id, 1).is_ok());
    }
    #[test]
    fn passive_arrival_yields_to_a_staged_normal_open_without_invalidating_its_cas() {
        use crate::broker::bulk_open::{BrokerRegistrationPort, RegistrationPort};
        let f = Fixture::new(); let id = f.event();
        let port = BrokerRegistrationPort::new(std::sync::Arc::new(f.broker.clone()));
        port.open_batch("normal-open").unwrap();
        let ticket = port.stage("normal-open", &f.file).unwrap();
        assert_eq!(f.inbox.claim(&f.broker, &id, &port).unwrap_err(), "BATCH_BUSY");
        port.commit("normal-open", &[ticket.clone()]).unwrap();
        port.abort("normal-open").unwrap(); port.forget("normal-open").unwrap();
        let document = f.inbox.claim(&f.broker, &id, &port).unwrap();
        assert_eq!(document.registration_id, ticket.document.registration_id.0);
    }
    #[test]
    fn moved_or_replaced_files_cannot_gain_access_via_a_record() {
        let f = Fixture::new(); let id = f.event(); fs::rename(&f.file, f.root.join("old.md")).unwrap(); fs::write(&f.file, "replacement").unwrap();
        assert!(f.inbox.next(&f.broker).unwrap().unwrap().document_id.is_none());
        assert_eq!(f.claim(&id).unwrap_err(), "FILE_REPLACED");
    }
    #[test]
    fn corrupt_oversized_and_symlink_records_do_not_read_targets_or_stall_the_queue() {
        let f = Fixture::new();
        for bytes in [b"invalid json".to_vec(), vec![b'x'; 8193]] {
            let path = f.root.join(format!("{}.json", Uuid::new_v4())); fs::write(&path, bytes).unwrap(); fs::set_permissions(path, fs::Permissions::from_mode(0o600)).unwrap();
        }
        let link = f.root.join(format!("{}.json", Uuid::new_v4())); std::os::unix::fs::symlink(&f.file, &link).unwrap();
        assert!(f.inbox.next(&f.broker).unwrap().is_none()); assert_eq!(fs::read_to_string(&f.file).unwrap(), "# preview");
        let id = f.event(); assert_eq!(f.inbox.next(&f.broker).unwrap().unwrap().event_id, id);
        assert!(f.claim("../../session.json").is_err());
    }
    #[test]
    fn directory_and_lock_symlinks_fail_closed() {
        let f = Fixture::new(); let link = f.root.join("alias"); std::os::unix::fs::symlink(&f.root, &link).unwrap();
        assert!(PreviewHistory::new(Some(link)).next(&f.broker).is_err());
        std::os::unix::fs::symlink(&f.file, f.root.join(".lock")).unwrap(); assert!(f.inbox.next(&f.broker).is_err());
    }
    #[test]
    fn no_container_and_nonformal_builds_do_not_create_or_read_history() {
        let f = Fixture::new(); assert!(PreviewHistory::new(Some(f.root.join("missing"))).next(&f.broker).unwrap().is_none());
        assert!(production_root(&f.root, "dev.quickfile.test").is_none());
        assert!(production_root(&f.root, "dev.quickfile.reader").is_none(), "debug test must not consume production history");
    }
    #[test]
    fn receipt_survives_session_cas_and_restoration() {
        let f = Fixture::new(); let store = crate::session::SessionStore::new(f.root.clone());
        let mut snapshot = store.restore(&f.broker).unwrap().snapshot; let id = f.event();
        assert!(!store.has_preview_receipt(&id)); snapshot.preview_receipts.push(id.clone()); snapshot.revision += 1;
        store.save(&f.broker, snapshot).unwrap(); assert!(store.has_preview_receipt(&id));
        let restored = crate::session::SessionStore::new(f.root.clone()).restore(&f.broker).unwrap().snapshot;
        assert_eq!(restored.preview_receipts, vec![id]);
    }
}
