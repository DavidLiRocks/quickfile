use super::{bundle, Result};
use serde::{Deserialize, Serialize};
use std::{
    ffi::CString,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    os::{
        fd::AsRawFd,
        unix::{
            ffi::OsStrExt,
            fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
        },
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

const TRANSACTION: &str = ".QuickFile.update-transaction";
const JOURNAL: &str = "record.json";

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Identity {
    device: u64,
    inode: u64,
    cdhash: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Record {
    schema: u8,
    phase: Phase,
    old: Identity,
    new: Identity,
    old_version: String,
    new_version: String,
    minimum: String,
}

#[derive(Debug, Deserialize, Serialize)]
enum Phase {
    Prepared,
    Swapped,
    Verified,
}

#[derive(Clone)]
pub struct Location {
    target: PathBuf,
    current: String,
}

impl Location {
    #[cfg(test)]
    pub fn fixture(target: PathBuf, current: &str) -> Self {
        Self {
            target,
            current: current.into(),
        }
    }

    pub fn running(home: &Path, current: &str, fixture: bool) -> Result<Self> {
        let exe = std::env::current_exe().map_err(|_| "UPDATE_DESTINATION_UNSUPPORTED")?;
        let macos = exe.parent().ok_or("UPDATE_DESTINATION_UNSUPPORTED")?;
        let target = macos
            .parent()
            .and_then(Path::parent)
            .ok_or("UPDATE_DESTINATION_UNSUPPORTED")?;
        let parent = target.parent().ok_or("UPDATE_DESTINATION_UNSUPPORTED")?;
        if exe != target.join(bundle::EXECUTABLE)
            || target.file_name() != Some(bundle::APP.as_ref())
            || (parent != home.join("Applications")
                && (fixture || parent != Path::new("/Applications")))
            || target.canonicalize().ok().as_deref() != Some(target)
        {
            return Err("UPDATE_DESTINATION_UNSUPPORTED");
        }
        Ok(Self {
            target: target.into(),
            current: current.into(),
        })
    }

    fn parent(&self) -> &Path {
        self.target.parent().unwrap()
    }
    fn directory(&self) -> PathBuf {
        self.parent().join(TRANSACTION)
    }

    fn lock(&self) -> Result<File> {
        let lock = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK)
            .open(self.parent().join(".QuickFile.update-lock"))
            .map_err(|_| "UPDATE_DESTINATION_READONLY")?;
        let meta = lock.metadata().map_err(|_| "UPDATE_DESTINATION_READONLY")?;
        if !meta.is_file() || meta.uid() != unsafe { libc::geteuid() } || meta.mode() & 0o077 != 0 {
            return Err("UPDATE_DESTINATION_READONLY");
        }
        if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            return Err("UPDATE_INSTALL_BUSY");
        }
        Ok(lock)
    }

    pub fn install(
        &self,
        candidate: &Path,
        expected: &str,
        version: &str,
        minimum: &str,
        commit_swap: impl FnOnce(&mut dyn FnMut() -> Result<()>) -> Result<()>,
        finalize: impl FnOnce(&Path) -> Result<()>,
    ) -> Result<PathBuf> {
        let _lock = self.lock()?;
        let directory = self.directory();
        match directory.symlink_metadata() {
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            _ => return Err("UPDATE_RECOVERY_REQUIRED"),
        }
        let old = identify(&self.target, &self.current, None)?;
        if bundle::validate(candidate, version, Some(minimum))? != expected {
            return Err("UPDATE_SIGNATURE_INVALID");
        }
        let work = tempfile::Builder::new()
            .prefix(".QuickFile.update-stage-")
            .permissions(fs::Permissions::from_mode(0o700))
            .tempdir_in(self.parent())
            .map_err(|_| "UPDATE_DESTINATION_READONLY")?;
        let copy = work.path().join(bundle::APP);
        if !Command::new("/usr/bin/ditto")
            .arg(candidate)
            .arg(&copy)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
        {
            return Err("UPDATE_STAGING_FAILED");
        }
        let new = identify(&copy, version, Some(minimum))?;
        if new.cdhash != expected || new.device != old.device {
            return Err("UPDATE_STAGING_FAILED");
        }
        bundle::sync_tree(&copy).map_err(|_| "UPDATE_STAGING_FAILED")?;
        let mut record = Record {
            schema: 1,
            phase: Phase::Prepared,
            old,
            new,
            old_version: self.current.clone(),
            new_version: version.into(),
            minimum: minimum.into(),
        };
        persist(work.path(), &record).map_err(|_| "UPDATE_STAGING_FAILED")?;
        rename(work.path(), &directory, libc::RENAME_EXCL).map_err(|_| "UPDATE_STAGING_FAILED")?;
        // The tempdir's former path no longer owns the transaction.
        let _ = work.keep();
        let backup = directory.join(bundle::APP);
        let mut swapped = false;
        let result = (|| {
            sync_dir(self.parent()).map_err(|_| "UPDATE_STAGING_FAILED")?;
            commit_swap(&mut || {
                // Recheck content and names after the close permit. The final
                // inode checks sit immediately next to the exchange syscall.
                if !matches_pair(self, &backup, &record, false).unwrap_or(false)
                    || !fast_pair(&self.target, &backup, &record.old, &record.new)
                {
                    return Err("UPDATE_DESTINATION_CHANGED");
                }
                rename(&self.target, &backup, libc::RENAME_SWAP)
                    .map_err(|_| "UPDATE_SWAP_FAILED")?;
                swapped = true;
                // renameatx_np has no compare-and-swap variant. If an outside
                // installer won the small check/syscall race, put its displaced
                // inode back only while our staged inode still owns the target.
                if let Ok(displaced) = stat(&backup) {
                    if displaced != (record.old.device, record.old.inode)
                        && stat(&self.target) == Ok((record.new.device, record.new.inode))
                        && stat(&backup) == Ok(displaced)
                    {
                        rename(&self.target, &backup, libc::RENAME_SWAP)
                            .map_err(|_| "UPDATE_RECOVERY_REQUIRED")?;
                        swapped = false;
                        sync_pair(self.parent(), &directory)
                            .map_err(|_| "UPDATE_RECOVERY_REQUIRED")?;
                        return Err("UPDATE_DESTINATION_CHANGED");
                    }
                }
                Ok(())
            })?;
            if !swapped {
                return Err("UPDATE_SWAP_FAILED");
            }
            sync_pair(self.parent(), &directory).map_err(|_| "UPDATE_SWAP_FAILED")?;
            record.phase = Phase::Swapped;
            persist(&directory, &record).map_err(|_| "UPDATE_SWAP_FAILED")?;
            if !matches_pair(self, &backup, &record, true)? {
                return Err("UPDATE_DESTINATION_CHANGED");
            }
            record.phase = Phase::Verified;
            persist(&directory, &record).map_err(|_| "UPDATE_SWAP_FAILED")?;
            finalize(&self.target)?;
            Ok(self.target.clone())
        })();
        if result.is_err() {
            if swapped {
                self.rollback(&directory, &record)?;
            } else if stat(&backup) == Ok((record.new.device, record.new.inode)) {
                // No exchange took place. The private slot still contains our
                // staged copy, even if an external installer changed the target.
                self.clean(&directory, &record.new)?;
            }
        }
        result
    }

    fn rollback(&self, directory: &Path, record: &Record) -> Result<()> {
        self.rollback_with_exchange(directory, record, |from, to| {
            rename(from, to, libc::RENAME_SWAP)
        })
    }

    fn rollback_with_exchange(
        &self,
        directory: &Path,
        record: &Record,
        exchange: impl FnOnce(&Path, &Path) -> io::Result<()>,
    ) -> Result<()> {
        let backup = directory.join(bundle::APP);
        // The incoming bundle may have failed verification. Identify its inode
        // without trusting its contents, and verify the rollback source fully.
        if identify(&backup, &record.old_version, None).ok().as_ref() != Some(&record.old)
            || !fast_pair(&self.target, &backup, &record.new, &record.old)
        {
            return Err("UPDATE_RECOVERY_REQUIRED");
        }
        exchange(&self.target, &backup).map_err(|_| "UPDATE_RECOVERY_REQUIRED")?;
        sync_pair(self.parent(), directory).map_err(|_| "UPDATE_RECOVERY_REQUIRED")?;
        if identify(&self.target, &record.old_version, None)
            .ok()
            .as_ref()
            != Some(&record.old)
            || !fast_pair(&self.target, &backup, &record.old, &record.new)
        {
            return Err("UPDATE_RECOVERY_REQUIRED");
        }
        self.clean(directory, &record.new)
    }

    /// Called after native/session startup. Keep the original until the expected
    /// executable actually reached this point in the verified target bundle.
    pub fn acknowledge_startup(&self) -> Result<bool> {
        let directory = self.directory();
        match directory.symlink_metadata() {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
            Ok(meta)
                if meta.is_dir()
                    && meta.uid() == unsafe { libc::geteuid() }
                    && meta.mode() & 0o077 == 0 => {}
            _ => return Err("UPDATE_RECOVERY_REQUIRED"),
        }
        let _lock = self.lock()?;
        let record = read_record(&directory).map_err(|_| "UPDATE_RECOVERY_REQUIRED")?;
        let backup = directory.join(bundle::APP);
        // Both a prepared transaction and an interrupted rollback can leave
        // the original in place. Require its full identity and the known staged
        // inode. The discarded copy may be damaged, which is why we rolled back.
        if identify(&self.target, &record.old_version, None)
            .ok()
            .as_ref()
            == Some(&record.old)
            && fast_pair(&self.target, &backup, &record.old, &record.new)
        {
            self.clean(&directory, &record.new)?;
            return Ok(false);
        }
        if matches_pair(self, &backup, &record, true).unwrap_or(false) {
            if self.current != record.new_version {
                return Err("UPDATE_RECOVERY_REQUIRED");
            }
            self.clean(&directory, &record.old)?;
            return Ok(true);
        }
        if fast_pair(&self.target, &backup, &record.new, &record.old) {
            self.rollback(&directory, &record)?;
            return Err("UPDATE_RECOVERED");
        }
        Err("UPDATE_RECOVERY_REQUIRED")
    }

    fn clean(&self, directory: &Path, expected: &Identity) -> Result<()> {
        let owns_slot =
            |root: &Path| stat(&root.join(bundle::APP)) == Ok((expected.device, expected.inode));
        if !owns_slot(directory) {
            return Err("UPDATE_RECOVERY_REQUIRED");
        }
        let cleanup = self
            .parent()
            .join(format!(".QuickFile.update-clean-{}", uuid::Uuid::new_v4()));
        rename(directory, &cleanup, libc::RENAME_EXCL).map_err(|_| "UPDATE_RECOVERY_REQUIRED")?;
        if sync_dir(self.parent()).is_err() || !owns_slot(&cleanup) {
            let _ = rename(&cleanup, directory, libc::RENAME_EXCL);
            let _ = sync_dir(self.parent());
            return Err("UPDATE_RECOVERY_REQUIRED");
        }
        fs::remove_dir_all(cleanup).map_err(|_| "UPDATE_RECOVERY_REQUIRED")
    }
}

fn stat(path: &Path) -> Result<(u64, u64)> {
    let meta = path
        .symlink_metadata()
        .map_err(|_| "UPDATE_DESTINATION_CHANGED")?;
    if !meta.is_dir() {
        return Err("UPDATE_DESTINATION_CHANGED");
    }
    Ok((meta.dev(), meta.ino()))
}

fn identify(path: &Path, version: &str, minimum: Option<&str>) -> Result<Identity> {
    let (device, inode) = stat(path)?;
    let cdhash = bundle::validate(path, version, minimum)?;
    if stat(path)? != (device, inode) {
        return Err("UPDATE_DESTINATION_CHANGED");
    }
    Ok(Identity {
        device,
        inode,
        cdhash,
    })
}

fn fast_pair(target: &Path, backup: &Path, left: &Identity, right: &Identity) -> bool {
    stat(target) == Ok((left.device, left.inode)) && stat(backup) == Ok((right.device, right.inode))
}

fn matches_pair(
    location: &Location,
    backup: &Path,
    record: &Record,
    swapped: bool,
) -> Result<bool> {
    let (old, new) = if swapped {
        (backup, location.target.as_path())
    } else {
        (location.target.as_path(), backup)
    };
    Ok(identify(old, &record.old_version, None)? == record.old
        && identify(new, &record.new_version, Some(&record.minimum))? == record.new)
}

fn sync_dir(path: &Path) -> io::Result<()> {
    File::open(path)?.sync_all()
}

fn sync_pair(parent: &Path, directory: &Path) -> io::Result<()> {
    sync_dir(directory)?;
    sync_dir(parent)
}

fn read_record(directory: &Path) -> io::Result<Record> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(directory.join(JOURNAL))?;
    if !file.metadata()?.is_file() || file.metadata()?.len() > 4096 {
        return Err(io::Error::other("invalid transaction record"));
    }
    let record: Record = serde_json::from_reader(file.take(4097))?;
    if record.schema != 1 {
        return Err(io::Error::other("unknown transaction record"));
    }
    Ok(record)
}

