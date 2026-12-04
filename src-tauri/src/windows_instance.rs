//! Explorer and command-line launches use native arguments, before Tauri or
//! the application data lock. Only the owner creates a WebView.
use crate::{
    broker::bulk_open::{IntentStamp, Origin, MAX_INPUTS, MAX_QUEUED_PATH_BYTES},
    bulk_ingress::BulkIngress,
};
use std::{
    cell::OnceCell,
    ffi::OsString,
    io,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{self, PathBuf},
    ptr::{null, null_mut},
    sync::Arc,
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WAIT_ABANDONED, WAIT_OBJECT_0, WAIT_TIMEOUT, WPARAM},
    System::{
        DataExchange::COPYDATASTRUCT,
        LibraryLoader::GetModuleHandleW,
        Threading::{CreateMutexW, ReleaseMutex, WaitForSingleObject},
    },
    UI::WindowsAndMessaging::{
        AllowSetForegroundWindow, CreateWindowExW, DefWindowProcW, DestroyWindow, FindWindowExW,
        GetWindowLongPtrW, GetWindowThreadProcessId, RegisterClassW, SendMessageTimeoutW,
        SetWindowLongPtrW, CREATESTRUCTW, GWLP_USERDATA, HWND_MESSAGE, SMTO_BLOCK,
        SMTO_ERRORONEXIT, WM_COPYDATA, WM_NCCREATE, WNDCLASSW,
    },
};

const WINDOW_CLASS: windows_sys::core::PCWSTR = windows_sys::w!("QuickFileDocumentOpen");
const PATHS: usize = 1;
const INPUT_LIMIT: usize = 2;
const BYTE_LIMIT: usize = 3;
const MAX_MESSAGE_BYTES: usize = MAX_QUEUED_PATH_BYTES;
const FORWARD_TIMEOUT: Duration = Duration::from_secs(30);

struct Launch {
    kind: usize,
    paths: Vec<u16>,
}

impl Launch {
    fn new(args: impl IntoIterator<Item = OsString>) -> Self {
        let mut paths = Vec::new();
        for (index, arg) in args.into_iter().enumerate() {
            if index == MAX_INPUTS {
                return Self {
                    kind: INPUT_LIMIT,
                    paths: Vec::new(),
                };
            }
            // Windows resolves relative paths, including drive-relative paths, against
            // this process's directories. An unresolved argument keeps its batch slot.
            let absolute = path::absolute(arg).unwrap_or_default();
            paths.extend(absolute.as_os_str().encode_wide().chain([0]));
            if std::mem::size_of_val(paths.as_slice()) > MAX_MESSAGE_BYTES {
                return Self {
                    kind: BYTE_LIMIT,
                    paths: Vec::new(),
                };
            }
        }
        Self { kind: PATHS, paths }
    }
}

fn decode_paths(message: &[u16]) -> Option<Vec<PathBuf>> {
    if message.is_empty() {
        return Some(Vec::new());
    }
    let mut paths = Vec::new();
    for part in message.strip_suffix(&[0])?.split(|unit| *unit == 0) {
        let path = PathBuf::from(OsString::from_wide(part));
        if paths.len() == MAX_INPUTS || (!path.is_absolute() && !part.is_empty()) {
            return None;
        }
        paths.push(path);
    }
    Some(paths)
}

struct Receiver {
    ingress: Arc<BulkIngress>,
    app: OnceCell<tauri::AppHandle>,
}

impl Receiver {
    fn accept(&self, kind: usize, message: &[u16]) -> bool {
        let stamp = IntentStamp::capture(Origin::Explorer);
        let result = match kind {
            PATHS => match decode_paths(message) {
                Some(paths) if paths.is_empty() => Ok(()),
                Some(paths) => self.ingress.enqueue(stamp, paths),
                None => return false,
            },
            INPUT_LIMIT if message.is_empty() => self.ingress.reject("BATCH_INPUT_LIMIT"),
            BYTE_LIMIT if message.is_empty() => self.ingress.reject("BATCH_CAPACITY"),
            _ => return false,
        };
        if let Err(code) = result {
            eprintln!("QuickFile open input admission: {code}");
        }
        if let Some(app) = self.app.get() {
            let _ = app.emit_to("main", "quickfile:open-events-available", ());
            if app.get_webview_window("main").is_some_and(|window| {
                window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(false)
            }) {
                crate::native02::foreground(app);
            }
        }
        true
    }
}

struct InstanceLock(OwnedHandle);

impl Drop for InstanceLock {
    fn drop(&mut self) {
        unsafe {
            ReleaseMutex(self.0.as_raw_handle());
        }
    }
}

pub struct Instance {
    window: HWND,
    receiver: Box<Receiver>,
    _lock: InstanceLock,
}

impl Instance {
    pub fn bind(&self, app: &tauri::AppHandle) {
        let _ = self.receiver.app.set(app.clone());
    }
}

impl Drop for Instance {
    fn drop(&mut self) {
        // Destroy on the creating thread while the receiver and mutex still live.
        unsafe {
            DestroyWindow(self.window);
        }
    }
}

