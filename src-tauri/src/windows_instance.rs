//! Forward native Explorer arguments before a second process creates a WebView.
use crate::{
    broker::bulk_open::{IntentStamp, Origin, MAX_INPUTS, MAX_QUEUED_PATH_BYTES},
    bulk_ingress::BulkIngress,
    windows_identity::{owned_handle, success, Identity, SecurityDescriptor},
    CloseGate,
};
use std::{
    ffi::OsString,
    io,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        io::{AsRawHandle, OwnedHandle},
    },
    path::{self, PathBuf},
    sync::{Arc, Mutex, OnceLock, Weak},
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::windows::named_pipe::{ClientOptions, NamedPipeClient, NamedPipeServer, ServerOptions},
    sync::{watch, Semaphore},
    time::{sleep, timeout},
};
use windows_sys::Win32::{
    Foundation::{
        ERROR_FILE_NOT_FOUND, ERROR_PIPE_BUSY, WAIT_ABANDONED, WAIT_OBJECT_0, WAIT_TIMEOUT,
    },
    Storage::FileSystem::SECURITY_IDENTIFICATION,
    System::{
        Pipes::GetNamedPipeServerProcessId,
        Threading::{CreateMutexW, ReleaseMutex, WaitForSingleObject},
    },
    UI::WindowsAndMessaging::AllowSetForegroundWindow,
};

const PATHS: u8 = 1;
const INPUT_LIMIT: u8 = 2;
const BYTE_LIMIT: u8 = 3;
const HELLO: u8 = 1;
const GO: u8 = 1;
const RETRY: u8 = 2;
const DELIVERED: u8 = 3;
const REJECTED: u8 = 4;
const UNCERTAIN: u8 = 5;
const MAX_CONNECTIONS: u32 = 16;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(120);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(3);
const DELIVERY_TIMEOUT: Duration = Duration::from_secs(300);

struct Launch {
    kind: u8,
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
            // Resolve against the sender's directories, including drive-relative
            // paths. An unresolved argument keeps its position in the batch.
            let absolute = path::absolute(arg).unwrap_or_default();
            paths.extend(absolute.as_os_str().encode_wide().chain([0]));
            if std::mem::size_of_val(paths.as_slice()) > MAX_QUEUED_PATH_BYTES {
                return Self {
                    kind: BYTE_LIMIT,
                    paths: Vec::new(),
                };
            }
        }
        Self { kind: PATHS, paths }
    }

    fn shape_error(&self) -> Option<&'static str> {
        match self.kind {
            PATHS => None,
            INPUT_LIMIT => Some("BATCH_INPUT_LIMIT"),
            BYTE_LIMIT => Some("BATCH_CAPACITY"),
            _ => Some("OPEN_INPUT_INVALID"),
        }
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

#[derive(Clone, Copy, PartialEq, Eq)]
enum Outcome {
    Pending,
    Partial,
    Delivered,
    Cancelled,
    Retry,
    Rejected,
    Uncertain,
}

#[derive(Clone)]
pub struct Delivery(Arc<watch::Sender<Outcome>>);

impl Delivery {
    fn update(&self, next: impl FnOnce(Outcome) -> Outcome) {
        self.0.send_if_modified(|current| {
            if !matches!(*current, Outcome::Pending | Outcome::Partial) {
                return false;
            }
            let next = next(*current);
            let changed = next != *current;
            *current = next;
            changed
        });
    }

    pub fn acknowledged_segment(&self) {
        self.update(|_| Outcome::Partial);
    }
    pub fn delivered(&self) {
        self.update(|_| Outcome::Delivered);
    }
    pub fn rejected(&self) {
        self.update(|_| Outcome::Rejected);
    }
    pub fn cancelled(&self) {
        self.update(|state| {
            if state == Outcome::Partial {
                Outcome::Uncertain
            } else {
                Outcome::Cancelled
            }
        });
    }
    fn retry_after_exit(&self) {
        self.update(|state| {
            if state == Outcome::Partial {
                Outcome::Uncertain
            } else {
                Outcome::Retry
            }
        });
    }
}

pub struct Forwarding {
    ingress: Arc<BulkIngress>,
    gate: Arc<CloseGate>,
    app: OnceLock<tauri::AppHandle>,
    closing: watch::Sender<bool>,
    active: Arc<Semaphore>,
    deliveries: Mutex<Vec<Weak<watch::Sender<Outcome>>>>,
}

