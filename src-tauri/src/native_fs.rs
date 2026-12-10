//! Handle identity and application-owned filesystem operations shared by the native services.
use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::Dir;
use std::{
    fs::{File, Metadata, OpenOptions},
    io::{self, ErrorKind},
    path::Path,
};

#[cfg(unix)]
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
#[cfg(windows)]
use std::os::windows::{
    ffi::{OsStrExt, OsStringExt},
    fs::{MetadataExt, OpenOptionsExt},
    io::AsRawHandle,
};
#[cfg(windows)]
use windows_sys::Win32::Storage::FileSystem::*;

#[cfg(unix)]
pub type FileIdentity = (u64, u64);
#[cfg(windows)]
pub type FileIdentity = (u64, u128);

pub fn identity(file: &File) -> io::Result<FileIdentity> {
    #[cfg(unix)]
    {
        let meta = file.metadata()?;
        Ok((meta.dev(), meta.ino()))
    }
    #[cfg(windows)]
    {
        let mut info = FILE_ID_INFO::default();
        if unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                FileIdInfo,
                (&mut info as *mut FILE_ID_INFO).cast(),
                size_of::<FILE_ID_INFO>() as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok((
            info.VolumeSerialNumber,
            u128::from_le_bytes(info.FileId.Identifier),
        ))
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FileStamp {
    pub identity: FileIdentity,
    pub size: u64,
    pub modified: (i64, i64),
    pub changed: (i64, i64),
    pub mode: u32,
}

impl FileStamp {
    pub fn of(file: &File) -> io::Result<Self> {
        let meta = file.metadata()?;
        #[cfg(unix)]
        {
            Ok(Self {
                identity: (meta.dev(), meta.ino()),
                size: meta.len(),
                modified: (meta.mtime(), meta.mtime_nsec()),
                changed: (meta.ctime(), meta.ctime_nsec()),
                mode: meta.mode(),
            })
        }
        #[cfg(windows)]
        {
            let mut info = FILE_BASIC_INFO::default();
            if unsafe {
                GetFileInformationByHandleEx(
                    file.as_raw_handle(),
                    FileBasicInfo,
                    (&mut info as *mut FILE_BASIC_INFO).cast(),
                    size_of::<FILE_BASIC_INFO>() as u32,
                )
            } == 0
            {
                return Err(io::Error::last_os_error());
            }
            // NTFS records 100 ns ticks since 1601. The broker uses Unix seconds and ns.
            let unix_time = |ticks: i64| {
                let seconds = ticks.div_euclid(10_000_000) - 11_644_473_600;
                let nanos = ticks.rem_euclid(10_000_000) * 100;
                (seconds, nanos)
            };
            Ok(Self {
                identity: identity(file)?,
                size: meta.len(),
                modified: unix_time(info.LastWriteTime),
                changed: unix_time(info.ChangeTime),
                mode: info.FileAttributes,
            })
        }
    }
}

pub fn is_reparse_point(meta: &Metadata) -> bool {
    #[cfg(unix)]
    {
        meta.file_type().is_symlink()
    }
    #[cfg(windows)]
    {
        meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
}

pub fn regular_file(meta: &Metadata) -> bool {
    meta.is_file() && !is_reparse_point(meta)
}

pub fn open_directory(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    options.custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_NOCTTY);
    #[cfg(windows)]
    options
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        // Match cap-std's directory invariant for Windows relative opens.
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE);
    let directory = options.open(path)?;
    let meta = directory.metadata()?;
    if !meta.is_dir() || is_reparse_point(&meta) {
        return Err(io::Error::new(
            ErrorKind::PermissionDenied,
            "unsafe directory",
        ));
    }
    Ok(directory)
}

pub fn open_canonical_directory(path: &Path) -> io::Result<File> {
    let directory = open_directory(path)?;
    #[cfg(windows)]
    if final_path(&directory)? != path {
        return Err(io::Error::new(
            ErrorKind::PermissionDenied,
            "directory path changed",
        ));
    }
    Ok(directory)
}

pub fn verify_directory(directory: &Dir, path: &Path) -> io::Result<bool> {
    let named = open_canonical_directory(path)?;
    let held = directory.try_clone()?.into_std_file();
    Ok(identity(&named)? == identity(&held)?)
}

#[cfg(windows)]
pub fn final_path(file: &File) -> io::Result<std::path::PathBuf> {
    use std::{ffi::OsString, path::PathBuf};
    let mut wide = vec![0; 260];
    loop {
        let count = unsafe {
            GetFinalPathNameByHandleW(
                file.as_raw_handle(),
                wide.as_mut_ptr(),
                wide.len() as u32,
                FILE_NAME_NORMALIZED | VOLUME_NAME_DOS,
            )
        } as usize;
        if count == 0 {
            return Err(io::Error::last_os_error());
        }
        if count < wide.len() {
            return Ok(PathBuf::from(OsString::from_wide(&wide[..count])));
        }
        wide.resize(count + 1, 0);
    }
}

pub fn display_path(path: &Path) -> String {
    let display = path.to_string_lossy();
    #[cfg(windows)]
    {
        const DISPLAY_LIMIT: usize = 8192;
        let display = if let Some(unc) = display.strip_prefix(r"\\?\UNC\") {
            std::borrow::Cow::Owned(format!(r"\\{unc}"))
        } else if let Some(disk) = display.strip_prefix(r"\\?\") {
            std::borrow::Cow::Borrowed(disk)
        } else {
            display
        };
        if display.encode_utf16().count() > DISPLAY_LIMIT {
            // Preserve the filename in the IPC label. IO and identity still
            // use the full native path even when a label exceeds the wire limit.
            let mut remaining = DISPLAY_LIMIT - 1;
            let start = display
                .char_indices()
                .rev()
                .find_map(|(index, character)| {
                    let Some(next) = remaining.checked_sub(character.len_utf16()) else {
                        return Some(index + character.len_utf8());
                    };
                    remaining = next;
                    None
                })
                .unwrap_or_default();
            return format!("…{}", &display[start..]);
        }
        return display.into_owned();
    }
    #[cfg(unix)]
    display.into_owned()
}

pub fn open_relative_file(root: &Dir, relative: &Path) -> io::Result<File> {
    let mut options = cap_std::fs::OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    #[cfg(unix)]
    {
        use cap_std::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK | libc::O_NOCTTY);
        Ok(root.open_with(relative, &options)?.into_std())
    }
    #[cfg(windows)]
    {
        use cap_fs_ext::DirExt;
        use cap_std::fs::MetadataExt as CapMetadataExt;
        use std::path::Component;

        // Open every directory by handle, closing the race between checking a
        // name and traversing it. cap-std supplies the root-relative Win32 open.
        let mut directories = Vec::new();
        let mut components = relative.components().peekable();
        while let Some(Component::Normal(name)) = components.next() {
            if name.encode_wide().any(|unit| unit == u16::from(b':')) {
                break; // NTFS alternate streams aren't authorized file names.
            }
            let parent = directories.last().unwrap_or(root);
            if components.peek().is_none() {
                let file = parent.open_with(name, &options)?.into_std();
                if !is_reparse_point(&file.metadata()?) {
                    return Ok(file);
                }
                break;
            }
            let directory = parent.open_dir_nofollow(name)?;
            if directory.dir_metadata()?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                break;
            }
            directories.push(directory);
        }
        Err(io::Error::new(
            ErrorKind::PermissionDenied,
            "unsafe relative file",
        ))
    }
}

