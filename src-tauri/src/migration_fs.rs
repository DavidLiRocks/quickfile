//! Private, bounded IO for startup migration. No caller-provided IPC paths.
use super::{Issue, Result};
use crate::native_fs;
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, TryLockError},
    io::{Read, Write},
    path::Path,
};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Stamp {
    device: u64,
    inode: u128,
    bytes: u64,
    modified: i64,
    modified_ns: i64,
    changed: i64,
    changed_ns: i64,
    kind: u32,
}
impl Stamp {
    fn of(file: &File) -> std::io::Result<Self> {
        let stamp = native_fs::FileStamp::of(file)?;
        #[cfg(unix)]
        let kind = stamp.mode & libc::S_IFMT as u32;
        #[cfg(windows)]
        let kind = stamp.mode;
        Ok(Self {
            device: stamp.identity.0,
            inode: stamp.identity.1.into(),
            bytes: stamp.size,
            modified: stamp.modified.0,
            modified_ns: stamp.modified.1,
            changed: stamp.changed.0,
            changed_ns: stamp.changed.1,
            kind,
        })
    }
    fn named(path: &Path) -> std::io::Result<Self> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let meta = fs::symlink_metadata(path)?;
            Ok(Self {
                device: meta.dev(),
                inode: meta.ino().into(),
                bytes: meta.len(),
                modified: meta.mtime(),
                modified_ns: meta.mtime_nsec(),
                changed: meta.ctime(),
                changed_ns: meta.ctime_nsec(),
                kind: meta.mode() & libc::S_IFMT as u32,
            })
        }
        #[cfg(windows)]
        {
            Self::of(&native_fs::open_metadata(path)?)
        }
    }
    // rename changes ctime; archive recovery compares the same inode/size/mtime/type.
    pub(super) fn same_archived_file(&self, other: &Self) -> bool {
        self.device == other.device
            && self.inode == other.inode
            && self.bytes == other.bytes
            && self.modified == other.modified
            && self.modified_ns == other.modified_ns
            && self.kind == other.kind
    }
}
pub(super) fn stamp(path: &Path) -> Result<Option<Stamp>> {
    match Stamp::named(path) {
        Ok(stamp) => Ok(Some(stamp)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(Issue::from_io(&error, "metadata")),
    }
}
pub(super) fn ensure_root(root: &Path, create: bool) -> Result<bool> {
    match fs::symlink_metadata(root) {
        Ok(m) if m.is_dir() && !native_fs::is_reparse_point(&m) => Ok(true),
        Ok(_) => Err(Issue::new("MIGRATION_ROOT", "root", false)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && !create => Ok(false),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir_all(root).map_err(|error| Issue::from_io(&error, "create-root"))?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(root, fs::Permissions::from_mode(0o700))
                    .map_err(|error| Issue::from_io(&error, "root-permissions"))?;
            }
            if let Some(parent) = root.parent() {
                sync_dir(parent)?;
            }
            Ok(true)
        }
        Err(error) => Err(Issue::from_io(&error, "root")),
    }
}
pub(super) fn read(path: &Path, limit: usize) -> Result<Option<Vec<u8>>> {
    match fs::symlink_metadata(path) {
        Ok(m) if native_fs::regular_file(&m) => {}
        Ok(_) => return Err(Issue::new("MIGRATION_FILE_TYPE", "bounded-read", true)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(Issue::from_io(&error, "bounded-read")),
    }
    let before = Stamp::named(path).map_err(|error| Issue::from_io(&error, "bounded-read"))?;
    if before.bytes > limit as u64 {
        return Err(Issue::new("MIGRATION_LIMIT", "bounded-read", true));
    }
    let mut file =
        native_fs::open_private_file(path).map_err(|error| Issue::from_io(&error, "open-read"))?;
    let opened = Stamp::of(&file).map_err(|error| Issue::from_io(&error, "read-metadata"))?;
    if before != opened {
        return Err(Issue::new("MIGRATION_SOURCE_CHANGED", "open-read", true));
    }
    let mut bytes = Vec::new();
    (&mut file)
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| Issue::from_io(&error, "read"))?;
    let after = Stamp::of(&file).map_err(|error| Issue::from_io(&error, "read-metadata"))?;
    let named = Stamp::named(path)
        .map_err(|_| Issue::new("MIGRATION_SOURCE_CHANGED", "read-name", true))?;
    if bytes.len() > limit || opened != after || after != named {
        return Err(Issue::new("MIGRATION_SOURCE_CHANGED", "read-check", true));
    }
    Ok(Some(bytes))
}
pub(super) fn sync_dir(root: &Path) -> Result<()> {
    native_fs::sync_directory(root).map_err(|error| Issue::from_io(&error, "directory-sync"))
}
fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut file = native_fs::private_options()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|error| Issue::from_io(&error, "create-private"))?;
    file.write_all(bytes)
        .and_then(|()| file.sync_all())
        .map_err(|error| Issue::from_io(&error, "private-write-sync"))
}
pub(super) fn stage(path: &Path, bytes: &[u8]) -> Result<()> {
    write_private(path, bytes)?;
    sync_dir(path.parent().ok_or_else(|| Issue::io("stage-parent"))?)
}
// Atomic no-clobber publication. A concurrent independently-created target wins;
// rename alone would silently replace it. The staging inode never aliases users' files.
pub(super) fn create_file(path: &Path, bytes: &[u8]) -> Result<()> {
    let root = path.parent().ok_or_else(|| Issue::io("publish-parent"))?;
    let temporary = root.join(format!(".migration-write-{}.tmp", uuid::Uuid::new_v4()));
    write_private(&temporary, bytes)?;
    #[cfg(unix)]
    let published = fs::hard_link(&temporary, path);
    #[cfg(windows)]
    let published = native_fs::publish_new_private_file(&temporary, path);
    let result = published.map_err(|e| {
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            Issue::new("MIGRATION_TARGET_CHANGED", "publish-create", true)
        } else {
            Issue::from_io(&e, "publish-create")
        }
    });
    #[cfg(windows)]
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    #[cfg(unix)]
    let cleanup = fs::remove_file(&temporary);
    result?;
    #[cfg(unix)]
    cleanup.map_err(|error| Issue::from_io(&error, "publish-cleanup"))?;
    sync_dir(root)
}
pub(super) fn replace_control(path: &Path, bytes: &[u8], previous: Option<&[u8]>) -> Result<()> {
    let current = read(path, super::CONTROL_LIMIT)?;
    if current.as_deref() != previous {
        return Err(Issue::new("MIGRATION_TARGET_CHANGED", "control-cas", true));
    }
    if previous.is_none() {
        return create_file(path, bytes);
    }
    let root = path.parent().ok_or_else(|| Issue::io("control-parent"))?;
    let temporary = root.join(format!(".migration-write-{}.tmp", uuid::Uuid::new_v4()));
    write_private(&temporary, bytes)?;
    // Private control files are serialized by the held startup lock; user state
    // publication always uses create_file's atomic create-new operation.
    let replaced = (|| {
        if read(path, super::CONTROL_LIMIT)?.as_deref() != previous {
            return Err(Issue::new("MIGRATION_TARGET_CHANGED", "control-cas", true));
        }
        native_fs::replace_private_file(&temporary, path)
            .map_err(|error| Issue::from_io(&error, "control-replace"))
    })();
    if replaced.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    replaced?;
    sync_dir(root)
}
#[derive(Debug)]
pub(crate) struct StartupLock {
    file: File,
    #[cfg(windows)]
    _root: cap_std::fs::Dir,
}
impl StartupLock {
    pub(super) fn acquire(root: &Path) -> Result<Self> {
        const NAME: &str = ".startup-v1.lock";
        let lock_error = |error: std::io::Error| {
            #[cfg(windows)]
            {
                use windows_sys::Win32::Foundation::{
                    ERROR_LOCK_VIOLATION, ERROR_SHARING_VIOLATION,
                };
                if error.raw_os_error().is_some_and(|code| {
                    matches!(code as u32, ERROR_LOCK_VIOLATION | ERROR_SHARING_VIOLATION)
                }) {
                    return Issue::new("MIGRATION_BUSY", "startup-lock", false);
                }
            }
            Issue::from_io(&error, "startup-lock")
        };
        #[cfg(unix)]
        let file = native_fs::private_lock_options()
            .open(root.join(NAME))
            .map_err(lock_error)?;
        #[cfg(windows)]
        let directory =
            cap_std::fs::Dir::from_std_file(native_fs::open_directory(root).map_err(lock_error)?);
        #[cfg(windows)]
        let file = {
            use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt};
            use cap_std::fs::{OpenOptions, OpenOptionsExt};
            use windows_sys::Win32::Storage::FileSystem::{FILE_SHARE_READ, FILE_SHARE_WRITE};

            let mut options = OpenOptions::new();
            options
                .read(true)
                .write(true)
                .create(true)
                .follow(FollowSymlinks::No)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE);
            directory
                .open_with(NAME, &options)
                .map_err(lock_error)?
                .into_std()
        };
        if !native_fs::regular_file(&file.metadata().map_err(lock_error)?) {
            return Err(Issue::new("MIGRATION_FILE_TYPE", "startup-lock", false));
        }
        match file.try_lock() {
            Ok(()) => Ok(Self {
                file,
                #[cfg(windows)]
                _root: directory,
            }),
            Err(TryLockError::WouldBlock) => {
                Err(Issue::new("MIGRATION_BUSY", "startup-lock", false))
            }
            Err(TryLockError::Error(error)) => Err(lock_error(error)),
        }
    }
}

