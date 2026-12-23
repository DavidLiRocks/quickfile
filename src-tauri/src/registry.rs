use super::*;
#[cfg(target_os = "macos")]
use super::recent_generated::RecentFile;
use crate::error::{io_code, ReaderError};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::time::Duration;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Fingerprint {
    pub size: u64,
    pub modified_ms: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisteredDto {
    pub id: String,
    pub file_ref: String,
    pub registration_id: String,
    pub display_name: String,
    pub display_path: String,
    pub kind: String,
    pub language: Option<String>,
    pub fingerprint: Fingerprint,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistrationSuccess {
    pub input_index: usize,
    pub document: RegisteredDto,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistrationFailure {
    pub input_index: usize,
    pub display_name: String,
    pub error: ReaderError,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistrationBatch {
    pub successes: Vec<RegistrationSuccess>,
    pub failures: Vec<RegistrationFailure>,
}

impl Default for Broker {
    fn default() -> Self {
        Self::with_salt(Uuid::new_v4().as_bytes().to_vec())
    }
}

#[derive(Deserialize)]
struct FileType {
    kind: String,
    language: Option<String>,
    extensions: Vec<String>,
    names: Vec<String>,
}

fn file_types() -> &'static [FileType] {
    static TYPES: std::sync::OnceLock<Vec<FileType>> = std::sync::OnceLock::new();
    TYPES.get_or_init(|| {
        serde_json::from_str(include_str!("../../src/domain/file-types.json"))
            .expect("valid shared file type manifest")
    })
}

fn file_type(path: &Path) -> Result<&'static FileType, String> {
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("FORMAT_INVALID")?;
    if let Some(found) = file_types()
        .iter()
        .find(|entry| entry.names.iter().any(|exact| exact == name))
    {
        return Ok(found);
    }
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    file_types()
        .iter()
        .find(|entry| entry.extensions.contains(&extension))
        .ok_or_else(|| "FORMAT_INVALID".into())
}

pub(super) fn kind(path: &Path) -> Result<&'static str, String> {
    Ok(file_type(path)?.kind.as_str())
}

pub(crate) fn valid_language(kind: &str, language: Option<&str>) -> bool {
    file_types()
        .iter()
        .any(|entry| entry.kind == kind && entry.language.as_deref() == language)
}

impl Broker {
    pub(crate) fn validate_explicit_document_path(path: &Path) -> Result<(), String> {
        let document_kind = kind(path)?;
        let metadata = path.metadata().map_err(|error| io_code(&error, "FILE_NOT_FOUND"))?;
        validate_document_metadata(metadata.is_file(), metadata.len(), document_kind)
    }

    pub fn picker_extensions() -> Vec<&'static str> {
        file_types()
            .iter()
            .flat_map(|entry| entry.extensions.iter().map(String::as_str))
            .collect()
    }

    pub fn valid_document_language(kind: &str, language: Option<&str>) -> bool {
        valid_language(kind, language)
    }

    pub fn path_matches_type(path: &Path, kind: &str, language: Option<&str>) -> bool {
        file_type(path)
            .is_ok_and(|entry| entry.kind == kind && entry.language.as_deref() == language)
    }

    pub fn with_salt(salt: Vec<u8>) -> Self {
        Self {
            inner: std::sync::Arc::new(Mutex::new(Inner::default())),
            salt,
            saves: std::sync::Arc::new(super::save::SaveService::default()),
            history: None,
            watch: Default::default(),
            snapshot_storage: Default::default(),
        }
    }

    pub fn identity(&self, path: &Path) -> String {
        let mut digest = Sha256::new();
        digest.update(&self.salt);
        digest.update([0]);
        digest.update(path.as_os_str().as_encoded_bytes());
        digest
            .finalize()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }

    pub fn register_document(&self, path: &Path) -> Result<RegisteredDto, String> {
        self.register_path(path, false)
    }

    pub(super) fn register_path(&self, path: &Path, restoring: bool) -> Result<RegisteredDto, String> {
        self.register_checked_path(path, restoring, None, None)
    }

    #[cfg(target_os = "macos")]
    pub fn register_preview_document(&self, path: &Path, identity: FileIdentity, port: &super::bulk_open::BrokerRegistrationPort) -> Result<RegisteredDto, String> {
        self.register_checked_path(path, true, Some(identity), Some(port))
    }

    fn register_checked_path(&self, path: &Path, restoring: bool, expected: Option<FileIdentity>, preview_port: Option<&super::bulk_open::BrokerRegistrationPort>) -> Result<RegisteredDto, String> {
        #[cfg(unix)]
        let real = path
            .canonicalize()
            .map_err(|error| io_code(&error, "FILE_NOT_FOUND"))?;
        #[cfg(windows)]
        let real = if restoring {
            // Recovery already holds a canonical name. A later alias must not
            // silently grant a new directory or document.
            path.to_owned()
        } else {
            path.canonicalize().map_err(|error| io_code(&error, "FILE_NOT_FOUND"))?
        };
        let document_kind = kind(&real)?;
        let parent_path = real.parent().ok_or("FORMAT_INVALID")?;
        #[cfg(unix)]
        let parent = Dir::open_ambient_dir(parent_path, ambient_authority())
            .map_err(|error| io_code(&error, "FILE_NOT_FOUND"))?;
        #[cfg(windows)]
        let parent = Dir::from_std_file(native_fs::open_canonical_directory(parent_path)
            .map_err(|error| io_code(&error, "FILE_NOT_FOUND"))?);
        let document = registered_document(real, parent, document_kind)?;
        self.finish_registration_mode(document, restoring, expected, preview_port, |_| true)
    }

    #[cfg(target_os = "macos")]
    pub(super) fn register_recent_document(&self, recent: &RecentFile) -> Result<RegisteredDto, String> {
        let (path, parent) = recent.open_parent()?;
        let document_kind = kind(&path)?;
        let document = registered_document(path, parent, document_kind)?;
        self.finish_registration_mode(document, false, None, None, |metadata| recent.matches_file(metadata))
    }

    fn finish_registration_mode(
        &self,
        mut document: RegisteredDocument,
        restoring: bool,
        expected: Option<FileIdentity>,
        preview_port: Option<&super::bulk_open::BrokerRegistrationPort>,
        matches_file: impl FnOnce(&std::fs::Metadata) -> bool,
    ) -> Result<RegisteredDto, String> {
        let gate = self.document_gate(&self.identity(&document.path))?;
        let _guard = gate.lock().map_err(|_| "INTERNAL")?;
        let file = open_registered(&document)?;
        let metadata = file.metadata().map_err(|_| "FILE_FORBIDDEN")?;
        if !matches_file(&metadata) {
            return Err("FILE_CHANGED".into());
        }
        document.identity = native_fs::identity(&file).map_err(|_| "FILE_FORBIDDEN")?;
        if expected.is_some_and(|value| value != document.identity) { return Err("FILE_REPLACED".into()); }
        // No filesystem IO under this admission lock. A passive registration
        // yields to any real open batch, including staged-but-not-yet-ACKed
        // inputs, so it cannot invalidate an Expected::Absent bulk CAS.
        let _preview = preview_port.map(|port| port.preview_admission()).transpose()?;
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        let id = inner
            .documents
            .iter()
            .find(|(_, saved)| saved.path == document.path)
            .map(|(id, saved)| {
                document.file_ref.clone_from(&saved.file_ref);
                // Cold Finder delivery can precede session recovery. Recovery
                // is not a new open intent and must not revoke the queued owner.
                // Do this at the same locked commit as registration, never in a
                // separate lookup that could race an actual newer OS open.
                if restoring {
                    document.registration_id.clone_from(&saved.registration_id);
                }
                id.clone()
            })
            .unwrap_or_else(|| self.identity(&document.path));
        let dto = RegisteredDto {
            id: id.clone(),
            file_ref: document.file_ref.clone(),
            registration_id: document.registration_id.clone(),
            display_name: document.name.to_string_lossy().into_owned(),
            display_path: native_fs::display_path(&document.path),
            kind: document.kind.into(),
            language: file_type(&document.path)?.language.clone(),
            fingerprint: Fingerprint {
                size: metadata.len(),
                modified_ms: metadata
                    .modified()
                    .unwrap_or(UNIX_EPOCH)
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis() as f64,
            },
        };
        if expected.is_some() && inner.documents.contains_key(&id) { return Ok(dto); }
        inner.missing.remove(&id);
        inner.documents.insert(id, document);
        Ok(dto)
    }

    #[cfg(any(test, feature = "native-test"))]
    pub fn register_batch(&self, paths: &[PathBuf]) -> RegistrationBatch {
        let mut batch = RegistrationBatch::default();
        for (input_index, path) in paths.iter().enumerate() {
            match self.register_document(path) {
                Ok(document) => batch.successes.push(RegistrationSuccess {
                    input_index,
                    document,
                }),
                Err(code) => batch.failures.push(RegistrationFailure {
                    input_index,
                    display_name: path
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned(),
                    error: ReaderError::new(&code, "document", &format!("register:{input_index}")),
                }),
            }
        }
        batch
    }

    pub fn reserve_missing(&self, id: &str, path: &Path, kind: &str) -> Result<(), String> {
        if self.identity(path) != id {
            return Err("SESSION_CORRUPT".into());
        }
        self.inner
            .lock()
            .map_err(|_| "INTERNAL")?
            .missing
            .insert(id.into(), (path.to_owned(), kind.into()));
        Ok(())
    }

    /// Native session metadata may be persisted while its registration batch
    /// is pending. Reuse an existing exact owner without renewing it; only an
    /// absent document gets a path tombstone. No filesystem authority is issued.
    pub fn reserve_session_metadata(
        &self,
        id: &str,
        path: &Path,
        kind: &str,
    ) -> Result<Option<(String, String)>, String> {
        if self.identity(path) != id {
            return Err("SESSION_CORRUPT".into());
        }
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        if let Some(document) = inner.documents.get(id) {
            if document.path != path || document.kind != kind {
                return Err("SESSION_CORRUPT".into());
            }
            return Ok(Some((
                document.file_ref.clone(),
                document.registration_id.clone(),
            )));
        }
        inner
            .missing
            .insert(id.into(), (path.to_owned(), kind.into()));
        Ok(None)
    }

    pub fn restore_binding(
        &self,
        id: &str,
        path: &Path,
        expected_kind: &str,
    ) -> Result<RegisteredDto, String> {
        if self.identity(path) != id {
            return Err("SESSION_CORRUPT".into());
        }
        // A persisted real path must not silently expand authority after replacement by a symlink.
        #[cfg(unix)]
        if path
            .canonicalize()
            .map_err(|error| io_code(&error, "FILE_NOT_FOUND"))?
            != path
        {
            return Err("FILE_FORBIDDEN".into());
        }
        if kind(path)? != expected_kind {
            return Err("FORMAT_INVALID".into());
        }
        self.register_path(path, true)
    }

    pub fn binding_path(
        &self,
        id: &str,
        file_ref: Option<&str>,
        expected_kind: &str,
    ) -> Result<PathBuf, String> {
        let inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        if let Some(document) = inner.documents.get(id) {
            if Some(document.file_ref.as_str()) != file_ref || document.kind != expected_kind {
                return Err("DOCUMENT_NOT_REGISTERED".into());
            }
            return Ok(document.path.clone());
        }
        if let Some((path, kind)) = inner.missing.get(id) {
            if file_ref.is_none() && kind == expected_kind {
                return Ok(path.clone());
            }
        }
        Err("DOCUMENT_NOT_REGISTERED".into())
    }

    pub fn reveal_path(&self, id: &str, owner: &str) -> Result<PathBuf, String> {
        let path = {
            let inner = self.inner.lock().map_err(|_| "INTERNAL")?;
            let document = inner.documents.get(id).ok_or("DOCUMENT_NOT_REGISTERED")?;
            if document.registration_id != owner {
                return Err("REGISTRATION_EXPIRED".into());
            }
            document.path.clone()
        };
        if path
            .canonicalize()
            .map_err(|error| io_code(&error, "FILE_NOT_FOUND"))?
            != path
        {
            return Err("FILE_FORBIDDEN".into());
        }
        Ok(path)
    }

    pub(crate) fn clipboard_path(&self, id: &str, owner: &str) -> Result<PathBuf, String> {
        let gate = self.document_gate(id)?;
        let _guard = gate.lock().map_err(|_| "INTERNAL")?;
        let doc = self.authorize(id, owner)?;
        // A file URL needs no content transfer or editor-size limit.
        let file = doc.open_bounded(u64::MAX)?;
        let identity = native_fs::identity(&file).map_err(|_| "FILE_FORBIDDEN")?;
        let inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        Self::check_text_owner(&inner, id, owner)?;
        if inner.documents[id].identity != identity {
            return Err("FILE_REPLACED".into());
        }
        Ok(doc.path)
    }

    pub fn contains(&self, id: &str) -> bool {
        self.inner
            .lock()
            .is_ok_and(|inner| inner.documents.contains_key(id) || inner.missing.contains_key(id))
    }

    #[cfg(test)]
    pub fn release(&self, id: &str) {
        let Ok(gate) = self.document_gate(id) else { return };
        let Ok(_guard) = gate.lock() else { return };
        if let Ok(mut inner) = self.inner.lock() {
            inner.documents.remove(id);
            inner.missing.remove(id);
            inner.leases.retain(|_, lease| lease.document_id != id);
            inner.scopes.retain(|_, scope| scope.document_id != id);
            inner.text.remove_document(id);
            inner.active.remove_document(id);
        }
    }

    pub fn release_owned(&self, id: &str, registration_id: Option<&str>) {
        let Ok(gate) = self.document_gate(id) else { return };
        let Ok(_guard) = gate.lock() else { return };
        let watched = self
            .get_active_watch_state()
            .ok()
            .and_then(|s| s.snapshot)
            .filter(|s| {
                s.binding.document_id.0 == id
                    && Some(s.binding.registration_id.0.as_str()) == registration_id
            })
            .map(|s| s.binding);
        let mut released = false;
        if let Ok(mut inner) = self.inner.lock() {
            // No owner means a missing tombstone only. Every live production
            // registration supplies a UUID; absence can never delete live data.
            if registration_id.is_none() {
                inner.missing.remove(id);
                return;
            }
            if registration_id.is_some_and(|owner| {
                inner
                    .documents
                    .get(id)
                    .is_none_or(|document| document.registration_id != owner)
            }) {
                return;
            }
            inner.documents.remove(id);
            released = true;
            inner.missing.remove(id);
            inner.leases.retain(|_, lease| lease.document_id != id);
            inner.scopes.retain(|_, scope| scope.document_id != id);
            inner.text.remove_document(id);
            inner.active.remove_document(id);
        }
        if released {
            if let (Ok(service), Some(expected)) = (self.watch_service(), watched) {
                let _ = service.retire_owned(expected);
            }
        }
    }

    #[cfg(any(test, feature = "native-test"))]
    pub fn queue_drop(&self, batch: RegistrationBatch) -> Result<String, String> {
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        inner
            .drops
            .retain(|_, (created, _)| created.elapsed() < Duration::from_secs(30));
        let token = Uuid::new_v4().to_string();
        inner
            .drops
            .insert(token.clone(), (std::time::Instant::now(), batch));
        Ok(token)
    }

    pub fn claim_drop(&self, token: &str) -> Result<RegistrationBatch, String> {
        let (created, batch) = self
            .inner
            .lock()
            .map_err(|_| "INTERNAL")?
            .drops
            .remove(token)
            .ok_or("TOKEN_EXPIRED")?;
        if created.elapsed() >= Duration::from_secs(30) {
            return Err("TOKEN_EXPIRED".into());
        }
        Ok(batch)
    }
}