pub fn private_options() -> OpenOptions {
    let mut options = OpenOptions::new();
    #[cfg(unix)]
    options
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK);
    #[cfg(windows)]
    options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    options
}

pub fn open_private_file(path: &Path) -> io::Result<File> {
    let file = private_options().read(true).open(path)?;
    if !regular_file(&file.metadata()?) {
        return Err(io::Error::new(
            ErrorKind::PermissionDenied,
            "unsafe private file",
        ));
    }
    Ok(file)
}

pub fn private_lock_options() -> OpenOptions {
    let mut options = private_options();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(windows)]
    options.share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE);
    options
}

#[cfg(windows)]
pub fn open_metadata(path: &Path) -> io::Result<File> {
    OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
}

#[cfg(windows)]
pub fn unlink_open_file(root: &Dir, name: &str, writer: &File) -> io::Result<()> {
    use cap_std::fs::OpenOptionsExt;

    let mut options = cap_std::fs::OpenOptions::new();
    options
        .access_mode(DELETE | FILE_READ_ATTRIBUTES)
        .follow(FollowSymlinks::No);
    let deletion = root.open_with(name, &options)?.into_std();
    if !regular_file(&deletion.metadata()?) || identity(&deletion)? != identity(writer)? {
        return Err(io::Error::new(
            ErrorKind::PermissionDenied,
            "snapshot backing changed",
        ));
    }
    delete_by_handle(&deletion)?;
    drop(deletion);
    match root.symlink_metadata(name) {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
        Ok(_) => Err(io::Error::other("snapshot backing still has a name")),
    }
}

#[cfg(windows)]
pub fn delete_by_handle(file: &File) -> io::Result<()> {
    let info = FILE_DISPOSITION_INFO_EX {
        Flags: FILE_DISPOSITION_FLAG_DELETE | FILE_DISPOSITION_FLAG_POSIX_SEMANTICS,
    };
    if unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle(),
            FileDispositionInfoEx,
            (&info as *const FILE_DISPOSITION_INFO_EX).cast(),
            size_of::<FILE_DISPOSITION_INFO_EX>() as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub fn sync_directory(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    return File::open(path)?.sync_all();
    #[cfg(windows)]
    {
        // Windows provides no user-mode directory fsync. Private file
        // publications flush the staged file and use a write-through move.
        open_directory(path).map(drop)
    }
}

pub fn replace_private_file(source: &Path, target: &Path) -> io::Result<()> {
    #[cfg(unix)]
    return std::fs::rename(source, target);
    #[cfg(windows)]
    return move_private_file(source, target, MOVEFILE_REPLACE_EXISTING);
}

#[cfg(windows)]
pub fn publish_new_private_file(source: &Path, target: &Path) -> io::Result<()> {
    move_private_file(source, target, 0)
}

#[cfg(windows)]
fn move_private_file(source: &Path, target: &Path, flags: u32) -> io::Result<()> {
    // Pin both parent directories and pass extended-length names to Win32.
    let source_directory = open_directory(source.parent().ok_or(ErrorKind::InvalidInput)?)?;
    let target_directory = open_directory(target.parent().ok_or(ErrorKind::InvalidInput)?)?;
    let wide = |path: &Path, directory: &File| -> io::Result<Vec<u16>> {
        let file_name = path.file_name().ok_or(ErrorKind::InvalidInput)?;
        let path = final_path(directory)?.join(file_name);
        Ok(path.as_os_str().encode_wide().chain([0]).collect())
    };
    let source = wide(source, &source_directory)?;
    let target = wide(target, &target_directory)?;
    if unsafe {
        MoveFileExW(
            source.as_ptr(),
            target.as_ptr(),
            flags | MOVEFILE_WRITE_THROUGH,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}