impl Forwarding {
    fn new(ingress: Arc<BulkIngress>, gate: Arc<CloseGate>) -> Self {
        Self {
            ingress,
            gate,
            app: OnceLock::new(),
            closing: watch::channel(false).0,
            active: Arc::new(Semaphore::new(MAX_CONNECTIONS as usize)),
            deliveries: Mutex::new(Vec::new()),
        }
    }

    pub async fn finish_exit(&self) {
        // CloseGate has stopped admission. Unpublished input can be offered to
        // the successor, while a partial native commit has an uncertain result.
        self.closing.send_replace(true);
        if let Ok(deliveries) = self.deliveries.lock() {
            for receipt in deliveries.iter().filter_map(Weak::upgrade) {
                Delivery(receipt).retry_after_exit();
            }
        }
        let _ = timeout(HANDSHAKE_TIMEOUT, self.active.acquire_many(MAX_CONNECTIONS)).await;
    }

    fn wake(&self) {
        if let Some(app) = self.app.get() {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                let _ = handle.emit_to("main", "quickfile:open-events-available", ());
                if handle.get_webview_window("main").is_some_and(|window| {
                    window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(false)
                }) {
                    crate::native02::foreground(&handle);
                }
            });
        }
    }

    fn admit(&self, launch: Launch) -> Result<Option<watch::Receiver<Outcome>>, u8> {
        let mut stamp = IntentStamp::capture(Origin::Explorer);
        let result = self
            .gate
            .admit_open(|| {
                if let Some(code) = launch.shape_error() {
                    let _ = self.ingress.reject(code);
                    return Err(REJECTED);
                }
                let paths = decode_paths(&launch.paths).ok_or(REJECTED)?;
                if paths.is_empty() {
                    return Ok(None);
                }
                let (sender, receiver) = watch::channel(Outcome::Pending);
                let sender = Arc::new(sender);
                let mut deliveries = self.deliveries.lock().map_err(|_| REJECTED)?;
                deliveries.retain(|weak| weak.strong_count() != 0);
                stamp.delivery = Some(Delivery(sender.clone()));
                self.ingress.enqueue(stamp, paths).map_err(|_| REJECTED)?;
                deliveries.push(Arc::downgrade(&sender));
                Ok(Some(receiver))
            })
            .unwrap_or(Err(RETRY));
        if !matches!(result, Err(RETRY)) {
            self.wake();
        }
        result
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
    forwarding: Arc<Forwarding>,
    _installer: InstanceLock,
    _single: InstanceLock,
}

impl Instance {
    pub fn bind(&self, app: &tauri::AppHandle) {
        let _ = self.forwarding.app.set(app.clone());
        app.manage(self.forwarding.clone());
    }
}

fn mutex(name: String, user: &Identity) -> io::Result<OwnedHandle> {
    let name: Vec<_> = name.encode_utf16().chain([0]).collect();
    let mut descriptor = SecurityDescriptor::new(user)?;
    owned_handle(unsafe { CreateMutexW(descriptor.attributes().as_ptr(), 0, name.as_ptr()) })
}

fn claim(handle: &OwnedHandle) -> io::Result<bool> {
    match unsafe { WaitForSingleObject(handle.as_raw_handle(), 0) } {
        WAIT_OBJECT_0 | WAIT_ABANDONED => Ok(true),
        WAIT_TIMEOUT => Ok(false),
        _ => Err(io::Error::last_os_error()),
    }
}

