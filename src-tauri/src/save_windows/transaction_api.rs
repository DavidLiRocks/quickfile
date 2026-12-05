use std::{ffi::c_void, mem::transmute, ptr, sync::OnceLock};
use windows_sys::{
    core::{w, BOOL, GUID, PCWSTR, PWSTR},
    Win32::{
        Foundation::{FreeLibrary, HANDLE},
        Security::SECURITY_ATTRIBUTES,
        Storage::FileSystem::{
            FILE_CREATION_DISPOSITION, FILE_FLAGS_AND_ATTRIBUTES, FILE_SHARE_MODE, TXFS_MINIVERSION,
        },
        System::LibraryLoader::{
            GetModuleHandleW, GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32,
        },
    },
};

type CreateTransaction = unsafe extern "system" fn(
    *mut SECURITY_ATTRIBUTES,
    *mut GUID,
    u32,
    u32,
    u32,
    u32,
    PCWSTR,
) -> HANDLE;
type CreateFileTransacted = unsafe extern "system" fn(
    PCWSTR,
    u32,
    FILE_SHARE_MODE,
    *const SECURITY_ATTRIBUTES,
    FILE_CREATION_DISPOSITION,
    FILE_FLAGS_AND_ATTRIBUTES,
    HANDLE,
    HANDLE,
    *const TXFS_MINIVERSION,
    *const c_void,
) -> HANDLE;
type TransactionAction = unsafe extern "system" fn(HANDLE) -> BOOL;
type GetTransactionInformation =
    unsafe extern "system" fn(HANDLE, *mut u32, *mut u32, *mut u32, *mut u32, u32, PWSTR) -> BOOL;

pub(super) struct TransactionApi {
    pub create: CreateTransaction,
    pub open: CreateFileTransacted,
    pub commit: TransactionAction,
    pub rollback: TransactionAction,
    pub information: GetTransactionInformation,
}

impl TransactionApi {
    pub(super) fn get() -> Option<&'static Self> {
        static API: OnceLock<Option<TransactionApi>> = OnceLock::new();
        API.get_or_init(Self::load).as_ref()
    }

    fn load() -> Option<Self> {
        // TxF is optional. Load it for saving so the reader can still start
        // and open files if a future Windows version removes the exports.
        let kernel32 = unsafe { GetModuleHandleW(w!("kernel32.dll")) };
        if kernel32.is_null() {
            return None;
        }
        let ktm = unsafe {
            LoadLibraryExW(
                w!("ktmw32.dll"),
                ptr::null_mut(),
                LOAD_LIBRARY_SEARCH_SYSTEM32,
            )
        };
        if ktm.is_null() {
            return None;
        }

        // The signatures above mirror the Win32 prototypes. Keep the module
        // reference for the process lifetime when all pointers are available.
        let api = (|| unsafe {
            let create = GetProcAddress(ktm, c"CreateTransaction".as_ptr().cast())?;
            let open = GetProcAddress(kernel32, c"CreateFileTransactedW".as_ptr().cast())?;
            let commit = GetProcAddress(ktm, c"CommitTransaction".as_ptr().cast())?;
            let rollback = GetProcAddress(ktm, c"RollbackTransaction".as_ptr().cast())?;
            let information = GetProcAddress(ktm, c"GetTransactionInformation".as_ptr().cast())?;
            Some(Self {
                create: transmute::<_, CreateTransaction>(create),
                open: transmute::<_, CreateFileTransacted>(open),
                commit: transmute::<_, TransactionAction>(commit),
                rollback: transmute::<_, TransactionAction>(rollback),
                information: transmute::<_, GetTransactionInformation>(information),
            })
        })();
        if api.is_none() {
            unsafe { FreeLibrary(ktm) };
        }
        api
    }
}
