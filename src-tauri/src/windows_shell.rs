use std::{
    ffi::{OsStr, OsString},
    io,
    os::windows::ffi::{OsStrExt, OsStringExt},
    path::{Component, Path, PathBuf, Prefix},
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    System::Com::{CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED},
    UI::{
        Shell::{
            SHGetPathFromIDListEx, SHOpenFolderAndSelectItems, SHParseDisplayName, ShellExecuteW,
            GPFIDL_DEFAULT,
        },
        WindowsAndMessaging::SW_SHOWNORMAL,
    },
};

struct Apartment;

impl Apartment {
    fn initialize() -> io::Result<Self> {
        let result = unsafe { CoInitializeEx(null(), COINIT_APARTMENTTHREADED as u32) };
        shell_result(result).map(|()| Self)
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

fn shell_result(result: i32) -> io::Result<()> {
    if result < 0 {
        Err(io::Error::from_raw_os_error(result))
    } else {
        Ok(())
    }
}

pub fn reveal(path: &Path) -> io::Result<()> {
    let _apartment = Apartment::initialize()?;
    let mut name: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    // The Shell uses DOS/UNC parsing names. Preserve the original UTF-16.
    if let Some(Component::Prefix(prefix)) = path.components().next() {
        match prefix.kind() {
            Prefix::VerbatimDisk(_) => {
                name.drain(..4);
            }
            Prefix::VerbatimUNC(..) => {
                // Keep two units for the UNC slashes while removing "\\?\UNC\".
                name.drain(..6);
                name[0] = b'\\' as u16;
            }
            _ => {}
        }
    }
    let mut item = null_mut();
    shell_result(unsafe {
        SHParseDisplayName(name.as_ptr(), null_mut(), &mut item, 0, null_mut())
    })?;
    if item.is_null() {
        return Err(io::Error::other("Shell file item missing"));
    }
    let mut shell_path = vec![0; 32_768];
    let resolved = unsafe {
        SHGetPathFromIDListEx(
            item,
            shell_path.as_mut_ptr(),
            shell_path.len() as u32,
            GPFIDL_DEFAULT,
        )
    };
    let result = (|| {
        if resolved == 0 {
            return Err(io::Error::other("Shell file path missing"));
        }
        let end = shell_path
            .iter()
            .position(|&unit| unit == 0)
            .unwrap_or(shell_path.len());
        let shell_path = PathBuf::from(OsString::from_wide(&shell_path[..end]));
        // Shell parsing can normalize a name. Check that the resulting item
        // still names the exact native path the Broker authorized.
        if shell_path.canonicalize()? != path {
            return Err(io::Error::other("Shell resolved a different file path"));
        }
        shell_result(unsafe { SHOpenFolderAndSelectItems(item, 0, null(), 0) })
    })();
    unsafe { CoTaskMemFree(item.cast()) };
    result
}

pub fn open_external(url: &str) -> io::Result<()> {
    let _apartment = Apartment::initialize()?;
    // The Broker supplies a gesture-authorized HTTP(S) URL. Pass it as a single
    // Shell target with no executable name, parameters or command interpreter.
    let target: Vec<_> = OsStr::new(url).encode_wide().chain([0]).collect();
    let result = unsafe {
        ShellExecuteW(
            null_mut(),
            windows_sys::w!("open"),
            target.as_ptr(),
            null(),
            null(),
            SW_SHOWNORMAL,
        )
    };
    if result as isize > 32 {
        Ok(())
    } else {
        Err(io::Error::other("No browser accepted the URL"))
    }
}