pub fn start(
    identifier: &str,
    ingress: Arc<BulkIngress>,
    gate: Arc<CloseGate>,
) -> io::Result<Option<Instance>> {
    let user = Identity::current()?;
    let local = mutex(
        format!(r"Local\{identifier}.{}.document-open", user.sid),
        &user,
    )?;
    let name = format!(
        r"\\.\pipe\{identifier}.open-v1.{}.{}",
        user.sid, user.session
    );
    let launch = Launch::new(std::env::args_os().skip(1));
    tauri::async_runtime::block_on(async move {
        let deadline = Instant::now() + CONNECT_TIMEOUT;
        loop {
            if claim(&local)? {
                let single = InstanceLock(local);
                // HKCU and app storage are per user across interactive sessions.
                // NSIS takes this guard before it touches program files or registry.
                let install = mutex(format!(r"Global\{identifier}.{}.install", user.sid), &user)?;
                if !claim(&install)? {
                    return Err(io::Error::other("QuickFile setup or another Windows session is using this installation. Close it and try again."));
                }
                let installer = InstanceLock(install);
                let pipe = listener(&name, &user, true)?;
                let forwarding = Arc::new(Forwarding::new(ingress, gate));
                let _ = forwarding.admit(launch);
                tauri::async_runtime::spawn(listen(pipe, name, user, forwarding.clone()));
                return Ok(Some(Instance {
                    forwarding,
                    _installer: installer,
                    _single: single,
                }));
            }
            if let Some(mut pipe) = connect(&name)? {
                verify_server(&pipe, &user)?;
                match forward(&mut pipe, &launch).await? {
                    DELIVERED => return Ok(None),
                    RETRY => {}
                    REJECTED => return Err(io::Error::other("QuickFile could not accept this open request. Check the batch size or reopen it after the current work completes.")),
                    _ => return Err(delivery_uncertain()),
                }
            }
            if Instant::now() >= deadline {
                return Err(io::Error::new(io::ErrorKind::TimedOut,
                    "The existing QuickFile is still busy or waiting for you to finish exiting. Try opening the files again."));
            }
            sleep(Duration::from_millis(100)).await;
        }
    })
}

fn listener(name: &str, user: &Identity, first: bool) -> io::Result<NamedPipeServer> {
    let mut security = SecurityDescriptor::new(user)?;
    unsafe {
        ServerOptions::new()
            .first_pipe_instance(first)
            .reject_remote_clients(true)
            .max_instances(MAX_CONNECTIONS as usize + 2)
            .create_with_security_attributes_raw(name, security.attributes().as_ptr().cast())
    }
}

fn connect(name: &str) -> io::Result<Option<NamedPipeClient>> {
    match ClientOptions::new()
        .security_qos_flags(SECURITY_IDENTIFICATION)
        .open(name)
    {
        Ok(pipe) => Ok(Some(pipe)),
        Err(error) if matches!(error.raw_os_error(), Some(code) if code == ERROR_FILE_NOT_FOUND as i32 || code == ERROR_PIPE_BUSY as i32) => {
            Ok(None)
        }
        Err(error) => Err(error),
    }
}

fn verify_server(pipe: &NamedPipeClient, user: &Identity) -> io::Result<()> {
    let mut pid = 0;
    success(unsafe { GetNamedPipeServerProcessId(pipe.as_raw_handle(), &mut pid) })?;
    if Identity::for_process_id(pid)? != *user {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "Open files from the same Windows account, session and integrity level as QuickFile.",
        ));
    }
    unsafe {
        AllowSetForegroundWindow(pid);
    }
    Ok(())
}

fn delivery_uncertain() -> io::Error {
    io::Error::other("QuickFile could not confirm delivery. Check its reading list before opening the files again.")
}

async fn forward(pipe: &mut NamedPipeClient, launch: &Launch) -> io::Result<u8> {
    let greeting = timeout(HANDSHAKE_TIMEOUT, async {
        pipe.write_u8(HELLO).await?;
        pipe.read_u8().await
    })
    .await;
    // At this point the receiver has received no document input. A departing
    // primary can safely be rediscovered by the very same sender.
    match greeting {
        Ok(Ok(GO)) => {}
        Ok(Ok(REJECTED)) => return Ok(REJECTED),
        _ => return Ok(RETRY),
    }
    let buffer: Vec<u8> = launch
        .paths
        .iter()
        .flat_map(|unit| unit.to_le_bytes())
        .collect();
    timeout(HANDSHAKE_TIMEOUT, async {
        pipe.write_u8(launch.kind).await?;
        pipe.write_u32_le(buffer.len() as u32).await?;
        pipe.write_all(&buffer).await
    })
    .await
    .map_err(|_| delivery_uncertain())?
    .map_err(|_| delivery_uncertain())?;
    timeout(DELIVERY_TIMEOUT, pipe.read_u8())
        .await
        .map_err(|_| delivery_uncertain())?
        .map_err(|_| delivery_uncertain())
}

