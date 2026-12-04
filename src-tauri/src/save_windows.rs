//! NTFS write access and same-directory publication for the Broker's save transaction.
use super::{native_fs, AuthorizedDocument, Dir, File, OpenOptions, Staging, MAX_TEXT};
use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::OpenOptionsExt as _;
use std::{
    ffi::{OsStr, OsString},
    io,
    mem::offset_of,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::OpenOptionsExt as _,
        io::AsRawHandle,
    },
    path::Path,
    ptr,
};
use windows_sys::{
    Wdk::Storage::FileSystem::{
        FileRenameInformation, NtSetInformationFile, FILE_RENAME_INFORMATION,
    },
    Win32::{
        Foundation::{RtlNtStatusToDosError, ERROR_INSUFFICIENT_BUFFER, ERROR_WRITE_PROTECT},
        Security::{
            GetKernelObjectSecurity, SetKernelObjectSecurity, ATTRIBUTE_SECURITY_INFORMATION,
            DACL_SECURITY_INFORMATION, GROUP_SECURITY_INFORMATION, LABEL_SECURITY_INFORMATION,
            OWNER_SECURITY_INFORMATION, SCOPE_SECURITY_INFORMATION, SE_DACL_AUTO_INHERITED,
            SE_SACL_AUTO_INHERITED,
        },
        Storage::FileSystem::*,
        System::IO::IO_STATUS_BLOCK,
    },
};

const SHARE_ALL: u32 = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
const SOURCE_ACCESS: u32 = FILE_GENERIC_READ | FILE_WRITE_DATA | DELETE;

pub(super) fn save_error(error: &io::Error, fallback: &'static str) -> &'static str {
    if crate::error::windows_sharing_violation(error) {
        "SAVE_SHARING_VIOLATION"
    } else if error.raw_os_error() == Some(ERROR_WRITE_PROTECT as i32) {
        "SAVE_READ_ONLY"
    } else if error.kind() == io::ErrorKind::PermissionDenied {
        "SAVE_ACCESS_DENIED"
    } else {
        fallback
    }
}

fn check_attributes(file: &File) -> Result<(), &'static str> {
    let stamp = native_fs::FileStamp::of(file).map_err(|_| "FILE_CHANGED")?;
    if stamp.mode & FILE_ATTRIBUTE_READONLY != 0 {
        return Err("SAVE_READ_ONLY");
    }
    // An EFS source must not be replaced by plaintext or staged in plaintext.
    if stamp.mode & FILE_ATTRIBUTE_ENCRYPTED != 0 {
        return Err("SAVE_METADATA_FAILED");
    }
    Ok(())
}

fn open_source(doc: &AuthorizedDocument, share: u32) -> Result<File, &'static str> {
    let mut options = OpenOptions::new();
    options
        .access_mode(SOURCE_ACCESS)
        .share_mode(share)
        .follow(FollowSymlinks::No);
    let file = doc
        .parent
        .open_with(&doc.name, &options)
        .map_err(|error| save_error(&error, "FILE_CHANGED"))?
        .into_std();
    let metadata = file.metadata().map_err(|_| "FILE_CHANGED")?;
    if !native_fs::regular_file(&metadata) {
        return Err("FILE_REPLACED");
    }
    check_attributes(&file)?;
    Ok(file)
}

fn check_parent(doc: &AuthorizedDocument) -> Result<(), &'static str> {
    let path = doc.path.parent().ok_or("FILE_REPLACED")?;
    let granted = std::fs::OpenOptions::new()
        .access_mode(FILE_ADD_FILE | FILE_READ_ATTRIBUTES)
        .share_mode(SHARE_ALL)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|error| save_error(&error, "SAVE_CREATE_FAILED"))?;
    let meta = granted.metadata().map_err(|_| "FILE_REPLACED")?;
    let pinned = doc
        .parent
        .try_clone()
        .map_err(|_| "FILE_REPLACED")?
        .into_std_file();
    if !meta.is_dir()
        || native_fs::is_reparse_point(&meta)
        || native_fs::final_path(&granted).map_err(|_| "FILE_REPLACED")? != path
        || native_fs::identity(&granted).map_err(|_| "FILE_REPLACED")?
            != native_fs::identity(&pinned).map_err(|_| "FILE_REPLACED")?
    {
        return Err("FILE_REPLACED");
    }
    Ok(())
}

