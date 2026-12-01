use super::*;
use crate::error::{io_code, ReaderError};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};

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

pub(super) fn kind(path: &Path) -> Result<&'static str, String> {
    #[cfg(any(test, feature = "native-02"))]
    if matches!(
        path.file_name().and_then(|s| s.to_str()),
        Some("README" | "LICENSE" | ".gitignore" | ".env")
    ) {
        return Ok("text");
    }
    match path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "pdf" => Ok("pdf"),
        "md" | "markdown" => Ok("markdown"),
        "html" | "htm" => Ok("html"),
        #[cfg(any(test, feature = "native-02"))]
        "txt" | "text" | "log" | "ini" | "conf" | "cfg" | "properties" | "csv" | "tsv" | "yaml"
        | "yml" | "toml" => Ok("text"),
        #[cfg(any(test, feature = "native-02"))]
        "json" | "xml" | "js" | "mjs" | "cjs" | "jsx" | "ts" | "mts" | "cts" | "tsx" | "css"
        | "py" | "pyi" | "go" => Ok("code"),
        _ => Err("FORMAT_INVALID".into()),
    }
}

impl Broker {
    pub fn with_salt(salt: Vec<u8>) -> Self {
        Self {
            inner: Mutex::new(Inner::default()),
            salt,
            #[cfg(any(test, feature = "native-02"))]
            saves: super::save::SaveService::default(),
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
        let real = path
            .canonicalize()
            .map_err(|error| io_code(&error, "FILE_NOT_FOUND"))?;
        let document_kind = kind(&real)?;
        let parent =
            Dir::open_ambient_dir(real.parent().ok_or("FORMAT_INVALID")?, ambient_authority())
                .map_err(|error| io_code(&error, "FILE_NOT_FOUND"))?;
        let name = real.file_name().ok_or("FORMAT_INVALID")?.to_os_string();
        let document = RegisteredDocument {
            path: real,
            parent,
            name,
            kind: document_kind,
            file_ref: Uuid::new_v4().to_string(),
            registration_id: Uuid::new_v4().to_string(),
        };
        self.finish_registration(document)
    }

    pub(super) fn finish_registration(
        &self,
        mut document: RegisteredDocument,
    ) -> Result<RegisteredDto, String> {
        let file = open_registered(&document)?;
        let metadata = file.metadata().map_err(|_| "FILE_FORBIDDEN")?;
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        let id = inner
            .documents
            .iter()
            .find(|(_, saved)| saved.path == document.path)
            .map(|(id, saved)| {
                document.file_ref.clone_from(&saved.file_ref);
                id.clone()
            })
            .unwrap_or_else(|| self.identity(&document.path));
        let dto = RegisteredDto {
            id: id.clone(),
            file_ref: document.file_ref.clone(),
            registration_id: document.registration_id.clone(),
            display_name: document.name.to_string_lossy().into_owned(),
            display_path: document.path.to_string_lossy().into_owned(),
            kind: document.kind.into(),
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
        inner.missing.remove(&id);
        inner.documents.insert(id, document);
        Ok(dto)
    }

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
        if path
            .canonicalize()
            .map_err(|error| io_code(&error, "FILE_NOT_FOUND"))?
            != path
        {
            return Err("FILE_FORBIDDEN".into());
        }
        let document = self.register_document(path)?;
        if document.kind != expected_kind {
            return Err("FORMAT_INVALID".into());
        }
        Ok(document)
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

    pub fn contains(&self, id: &str) -> bool {
        self.inner
            .lock()
            .is_ok_and(|inner| inner.documents.contains_key(id) || inner.missing.contains_key(id))
    }

    #[cfg(test)]
    pub fn release(&self, id: &str) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.documents.remove(id);
            inner.missing.remove(id);
            inner.leases.retain(|_, lease| lease.document_id != id);
            inner.scopes.retain(|_, scope| scope.document_id != id);
            #[cfg(any(test, feature = "native-02"))]
            inner.text.remove_document(id);
        }
    }

    pub fn release_owned(&self, id: &str, registration_id: Option<&str>) {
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
            inner.missing.remove(id);
            inner.leases.retain(|_, lease| lease.document_id != id);
            inner.scopes.retain(|_, scope| scope.document_id != id);
            #[cfg(any(test, feature = "native-02"))]
            inner.text.remove_document(id);
        }
    }

    pub fn queue_drop(&self, batch: RegistrationBatch) -> Result<String, String> {
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        inner
            .drops
            .retain(|_, (created, _)| created.elapsed() < Duration::from_secs(30));
        let token = Uuid::new_v4().to_string();
        inner.drops.insert(token.clone(), (Instant::now(), batch));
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_placeholder_release_never_removes_a_new_registration() {
        let dir = std::env::temp_dir().join(format!("fast-file-missing-owner-{}", Uuid::new_v4()));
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
        let dir = std::env::temp_dir().join(format!("fast-file-ownership-{}", Uuid::new_v4()));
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
        let dir = std::env::temp_dir().join(format!("fast-file-registry-{}", Uuid::new_v4()));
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
        std::fs::remove_dir_all(dir).unwrap();
    }
}