async fn listen(mut pipe: NamedPipeServer, name: String, user: Identity, state: Arc<Forwarding>) {
    let mut closing = state.closing.subscribe();
    while !*closing.borrow() {
        let connected = tokio::select! {
            biased;
            _ = closing.changed() => break,
            result = pipe.connect() => result.is_ok(),
        };
        // Rotate the listener before handling this connection. Admission
        // happens in receive order and never waits for frontend publication.
        let next = match listener(&name, &user, false) {
            Ok(next) => next,
            Err(error) => {
                eprintln!("QuickFile open listener: {error}");
                break;
            }
        };
        let mut current = std::mem::replace(&mut pipe, next);
        if !connected {
            continue;
        }
        let Ok(slot) = state.active.clone().try_acquire_owned() else {
            continue;
        };
        let admission = timeout(HANDSHAKE_TIMEOUT, receive(&mut current, &user, &state)).await;
        let Ok(Ok(admission)) = admission else {
            continue;
        };
        let state = state.clone();
        tokio::spawn(async move {
            let _slot = slot;
            let reply = match admission {
                Ok(Some(receiver)) => delivery_reply(receiver, &state.gate).await,
                Ok(None) => DELIVERED,
                Err(code) => code,
            };
            let _ = timeout(HANDSHAKE_TIMEOUT, async {
                current.write_u8(reply).await?;
                // Let the client read the reply before releasing the pipe.
                current.read_u8().await
            })
            .await;
        });
    }
}

type Admission = Result<Option<watch::Receiver<Outcome>>, u8>;

async fn receive(
    pipe: &mut NamedPipeServer,
    user: &Identity,
    state: &Forwarding,
) -> io::Result<Admission> {
    if pipe.read_u8().await? != HELLO
        || !Identity::pipe_client(pipe.as_raw_handle()).is_ok_and(|identity| identity == *user)
    {
        return Ok(Err(REJECTED));
    }
    if state.gate.admit_open(|| ()).is_none() {
        return Ok(Err(RETRY));
    }
    pipe.write_u8(GO).await?;
    let kind = pipe.read_u8().await?;
    let length = pipe.read_u32_le().await? as usize;
    if length > MAX_QUEUED_PATH_BYTES
        || !length.is_multiple_of(2)
        || (kind != PATHS && (length != 0 || !matches!(kind, INPUT_LIMIT | BYTE_LIMIT)))
    {
        return Ok(Err(REJECTED));
    }
    let mut buffer = vec![0; length];
    pipe.read_exact(&mut buffer).await?;
    if !Identity::pipe_client(pipe.as_raw_handle()).is_ok_and(|identity| identity == *user) {
        return Ok(Err(REJECTED));
    }
    let paths = buffer
        .chunks_exact(2)
        .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
        .collect();
    Ok(state.admit(Launch { kind, paths }))
}

async fn delivery_reply(mut receipt: watch::Receiver<Outcome>, gate: &CloseGate) -> u8 {
    let complete = receipt
        .wait_for(|value| !matches!(value, Outcome::Pending | Outcome::Partial))
        .await
        .map(|value| *value);
    match complete {
        Ok(Outcome::Delivered) => DELIVERED,
        Ok(Outcome::Retry) => RETRY,
        Ok(Outcome::Cancelled) if gate.admit_open(|| ()).is_none() => RETRY,
        Ok(Outcome::Cancelled | Outcome::Rejected) => REJECTED,
        _ => UNCERTAIN,
    }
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

    #[test]
    fn graceful_close_retries_only_uncommitted_batches() {
        let (sender, receiver) = watch::channel(Outcome::Pending);
        let receipt = Delivery(Arc::new(sender));
        receipt.retry_after_exit();
        assert!(*receiver.borrow() == Outcome::Retry);

        let (sender, receiver) = watch::channel(Outcome::Pending);
        let receipt = Delivery(Arc::new(sender));
        receipt.acknowledged_segment();
        receipt.retry_after_exit();
        assert!(*receiver.borrow() == Outcome::Uncertain);

        let (sender, receiver) = watch::channel(Outcome::Pending);
        let receipt = Delivery(Arc::new(sender));
        receipt.acknowledged_segment();
        receipt.delivered();
        receipt.retry_after_exit();
        assert!(*receiver.borrow() == Outcome::Delivered);
    }
}