impl Drop for StartupLock {
    fn drop(&mut self) {
        // On Unix a concurrent fork can retain the open file description until
        // exec or exit. Unlock before closing so startup can proceed immediately.
        let _ = self.file.unlock();
    }
}

pub(super) fn archive_no_replace(source: &Path, target: &Path) -> Result<()> {
    #[cfg(target_os = "macos")]
    {
        use std::{ffi::CString, os::unix::ffi::OsStrExt};
        let a =
            CString::new(source.as_os_str().as_bytes()).map_err(|_| Issue::io("archive-path"))?;
        let b =
            CString::new(target.as_os_str().as_bytes()).map_err(|_| Issue::io("archive-path"))?;
        if unsafe {
            libc::renameatx_np(
                libc::AT_FDCWD,
                a.as_ptr(),
                libc::AT_FDCWD,
                b.as_ptr(),
                libc::RENAME_EXCL,
            )
        } != 0
        {
            let error = std::io::Error::last_os_error();
            let mut issue = if error.kind() == std::io::ErrorKind::AlreadyExists {
                Issue::new("MIGRATION_TARGET_CHANGED", "archive-publish", false)
            } else {
                Issue::from_io(&error, "archive-publish")
            };
            issue.can_start_new = false;
            return Err(issue);
        }
    }
    #[cfg(windows)]
    native_fs::publish_new_private_file(source, target).map_err(|error| {
        if error.kind() == std::io::ErrorKind::AlreadyExists {
            Issue::new("MIGRATION_TARGET_CHANGED", "archive-publish", false)
        } else {
            let mut issue = Issue::from_io(&error, "archive-publish");
            issue.can_start_new = false;
            issue
        }
    })?;
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        // Other platforms are not a 0.3 release target. Preserve both sides if an
        // atomic no-replace directory rename is unavailable.
        if !source.is_file() {
            return Err(Issue::new("MIGRATION_PLATFORM", "archive-publish", false));
        }
        fs::hard_link(source, target)
            .map_err(|_| Issue::new("MIGRATION_TARGET_CHANGED", "archive-publish", false))?;
        fs::remove_file(source).map_err(|error| Issue::from_io(&error, "archive-remove"))?;
    }
    sync_dir(source.parent().ok_or_else(|| Issue::io("archive-parent"))?)?;
    sync_dir(target.parent().ok_or_else(|| Issue::io("archive-parent"))?)
}

#[cfg(all(test, unix))]
mod tests {
    use super::StartupLock;

    #[test]
    fn dropping_startup_lock_releases_it_even_with_an_inherited_descriptor() {
        let root = tempfile::tempdir().unwrap();
        let lock = StartupLock::acquire(root.path()).unwrap();
        let inherited = lock.file.try_clone().unwrap();
        assert_eq!(
            StartupLock::acquire(root.path())
                .unwrap_err()
                .diagnostic
                .code,
            "MIGRATION_BUSY"
        );

        drop(lock);

        StartupLock::acquire(root.path()).expect("dropping the guard should release the lock");
        drop(inherited);
    }
}
