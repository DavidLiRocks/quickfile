//! Full snapshots of replaced text and observed PDF revisions.
use super::text_read::{decode_bounded_text, sha256, AuthorizedDocument};
use super::{Broker, Dir, Path, PathBuf, ReadLeaseDto};
use crate::immutable_snapshot::{AuthorizedSnapshotSource, ImmutableSnapshot, SnapshotKind, CHUNK};
use crate::{contracts03::MAX_SAFE_INTEGER, native_fs};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, ErrorKind, Read, Write},
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::{Builder, Uuid};

const METADATA_LIMIT: u64 = 2048;
const READ_FAILED: &str = "HISTORY_READ_FAILED";
const VERSION_NOT_FOUND: &str = "HISTORY_VERSION_NOT_FOUND";
const SAVE_FAILED: &str = "SAVE_HISTORY_FAILED";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HistoryListRequest {
    pub document_id: String,
    pub registration_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HistoryReadRequest {
    pub document_id: String,
    pub registration_id: String,
    pub version: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfHistorySelection {
    pub registration_id: String,
    pub version: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryVersion {
    pub version: u64,
    pub saved_at_ms: u64,
    pub byte_length: u64,
}

#[derive(Debug, Serialize)]
pub struct HistoryList {
    pub versions: Vec<HistoryVersion>,
}

#[derive(Debug, Serialize)]
pub struct HistoryRead {
    pub text: String,
}

#[derive(Clone)]
pub(super) struct DocumentHistory {
    root: PathBuf,
}

pub(super) struct LivePdf {
    pub disk_revision: String,
    archived_version: Option<u64>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct VersionMetadata {
    saved_at_ms: u64,
    byte_length: u64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    save_operation_id: String,
    original_sha256: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    replacement_sha256: String,
}

impl Broker {
    pub fn with_document_history(mut self, data_root: &Path) -> Self {
        self.history = Some(DocumentHistory {
            root: data_root.join(".history"),
        });
        self
    }

    pub fn list_document_history(
        &self,
        request: HistoryListRequest,
    ) -> Result<HistoryList, String> {
        let gate = self.document_gate(&request.document_id)?;
        let _guard = gate.lock().map_err(|_| "INTERNAL")?;
        let doc = self.authorize(&request.document_id, &request.registration_id)?;
        let store = self.history.as_ref().ok_or(READ_FAILED)?;
        // Hide only the version actually archived for the live PDF. If the
        // last write failed, the previous archive is still a valid choice.
        let current = self
            .inner
            .lock()
            .map_err(|_| "INTERNAL")?
            .active
            .live_pdfs
            .get(&doc.id)
            .and_then(|live| live.archived_version);
        let mut versions: Vec<_> = store
            .versions(&doc.path)
            .map_err(|_| READ_FAILED)?
            .into_iter()
            .filter(|(number, _)| Some(*number) != current)
            .map(|(version, metadata)| HistoryVersion {
                version,
                saved_at_ms: metadata.saved_at_ms,
                byte_length: metadata.byte_length,
            })
            .collect();
        versions.sort_unstable_by_key(|v| std::cmp::Reverse((v.saved_at_ms, v.version)));
        Ok(HistoryList { versions })
    }

    pub fn read_document_history(
        &self,
        request: HistoryReadRequest,
    ) -> Result<HistoryRead, String> {
        let gate = self.document_gate(&request.document_id)?;
        let _guard = gate.lock().map_err(|_| "INTERNAL")?;
        let doc = self.authorize(&request.document_id, &request.registration_id)?;
        if doc.kind == "pdf" {
            return Err("FORMAT_READ_ONLY".into());
        }
        let store = self.history.as_ref().ok_or(READ_FAILED)?;
        let (path, metadata) = store.version(&doc.path, request.version)?;
        let bytes = read_version(&path, request.version, &metadata, doc.edit_limit()).map_err(|_| READ_FAILED)?;
        Ok(HistoryRead {
            text: decode_bounded_text(&bytes, doc.edit_limit())?.to_owned(),
        })
    }

    // The document gate spans observation and publication, not the registry lock.
    pub(super) fn observe_pdf(
        &self,
        doc: &AuthorizedDocument,
        snapshot: &ImmutableSnapshot,
        revision: &str,
    ) {
        let Some(history) = &self.history else { return };
        // Failure to persist history must never block reading the live PDF.
        let archived_version = history.archive_pdf(&doc.path, snapshot).ok();
        if let Ok(mut inner) = self.inner.lock() {
            inner.active.live_pdfs.insert(
                doc.id.clone(),
                LivePdf {
                    disk_revision: revision.into(),
                    archived_version,
                },
            );
        }
    }

    pub fn begin_pdf_history(
        &self,
        id: &str,
        generation: u64,
        selection: PdfHistorySelection,
    ) -> Result<ReadLeaseDto, String> {
        let gate = self.document_gate(id)?;
        let _guard = gate.lock().map_err(|_| "INTERNAL")?;
        let doc = self.authorize(id, &selection.registration_id)?;
        if doc.kind != "pdf" {
            return Err("FORMAT_INVALID".into());
        }
        let store = self.history.as_ref().ok_or(READ_FAILED)?;
        let (path, metadata) = store.version(&doc.path, selection.version)?;
        let dir = native_fs::open_directory(&path).map_err(|_| READ_FAILED)?;
        let source = AuthorizedSnapshotSource::from_authorized_parent(
            Dir::from_std_file(dir),
            path.canonicalize().map_err(|_| READ_FAILED)?,
            format!("{}.bytes", selection.version).into(),
            SnapshotKind::Pdf,
        )
        .map_err(|_| READ_FAILED)?;
        let snapshot = self
            .snapshot_storage()?
            .capture(&source, &std::sync::atomic::AtomicBool::new(false))
            .map_err(|_| READ_FAILED)?;
        if snapshot.version().sha256 != metadata.original_sha256
            || snapshot.byte_length() != metadata.byte_length
        {
            return Err(READ_FAILED.into());
        }
        self.lease_snapshot(&doc, generation, std::sync::Arc::new(snapshot), true)
    }
}

impl DocumentHistory {
    fn version(&self, source: &Path, version: u64) -> Result<(PathBuf, VersionMetadata), String> {
        let path = self
            .existing_document_dir(source)
            .map_err(|_| READ_FAILED)?
            .ok_or(VERSION_NOT_FOUND)?
            .join(version.to_string());
        if !(1..=MAX_SAFE_INTEGER).contains(&version)
            || !directory_exists(&path).map_err(|_| READ_FAILED)?
        {
            return Err(VERSION_NOT_FOUND.into());
        }
        let metadata = read_metadata(&path).map_err(|_| READ_FAILED)?;
        Ok((path, metadata))
    }

    // Called under the same document gate as text saves, never for previews.
    fn archive_pdf(&self, source: &Path, snapshot: &ImmutableSnapshot) -> io::Result<u64> {
        let latest = self.versions(source)?.into_iter().max_by_key(|(n, _)| *n);
        let digest = &snapshot.version().sha256;
        if let Some((number, meta)) = &latest {
            if &meta.original_sha256 == digest {
                return Ok(*number);
            }
        }
        let version = latest.map_or(1, |(n, _)| n + 1);
        let metadata = VersionMetadata {
            saved_at_ms: timestamp()?,
            byte_length: snapshot.byte_length(),
            original_sha256: digest.clone(),
            save_operation_id: String::new(),
            replacement_sha256: String::new(),
        };
        self.publish(source, version, &metadata, |file| {
            let mut offset = 0;
            while offset < snapshot.byte_length() {
                let length = (snapshot.byte_length() - offset).min(CHUNK as u64);
                let bytes = snapshot
                    .read_range(offset, length)
                    .map_err(|e| io::Error::other(e.0))?;
                file.write_all(&bytes)?;
                offset += length;
            }
            Ok(())
        })?;
        Ok(version)
    }

    fn document_dir(&self, source: &Path) -> PathBuf {
        // The registry supplies its canonical path. File identities and
        // registration IDs can both change while the history stays at this key.
        let mut hash = Sha256::new();
        hash.update(b"quickfile.document-history.v1\0");
        hash.update(source.as_os_str().as_encoded_bytes());
        let mut key = [0; 16];
        key.copy_from_slice(&hash.finalize()[..16]);
        self.root
            .join(Builder::from_custom_bytes(key).into_uuid().to_string())
    }

    fn existing_document_dir(&self, source: &Path) -> io::Result<Option<PathBuf>> {
        let dir = self.document_dir(source);
        Ok((directory_exists(&self.root)? && directory_exists(&dir)?).then_some(dir))
    }

    fn versions(&self, source: &Path) -> io::Result<Vec<(u64, VersionMetadata)>> {
        let Some(dir) = self.existing_document_dir(source)? else {
            return Ok(Vec::new());
        };
        let mut versions = Vec::new();
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let name = entry.file_name();
            let Some(version) = name.to_str().and_then(|name| name.parse::<u64>().ok()) else {
                continue; // Includes stages left by interrupted writes.
            };
            if !(1..=MAX_SAFE_INTEGER).contains(&version) || name != version.to_string().as_str() {
                return Err(io::Error::other("invalid history version"));
            }
            let path = entry.path();
            native_fs::open_directory(&path)?;
            versions.push((version, read_metadata(&path)?));
        }
        Ok(versions)
    }

    // The caller holds the document gate. The app's data lock excludes a
    // separate process writing to the same history root.
    pub(super) fn archive(
        &self,
        source: &Path,
        operation: &str,
        original: &[u8],
        original_sha256: &str,
        replacement_sha256: &str,
    ) -> Result<(), String> {
        let versions = self.versions(source).map_err(|_| SAVE_FAILED)?;
        let dir = self.document_dir(source);
        let data_root = self.root.parent().ok_or(SAVE_FAILED)?;
        if let Some((version, metadata)) = versions
            .iter()
            .find(|(_, metadata)| metadata.save_operation_id == operation)
        {
            if metadata.original_sha256 != original_sha256
                || metadata.replacement_sha256 != replacement_sha256
            {
                return Err("OPERATION_REUSED".into());
            }
            let path = dir.join(version.to_string());
            let archived = read_version(&path, *version, metadata, original.len() as u64).map_err(|_| SAVE_FAILED)?;
            if archived != original {
                return Err(SAVE_FAILED.into());
            }
            // A previous attempt may have renamed the version and failed
            // while syncing its parent. Re-establish durability before saving.
            return sync_ancestors(&dir, &self.root, data_root).map_err(|_| SAVE_FAILED.into());
        }

        let version = versions
            .iter()
            .map(|(version, _)| *version)
            .max()
            .unwrap_or(0)
            + 1;
        let metadata = VersionMetadata {
            saved_at_ms: timestamp().map_err(|_| SAVE_FAILED)?,
            byte_length: original.len() as u64,
            save_operation_id: operation.into(),
            original_sha256: original_sha256.into(),
            replacement_sha256: replacement_sha256.into(),
        };
        self.publish(source, version, &metadata, |file| file.write_all(original))
            .map_err(|_| SAVE_FAILED.into())
    }

    fn publish(
        &self,
        source: &Path,
        version: u64,
        metadata: &VersionMetadata,
        write_bytes: impl FnOnce(&mut fs::File) -> io::Result<()>,
    ) -> io::Result<()> {
        if version > MAX_SAFE_INTEGER {
            return Err(io::Error::other("history version limit"));
        }
        let dir = self.document_dir(source);
        let data_root = self
            .root
            .parent()
            .ok_or_else(|| io::Error::other("invalid history root"))?;
        ensure_directory(&self.root)?;
        ensure_directory(&dir)?;
        publish_version(&dir, version, metadata, write_bytes)?;
        sync_ancestors(&dir, &self.root, data_root)
    }
}

fn timestamp() -> io::Result<u64> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(io::Error::other)?;
    u64::try_from(now.as_millis()).map_err(io::Error::other)
}

fn directory_exists(path: &Path) -> io::Result<bool> {
    match native_fs::open_directory(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

fn private_directory() -> fs::DirBuilder {
    let builder = fs::DirBuilder::new();
    #[cfg(unix)]
    let builder = {
        use std::os::unix::fs::DirBuilderExt;
        let mut builder = builder;
        builder.mode(0o700);
        builder
    };
    builder
}

fn ensure_directory(path: &Path) -> io::Result<()> {
    match private_directory().create(path) {
        Err(error) if error.kind() == ErrorKind::AlreadyExists => {
            native_fs::open_directory(path).map(drop)
        }
        result => result,
    }
}

fn sync_ancestors(document: &Path, history: &Path, data: &Path) -> io::Result<()> {
    for dir in [document, history, data] {
        native_fs::sync_directory(dir)?;
    }
    Ok(())
}

fn publish_version(
    dir: &Path,
    version: u64,
    metadata: &VersionMetadata,
    write_bytes: impl FnOnce(&mut fs::File) -> io::Result<()>,
) -> io::Result<()> {
    let stage = dir.join(format!(".stage-{}", Uuid::new_v4()));
    private_directory().create(&stage)?;
    let result = (|| {
        write_private(&stage.join(format!("{version}.bytes")), write_bytes)?;
        write_private(&stage.join("metadata.json"), |file| {
            file.write_all(&serde_json::to_vec(metadata)?)
        })?;
        native_fs::sync_directory(&stage)?;
        // Publish the numbered bytes and their metadata as one directory entry.
        let target = dir.join(version.to_string());
        #[cfg(unix)]
        return fs::rename(&stage, target);
        #[cfg(windows)]
        return native_fs::publish_new_private_file(&stage, &target);
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&stage);
    }
    result
}

fn write_private(
    path: &Path,
    write_bytes: impl FnOnce(&mut fs::File) -> io::Result<()>,
) -> io::Result<()> {
    let mut file = native_fs::private_options()
        .write(true)
        .create_new(true)
        .open(path)?;
    write_bytes(&mut file)?;
    file.sync_all()
}

fn read_metadata(path: &Path) -> io::Result<VersionMetadata> {
    let file = native_fs::open_private_file(&path.join("metadata.json"))?;
    let mut bytes = Vec::new();
    file.take(METADATA_LIMIT + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > METADATA_LIMIT {
        return Err(io::Error::other("history metadata too large"));
    }
    Ok(serde_json::from_slice(&bytes)?)
}

fn read_version(path: &Path, version: u64, metadata: &VersionMetadata, limit: u64) -> io::Result<Vec<u8>> {
    let file = native_fs::open_private_file(&path.join(format!("{version}.bytes")))?;
    let mut bytes = Vec::new();
    file.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit
        || bytes.len() as u64 != metadata.byte_length
        || sha256(&bytes) != metadata.original_sha256
    {
        return Err(io::Error::other("invalid history snapshot"));
    }
    Ok(bytes)
}

#[cfg(test)]
#[path = "../../tests/document-history.rs"]
mod tests;