fn registered_document(path: PathBuf, parent: Dir, kind: &'static str) -> Result<RegisteredDocument, String> {
    let name = path.file_name().ok_or("FORMAT_INVALID")?.to_os_string();
    Ok(RegisteredDocument {
        path,
        parent,
        name,
        kind,
        file_ref: Uuid::new_v4().to_string(),
        registration_id: Uuid::new_v4().to_string(),
        identity: (0, 0),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn clipboard_requires_the_registered_file_and_current_owner() {
        let root = tempfile::tempdir().unwrap();
        let broker = Broker::default();
        for name in [
            "测试 #1.html",
            "sample.pdf",
            "sample.md",
            "sample.txt",
            "sample.json",
        ] {
            let path = root.path().join(name);
            std::fs::write(&path, "saved").unwrap();
            let doc = broker.register_document(&path).unwrap();
            let copy = || broker.clipboard_path(&doc.id, &doc.registration_id);
            assert_eq!(copy().unwrap(), path.canonicalize().unwrap());
            assert_eq!(
                broker.clipboard_path(&doc.id, "stale").unwrap_err(),
                "REGISTRATION_EXPIRED"
            );
            std::fs::rename(&path, root.path().join(format!("{name}.old"))).unwrap();
            assert!(copy().is_err());
            std::fs::write(&path, "different file").unwrap();
            assert_eq!(copy().unwrap_err(), "FILE_REPLACED");
        }
    }

    #[test]
    fn reveal_uses_the_current_registered_path_for_markdown_and_pdf() {
        let root = std::env::temp_dir().join(format!("quickfile-reveal-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let broker = Broker::default();
        for name in ["space ' $(literal) 中文.md", "sample.pdf"] {
            let path = root.join(name);
            std::fs::write(&path, "sample").unwrap();
            let first = broker.register_document(&path).unwrap();
            let actual = path.canonicalize().unwrap();
            assert_eq!(
                broker
                    .reveal_path(&first.id, &first.registration_id)
                    .unwrap(),
                actual
            );
            assert_eq!(
                broker.reveal_path(&first.id, "forged").unwrap_err(),
                "REGISTRATION_EXPIRED"
            );
            let latest = broker.register_document(&path).unwrap();
            assert_eq!(
                broker
                    .reveal_path(&first.id, &first.registration_id)
                    .unwrap_err(),
                "REGISTRATION_EXPIRED"
            );
            assert_eq!(
                broker
                    .reveal_path(&latest.id, &latest.registration_id)
                    .unwrap(),
                actual
            );
            broker.release_owned(&latest.id, Some(&latest.registration_id));
            assert_eq!(
                broker
                    .reveal_path(&latest.id, &latest.registration_id)
                    .unwrap_err(),
                "DOCUMENT_NOT_REGISTERED"
            );
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn reveal_rejects_missing_files_and_path_replacement() {
        let root = std::env::temp_dir().join(format!("quickfile-reveal-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("sample.md");
        std::fs::write(&path, "sample").unwrap();
        let broker = Broker::default();
        let document = broker.register_document(&path).unwrap();
        std::fs::remove_file(&path).unwrap();
        assert_eq!(
            broker
                .reveal_path(&document.id, &document.registration_id)
                .unwrap_err(),
            "FILE_NOT_FOUND"
        );
        #[cfg(unix)]
        {
            let target = root.join("other.md");
            std::fs::write(&target, "other").unwrap();
            std::os::unix::fs::symlink(&target, &path).unwrap();
            assert_eq!(
                broker
                    .reveal_path(&document.id, &document.registration_id)
                    .unwrap_err(),
                "FILE_FORBIDDEN"
            );
        }
        drop(broker);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn recovery_reuses_the_latest_live_owner_but_explicit_opens_still_renew_it() {
        let root = std::env::temp_dir().join(format!("quickfile-cold-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let broker = Broker::default();
        for name in [
            "index.html",
            "notes.md",
            "read.txt",
            "data.json",
            "data.xml",
            "app.js",
            "app.ts",
            "style.css",
            "main.py",
            "main.go",
        ] {
            let path = root.join(name);
            std::fs::write(&path, "readable source").unwrap();
            let path = path.canonicalize().unwrap();
            let id = broker.identity(&path);
            let expected = kind(&path).unwrap();
            // Recovery first, then a normal open: the explicit intent renews ownership.
            let restored = broker.restore_binding(&id, &path, expected).unwrap();
            let opened = broker.register_document(&path).unwrap();
            assert_ne!(restored.registration_id, opened.registration_id, "{name}");
            // Multiple cold deliveries before recovery: preserve the latest owner,
            // and never revive any older pending event registration.
            let newest = broker.register_document(&path).unwrap();
            let recovered = broker.restore_binding(&id, &path, expected).unwrap();
            assert_eq!(recovered.registration_id, newest.registration_id, "{name}");
            assert_eq!(recovered.file_ref, newest.file_ref, "{name}");
            assert!(broker
                .begin_text_read(&id, &newest.registration_id, 1)
                .is_ok());
            assert_eq!(
                broker
                    .begin_text_read(&id, &opened.registration_id, 1)
                    .unwrap_err(),
                "REGISTRATION_EXPIRED"
            );
            assert!(broker.restore_binding(&id, &path, "pdf").is_err());
            assert!(broker
                .open_document_resources(&id, &newest.registration_id, 2)
                .is_ok());
            broker.release_owned(&id, Some(&opened.registration_id));
            assert!(broker
                .open_document_resources(&id, &newest.registration_id, 3)
                .is_ok());
            broker.release(&id);
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn shared_manifest_drives_all_types_languages_and_picker_extensions() {
        let mut extensions = std::collections::HashSet::new();
        for entry in file_types() {
            for extension in &entry.extensions {
                assert!(extensions.insert(extension));
                let path = PathBuf::from(format!("sample.{}", extension.to_ascii_uppercase()));
                assert_eq!(kind(&path).unwrap(), entry.kind);
                assert!(Broker::path_matches_type(
                    &path,
                    &entry.kind,
                    entry.language.as_deref()
                ));
            }
            for name in &entry.names {
                assert_eq!(kind(Path::new(name)).unwrap(), "text");
            }
        }
        assert_eq!(Broker::picker_extensions().len(), 31);
        for unsupported in [
            "a.bin",
            "a.docx",
            "readme",
            "Readme",
            ".ENV",
            ".json",
            "README.other",
        ] {
            assert!(kind(Path::new(unsupported)).is_err());
        }
    }

    #[test]
    fn missing_placeholder_release_never_removes_a_new_registration() {
        let dir = std::env::temp_dir().join(format!("quickfile-missing-owner-{}", Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let file = dir.canonicalize().unwrap().join("missing.md");
        let broker = Broker::default();
        let id = broker.identity(&file);
        broker.reserve_missing(&id, &file, "markdown").unwrap();
        broker.release_owned(&id, None);
        assert!(!broker.contains(&id));
        broker.reserve_missing(&id, &file, "markdown").unwrap();
        std::fs::write(&file, b"returned").unwrap();
        let new = broker.register_document(&file).unwrap();
        broker.release_owned(&id, None);
        let read = broker.begin(&new.id, 1).unwrap();
        broker.end(&read.read_token);
        broker.release_owned(&id, Some(&new.registration_id));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn late_release_cannot_remove_a_newer_registration() {
        let dir = std::env::temp_dir().join(format!("quickfile-ownership-{}", Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let file = dir.join("same.md");
        std::fs::write(&file, b"document").unwrap();
        let broker = Broker::default();
        let old = broker.register_document(&file).unwrap();
        let new = broker.register_document(&file).unwrap();
        assert_eq!(old.id, new.id);
        assert_eq!(old.file_ref, new.file_ref);
        assert_ne!(old.registration_id, new.registration_id);
        broker.release_owned(&old.id, Some(&old.registration_id));
        let read = broker.begin(&new.id, 1).unwrap();
        broker.end(&read.read_token);
        broker.release_owned(&new.id, Some(&new.registration_id));
        assert!(broker.begin(&new.id, 2).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn stable_identity_native_batch_symlink_and_drop_claim() {
        let dir = std::env::temp_dir().join(format!("quickfile-registry-{}", Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("one.MD"), b"one").unwrap();
        std::fs::write(dir.join("two.html"), b"<h1>two</h1>").unwrap();
        std::fs::write(dir.join("unsupported.bin"), b"binary").unwrap();
        let broker = Broker::with_salt(vec![7; 32]);
        let first = broker.register_document(&dir.join("one.MD")).unwrap();
        let second_process = Broker::with_salt(vec![7; 32]);
        let restored = second_process
            .register_document(&dir.join("one.MD"))
            .unwrap();
        assert_eq!(first.id, restored.id);
        assert_ne!(first.file_ref, restored.file_ref);
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("one.MD", dir.join("alias.md")).unwrap();
            assert_eq!(
                first.id,
                broker.register_document(&dir.join("alias.md")).unwrap().id
            );
        }
        let paths =
            ["one.MD", "unsupported.bin", "two.html", "absent.md"].map(|name| dir.join(name));
        let batch = broker.register_batch(&paths);
        assert_eq!(
            batch
                .successes
                .iter()
                .map(|item| item.input_index)
                .collect::<Vec<_>>(),
            [0, 2]
        );
        assert_eq!(
            batch
                .failures
                .iter()
                .map(|item| item.input_index)
                .collect::<Vec<_>>(),
            [1, 3]
        );
        let token = broker.queue_drop(batch).unwrap();
        assert_eq!(broker.claim_drop(&token).unwrap().successes.len(), 2);
        assert!(broker.claim_drop(&token).is_err());
        let lease = broker.begin(&first.id, 1).unwrap();
        broker.release(&first.id);
        assert_eq!(
            broker.read(&lease.read_token, 0, 1).unwrap_err(),
            "TOKEN_EXPIRED"
        );
        drop((broker, second_process));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
