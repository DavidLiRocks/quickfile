//! Forward native Explorer arguments before a second process creates a WebView.
mod handoff;

use crate::{
    broker::bulk_open::{IntentStamp, Origin, MAX_INPUTS, MAX_QUEUED_PATH_BYTES},
    bulk_ingress::BulkIngress,
    windows_identity::{owned_handle, success, Identity, SecurityDescriptor},
    CloseGate,
};
use handoff::{Event, ReservationName, Ticket};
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
use uuid::Uuid;
use windows_sys::Win32::{
    Foundation::{
        ERROR_CANCELLED, ERROR_FILE_NOT_FOUND, ERROR_PIPE_BUSY, WAIT_ABANDONED, WAIT_OBJECT_0,
        WAIT_TIMEOUT,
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
const ORDERED_RETRY: u8 = 6;
const REOPEN: u8 = 7;
const CANCELLED: u8 = 8;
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
    CancelledForClose(Uuid),
    Retry(Ticket),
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
    pub fn cancelled(&self, close: Option<Uuid>) {
        self.end_before_delivery(close.map_or(Outcome::Cancelled, Outcome::CancelledForClose));
    }
    pub fn failed(&self) {
        self.end_before_delivery(Outcome::Rejected);
    }
    fn end_before_delivery(&self, outcome: Outcome) {
        self.update(|state| {
            if state == Outcome::Partial {
                Outcome::Uncertain
            } else {
                outcome
            }
        });
    }
    fn retry_after_exit(&self, ticket: Option<Ticket>) -> bool {
        let mut queued = false;
        self.0.send_if_modified(|current| {
            *current = match *current {
                Outcome::Pending | Outcome::CancelledForClose(_) => {
                    queued = ticket.is_some();
                    ticket.map_or(Outcome::Rejected, Outcome::Retry)
                }
                Outcome::Partial => Outcome::Uncertain,
                _ => return false,
            };
            true
        });
        queued
    }
}

struct PendingDelivery {
    // Retain the sender until the pipe replies, even if the bulk worker cancels
    // and retires its reference while a close prompt is pending.
    sender: Delivery,
    receipt: watch::Receiver<Outcome>,
}

enum Reply {
    Code(u8),
    Ordered(Ticket),
}

impl Reply {
    async fn write(self, pipe: &mut NamedPipeServer) -> io::Result<()> {
        match self {
            Self::Code(code) => pipe.write_u8(code).await,
            Self::Ordered(ticket) => {
                pipe.write_u8(ORDERED_RETRY).await?;
                pipe.write_all(&ticket.encode()).await
            }
        }
    }
}

pub struct Forwarding {
    ingress: Arc<BulkIngress>,
    gate: Arc<CloseGate>,
    app: OnceLock<tauri::AppHandle>,
    closing: watch::Sender<bool>,
    stopped: watch::Sender<bool>,
    resumed: watch::Sender<()>,
    identity: Identity,
    handoff: ReservationName,
    active: Arc<Semaphore>,
    deliveries: Mutex<Vec<Weak<watch::Sender<Outcome>>>>,
}

impl Forwarding {
    fn new(
        ingress: Arc<BulkIngress>,
        gate: Arc<CloseGate>,
        identity: Identity,
        handoff: ReservationName,
    ) -> Self {
        Self {
            ingress,
            gate,
            app: OnceLock::new(),
            closing: watch::channel(false).0,
            stopped: watch::channel(false).0,
            resumed: watch::channel(()).0,
            identity,
            handoff,
            active: Arc::new(Semaphore::new(MAX_CONNECTIONS as usize)),
            deliveries: Mutex::new(Vec::new()),
        }
    }

    pub async fn finish_exit(&self) {
        // Stop the listener before assigning the last admitted requests their
        // handoff order. Existing pipes stay alive to send their final status.
        self.closing.send_replace(true);
        let _ = self.stopped.subscribe().wait_for(|stopped| *stopped).await;
        // Establish priority for the departing instance's senders before any
        // ticket can go out. Their copies keep this reservation across processes.
        let reservation = self.handoff.reserve(&self.identity).ok();
        let mut events = Vec::new();
        let mut previous = Uuid::nil();
        if let Ok(deliveries) = self.deliveries.lock() {
            for receipt in deliveries.iter().filter_map(Weak::upgrade) {
                if receipt.receiver_count() == 0 {
                    continue;
                }
                let event = reservation
                    .as_ref()
                    .and_then(|_| Event::create(&self.identity).ok());
                let ticket = event.as_ref().map(|event| Ticket {
                    previous,
                    completed: event.id,
                });
                if Delivery(receipt).retry_after_exit(ticket) {
                    let event = event.expect("ticket has a completion event");
                    previous = event.id;
                    events.push(event);
                }
            }
        }
        // The bounded pipe reply/ack timers run to completion before the OS is
        // allowed to close the window. Keep the events alive until clients open them.
        let _ = self.active.acquire_many(MAX_CONNECTIONS).await;
        drop(events);
        drop(reservation);
    }

    pub fn resume_after_cancel(&self) -> Result<(), String> {
        if let Some(Some(result)) = self
            .gate
            .with_open_admission(|held| (!held).then(|| self.ingress.release_held()))
        {
            result?;
            self.resumed.send_replace(());
            self.wake();
        }
        Ok(())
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

    fn admit(&self, launch: Launch, track_delivery: bool) -> Admission {
        let mut wake = false;
        let result = self
            .gate
            .with_open_admission(|held| {
                wake = !held;
                if let Some(code) = launch.shape_error() {
                    let _ = self.ingress.reject(code);
                    return Err(REJECTED);
                }
                let paths = decode_paths(&launch.paths).ok_or(REJECTED)?;
                if paths.is_empty() {
                    return if held { Err(RETRY) } else { Ok(None) };
                }
                let delivery = track_delivery.then(|| {
                    let (sender, receipt) = watch::channel(Outcome::Pending);
                    PendingDelivery {
                        sender: Delivery(Arc::new(sender)),
                        receipt,
                    }
                });
                let mut stamp = IntentStamp::capture(Origin::Explorer);
                let mut deliveries = self.deliveries.lock().map_err(|_| REJECTED)?;
                deliveries.retain(|weak| weak.strong_count() != 0);
                stamp.delivery = delivery.as_ref().map(|delivery| delivery.sender.clone());
                self.ingress
                    .enqueue_with_hold(stamp, paths, held)
                    .map_err(|_| REJECTED)?;
                if let Some(delivery) = &delivery {
                    deliveries.push(Arc::downgrade(&delivery.sender.0));
                }
                Ok(delivery)
            })
            .unwrap_or(Err(RETRY));
        if wake {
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

fn claim_primary(
    handle: &OwnedHandle,
    handoff: &ReservationName,
    reserved: bool,
) -> io::Result<bool> {
    if !claim(handle)? {
        return Ok(false);
    }
    // A primary can establish a reservation between an independent sender's
    // first probe and its acquisition of the mutex. Recheck with the mutex held.
    match handoff.allows(reserved) {
        Ok(true) => Ok(true),
        result => {
            success(unsafe { ReleaseMutex(handle.as_raw_handle()) })?;
            result
        }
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
    let handoff = ReservationName::new(identifier, &user);
    tauri::async_runtime::block_on(async move {
        let mut deadline = Instant::now() + CONNECT_TIMEOUT;
        let mut fresh_retry = true;
        let mut handoffs = Vec::<Event>::new();
        let mut reservation: Option<OwnedHandle> = None;
        loop {
            let reserved = reservation.is_some();
            let allowed = handoff.allows(reserved)?;
            if allowed && claim_primary(&local, &handoff, reserved)? {
                let single = InstanceLock(local);
                // HKCU and app storage are per user across interactive sessions.
                // NSIS takes this guard before it touches program files or registry.
                let install = mutex(format!(r"Global\{identifier}.{}.install", user.sid), &user)?;
                if !claim(&install)? {
                    return Err(io::Error::other("QuickFile setup or another Windows session is using this installation. Close it and try again."));
                }
                let installer = InstanceLock(install);
                let pipe = listener(&name, &user, true)?;
                let forwarding = Arc::new(Forwarding::new(ingress, gate, user.clone(), handoff));
                let admission = forwarding.admit(launch, false);
                for event in &handoffs {
                    event.signal();
                }
                if !handoffs.is_empty() && admission.is_err() {
                    return Err(not_delivered());
                }
                let state = forwarding.clone();
                tauri::async_runtime::spawn(async move {
                    listen(pipe, name, state.clone()).await;
                    state.stopped.send_replace(true);
                });
                return Ok(Some(Instance {
                    forwarding,
                    _installer: installer,
                    _single: single,
                }));
            }
            // If the pipe belongs to a successor, the reservation may have
            // appeared between the first probe and connect. Check before hello.
            let mut pipe = None;
            if allowed {
                pipe = connect(&name)?;
                if pipe.is_some() && !handoff.allows(reserved)? {
                    pipe = None;
                }
            }
            if let Some(mut pipe) = pipe {
                verify_server(&pipe, &user)?;
                let reply = forward(&mut pipe, &launch, &user, &handoff).await?;
                // A later sender keeps its event handles while it waits, but
                // its old pipe would keep the successor from creating the first instance.
                drop(pipe);
                if matches!(
                    &reply,
                    ForwardReply::Delivered | ForwardReply::Cancelled | ForwardReply::Rejected
                ) {
                    for event in &handoffs {
                        event.signal();
                    }
                }
                match reply {
                    ForwardReply::Delivered => return Ok(None),
                    ForwardReply::Cancelled => {
                        return Err(io::Error::from_raw_os_error(ERROR_CANCELLED as i32));
                    }
                    ForwardReply::Retry => {}
                    ForwardReply::Reopen => {
                        if std::mem::take(&mut fresh_retry) {
                            deadline = Instant::now() + CONNECT_TIMEOUT;
                        }
                    }
                    ForwardReply::Ordered(previous, completed, retained) => {
                        if std::mem::take(&mut fresh_retry) {
                            deadline = Instant::now() + CONNECT_TIMEOUT;
                        }
                        reservation = Some(retained);
                        if let Some(previous) = previous {
                            previous.wait(deadline).await?;
                        }
                        handoffs.push(completed);
                    }
                    ForwardReply::Rejected => return Err(not_delivered()),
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
    io::Error::other("QuickFile couldn’t confirm whether the files opened. Check the sidebar before opening them again.")
}

fn not_delivered() -> io::Error {
    io::Error::other("QuickFile did not deliver this open request. Check the batch size or try opening the files again.")
}

enum ForwardReply {
    Delivered,
    Cancelled,
    Retry,
    Reopen,
    Ordered(Option<Event>, Event, OwnedHandle),
    Rejected,
}

async fn forward(
    pipe: &mut NamedPipeClient,
    launch: &Launch,
    user: &Identity,
    handoff: &ReservationName,
) -> io::Result<ForwardReply> {
    let greeting = timeout(HANDSHAKE_TIMEOUT, async {
        pipe.write_u8(HELLO).await?;
        pipe.read_u8().await
    })
    .await;
    // At this point the receiver has received no document input. A departing
    // primary can safely be rediscovered by the very same sender.
    match greeting {
        Ok(Ok(GO)) => {}
        Ok(Ok(REJECTED)) => return Ok(ForwardReply::Rejected),
        _ => return Ok(ForwardReply::Retry),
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
    let reply = timeout(DELIVERY_TIMEOUT, pipe.read_u8())
        .await
        .map_err(|_| delivery_uncertain())?
        .map_err(|_| delivery_uncertain())?;
    match reply {
        DELIVERED => Ok(ForwardReply::Delivered),
        CANCELLED => Ok(ForwardReply::Cancelled),
        RETRY => Ok(ForwardReply::Retry),
        REOPEN => Ok(ForwardReply::Reopen),
        REJECTED => Ok(ForwardReply::Rejected),
        ORDERED_RETRY => {
            let (previous, completed, reservation) = timeout(HANDSHAKE_TIMEOUT, async {
                let mut bytes = [0; 32];
                pipe.read_exact(&mut bytes).await?;
                let (previous, completed) = Ticket::open(bytes, user)?;
                let reservation = handoff.open()?;
                pipe.write_u8(0).await?;
                Ok::<_, io::Error>((previous, completed, reservation))
            })
            .await
            .map_err(|_| not_delivered())?
            .map_err(|_| not_delivered())?;
            Ok(ForwardReply::Ordered(previous, completed, reservation))
        }
        _ => Err(delivery_uncertain()),
    }
}

async fn listen(mut pipe: NamedPipeServer, name: String, state: Arc<Forwarding>) {
    let mut closing = state.closing.subscribe();
    while !*closing.borrow() {
        let connected = tokio::select! {
            biased;
            _ = closing.changed() => break,
            result = pipe.connect() => result.is_ok(),
        };
        // Rotate the listener before handling this connection. Admission
        // happens in receive order and never waits for frontend publication.
        let next = match listener(&name, &state.identity, false) {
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
        let admission = timeout(HANDSHAKE_TIMEOUT, receive(&mut current, &state)).await;
        let Ok(Ok(admission)) = admission else {
            continue;
        };
        let state = state.clone();
        tokio::spawn(async move {
            let _slot = slot;
            let reply = match admission {
                Ok(Some(pending)) => tokio::select! {
                    reply = delivery_reply(pending, &state) => reply,
                    // The client sends its next byte only after a handoff reply.
                    // A vanished reader cannot take a turn in the handoff queue.
                    _ = current.read_u8() => return,
                },
                Ok(None) => Reply::Code(DELIVERED),
                Err(code) => Reply::Code(code),
            };
            let ordered = matches!(reply, Reply::Ordered(_));
            let _ = timeout(HANDSHAKE_TIMEOUT, async {
                reply.write(&mut current).await?;
                // An ordered ACK transfers the event handles. Wait for the
                // client to close its pipe too before releasing the old instance.
                current.read_u8().await?;
                if ordered {
                    let _ = current.read_u8().await;
                }
                Ok::<_, io::Error>(())
            })
            .await;
        });
    }
}

type Admission = Result<Option<PendingDelivery>, u8>;

async fn receive(pipe: &mut NamedPipeServer, state: &Forwarding) -> io::Result<Admission> {
    if pipe.read_u8().await? != HELLO
        || !Identity::pipe_client(pipe.as_raw_handle())
            .is_ok_and(|identity| identity == state.identity)
    {
        return Ok(Err(REJECTED));
    }
    if state.gate.with_open_admission(|_| ()).is_none() {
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
    if !Identity::pipe_client(pipe.as_raw_handle()).is_ok_and(|identity| identity == state.identity)
    {
        return Ok(Err(REJECTED));
    }
    let paths = buffer
        .chunks_exact(2)
        .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
        .collect();
    Ok(state.admit(Launch { kind, paths }, true))
}

async fn delivery_reply(pending: PendingDelivery, state: &Forwarding) -> Reply {
    let PendingDelivery {
        sender: _sender,
        mut receipt,
    } = pending;
    let mut resumed = state.resumed.subscribe();
    loop {
        let outcome = *receipt.borrow_and_update();
        match outcome {
            Outcome::Delivered => return Reply::Code(DELIVERED),
            Outcome::Cancelled => return Reply::Code(CANCELLED),
            Outcome::Retry(ticket) => return Reply::Ordered(ticket),
            Outcome::Rejected => return Reply::Code(REJECTED),
            Outcome::Uncertain => return Reply::Code(UNCERTAIN),
            Outcome::CancelledForClose(id) if state.gate.can_reopen_after_cancel(id) => {
                return Reply::Code(REOPEN);
            }
            _ => tokio::select! {
                changed = receipt.changed() => {
                    if changed.is_err() {
                        return Reply::Code(UNCERTAIN);
                    }
                }
                _ = resumed.changed() => {}
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pending_open() -> (Forwarding, PendingDelivery) {
        let identity = Identity::current().unwrap();
        let handoff = ReservationName::new(&Uuid::new_v4().to_string(), &identity);
        let state = Forwarding::new(Arc::default(), Arc::default(), identity, handoff);
        let pending = state
            .admit(Launch::new([OsString::from("pending.md")]), true)
            .unwrap()
            .unwrap();
        (state, pending)
    }

    #[test]
    fn ordinary_cancellation_is_final_even_when_a_close_is_cancelled() {
        let (state, pending) = pending_open();
        let close = state.gate.request().unwrap();
        pending.sender.cancelled(None);
        state.gate.finish(&close, false).unwrap();
        assert!(!pending.sender.retry_after_exit(Some(Ticket {
            previous: Uuid::nil(),
            completed: Uuid::new_v4(),
        })));
        tauri::async_runtime::block_on(async {
            let reply = timeout(HANDSHAKE_TIMEOUT, delivery_reply(pending, &state)).await;
            assert!(matches!(reply, Ok(Reply::Code(CANCELLED))));
        });
    }

    #[test]
    fn reopen_waits_for_cancellation_of_the_native_close_that_stopped_the_batch() {
        let (state, pending) = pending_open();
        let earlier = state.gate.request().unwrap();
        state.gate.finish(&earlier, false).unwrap();
        let current = state.gate.request().unwrap();
        let apply = |id| {
            pending.sender.cancelled(Some(id));
            Ok(())
        };
        assert_eq!(
            state.gate.with_pending_close(&earlier, apply),
            Err("TOKEN_EXPIRED".into())
        );
        assert_eq!(state.gate.with_pending_close(&current, apply), Ok(()));
        tauri::async_runtime::block_on(async {
            let reply = delivery_reply(pending, &state);
            tokio::pin!(reply);
            assert!(timeout(Duration::from_millis(30), &mut reply)
                .await
                .is_err());
            state.gate.finish(&current, false).unwrap();
            state.resume_after_cancel().unwrap();
            assert!(matches!(
                timeout(HANDSHAKE_TIMEOUT, reply).await,
                Ok(Reply::Code(REOPEN))
            ));
        });
    }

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
        let ticket = Ticket {
            previous: Uuid::nil(),
            completed: Uuid::new_v4(),
        };
        let (sender, receiver) = watch::channel(Outcome::Pending);
        let receipt = Delivery(Arc::new(sender));
        assert!(receipt.retry_after_exit(Some(ticket)));
        assert!(*receiver.borrow() == Outcome::Retry(ticket));

        let (sender, receiver) = watch::channel(Outcome::Pending);
        let receipt = Delivery(Arc::new(sender));
        receipt.cancelled(Some(Uuid::new_v4()));
        assert!(receipt.retry_after_exit(Some(ticket)));
        assert!(*receiver.borrow() == Outcome::Retry(ticket));

        let (sender, receiver) = watch::channel(Outcome::Pending);
        let receipt = Delivery(Arc::new(sender));
        receipt.acknowledged_segment();
        assert!(!receipt.retry_after_exit(Some(ticket)));
        assert!(*receiver.borrow() == Outcome::Uncertain);

        let (sender, receiver) = watch::channel(Outcome::Pending);
        let receipt = Delivery(Arc::new(sender));
        receipt.acknowledged_segment();
        receipt.delivered();
        assert!(!receipt.retry_after_exit(Some(ticket)));
        assert!(*receiver.borrow() == Outcome::Delivered);
    }
}