pub(super) fn replace_private(directory: &Path, name: &str, data: &[u8]) -> io::Result<()> {
    let temp = directory.join(format!(".tmp-{}", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&temp)?;
        file.write_all(data)?;
        file.sync_all()?;
        fs::rename(&temp, directory.join(name))
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

fn persist(directory: &Path, record: &Record) -> io::Result<()> {
    replace_private(directory, JOURNAL, &serde_json::to_vec(record)?)?;
    sync_dir(directory)
}

pub(super) fn rename(from: &Path, to: &Path, flags: u32) -> io::Result<()> {
    let from = CString::new(from.as_os_str().as_bytes())?;
    let to = CString::new(to.as_os_str().as_bytes())?;
    match unsafe {
        libc::renameatx_np(
            libc::AT_FDCWD,
            from.as_ptr(),
            libc::AT_FDCWD,
            to.as_ptr(),
            flags,
        )
    } {
        0 => Ok(()),
        _ => Err(io::Error::last_os_error()),
    }
}

/// Use the public registration command without issuing a system selection change.
pub fn refresh_extension(location: &Location) -> Result<()> {
    fn registered(path: &Path, version: &str) -> bool {
        Command::new("/usr/bin/pluginkit")
            .args([
                "-m",
                "-A",
                "-D",
                "-v",
                "-v",
                "-i",
                bundle::EXTENSION_ID,
                "-p",
                "com.apple.quicklook.preview",
            ])
            .output()
            .is_ok_and(|output| {
                if !output.status.success() {
                    return false;
                }
                let registration = format!("{}({version})", bundle::EXTENSION_ID);
                let mut expected = false;
                String::from_utf8_lossy(&output.stdout).lines().any(|line| {
                    let line = line.trim();
                    if let Some(path_text) = line
                        .strip_prefix("Path")
                        .and_then(|text| text.trim_start().strip_prefix('='))
                    {
                        return expected && Path::new(path_text.trim()) == path;
                    }
                    if line.contains(bundle::EXTENSION_ID) || line.is_empty() {
                        expected =
                            line.trim_start_matches(['+', '-', '=', '!', '?', ' ']) == registration;
                    }
                    false
                })
            })
    }
    let extension = location.target.join(bundle::EXTENSION);
    if registered(&extension, &location.current) {
        return Ok(());
    }
    if Command::new("/usr/bin/pluginkit")
        .arg("-a")
        .arg(&extension)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
        && registered(&extension, &location.current)
    {
        Ok(())
    } else {
        Err("UPDATE_QUICK_LOOK_REGISTRATION")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::updater::tests::app;

    #[test]
    fn rollback_preserves_an_unknown_signed_bundle_that_wins_the_exchange_race() {
        let temporary = tempfile::tempdir().unwrap();
        let root = temporary.path().canonicalize().unwrap();
        let installed = root.join("Applications");
        let target = app(&installed, "0.4.9");
        let candidate = app(&root.join("candidate"), "0.4.10");
        let external = app(&root.join("external"), "0.4.11");
        let external_identity = identify(&external, "0.4.11", Some("13.0")).unwrap();
        let location = Location::fixture(target.clone(), "0.4.9");
        let cdhash = bundle::validate(&candidate, "0.4.10", Some("13.0")).unwrap();
        assert_eq!(
            location.install(
                &candidate,
                &cdhash,
                "0.4.10",
                "13.0",
                |swap| swap(),
                |_| Ok(())
            ),
            Ok(target.clone())
        );
        let directory = location.directory();
        let backup = directory.join(bundle::APP);
        let record = read_record(&directory).unwrap();
        let journal = fs::read(directory.join(JOURNAL)).unwrap();
        let displaced = installed.join("moved-candidate.app");

        let result = location.rollback_with_exchange(&directory, &record, |from, to| {
            fs::rename(from, &displaced).unwrap();
            fs::rename(&external, from).unwrap();
            rename(from, to, libc::RENAME_SWAP)
        });
        assert_eq!(result, Err("UPDATE_RECOVERY_REQUIRED"));
        assert_eq!(identify(&target, "0.4.9", None).unwrap(), record.old);
        assert_eq!(
            identify(&backup, "0.4.11", Some("13.0")).unwrap(),
            external_identity
        );
        assert_eq!(
            identify(&displaced, "0.4.10", Some("13.0")).unwrap(),
            record.new
        );
        assert_eq!(
            location.acknowledge_startup(),
            Err("UPDATE_RECOVERY_REQUIRED")
        );
        assert_eq!(fs::read(directory.join(JOURNAL)).unwrap(), journal);
    }
}