pub(in crate::broker) fn check_write_access(
    doc: &AuthorizedDocument,
    read: &File,
) -> Result<(), &'static str> {
    check_attributes(read)?;
    check_parent(doc)?;
    let granted = open_source(doc, SHARE_ALL)?;
    if native_fs::identity(read).map_err(|_| "FILE_CHANGED")?
        != native_fs::identity(&granted).map_err(|_| "FILE_CHANGED")?
    {
        return Err("FILE_CHANGED");
    }
    Ok(())
}

pub(super) fn lock_source(doc: &AuthorizedDocument, read: &File) -> Result<File, String> {
    check_attributes(read)?;
    check_parent(doc)?;
    // Taking DELETE and withholding share-write and share-delete freezes this
    // NTFS file's data and name until we publish or restore it.
    open_source(doc, FILE_SHARE_READ).map_err(str::to_owned)
}

pub(super) fn create_staging(parent: &Dir, name: &str) -> Result<File, String> {
    let mut options = OpenOptions::new();
    options
        .read(true)
        .write(true)
        .create_new(true)
        .access_mode(FILE_GENERIC_READ | FILE_GENERIC_WRITE | DELETE | WRITE_DAC | WRITE_OWNER)
        .share_mode(0)
        .follow(FollowSymlinks::No);
    parent
        .open_with(name, &options)
        .map(cap_std::fs::File::into_std)
        .map_err(|error| save_error(&error, "SAVE_CREATE_FAILED").into())
}

pub(super) fn open_metadata_leaf(parent: &Dir, name: &OsStr) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options
        .access_mode(FILE_READ_ATTRIBUTES)
        .follow(FollowSymlinks::No);
    parent
        .open_with(name, &options)
        .map(cap_std::fs::File::into_std)
}

fn security(file: &File, parts: u32) -> Result<Vec<u32>, &'static str> {
    let mut needed = 0;
    let handle = file.as_raw_handle();
    if unsafe { GetKernelObjectSecurity(handle, parts, ptr::null_mut(), 0, &mut needed) } != 0
        || io::Error::last_os_error().raw_os_error() != Some(ERROR_INSUFFICIENT_BUFFER as i32)
        || !(4..=256 * 1024).contains(&needed)
    {
        return Err("SAVE_METADATA_FAILED");
    }
    let mut descriptor = vec![0u32; (needed as usize).div_ceil(size_of::<u32>())];
    if unsafe {
        GetKernelObjectSecurity(
            handle,
            parts,
            descriptor.as_mut_ptr().cast(),
            needed,
            &mut needed,
        )
    } == 0
    {
        return Err("SAVE_METADATA_FAILED");
    }
    Ok(descriptor)
}

fn comparable_security(mut descriptor: Vec<u32>) -> Vec<u32> {
    // The self-relative descriptor starts with a revision, a reserved byte,
    // and a 16-bit control field. Ignore only the auto-inheritance bookkeeping.
    descriptor[0] &= !(u32::from(SE_DACL_AUTO_INHERITED | SE_SACL_AUTO_INHERITED) << 16);
    descriptor
}

const SECURITY_PARTS: [u32; 4] = [
    OWNER_SECURITY_INFORMATION | GROUP_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
    LABEL_SECURITY_INFORMATION,
    ATTRIBUTE_SECURITY_INFORMATION,
    SCOPE_SECURITY_INFORMATION,
];

pub(super) fn preserve_security(source: &File, staged: &File) -> Result<(), String> {
    for parts in SECURITY_PARTS {
        let source_descriptor = security(source, parts)?;
        let expected = comparable_security(source_descriptor.clone());
        if comparable_security(security(staged, parts)?) == expected {
            continue;
        }
        if unsafe {
            SetKernelObjectSecurity(
                staged.as_raw_handle(),
                parts,
                source_descriptor.as_ptr().cast_mut().cast(),
            )
        } == 0
            || comparable_security(security(staged, parts)?) != expected
        {
            return Err("SAVE_METADATA_FAILED".into());
        }
    }
    Ok(())
}