pub fn start(identifier: &str, ingress: Arc<BulkIngress>) -> io::Result<Option<Instance>> {
    let launch = Launch::new(std::env::args_os().skip(1));
    let name: Vec<u16> = format!(r"Local\{identifier}.document-open")
        .encode_utf16()
        .chain([0])
        .collect();
    let handle = unsafe { CreateMutexW(null(), 0, name.as_ptr()) };
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
    let deadline = Instant::now() + FORWARD_TIMEOUT;
    loop {
        match unsafe { WaitForSingleObject(handle.as_raw_handle(), 0) } {
            WAIT_OBJECT_0 | WAIT_ABANDONED => {
                let receiver = Box::new(Receiver {
                    ingress,
                    app: OnceCell::new(),
                });
                receiver.accept(launch.kind, &launch.paths);
                return listen(&name, receiver, InstanceLock(handle)).map(Some);
            }
            WAIT_TIMEOUT => {}
            _ => return Err(io::Error::last_os_error()),
        }
        let window =
            unsafe { FindWindowExW(HWND_MESSAGE, null_mut(), WINDOW_CLASS, name.as_ptr()) };
        if !window.is_null() {
            send(window, &launch)?;
            return Ok(None);
        }
        if Instant::now() >= deadline {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "The existing process did not open its message window.",
            ));
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

fn listen(name: &[u16], receiver: Box<Receiver>, lock: InstanceLock) -> io::Result<Instance> {
    // WM_NCCREATE stores a borrowed pointer to the boxed receiver. Its lifetime
    // covers every callback, including destruction of the message window.
    let module = unsafe { GetModuleHandleW(null()) };
    let class = WNDCLASSW {
        lpfnWndProc: Some(window_proc),
        hInstance: module,
        lpszClassName: WINDOW_CLASS,
        ..Default::default()
    };
    if unsafe { RegisterClassW(&class) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let window = unsafe {
        CreateWindowExW(
            0,
            WINDOW_CLASS,
            name.as_ptr(),
            0,
            0,
            0,
            0,
            0,
            HWND_MESSAGE,
            null_mut(),
            module,
            (&*receiver as *const Receiver).cast(),
        )
    };
    if window.is_null() {
        return Err(io::Error::last_os_error());
    }
    Ok(Instance {
        window,
        receiver,
        _lock: lock,
    })
}

fn send(target: HWND, launch: &Launch) -> io::Result<()> {
    let mut process = 0;
    let data = COPYDATASTRUCT {
        dwData: launch.kind,
        cbData: std::mem::size_of_val(launch.paths.as_slice()) as u32,
        lpData: launch.paths.as_ptr().cast_mut().cast(),
    };
    let mut accepted = 0;
    unsafe {
        GetWindowThreadProcessId(target, &mut process);
        if process != 0 {
            // A foreground Explorer launch can hand its focus permission to the owner.
            AllowSetForegroundWindow(process);
        }
        if SendMessageTimeoutW(
            target,
            WM_COPYDATA,
            0,
            (&data as *const COPYDATASTRUCT) as LPARAM,
            SMTO_BLOCK | SMTO_ERRORONEXIT,
            FORWARD_TIMEOUT.as_millis() as u32,
            &mut accepted,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
    }
    if accepted == 0 {
        return Err(io::Error::other(
            "The existing process rejected the open request.",
        ));
    }
    Ok(())
}

unsafe extern "system" fn window_proc(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if message == WM_NCCREATE {
        let creation = unsafe { &*(lparam as *const CREATESTRUCTW) };
        unsafe {
            SetWindowLongPtrW(window, GWLP_USERDATA, creation.lpCreateParams as isize);
        }
    } else if message == WM_COPYDATA {
        let Some(data) = (unsafe { (lparam as *const COPYDATASTRUCT).as_ref() }) else {
            return 0;
        };
        let size = data.cbData as usize;
        let bytes = data.lpData.cast::<u16>();
        let units = if size == 0 {
            &[][..]
        } else if size <= MAX_MESSAGE_BYTES
            && size % 2 == 0
            && !bytes.is_null()
            && bytes.is_aligned()
        {
            // The sender's buffer is copied by Windows and remains valid for this callback.
            unsafe { std::slice::from_raw_parts(bytes, size / 2) }
        } else {
            return 0;
        };
        let receiver =
            unsafe { (GetWindowLongPtrW(window, GWLP_USERDATA) as *const Receiver).as_ref() };
        return receiver.is_some_and(|receiver| receiver.accept(data.dwData, units)) as LRESULT;
    }
    unsafe { DefWindowProcW(window, message, wparam, lparam) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_keep_windows_argument_boundaries_and_non_unicode_units() {
        let unpaired = OsString::from_wide(&[b'C' as u16, b':' as u16, b'\\' as u16, 0xd800]);
        let args = [
            r".\中文 路径 😀.md".into(),
            "".into(),
            unpaired.clone(),
            "a|b.md".into(),
        ];
        let expected = args
            .clone()
            .map(|arg| path::absolute(arg).unwrap_or_default());
        let launch = Launch::new(args);
        assert_eq!(launch.kind, PATHS);
        assert_eq!(decode_paths(&launch.paths).unwrap(), expected);
        assert_eq!(expected[2], PathBuf::from(unpaired));
        assert_eq!(expected[3].file_name().unwrap(), "a|b.md");
        assert!(expected[0].is_absolute());
    }

    #[test]
    fn rejects_unbounded_or_invalid_messages() {
        let launch = Launch::new(std::iter::repeat_n(OsString::new(), MAX_INPUTS + 1));
        assert_eq!(launch.kind, INPUT_LIMIT);
        assert!(decode_paths(&launch.paths).unwrap().is_empty());
        assert!(decode_paths(&vec![0; MAX_INPUTS + 1]).is_none());
        assert!(decode_paths(&[b'x' as u16, 0]).is_none());
        assert!(decode_paths(&[b'x' as u16]).is_none());
    }
}
