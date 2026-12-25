//! NTFS write access and same-directory publication for the Broker's save transaction.
#[path = "save_windows/transaction_api.rs"]
mod transaction_api;

use super::{native_fs, AuthorizedDocument, File, OpenOptions, Staging, MAX_TEXT};
use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::OpenOptionsExt as _;
use std::{
    ffi::OsString,
    io::{self, Write},
    mem::offset_of,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::OpenOptionsExt as _,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::Path,
    ptr,
};
use transaction_api::TransactionApi;
use windows_sys::Win32::{
    Foundation::{
        ERROR_INSUFFICIENT_BUFFER, ERROR_INVALID_FUNCTION, ERROR_NOT_SUPPORTED,
        ERROR_RM_NOT_ACTIVE, ERROR_TRANSACTIONMANAGER_NOT_ONLINE,
        ERROR_TRANSACTIONS_UNSUPPORTED_REMOTE, ERROR_TRANSACTION_ALREADY_ABORTED,
        ERROR_TRANSACTION_ALREADY_COMMITTED, ERROR_WRITE_PROTECT, INVALID_HANDLE_VALUE,
    },
    Security::{
        GetKernelObjectSecurity, SetKernelObjectSecurity, ATTRIBUTE_SECURITY_INFORMATION,
        DACL_SECURITY_INFORMATION, GROUP_SECURITY_INFORMATION, LABEL_SECURITY_INFORMATION,
        OWNER_SECURITY_INFORMATION, SCOPE_SECURITY_INFORMATION, SE_DACL_AUTO_INHERITED,
        SE_SACL_AUTO_INHERITED,
    },
    Storage::FileSystem::*,
    System::{
        SystemServices::FILE_SUPPORTS_TRANSACTIONS, WindowsProgramming::STREAM_SPARSE_ATTRIBUTE,
    },
};

const SHARE_ALL: u32 = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
const SOURCE_ACCESS: u32 = FILE_GENERIC_READ | FILE_WRITE_DATA | DELETE;