pub(super) fn preserve_metadata(source: &File, staged: &File) -> Result<(), String> {
    check_attributes(source)?;
    preserve_security(source, staged)?;
    preserve_streams(source, staged)?;
    let mut basic = FILE_BASIC_INFO::default();
    let size = size_of::<FILE_BASIC_INFO>() as u32;
    if unsafe {
        GetFileInformationByHandleEx(
            source.as_raw_handle(),
            FileBasicInfo,
            (&mut basic as *mut FILE_BASIC_INFO).cast(),
            size,
        )
    } == 0
    {
        return Err("SAVE_METADATA_FAILED".into());
    }
    let staged_basic = FILE_BASIC_INFO {
        CreationTime: basic.CreationTime,
        FileAttributes: basic.FileAttributes
            & (FILE_ATTRIBUTE_ARCHIVE
                | FILE_ATTRIBUTE_HIDDEN
                | FILE_ATTRIBUTE_SYSTEM
                | FILE_ATTRIBUTE_NOT_CONTENT_INDEXED),
        ..Default::default()
    };
    if unsafe {
        SetFileInformationByHandle(
            staged.as_raw_handle(),
            FileBasicInfo,
            (&staged_basic as *const FILE_BASIC_INFO).cast(),
            size,
        )
    } == 0
    {
        return Err("SAVE_METADATA_FAILED".into());
    }
    Ok(())
}

fn preserve_streams(source: &File, staged: &File) -> Result<(), String> {
    let mut read_context = ptr::null_mut();
    let mut write_context = ptr::null_mut();
    let result = (|| {
        let mut read = |bytes: &mut [u8]| {
            let mut count = 0;
            if unsafe {
                BackupRead(
                    source.as_raw_handle(),
                    bytes.as_mut_ptr(),
                    bytes.len() as u32,
                    &mut count,
                    0,
                    0,
                    &mut read_context,
                )
            } == 0
            {
                return Err(save_error(
                    &io::Error::last_os_error(),
                    "SAVE_METADATA_FAILED",
                ));
            }
            Ok(count as usize)
        };
        // Bound extra streams independently of the document body.
        let mut remaining = MAX_TEXT;
        let mut entry = Vec::new();
        loop {
            // WIN32_STREAM_ID's fixed header is 20 bytes, followed by the name and data.
            let mut header = [0u8; 20];
            let size = read(&mut header)?;
            if size == 0 {
                return Ok(());
            }
            if size != header.len() {
                return Err("SAVE_METADATA_FAILED");
            }
            let kind = u32::from_le_bytes(header[0..4].try_into().unwrap());
            let payload = u64::from_le_bytes(header[8..16].try_into().unwrap());
            let name = u32::from_le_bytes(header[16..20].try_into().unwrap()) as u64;
            // The default stream is user-supplied. Never replay link, identity,
            // or reparse records into the staged file.
            let copy = matches!(kind, BACKUP_ALTERNATE_DATA | BACKUP_EA_DATA);
            let budget = if kind == BACKUP_DATA {
                MAX_TEXT
            } else {
                remaining
            };
            let length = name
                .checked_add(payload)
                .filter(|size| *size <= budget)
                .ok_or("SAVE_METADATA_FAILED")?;
            if kind != BACKUP_DATA {
                remaining -= length;
            }
            entry.clear();
            entry.extend_from_slice(&header);
            entry.resize(header.len() + length as usize, 0);
            if length != 0 && read(&mut entry[header.len()..])? != length as usize {
                return Err("SAVE_METADATA_FAILED");
            }
            if copy {
                let mut written = 0;
                if unsafe {
                    BackupWrite(
                        staged.as_raw_handle(),
                        entry.as_ptr(),
                        entry.len() as u32,
                        &mut written,
                        0,
                        0,
                        &mut write_context,
                    )
                } == 0
                {
                    return Err(save_error(
                        &io::Error::last_os_error(),
                        "SAVE_METADATA_FAILED",
                    ));
                }
                if written as usize != entry.len() {
                    return Err("SAVE_METADATA_FAILED");
                }
            }
        }
    })();
    // Abort closes the API contexts. It does not roll back streams already written.
    unsafe {
        let mut count = 0;
        BackupRead(
            source.as_raw_handle(),
            ptr::null_mut(),
            0,
            &mut count,
            1,
            0,
            &mut read_context,
        );
        BackupWrite(
            staged.as_raw_handle(),
            ptr::null(),
            0,
            &mut count,
            1,
            0,
            &mut write_context,
        );
    }
    result.map_err(str::to_owned)
}

