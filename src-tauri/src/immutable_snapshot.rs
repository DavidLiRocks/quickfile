//! Bounded, immutable backing for all candidate ranges (including PDF).
//! No IPC and no registration authority: Broker supplies the pinned parent Dir.
use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::{Dir, DirBuilder, DirBuilderExt, OpenOptions, OpenOptionsExt};
use sha2::{Digest, Sha256};
use std::{
    ffi::OsString,
    fs::File,
    io::{Read, Seek, SeekFrom, Write},
    os::unix::fs::{FileExt, MetadataExt, OpenOptionsExt as StdOpenOptionsExt},
    path::{Component, Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};

pub const MAX_TEXT: u64 = 5 * 1024 * 1024;
pub const MAX_PDF: u64 = 100 * 1024 * 1024;
pub const MAX_BACKING_BYTES: u64 = 2 * MAX_PDF;
pub const MAX_BACKINGS: usize = 2;
pub const CHUNK: usize = 1024 * 1024;
type Result<T> = std::result::Result<T, SnapshotError>;
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SnapshotError(pub &'static str);
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SnapshotKind {
    Text,
    Pdf,
}
impl SnapshotKind {
    fn limit(self) -> u64 {
        if self == Self::Pdf {
            MAX_PDF
        } else {
            MAX_TEXT
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FileStamp {
    pub identity: (u64, u64),
    pub size: u64,
    pub modified: (i64, i64),
    pub changed: (i64, i64),
    pub mode: u32,
}
impl FileStamp {
    pub(crate) fn of(meta: &std::fs::Metadata) -> Self {
        Self {
            identity: (meta.dev(), meta.ino()),
            size: meta.len(),
            modified: (meta.mtime(), meta.mtime_nsec()),
            changed: (meta.ctime(), meta.ctime_nsec()),
            mode: meta.mode(),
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
    parent_identity: (u64, u64),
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
        let meta = fixed
            .metadata()
            .map_err(|error| io_failure(&error, "FILE_FORBIDDEN"))?;
        let source = Self {
            parent,
            parent_path,
            name,
            parent_identity: (meta.dev(), meta.ino()),
            kind,
        };
        source.verify_parent()?;
        Ok(source)
    }
    fn verify_parent(&self) -> Result<()> {
        if std::fs::canonicalize(&self.parent_path).map_err(source_open_failure)?
            != self.parent_path
        {
            return Err(SnapshotError("FILE_REPLACED"));
        }
        let current = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_NOCTTY)
            .open(&self.parent_path)
            .map_err(|error| io_failure(&error, "FILE_FORBIDDEN"))?;
        let meta = current
            .metadata()
            .map_err(|error| io_failure(&error, "FILE_FORBIDDEN"))?;
        if (meta.dev(), meta.ino()) != self.parent_identity {
            return Err(SnapshotError("FILE_REPLACED"));
        }
        Ok(())
    }
    fn open(&self) -> Result<File> {
        self.verify_parent()?;
        let mut options = OpenOptions::new();
        options
            .read(true)
            .follow(FollowSymlinks::No)
            .custom_flags(libc::O_NONBLOCK | libc::O_NOCTTY);
        let file = self
            .parent
            .open_with(&self.name, &options)
            .map_err(source_open_failure)?
            .into_std();
        let meta = file
            .metadata()
            .map_err(|error| io_failure(&error, "FILE_FORBIDDEN"))?;
        if !meta.is_file() {
            return Err(SnapshotError("FILE_REPLACED"));
        }
        if meta.mode() & 0o444 == 0 {
            return Err(SnapshotError("FILE_FORBIDDEN"));
        }
        if meta.len() > self.kind.limit() {
            return Err(SnapshotError("FILE_TOO_LARGE"));
        }
        Ok(file)
    }
    pub(crate) fn verify_current(&self, expected: &FileStamp) -> Result<()> {
        let current = self.open()?;
        if &FileStamp::of(
            &current
                .metadata()
                .map_err(|_| SnapshotError("FILE_CHANGED"))?,
        ) != expected
        {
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
    root: Dir,
    budget: Arc<Budget>,
}
impl Drop for Storage {
    fn drop(&mut self) {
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
        let mut builder = DirBuilder::new();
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
                root,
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
        let before = FileStamp::of(
            &input
                .metadata()
                .map_err(|_| SnapshotError("FILE_CHANGED"))?,
        );
        let reservation = self.reserve(before.size)?;
        let mut backing = Backing::create(self.inner.clone())?;
        let mut scratch = vec![0_u8; CHUNK];
        let mut digest = Sha256::new();
        let mut count = 0_u64;
        let mut text = TextValidator::default();
        loop {
            check_cancel(cancelled)?;
            let size = input
                .read(&mut scratch)
                .map_err(|_| SnapshotError("FILE_CHANGED"))?;
            if size == 0 {
                break;
            }
            count += size as u64;
            // Do not grow the backing beyond its reserved size, even if a file
            // expands during capture. No unbudgeted final chunk is written.
            if count > before.size {
                return Err(SnapshotError("FILE_CHANGED"));
            }
            if source.kind == SnapshotKind::Text {
                text.push(&scratch[..size])?;
            }
            digest.update(&scratch[..size]);
            backing
                .writer
                .write_all(&scratch[..size])
                .map_err(|error| io_failure(&error, "SNAPSHOT_STORAGE"))?;
            after_chunk(CapturePhase::Copy, count);
        }
        if source.kind == SnapshotKind::Text {
            text.finish()?;
        }
        if count != before.size
            || FileStamp::of(
                &input
                    .metadata()
                    .map_err(|_| SnapshotError("FILE_CHANGED"))?,
            ) != before
        {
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
                .map_err(|_| SnapshotError("FILE_CHANGED"))?;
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
            || FileStamp::of(
                &input
                    .metadata()
                    .map_err(|_| SnapshotError("FILE_CHANGED"))?,
            ) != before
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
            reader,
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
    SnapshotError(
        if matches!(
            error.raw_os_error(),
            Some(libc::EMFILE) | Some(libc::ENFILE)
        ) {
            "FILE_HANDLE_LIMIT"
        } else {
            fallback
        },
    )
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
    fn create(storage: Arc<Storage>) -> Result<Self> {
        let name = uuid::Uuid::new_v4().to_string();
        let mut options = OpenOptions::new();
        options
            .read(true)
            .write(true)
            .create_new(true)
            .mode(0o600)
            .follow(FollowSymlinks::No);
        let writer = storage
            .root
            .open_with(&name, &options)
            .map_err(|error| io_failure(&error, "SNAPSHOT_STORAGE"))?
            .into_std();
        let mut read_options = OpenOptions::new();
        read_options.read(true).follow(FollowSymlinks::No);
        let opened = storage
            .root
            .open_with(&name, &read_options)
            .map(|f| f.into_std());
        // The fresh name is in this service's 0700 directory. Unlink before IO
        // also removes crash cleanup dependence on an app startup scavenger.
        let removed = storage.root.remove_file(&name);
        let reader = opened.map_err(|error| io_failure(&error, "SNAPSHOT_STORAGE"))?;
        removed.map_err(|error| io_failure(&error, "SNAPSHOT_STORAGE"))?;
        let first = writer
            .metadata()
            .map_err(|error| io_failure(&error, "SNAPSHOT_STORAGE"))?;
        let second = reader
            .metadata()
            .map_err(|error| io_failure(&error, "SNAPSHOT_STORAGE"))?;
        if (first.dev(), first.ino()) != (second.dev(), second.ino()) {
            return Err(SnapshotError("SNAPSHOT_STORAGE"));
        }
        Ok(Self {
            writer,
            reader: Some(reader),
        })
    }
}
pub struct ImmutableSnapshot {
    reader: File,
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
        self.reader
            .read_exact_at(&mut bytes, offset)
            .map_err(|_| SnapshotError("SNAPSHOT_READ"))?;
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
        let before = FileStamp::of(&file.metadata().map_err(|_| SnapshotError("FILE_CHANGED"))?);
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
                .map_err(|_| SnapshotError("FILE_CHANGED"))?;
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
            || FileStamp::of(&file.metadata().map_err(|_| SnapshotError("FILE_CHANGED"))?) != before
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
