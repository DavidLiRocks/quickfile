//! Bounded, immutable backing for all candidate ranges (including PDF).
//! No IPC and no registration authority: Broker supplies the pinned parent Dir.
use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::{Dir, DirBuilder, OpenOptions};
use crate::native_fs::{self, FileIdentity};
pub use crate::native_fs::FileStamp;
#[cfg(unix)]
use cap_std::fs::{DirBuilderExt, OpenOptionsExt};
#[cfg(unix)]
use std::os::unix::fs::{FileExt, MetadataExt};
use snapshot_sha2::{Digest, Sha256};
use std::{
    ffi::OsString,
    fs::File,
    io::{Read, Seek, SeekFrom, Write},
    path::{Component, Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};

pub use crate::contracts03::{MAX_HTML, MAX_PDF, MAX_TEXT};
pub const MAX_BACKING_BYTES: u64 = 2 * MAX_PDF;
pub const MAX_BACKINGS: usize = 2;
pub const CHUNK: usize = 1024 * 1024;
type Result<T> = std::result::Result<T, SnapshotError>;
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SnapshotError(pub &'static str);
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SnapshotKind {
    Text,
    Html,
    LargeHtml,
    Pdf,
    Attachment { limit: u64 },
}
impl SnapshotKind {
    pub(crate) fn document(kind: &str) -> Self {
        match kind {
            "pdf" => Self::Pdf,
            "html" => Self::Html,
            _ => Self::Text,
        }
    }
    pub(crate) fn limit(self) -> u64 {
        match self {
            Self::Pdf => MAX_PDF,
            Self::Text => MAX_TEXT,
            Self::Html => crate::contracts03::MAX_HTML_EDIT,
            Self::LargeHtml => MAX_HTML,
            Self::Attachment { limit } => limit,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SnapshotVersion {
    pub file: FileStamp,
    pub sha256: String,
}

/// This object may be constructed only after Broker validates the current
/// document/registration and clones its existing parent capability. A leaf inode
/// replacement is observable here; it does not update registration or baselines.
pub struct AuthorizedSnapshotSource {
    parent: Dir,
    parent_path: PathBuf,
    name: OsString,
    parent_identity: FileIdentity,
    kind: SnapshotKind,
}
impl AuthorizedSnapshotSource {
    pub fn from_authorized_parent(
        parent: Dir,
        parent_path: PathBuf,
        name: OsString,
        kind: SnapshotKind,
    ) -> Result<Self> {
        let leaf = Path::new(&name);
        if !parent_path.is_absolute()
            || leaf.components().count() != 1
            || !matches!(leaf.components().next(), Some(Component::Normal(_)))
        {
            return Err(SnapshotError("FILE_FORBIDDEN"));
        }
        let fixed = parent
            .try_clone()
            .map_err(|error| io_failure(&error, "FILE_FORBIDDEN"))?
            .into_std_file();
        let source = Self {
            parent,
            parent_path,
            name,
            parent_identity: native_fs::identity(&fixed)
                .map_err(|error| io_failure(&error, "FILE_FORBIDDEN"))?,
            kind,
        };
        source.verify_parent()?;
        Ok(source)
    }
    fn verify_parent(&self) -> Result<()> {
        #[cfg(unix)]
        if std::fs::canonicalize(&self.parent_path).map_err(source_open_failure)? != self.parent_path
        {
            return Err(SnapshotError("FILE_REPLACED"));
        }
        let current = native_fs::open_canonical_directory(&self.parent_path)
            .map_err(source_open_failure)?;
        let identity = native_fs::identity(&current)
            .map_err(|error| io_failure(&error, "FILE_FORBIDDEN"))?;
        if identity != self.parent_identity {
            return Err(SnapshotError("FILE_REPLACED"));
        }
        Ok(())
    }
    fn open(&self) -> Result<File> {
        self.verify_parent()?;
        let file = native_fs::open_relative_file(&self.parent, Path::new(&self.name))
            .map_err(source_open_failure)?;
        let meta = file
            .metadata()
            .map_err(|error| io_failure(&error, "FILE_FORBIDDEN"))?;
        if !native_fs::regular_file(&meta) {
            return Err(SnapshotError("FILE_REPLACED"));
        }
        #[cfg(unix)]
        if meta.mode() & 0o444 == 0 {
            return Err(SnapshotError("FILE_FORBIDDEN"));
        }
        if meta.len() > self.kind.limit() {
            return Err(SnapshotError("FILE_TOO_LARGE"));
        }
        Ok(file)
    }
    pub(crate) fn current_stamp(&self) -> Result<FileStamp> {
        stamp(&self.open()?)
    }
    pub(crate) fn verify_current(&self, expected: &FileStamp) -> Result<()> {
        if &self.current_stamp()? != expected {
            return Err(SnapshotError("FILE_CHANGED"));
        }
        Ok(())
    }
}

#[derive(Default)]
struct Usage {
    bytes: u64,
    count: usize,
}
struct Budget {
    usage: Mutex<Usage>,
    max_bytes: u64,
    max_count: usize,
}
struct Reservation {
    budget: Arc<Budget>,
    bytes: u64,
}
impl Drop for Reservation {
    fn drop(&mut self) {
        if let Ok(mut usage) = self.budget.usage.lock() {
            usage.bytes -= self.bytes;
            usage.count -= 1;
        }
    }
}
struct Storage {
    parent: Dir,
    directory_name: String,
    root: Option<Dir>,
    budget: Arc<Budget>,
}
impl Drop for Storage {
    fn drop(&mut self) {
        // Windows directory capabilities deny deletion while open.
        drop(self.root.take());
        let _ = self.parent.remove_dir(&self.directory_name);
    }
}
#[derive(Clone)]
pub struct ImmutableSnapshotStorage {
    inner: Arc<Storage>,
}
impl ImmutableSnapshotStorage {
    /// Give the one process-wide storage the private application cache parent.
    /// Lower budgets support constrained deployments/tests; raising is rejected.
    pub fn create_in(parent: Dir, max_bytes: u64, max_count: usize) -> Result<Self> {
        if max_bytes > MAX_BACKING_BYTES || max_count == 0 || max_count > MAX_BACKINGS {
            return Err(SnapshotError("PROBE_LIMIT"));
        }
        let directory_name = format!("qf-snapshot-{}", uuid::Uuid::new_v4());
        #[cfg(unix)]
        let mut builder = DirBuilder::new();
        #[cfg(windows)]
        let builder = DirBuilder::new();
        #[cfg(unix)]
        builder.mode(0o700);
        parent
            .create_dir_with(&directory_name, &builder)
            .map_err(|error| io_failure(&error, "SNAPSHOT_STORAGE"))?;
        let root = match parent.open_dir_nofollow(&directory_name) {
            Ok(root) => root,
            Err(_) => {
                let _ = parent.remove_dir(&directory_name);
                return Err(SnapshotError("SNAPSHOT_STORAGE"));
            }
        };
        let budget = Arc::new(Budget {
            usage: Mutex::new(Usage::default()),
            max_bytes,
            max_count,
        });
        Ok(Self {
            inner: Arc::new(Storage {
                parent,
                directory_name,
                root: Some(root),
                budget,
            }),
        })
    }
    #[cfg(test)]
    pub fn usage(&self) -> Result<(u64, usize)> {
        let usage = self
            .inner
            .budget
            .usage
            .lock()
            .map_err(|_| SnapshotError("SNAPSHOT_STORAGE"))?;
        Ok((usage.bytes, usage.count))
    }
    fn reserve(&self, bytes: u64) -> Result<Reservation> {
        let budget = &self.inner.budget;
        let mut usage = budget
            .usage
            .lock()
            .map_err(|_| SnapshotError("SNAPSHOT_STORAGE"))?;
        if usage.count >= budget.max_count || bytes > budget.max_bytes.saturating_sub(usage.bytes) {
            return Err(SnapshotError("PROBE_LIMIT"));
        }
        usage.bytes += bytes;
        usage.count += 1;
        Ok(Reservation {
            budget: budget.clone(),
            bytes,
        })
    }
    pub fn capture(
        &self,
        source: &AuthorizedSnapshotSource,
        cancelled: &AtomicBool,
    ) -> Result<ImmutableSnapshot> {
        self.capture_impl(source, cancelled, |_, _| {})
    }
    fn capture_impl(
        &self,
        source: &AuthorizedSnapshotSource,
        cancelled: &AtomicBool,
        mut after_chunk: impl FnMut(CapturePhase, u64),
    ) -> Result<ImmutableSnapshot> {
        check_cancel(cancelled)?;
        let mut input = source.open()?;
        let before = stamp(&input)?;
        let reservation = self.reserve(before.size)?;
        let mut backing = Backing::create(self.inner.root.as_ref().ok_or(SnapshotError("SNAPSHOT_STORAGE"))?)?;
        let mut scratch = vec![0_u8; CHUNK];
        let mut digest = Sha256::new();
        let mut count = 0_u64;
        let mut text = matches!(source.kind, SnapshotKind::Text | SnapshotKind::Html | SnapshotKind::LargeHtml)
            .then(TextValidator::default);
        loop {
            check_cancel(cancelled)?;
            let size = input
                .read(&mut scratch)
                .map_err(|error| io_failure(&error, "FILE_CHANGED"))?;
            if size == 0 {
                break;
            }
            count += size as u64;
            // Do not grow the backing beyond its reserved size, even if a file
            // expands during capture. No unbudgeted final chunk is written.
            if count > before.size {
                return Err(SnapshotError("FILE_CHANGED"));
            }
            if let Some(text) = &mut text {
                text.push(&scratch[..size])?;
            }
            digest.update(&scratch[..size]);
            backing
                .writer
                .write_all(&scratch[..size])
                .map_err(|error| io_failure(&error, "SNAPSHOT_STORAGE"))?;
            after_chunk(CapturePhase::Copy, count);
        }
        if let Some(text) = &mut text {
            text.finish()?;
        }
        if count != before.size || stamp(&input)? != before {
            return Err(SnapshotError("FILE_CHANGED"));
        }
        source.verify_current(&before)?;
        let sha256 = hex(digest.finalize());
        // A second bounded source hash and before/after stamps reject a capture
        // that races in-place writes, even when size/mtime were restored.
        input
            .seek(SeekFrom::Start(0))
            .map_err(|_| SnapshotError("FILE_CHANGED"))?;
        let mut verify = Sha256::new();
        let mut verified = 0_u64;
        loop {
            check_cancel(cancelled)?;
            let size = input
                .read(&mut scratch)
                .map_err(|error| io_failure(&error, "FILE_CHANGED"))?;
            if size == 0 {
                break;
            }
            verified += size as u64;
            if verified > before.size {
                return Err(SnapshotError("FILE_CHANGED"));
            }
            verify.update(&scratch[..size]);
            after_chunk(CapturePhase::Verify, verified);
        }
        if verified != before.size
            || hex(verify.finalize()) != sha256
            || stamp(&input)? != before
        {
            return Err(SnapshotError("FILE_CHANGED"));
        }
        source.verify_current(&before)?;
        check_cancel(cancelled)?;
        backing
            .writer
            .flush()
            .map_err(|error| io_failure(&error, "SNAPSHOT_STORAGE"))?;
        let reader = backing
            .reader
            .take()
            .ok_or(SnapshotError("SNAPSHOT_STORAGE"))?;
        // Backing's write descriptor closes here. The only surviving descriptor
        // is read-only, its path was unlinked before the first source byte copy.
        drop(backing);
        Ok(ImmutableSnapshot {
            #[cfg(unix)]
            reader,
            #[cfg(windows)]
            reader: Mutex::new(reader),
            version: SnapshotVersion {
                file: before,
                sha256,
            },
            _reservation: reservation,
            _storage: self.inner.clone(),
        })
    }
    #[cfg(test)]
    pub(crate) fn capture_with_hook(
        &self,
        source: &AuthorizedSnapshotSource,
        cancelled: &AtomicBool,
        hook: impl FnMut(CapturePhase, u64),
    ) -> Result<ImmutableSnapshot> {
        self.capture_impl(source, cancelled, hook)
    }
}
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum CapturePhase {
    Copy,
    Verify,
}
fn io_failure(error: &std::io::Error, fallback: &'static str) -> SnapshotError {
    SnapshotError(crate::error::file_access_error(error).unwrap_or(fallback))
}
fn stamp(file: &File) -> Result<FileStamp> {
    FileStamp::of(file).map_err(|error| io_failure(&error, "FILE_CHANGED"))
}
fn source_open_failure(error: std::io::Error) -> SnapshotError {
    let code = if error.kind() == std::io::ErrorKind::NotFound {
        "FILE_MISSING"
    } else {
        "FILE_FORBIDDEN"
    };
    io_failure(&error, code)
}
fn check_cancel(cancelled: &AtomicBool) -> Result<()> {
    if cancelled.load(Ordering::Acquire) {
        Err(SnapshotError("CANCELLED"))
    } else {
        Ok(())
    }
}
fn hex(bytes: impl AsRef<[u8]>) -> String {
    bytes.as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

struct Backing {
    writer: File,
    reader: Option<File>,
}
impl Backing {
    fn create(root: &Dir) -> Result<Self> {
        let name = uuid::Uuid::new_v4().to_string();
        let mut options = OpenOptions::new();
        options
            .read(true)
            .write(true)
            .create_new(true)
            .follow(FollowSymlinks::No);
        #[cfg(unix)]
        options.mode(0o600);
        let writer = root
            .open_with(&name, &options)
            .map_err(|error| io_failure(&error, "SNAPSHOT_STORAGE"))?
            .into_std();
        let result = (|| {
            let reader = native_fs::open_relative_file(root, Path::new(&name))?;
            if native_fs::identity(&writer)? != native_fs::identity(&reader)? {
                return Err(std::io::Error::other("snapshot backing changed"));
            }
            // Unlink before any document data is copied to the backing.
            #[cfg(unix)]
            root.remove_file(&name)?;
            #[cfg(windows)]
            native_fs::unlink_open_file(root, &name, &writer)?;
            Ok(reader)
        })();
        if result.is_err() {
            let _ = root.remove_file(&name);
        }
        let reader = result.map_err(|error| io_failure(&error, "SNAPSHOT_STORAGE"))?;
        Ok(Self {
            writer,
            reader: Some(reader),
        })
    }
}
pub struct ImmutableSnapshot {
    #[cfg(unix)]
    reader: File,
    #[cfg(windows)]
    reader: Mutex<File>,
    version: SnapshotVersion,
    _reservation: Reservation,
    _storage: Arc<Storage>,
}
impl ImmutableSnapshot {
    pub fn version(&self) -> &SnapshotVersion {
        &self.version
    }
    pub fn byte_length(&self) -> u64 {
        self.version.file.size
    }
    pub fn read_range(&self, offset: u64, length: u64) -> Result<Vec<u8>> {
        if length == 0
            || length > CHUNK as u64
            || offset
                .checked_add(length)
                .is_none_or(|end| end > self.byte_length())
        {
            return Err(SnapshotError("RANGE_INVALID"));
        }
        let mut bytes = vec![0; length as usize];
        #[cfg(unix)]
        let read = self.reader.read_exact_at(&mut bytes, offset);
        #[cfg(windows)]
        let read = {
            // A Windows File's offset reads update its shared file cursor.
            let mut reader = self.reader.lock().map_err(|_| SnapshotError("SNAPSHOT_READ"))?;
            reader.seek(SeekFrom::Start(offset)).and_then(|_| reader.read_exact(&mut bytes))
        };
        read.map_err(|_| SnapshotError("SNAPSHOT_READ"))?;
        Ok(bytes)
    }
    /// Fresh disk verification for an adopt CAS; no registration mutation and no
    /// backing allocation. Caller runs this outside its lifecycle/Broker lock.
    pub fn revalidate(
        &self,
        source: &AuthorizedSnapshotSource,
        cancelled: &AtomicBool,
    ) -> Result<()> {
        let mut file = source.open()?;
        let before = stamp(&file)?;
        if before != self.version.file {
            return Err(SnapshotError("PROBE_STALE"));
        }
        let mut scratch = vec![0; CHUNK];
        let mut digest = Sha256::new();
        let mut count = 0_u64;
        loop {
            check_cancel(cancelled)?;
            let size = file
                .read(&mut scratch)
                .map_err(|error| io_failure(&error, "FILE_CHANGED"))?;
            if size == 0 {
                break;
            }
            count += size as u64;
            if count > before.size {
                return Err(SnapshotError("PROBE_STALE"));
            }
            digest.update(&scratch[..size]);
        }
        check_cancel(cancelled)?;
        if count != before.size
            || hex(digest.finalize()) != self.version.sha256
            || stamp(&file)? != before
        {
            return Err(SnapshotError("PROBE_STALE"));
        }
        source.verify_current(&before)
    }
}

struct TextValidator {
    carry: [u8; 4],
    carried: usize,
    lines: usize,
    previous_cr: bool,
}
impl Default for TextValidator {
    fn default() -> Self {
        Self {
            carry: [0; 4],
            carried: 0,
            lines: 1,
            previous_cr: false,
        }
    }
}
impl TextValidator {
    fn controls(text: &str) -> Result<()> {
        if text.chars().any(|ch| {
            ch == '\0' || (ch.is_control() && !matches!(ch, '\t' | '\n' | '\r' | '\u{c}'))
        }) {
            return Err(SnapshotError("BINARY_TEXT"));
        }
        Ok(())
    }
    fn push(&mut self, mut bytes: &[u8]) -> Result<()> {
        for &b in bytes {
            if b == b'\r' || (b == b'\n' && !self.previous_cr) {
                self.lines += 1;
            }
            self.previous_cr = b == b'\r';
            if self.lines > 50_000 {
                return Err(SnapshotError("LINE_LIMIT"));
            }
        }
        while self.carried > 0 && !bytes.is_empty() {
            if self.carried == self.carry.len() {
                return Err(SnapshotError("INVALID_UTF8"));
            }
            self.carry[self.carried] = bytes[0];
            self.carried += 1;
            bytes = &bytes[1..];
            match std::str::from_utf8(&self.carry[..self.carried]) {
                Ok(text) => {
                    Self::controls(text)?;
                    self.carried = 0;
                }
                Err(e) if e.error_len().is_some() => return Err(SnapshotError("INVALID_UTF8")),
                Err(_) => {}
            }
        }
        if self.carried > 0 {
            return Ok(());
        }
        match std::str::from_utf8(bytes) {
            Ok(text) => Self::controls(text),
            Err(e) if e.error_len().is_none() => {
                Self::controls(
                    std::str::from_utf8(&bytes[..e.valid_up_to()])
                        .map_err(|_| SnapshotError("INVALID_UTF8"))?,
                )?;
                let tail = &bytes[e.valid_up_to()..];
                self.carry[..tail.len()].copy_from_slice(tail);
                self.carried = tail.len();
                Ok(())
            }
            Err(_) => Err(SnapshotError("INVALID_UTF8")),
        }
    }
    fn finish(&self) -> Result<()> {
        if self.carried == 0 {
            Ok(())
        } else {
            Err(SnapshotError("INVALID_UTF8"))
        }
    }
}