fn rename_in_parent(file: &File, name: &OsStr) -> io::Result<()> {
    let leaf: Vec<_> = name.encode_wide().collect();
    if leaf.is_empty()
        || leaf.len() > 255
        || !matches!(
            Path::new(name).components().next(),
            Some(std::path::Component::Normal(_))
        )
        || leaf.iter().any(|unit| matches!(*unit, 0 | 47 | 58 | 92))
    {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let offset = offset_of!(FILE_RENAME_INFORMATION, FileName);
    let name_bytes = std::mem::size_of_val(leaf.as_slice());
    let size = (offset + name_bytes).max(size_of::<FILE_RENAME_INFORMATION>());
    let mut bytes = vec![0usize; size.div_ceil(size_of::<usize>())];
    let info = bytes.as_mut_ptr().cast::<FILE_RENAME_INFORMATION>();
    let mut status = IO_STATUS_BLOCK::default();
    // A null RootDirectory and an unqualified leaf tell NtSetInformationFile
    // to use the open file's current directory. ReplaceIfExists stays false.
    let result = unsafe {
        (*info).FileNameLength = name_bytes as u32;
        ptr::copy_nonoverlapping(
            leaf.as_ptr(),
            info.cast::<u8>().add(offset).cast::<u16>(),
            leaf.len(),
        );
        NtSetInformationFile(
            file.as_raw_handle(),
            &mut status,
            info.cast(),
            size as u32,
            FileRenameInformation,
        )
    };
    if result < 0 {
        return Err(io::Error::from_raw_os_error(
            unsafe { RtlNtStatusToDosError(result) } as i32,
        ));
    }
    Ok(())
}

fn recovery_name(doc: &AuthorizedDocument) -> OsString {
    let mut name = OsString::from(".quickfile-recovery-");
    let label = doc.name.encode_wide().take(180).collect::<Vec<_>>();
    name.push(OsString::from_wide(&label));
    name.push(format!("-{}.bak", uuid::Uuid::new_v4()));
    name
}

pub(super) struct Backup {
    name: OsString,
}
impl Backup {
    pub(super) fn label(&self) -> String {
        self.name.to_string_lossy().into_owned()
    }
}

pub(super) enum Publication {
    Committed {
        backup: Backup,
        verified_after_error: bool,
    },
    Interrupted {
        code: &'static str,
        backup: Option<Backup>,
    },
}

pub(super) fn publish(
    doc: &AuthorizedDocument,
    temp: &mut Staging,
    source: &File,
    before_publish: impl FnOnce() -> io::Result<()>,
    acknowledge: impl FnOnce() -> io::Result<()>,
) -> Result<Publication, String> {
    doc.verify_parent()?;
    check_attributes(source)?;
    for parts in SECURITY_PARTS {
        if comparable_security(security(source, parts)?)
            != comparable_security(security(&temp.file, parts)?)
        {
            return Err("SAVE_METADATA_FAILED".into());
        }
    }
    let candidate = native_fs::identity(&temp.file).map_err(|_| "SAVE_STAGING_REPLACED")?;
    let backup = Backup {
        name: recovery_name(doc),
    };
    // ReplaceFileW reopens the staging path and follows a substituted staging
    // symlink. Move the exact guarded original out of the way by handle, then
    // publish the flushed candidate with a single no-clobber rename.
    rename_in_parent(source, &backup.name)
        .map_err(|error| save_error(&error, "SAVE_REPLACE_FAILED"))?;
    let publication = before_publish()
        .and_then(|()| rename_in_parent(&temp.file, &doc.name))
        .and_then(|()| acknowledge());
    match publication {
        Ok(()) => {
            temp.remove = false;
            Ok(Publication::Committed {
                backup,
                verified_after_error: false,
            })
        }
        Err(error) => {
            if open_metadata_leaf(&doc.parent, &doc.name).is_ok_and(|file| {
                native_fs::identity(&file).is_ok_and(|identity| identity == candidate)
            }) {
                temp.remove = false;
                return Ok(Publication::Committed {
                    backup,
                    verified_after_error: true,
                });
            }
            // Cleanup may only remove the staged name. If publication could
            // have moved it, keep both files until the outcome can be examined.
            temp.remove = temp.verify_name().is_ok();
            let restored = rename_in_parent(source, &doc.name).is_ok();
            Ok(Publication::Interrupted {
                code: save_error(&error, "SAVE_REPLACE_FAILED"),
                backup: (!restored).then_some(backup),
            })
        }
    }
}