pub(super) fn save_error(error: &io::Error, fallback: &'static str) -> &'static str {
    let win32 = error.raw_os_error().map(|code| code as u32);
    if crate::error::windows_sharing_violation(error) {
        "SAVE_SHARING_VIOLATION"
    } else if win32 == Some(ERROR_WRITE_PROTECT) {
        "SAVE_READ_ONLY"
    } else if error.kind() == io::ErrorKind::PermissionDenied {
        "SAVE_ACCESS_DENIED"
    } else {
        fallback
    }
}

fn transaction_error(error: &io::Error, fallback: &'static str) -> &'static str {
    if matches!(
        error.raw_os_error().map(|code| code as u32),
        Some(
            ERROR_INVALID_FUNCTION
                | ERROR_NOT_SUPPORTED
                | ERROR_RM_NOT_ACTIVE
                | ERROR_TRANSACTIONMANAGER_NOT_ONLINE
                | ERROR_TRANSACTIONS_UNSUPPORTED_REMOTE
        )
    ) {
        return "SAVE_ATOMIC_UNAVAILABLE";
    }
    save_error(error, fallback)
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

/// The last uncommitted transaction handle rolls back on close. The staged
/// file handle must be closed first.
pub(super) struct SaveTransaction {
    handle: OwnedHandle,
    api: &'static TransactionApi,
}

impl SaveTransaction {
    pub(super) fn new(source: &File) -> Result<Self, String> {
        let api = TransactionApi::get().ok_or("SAVE_ATOMIC_UNAVAILABLE")?;
        let mut flags = 0;
        if unsafe {
            GetVolumeInformationByHandleW(
                source.as_raw_handle(),
                ptr::null_mut(),
                0,
                ptr::null_mut(),
                ptr::null_mut(),
                &mut flags,
                ptr::null_mut(),
                0,
            )
        } == 0
            || flags & FILE_SUPPORTS_TRANSACTIONS == 0
        {
            return Err("SAVE_ATOMIC_UNAVAILABLE".into());
        }
        let handle = unsafe {
            (api.create)(
                ptr::null_mut(),
                ptr::null_mut(),
                TRANSACTION_DO_NOT_PROMOTE,
                0,
                0,
                0,
                ptr::null(),
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(
                transaction_error(&io::Error::last_os_error(), "SAVE_CREATE_FAILED").into(),
            );
        }
        Ok(Self {
            handle: unsafe { OwnedHandle::from_raw_handle(handle) },
            api,
        })
    }

    fn open(
        &self,
        path: &Path,
        access: u32,
        share: FILE_SHARE_MODE,
        disposition: FILE_CREATION_DISPOSITION,
    ) -> io::Result<File> {
        let wide: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
        let handle = unsafe {
            (self.api.open)(
                wide.as_ptr(),
                access,
                share,
                ptr::null(),
                disposition,
                FILE_FLAG_OPEN_REPARSE_POINT,
                ptr::null_mut(),
                self.handle.as_raw_handle(),
                ptr::null(),
                ptr::null(),
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        Ok(unsafe { File::from_raw_handle(handle) })
    }

    pub(super) fn create_staging(
        &self,
        doc: &AuthorizedDocument,
        path: &Path,
    ) -> Result<File, String> {
        doc.verify_parent()?;
        let file = self
            .open(
                path,
                FILE_GENERIC_READ | FILE_GENERIC_WRITE | DELETE | WRITE_DAC | WRITE_OWNER,
                0,
                CREATE_NEW,
            )
            .map_err(|error| transaction_error(&error, "SAVE_CREATE_FAILED"))?;
        doc.verify_parent()?;
        self.verify_name(path, &file)?;
        Ok(file)
    }

    pub(super) fn verify_name(&self, path: &Path, file: &File) -> Result<(), String> {
        let named = self
            .open(path, FILE_READ_ATTRIBUTES, SHARE_ALL, OPEN_EXISTING)
            .map_err(|_| "SAVE_STAGING_REPLACED")?;
        verify_file_path(&named, path).map_err(|_| "SAVE_STAGING_REPLACED")?;
        if native_fs::identity(&named).map_err(|_| "SAVE_STAGING_REPLACED")?
            != native_fs::identity(file).map_err(|_| "SAVE_STAGING_REPLACED")?
        {
            return Err("SAVE_STAGING_REPLACED".into());
        }
        Ok(())
    }

    pub(super) fn lock_source(
        &self,
        doc: &AuthorizedDocument,
        read: &File,
    ) -> Result<File, String> {
        check_attributes(read)?;
        check_parent(doc)?;
        // The TxF writer lock covers data, name and security writes until commit
        // or rollback. Compatible ordinary readers keep their committed view.
        let source = self
            .open(&doc.path, SOURCE_ACCESS, SHARE_ALL, OPEN_EXISTING)
            .map_err(|error| transaction_error(&error, "FILE_CHANGED"))?;
        doc.verify_parent()?;
        verify_file_path(&source, &doc.path)?;
        check_attributes(&source)?;
        Ok(source)
    }

    fn commit(&self) -> io::Result<()> {
        if unsafe { (self.api.commit)(self.handle.as_raw_handle()) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    fn disposition(&self) -> TransactionOutcome {
        let mut outcome = 0;
        let ok = unsafe {
            (self.api.information)(
                self.handle.as_raw_handle(),
                &mut outcome,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                0,
                ptr::null_mut(),
            )
        };
        if ok != 0 {
            match outcome as TRANSACTION_OUTCOME {
                value if value == TransactionOutcomeCommitted => {
                    return TransactionOutcome::Committed
                }
                value if value == TransactionOutcomeAborted => {
                    return TransactionOutcome::RolledBack
                }
                _ => {}
            }
        }
        if unsafe { (self.api.rollback)(self.handle.as_raw_handle()) } != 0 {
            return TransactionOutcome::RolledBack;
        }
        match io::Error::last_os_error()
            .raw_os_error()
            .map(|code| code as u32)
        {
            Some(ERROR_TRANSACTION_ALREADY_COMMITTED) => TransactionOutcome::Committed,
            Some(ERROR_TRANSACTION_ALREADY_ABORTED) => TransactionOutcome::RolledBack,
            _ => TransactionOutcome::Unknown,
        }
    }
}

fn verify_file_path(file: &File, authorized: &Path) -> Result<(), &'static str> {
    if !native_fs::regular_file(&file.metadata().map_err(|_| "FILE_REPLACED")?)
        || native_fs::final_path(file).map_err(|_| "FILE_REPLACED")? != authorized
    {
        return Err("FILE_REPLACED");
    }
    Ok(())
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

fn preserve_security(source: &File, staged: &File) -> Result<(), String> {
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

pub(super) fn preserve_metadata(source: &File, temp: &Staging, body_limit: u64) -> Result<(), String> {
    check_attributes(source)?;
    preserve_streams(source, temp, body_limit)?;
    preserve_security(source, &temp.file)?;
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
            temp.file.as_raw_handle(),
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

fn write_alternate_stream(
    temp: &Staging,
    name: &[u8],
    contents: &[u8],
) -> Result<(), &'static str> {
    let name: Vec<_> = name
        .chunks_exact(2)
        .map(|unit| u16::from_le_bytes([unit[0], unit[1]]))
        .collect();
    let Some(name_only) = name.strip_prefix(&[b':' as u16]).and_then(|s| {
        s.strip_suffix(&[
            b':' as u16,
            b'$' as u16,
            b'D' as u16,
            b'A' as u16,
            b'T' as u16,
            b'A' as u16,
        ])
    }) else {
        return Err("SAVE_METADATA_FAILED");
    };
    if name_only.is_empty()
        || name_only
            .iter()
            .any(|unit| matches!(*unit, 0 | 47 | 58 | 92))
    {
        return Err("SAVE_METADATA_FAILED");
    }
    // BackupWrite reopens the staged stream outside the transaction. Open the
    // validated stream of the private staged file explicitly in the same TxF.
    let mut path = temp.path.as_os_str().to_os_string();
    path.push(OsString::from_wide(&name));
    let mut stream = temp
        .transaction
        .open(
            Path::new(&path),
            FILE_WRITE_DATA | FILE_READ_ATTRIBUTES | SYNCHRONIZE,
            SHARE_ALL,
            CREATE_NEW,
        )
        .map_err(|error| transaction_error(&error, "SAVE_METADATA_FAILED"))?;
    if native_fs::identity(&stream).map_err(|_| "SAVE_METADATA_FAILED")?
        != native_fs::identity(&temp.file).map_err(|_| "SAVE_METADATA_FAILED")?
    {
        return Err("SAVE_STAGING_REPLACED");
    }
    stream
        .write_all(contents)
        .and_then(|()| stream.sync_all())
        .map_err(|error| transaction_error(&error, "SAVE_METADATA_FAILED"))
}

fn preserve_streams(source: &File, temp: &Staging, body_limit: u64) -> Result<(), String> {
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
            let attributes = u32::from_le_bytes(header[4..8].try_into().unwrap());
            let payload = u64::from_le_bytes(header[8..16].try_into().unwrap());
            let name = u32::from_le_bytes(header[16..20].try_into().unwrap()) as u64;
            // The default stream is user-supplied. Never replay link, identity,
            // or reparse records into the staged file.
            let budget = if kind == BACKUP_DATA {
                body_limit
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
            if kind == BACKUP_ALTERNATE_DATA {
                if name % 2 != 0 || attributes & STREAM_SPARSE_ATTRIBUTE != 0 {
                    return Err("SAVE_METADATA_FAILED");
                }
                let name_end = header.len() + name as usize;
                write_alternate_stream(temp, &entry[header.len()..name_end], &entry[name_end..])?;
            } else if kind == BACKUP_EA_DATA {
                let mut written = 0;
                if unsafe {
                    BackupWrite(
                        temp.file.as_raw_handle(),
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
            temp.file.as_raw_handle(),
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

fn replace_in_parent(file: &File, target: &Path) -> io::Result<()> {
    let wide: Vec<_> = target.as_os_str().encode_wide().collect();
    let offset = offset_of!(FILE_RENAME_INFO, FileName);
    let name_bytes = std::mem::size_of_val(wide.as_slice());
    let size = (offset + name_bytes + size_of::<u16>()).max(size_of::<FILE_RENAME_INFO>());
    let mut bytes = vec![0usize; size.div_ceil(size_of::<usize>())];
    let info = bytes.as_mut_ptr().cast::<FILE_RENAME_INFO>();
    // Rename the staged handle to the exact authorized path. TxF pins its
    // ancestors and keeps this replacement private until commit.
    let result = unsafe {
        (*info).Anonymous.ReplaceIfExists = true;
        (*info).FileNameLength = name_bytes as u32;
        ptr::copy_nonoverlapping(
            wide.as_ptr(),
            info.cast::<u8>().add(offset).cast::<u16>(),
            wide.len(),
        );
        SetFileInformationByHandle(
            file.as_raw_handle(),
            FileRenameInfo,
            info.cast(),
            size as u32,
        )
    };
    if result == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub(super) enum TransactionOutcome {
    Committed,
    RolledBack,
    Unknown,
}

pub(super) struct UnconfirmedPublication {
    pub(super) file: native_fs::FileStamp,
    pub(super) error: &'static str,
    transaction: SaveTransaction,
}

impl UnconfirmedPublication {
    pub(super) fn disposition(&self) -> TransactionOutcome {
        self.transaction.disposition()
    }
}

pub(super) enum Publication {
    Committed(native_fs::FileStamp),
    Unconfirmed(UnconfirmedPublication),
}

pub(super) fn publish(
    doc: &AuthorizedDocument,
    temp: Staging,
    source: File,
    before_commit: impl FnOnce() -> io::Result<()>,
    acknowledge: impl FnOnce() -> io::Result<()>,
) -> Result<Publication, String> {
    doc.verify_parent()?;
    check_attributes(&source)?;
    for parts in SECURITY_PARTS {
        if comparable_security(security(&source, parts)?)
            != comparable_security(security(&temp.file, parts)?)
        {
            return Err("SAVE_METADATA_FAILED".into());
        }
    }
    // NTFS keeps the write lock after the source handle closes, including
    // protection against other processes changing the DACL or replacing the name.
    drop(source);
    replace_in_parent(&temp.file, &doc.path)
        .map_err(|error| transaction_error(&error, "SAVE_REPLACE_FAILED"))?;
    temp.transaction.verify_name(&doc.path, &temp.file)?;
    let file = native_fs::FileStamp::of(&temp.file).map_err(|_| "SAVE_STAGING_REPLACED")?;
    let Staging {
        file: staged,
        transaction,
        ..
    } = temp;
    drop(staged);
    let failure = match before_commit()
        .and_then(|()| transaction.commit())
        .and_then(|()| acknowledge())
    {
        Ok(()) => return Ok(Publication::Committed(file)),
        Err(error) => error,
    };
    Ok(Publication::Unconfirmed(UnconfirmedPublication {
        file,
        error: transaction_error(&failure, "SAVE_REPLACE_FAILED"),
        transaction,
    }))
}
