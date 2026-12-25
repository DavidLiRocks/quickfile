//! Immutable UTF-8 snapshots and directory-only resource authorization.
use super::*;
use crate::contracts03::{MAX_HTML, MAX_HTML_EDIT};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::sync::{Arc, Mutex, Weak};

pub use crate::contracts03::MAX_TEXT;
pub const MAX_LINES: usize = 50_000;
#[derive(Default)]
pub(super) struct TextState {
    pub reads: HashMap<String, TextLease>,
    pub bases: HashMap<String, Baseline>,
    gates: HashMap<String, Weak<Mutex<()>>>,
}
impl TextState {
    pub fn remove_document(&mut self, id: &str) {
        self.reads.retain(|_, read| read.document_id != id);
        self.bases.retain(|_, base| base.document_id != id);
        // Keep the tiny gate until process exit: an in-flight save may own it.
    }
}
pub(super) struct TextLease {
    pub document_id: String,
    pub bytes: Vec<u8>,
    pub base_version: String,
}
#[derive(Clone)]
pub(super) struct Baseline {
    pub document_id: String,
    pub owner: String,
    pub version: DiskVersion,
    pub retained: bool,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskVersion {
    pub size: u64,
    pub modified_ns: String,
    pub sha256: String,
    #[serde(skip)]
    pub identity: FileIdentity,
    #[serde(skip)]
    pub change: (i64, i64),
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextReadDto {
    pub disk_revision: String,
    pub read_token: String,
    pub document_id: String,
    pub generation: u64,
    pub size_bytes: u64,
    pub writable: bool,
    pub base_version: String,
    pub disk: DiskVersion,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceScopeDto {
    pub resource_scope_token: String,
    pub document_id: String,
    pub generation: u64,
}
pub(super) struct AuthorizedDocument {
    pub id: String,
    pub owner: String,
    pub path: PathBuf,
    pub parent: Dir,
    pub name: std::ffi::OsString,
    pub kind: &'static str,
}
pub fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
#[cfg(test)]
pub fn validate_text(bytes: &[u8]) -> Result<(), String> {
    decode_bounded_text(bytes, MAX_TEXT).map(drop)
}

pub(super) fn decode_bounded_text(bytes: &[u8], limit: u64) -> Result<&str, String> {
    if bytes.len() as u64 > limit {
        return Err("FILE_TOO_LARGE".into());
    }
    let text = decode_utf8(bytes)?;
    let mut lines = 1;
    let mut previous_cr = false;
    for b in bytes {
        if *b == b'\r' || (*b == b'\n' && !previous_cr) {
            lines += 1;
        }
        previous_cr = *b == b'\r';
    }
    if lines > MAX_LINES {
        return Err("LINE_LIMIT".into());
    }
    Ok(text)
}
fn decode_utf8(bytes: &[u8]) -> Result<&str, String> {
    let text = std::str::from_utf8(bytes).map_err(|_| "INVALID_UTF8")?;
    if text
        .chars()
        .any(|ch| ch == '\0' || (ch.is_control() && !matches!(ch, '\t' | '\n' | '\r' | '\u{c}')))
    {
        return Err("BINARY_TEXT".into());
    }
    Ok(text)
}
impl AuthorizedDocument {
    pub(super) fn edit_limit(&self) -> u64 {
        if self.kind == "html" { MAX_HTML_EDIT } else { MAX_TEXT }
    }
    pub(super) fn verify_parent(&self) -> Result<(), String> {
        let path = self.path.parent().ok_or("FILE_FORBIDDEN")?;
        if !native_fs::verify_directory(&self.parent, path)
            .map_err(|error| crate::error::io_code(&error, "FILE_MISSING"))?
        {
            return Err("FILE_REPLACED".into());
        }
        Ok(())
    }
    #[cfg(unix)]
    pub fn verify_path(&self) -> Result<(), String> {
        let canonical = self
            .path
            .canonicalize()
            .map_err(|error| crate::error::io_code(&error, "FILE_MISSING"))?;
        if canonical != self.path {
            return Err("FILE_REPLACED".into());
        }
        self.verify_parent()
    }
    #[cfg(windows)]
    pub fn verify_path(&self) -> Result<(), String> {
        let limit = match self.kind {
            "html" => MAX_HTML,
            "pdf" => crate::contracts03::MAX_PDF,
            _ => MAX_TEXT,
        };
        self.open_bounded(limit).map(drop)
    }
    pub fn open(&self) -> Result<File, String> {
        self.open_bounded(self.edit_limit())
    }
    pub(super) fn open_bounded(&self, limit: u64) -> Result<File, String> {
        #[cfg(unix)]
        self.verify_path()?;
        #[cfg(windows)]
        self.verify_parent()?;
        let file = native_fs::open_relative_file(&self.parent, Path::new(&self.name))
            .map_err(|error| crate::error::io_code(&error, "FILE_MISSING"))?;
        let meta = file.metadata().map_err(|_| "FILE_FORBIDDEN")?;
        if !native_fs::regular_file(&meta) {
            return Err("FILE_REPLACED".into());
        }
        if meta.len() > limit {
            return Err("FILE_TOO_LARGE".into());
        }
        Ok(file)
    }
    pub fn capture(&self) -> Result<(File, Vec<u8>, DiskVersion), String> {
        let (file, bytes, version) = self.capture_version()?;
        let disk = super::active_document::disk_version(&version);
        Ok((file, bytes, disk))
    }
    pub(super) fn capture_version(
        &self,
    ) -> Result<(File, Vec<u8>, crate::immutable_snapshot::SnapshotVersion), String> {
        self.capture_bounded(self.edit_limit())
    }

    fn capture_bounded(
        &self,
        limit: u64,
    ) -> Result<(File, Vec<u8>, crate::immutable_snapshot::SnapshotVersion), String> {
        let (file, bytes, stamp) = self.capture_source_bounded(limit)?;
        let version = crate::immutable_snapshot::SnapshotVersion {
            file: stamp,
            sha256: sha256(&bytes),
        };
        Ok((file, bytes, version))
    }

    #[cfg(target_os = "macos")]
    pub(super) fn capture_source(&self) -> Result<(File, Vec<u8>, native_fs::FileStamp), String> {
        self.capture_source_bounded(MAX_TEXT)
    }

    fn capture_source_bounded(
        &self,
        limit: u64,
    ) -> Result<(File, Vec<u8>, native_fs::FileStamp), String> {
        let mut file = self.open_bounded(limit)?;
        let before = native_fs::FileStamp::of(&file).map_err(|_| "FILE_CHANGED")?;
        if before.size > limit {
            return Err("FILE_TOO_LARGE".into());
        }
        let mut bytes = Vec::with_capacity(before.size as usize);
        Read::by_ref(&mut file)
            .take(limit + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| crate::error::file_access_error(&error).unwrap_or("FILE_CHANGED"))?;
        let after = native_fs::FileStamp::of(&file).map_err(|_| "FILE_CHANGED")?;
        if before != after || bytes.len() as u64 != before.size {
            return Err("FILE_CHANGED".into());
        }
        let current = self.open_bounded(limit)?;
        if native_fs::FileStamp::of(&current).map_err(|_| "FILE_CHANGED")? != after {
            return Err("FILE_CHANGED".into());
        }
        #[cfg(windows)]
        {
            // NTFS can defer last-write updates while another writer is open.
            let mut check = Vec::with_capacity(bytes.len());
            (&current)
                .take(limit + 1)
                .read_to_end(&mut check)
                .map_err(|error| crate::error::file_access_error(&error).unwrap_or("FILE_CHANGED"))?;
            if check != bytes
                || native_fs::FileStamp::of(&current).map_err(|_| "FILE_CHANGED")? != after
            {
                return Err("FILE_CHANGED".into());
            }
        }
        decode_bounded_text(&bytes, limit)?;
        Ok((file, bytes, after))
    }
    pub fn writable(&self, file: &File) -> bool {
        #[cfg(unix)]
        {
            use std::os::unix::{fs::MetadataExt, io::AsRawFd};
            let Ok(meta) = file.metadata() else {
                return false;
            };
            // Mode bits preserve a read-only user's intent even when running as root.
            if meta.mode() & 0o222 == 0 {
                return false;
            }
            let name = std::ffi::CString::new(self.name.as_encoded_bytes()).ok();
            let fixed = self.parent.try_clone().ok().map(Dir::into_std_file);
            if let (Some(name), Some(parent)) = (name, fixed) {
                // Effective access check also accounts for ACLs on the target and directory.
                return unsafe {
                    libc::faccessat(
                        parent.as_raw_fd(),
                        name.as_ptr(),
                        libc::W_OK,
                        libc::AT_EACCESS,
                    ) == 0
                        && libc::faccessat(
                            parent.as_raw_fd(),
                            c".".as_ptr(),
                            libc::W_OK | libc::X_OK,
                            libc::AT_EACCESS,
                        ) == 0
                };
            }
            false
        }
        #[cfg(windows)]
        {
            // A transient lock can block saving. It need not prevent a draft or undo.
            matches!(
                super::save::check_write_access(self, file),
                Ok(()) | Err("SAVE_SHARING_VIOLATION")
            )
        }
    }
}
impl Broker {
    pub(super) fn check_text_owner(inner: &Inner, id: &str, owner: &str) -> Result<(), String> {
        let doc = inner.documents.get(id).ok_or("DOCUMENT_NOT_REGISTERED")?;
        if doc.registration_id != owner {
            return Err("REGISTRATION_EXPIRED".into());
        }
        Ok(())
    }
    pub(super) fn authorize(&self, id: &str, owner: &str) -> Result<AuthorizedDocument, String> {
        let inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        let doc = inner.documents.get(id).ok_or("DOCUMENT_NOT_REGISTERED")?;
        if doc.registration_id != owner {
            return Err("REGISTRATION_EXPIRED".into());
        }
        Ok(AuthorizedDocument {
            id: id.into(),
            owner: owner.into(),
            path: doc.path.clone(),
            parent: doc.parent.try_clone().map_err(|error| crate::error::io_code(&error, "FILE_NOT_FOUND"))?,
            name: doc.name.clone(),
            kind: doc.kind,
        })
    }
    pub(super) fn document_gate(&self, id: &str) -> Result<Arc<Mutex<()>>, String> {
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        inner.text.gates.retain(|_, gate| gate.strong_count() > 0);
        if let Some(gate) = inner.text.gates.get(id).and_then(Weak::upgrade) {
            return Ok(gate);
        }
        let gate = Arc::new(Mutex::new(()));
        inner.text.gates.insert(id.into(), Arc::downgrade(&gate));
        Ok(gate)
    }
    pub fn begin_text_read(
        &self,
        id: &str,
        owner: &str,
        generation: u64,
    ) -> Result<TextReadDto, String> {
        self.begin_text_read_with_options(id, owner, generation, false)
    }
    pub fn begin_text_read_with_options(
        &self, id: &str, owner: &str, generation: u64, allow_large_html: bool,
    ) -> Result<TextReadDto, String> {
        self.authorize(id, owner)?;
        let gate = self.document_gate(id)?;
        let _guard = gate.lock().map_err(|_| "INTERNAL")?;
        let doc = self.authorize(id, owner)?;
        if doc.kind == "pdf" {
            return Err("FORMAT_READ_ONLY".into());
        }
        let limit = if allow_large_html && doc.kind == "html" { MAX_HTML } else { doc.edit_limit() };
        let (file, bytes, version) = doc.capture_bounded(limit)?;
        let disk = super::active_document::disk_version(&version);
        let disk_revision = self.record_revision(id, &file, &disk)?.0;
        let dto = TextReadDto {
            disk_revision,
            read_token: Uuid::new_v4().to_string(),
            document_id: id.into(),
            generation,
            size_bytes: bytes.len() as u64,
            writable: disk.size <= doc.edit_limit() && doc.writable(&file),
            base_version: Uuid::new_v4().to_string(),
            disk: disk.clone(),
        };
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        if inner
            .documents
            .get(id)
            .is_none_or(|d| d.registration_id != owner)
        {
            return Err("REGISTRATION_EXPIRED".into());
        }
        // Keep the normal in-flight budget. One opted-in HTML snapshot may use
        // the entire allocation by itself until its last range is transferred.
        let budget = (64 * 1024 * 1024).max(bytes.len());
        if inner.text.reads.len() >= 128
            || inner
                .text
                .reads
                .values()
                .map(|r| r.bytes.len())
                .sum::<usize>()
                + bytes.len()
                > budget
            || inner.text.bases.len() >= 512
        {
            return Err("SNAPSHOT_LIMIT".into());
        }
        inner.text.bases.insert(
            dto.base_version.clone(),
            Baseline {
                document_id: id.into(),
                owner: owner.into(),
                version: disk,
                retained: false,
            },
        );
        inner.text.reads.insert(
            dto.read_token.clone(),
            TextLease {
                document_id: id.into(),
                bytes,
                base_version: dto.base_version.clone(),
            },
        );
        Ok(dto)
    }
    pub fn retain_text_baseline(&self, id: &str, owner: &str, token: &str) -> Result<(), String> {
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        Self::check_text_owner(&inner, id, owner)?;
        if inner
            .text
            .bases
            .values()
            .filter(|base| base.retained)
            .count()
            >= 128
            && inner.text.bases.get(token).is_none_or(|b| !b.retained)
        {
            return Err("BASE_LIMIT".into());
        }
        let base = inner
            .text
            .bases
            .get_mut(token)
            .filter(|b| b.document_id == id && b.owner == owner)
            .ok_or("BASE_EXPIRED")?;
        base.retained = true;
        Ok(())
    }
    pub fn release_text_baseline(&self, id: &str, owner: &str, token: &str) -> Result<(), String> {
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        let Some(base) = inner.text.bases.get_mut(token) else {
            return Ok(());
        };
        // Cleanup is authorized by this exact baseline's original owner, even
        // after native registration advanced before a cancelled read returned.
        // A transferred baseline belongs to its new owner; late cleanup is inert.
        if base.document_id != id || base.owner != owner {
            return Ok(());
        }
        base.retained = false;
        if !inner.text.reads.values().any(|r| r.base_version == token) {
            inner.text.bases.remove(token);
        }
        Ok(())
    }
    #[cfg(test)]
    pub fn transfer_text_baseline(
        &self,
        id: &str,
        previous_owner: &str,
        owner: &str,
        base: &str,
    ) -> Result<(), String> {
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        Self::check_text_owner(&inner, id, owner)?;
        let baseline = inner.text.bases.get_mut(base).ok_or("BASE_EXPIRED")?;
        if baseline.document_id != id || baseline.owner != previous_owner {
            return Err("BASE_EXPIRED".into());
        }
        baseline.owner = owner.into();
        Ok(())
    }
    pub fn open_document_resources(
        &self,
        id: &str,
        owner: &str,
        generation: u64,
    ) -> Result<ResourceScopeDto, String> {
        let doc = self.authorize(id, owner)?;
        doc.verify_path()?;
        let token = Uuid::new_v4().to_string();
        let scope = ResourceScope {
            document_id: id.into(),
            root: doc.parent,
            root_path: doc.path.parent().ok_or("FILE_FORBIDDEN")?.into(),
            resources: HashMap::new(),
            resource_bytes: 0,
            links: HashMap::new(),
            gestures: HashMap::new(),
        };
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        if inner
            .documents
            .get(id)
            .is_none_or(|d| d.registration_id != owner)
        {
            return Err("REGISTRATION_EXPIRED".into());
        }
        if inner.scopes.len() >= 128 {
            return Err("RESOURCE_BUDGET".into());
        }
        inner.scopes.insert(token.clone(), scope);
        Ok(ResourceScopeDto {
            resource_scope_token: token,
            document_id: id.into(),
            generation,
        })
    }
    pub fn close_document_resources(&self, token: &str) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.scopes.remove(token);
        }
    }
}

// A page includes the UTF-8 code points whose first byte falls in this window.
// No lease, full-file digest, or editable baseline is created.
const HTML_PAGE_BYTES: u64 = 64 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HtmlPage {
    pub size_bytes: u64,
    pub revision: String,
    pub page_count: u64,
    pub text: String,
}

impl Broker {
    pub fn read_html_page(
        &self,
        id: &str,
        owner: &str,
        index: u64,
        expected_revision: Option<&str>,
    ) -> Result<HtmlPage, String> {
        let gate = self.document_gate(id)?;
        let _guard = gate.lock().map_err(|_| "INTERNAL")?;
        let doc = self.authorize(id, owner)?;
        if doc.kind != "html" {
            return Err("FORMAT_INVALID".into());
        }
        let mut file = doc.open_bounded(crate::contracts03::MAX_SAFE_INTEGER)?;
        let stamp = native_fs::FileStamp::of(&file).map_err(|_| "FILE_CHANGED")?;
        let revision = sha256(format!("{stamp:?}").as_bytes());
        if stamp.size <= MAX_HTML_EDIT
            || expected_revision.is_some_and(|prior| prior != revision)
            || (index != 0 && expected_revision.is_none())
        {
            return Err("FILE_CHANGED".into());
        }
        let page_count = stamp.size.div_ceil(HTML_PAGE_BYTES);
        if index >= page_count {
            return Err("RANGE_INVALID".into());
        }
        let start = index * HTML_PAGE_BYTES;
        let end = (start + HTML_PAGE_BYTES).min(stamp.size);
        let offset = start.saturating_sub(3);
        let mut bytes = vec![0; ((end + 3).min(stamp.size) - offset) as usize];
        file.seek(SeekFrom::Start(offset)).map_err(|_| "FILE_CHANGED")?;
        file.read_exact(&mut bytes).map_err(|_| "FILE_CHANGED")?;
        let current = doc.open_bounded(crate::contracts03::MAX_SAFE_INTEGER)?;
        if native_fs::FileStamp::of(&file).map_err(|_| "FILE_CHANGED")? != stamp
            || native_fs::FileStamp::of(&current).map_err(|_| "FILE_CHANGED")? != stamp
        {
            return Err("FILE_CHANGED".into());
        }
        let continuation = |byte: &u8| byte & 0xc0 == 0x80;
        let mut first = (start - offset) as usize;
        if first > 0 && continuation(&bytes[first]) {
            // Validate a split scalar even when jumping directly to a later page.
            let mut lead = first;
            while lead > 0 && continuation(&bytes[lead]) {
                lead -= 1;
            }
            while bytes.get(first).is_some_and(continuation) {
                first += 1;
            }
            decode_utf8(&bytes[lead..first])?;
        }
        let mut last = (end - offset) as usize;
        while bytes.get(last).is_some_and(continuation) {
            last += 1;
        }
        let text = decode_utf8(&bytes[first..last])?.to_owned();
        let inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        Self::check_text_owner(&inner, id, owner)?;
        Ok(HtmlPage { size_bytes: stamp.size, revision, page_count, text })
    }
}
