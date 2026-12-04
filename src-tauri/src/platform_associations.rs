//! Public Launch Services setup. Neither path starts a Tauri application or opens a document.
//! A drag-copy cannot run postinstall: normal first launch is the fallback; the installer uses CLI.
use serde::Serialize;
use std::{
    ffi::OsString,
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

pub const SETUP_ARGUMENT: &str = "--quickfile-setup-file-associations-only";
const IDENTIFIER: &str = "dev.quickfile.reader";
const MARKDOWN: &str = "net.daringfireball.markdown";
const PDF: &str = "com.adobe.pdf";
const TARGETS: [(&str, &str); 3] = [("md", MARKDOWN), ("markdown", MARKDOWN), ("pdf", PDF)];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HandlerReadback {
    pub extension: String,
    pub content_type: String,
    pub resolved_content_type: Option<String>,
    pub viewer: Option<String>,
    pub editor: Option<String>,
    pub all: Option<String>,
    pub application_paths: Vec<Option<String>>,
    pub verified: bool,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupResult {
    pub schema_version: u32,
    pub complete: bool,
    pub bundle_identifier: String,
    pub bundle_path: String,
    pub registration_status: i32,
    pub setter_status: Vec<(String, i32)>,
    pub requests: Vec<DefaultApplicationRequest>,
    pub readback: Vec<HandlerReadback>,
    pub error: Option<String>,
}
impl SetupResult {
    fn failed(error: impl Into<String>) -> Self {
        Self {
            schema_version: 1,
            complete: false,
            bundle_identifier: IDENTIFIER.into(),
            bundle_path: String::new(),
            registration_status: -1,
            setter_status: Vec::new(),
            requests: Vec::new(),
            readback: Vec::new(),
            error: Some(error.into()),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DefaultApplicationRequest {
    pub content_type: String,
    pub requested: bool,
    pub callback_received: bool,
    pub timed_out: bool,
    pub pending_after_timeout: bool,
    pub error_domain: Option<String>,
    pub error_code: Option<i64>,
    pub error: Option<String>,
}
impl DefaultApplicationRequest {
    fn completed(&self) -> bool {
        self.requested
            && self.callback_received
            && !self.timed_out
            && self.error.is_none()
            && self.error_code.is_none()
    }
}

#[derive(Debug)]
struct DefaultCallback {
    error_domain: Option<String>,
    error_code: Option<i64>,
    error: Option<String>,
}

struct DefaultIssueState {
    open: bool,
    requested: bool,
}
struct DefaultIssuePermit(std::sync::Mutex<DefaultIssueState>);
impl DefaultIssuePermit {
    fn new() -> Self {
        Self(std::sync::Mutex::new(DefaultIssueState {
            open: true,
            requested: false,
        }))
    }
    fn issue(&self, deadline: std::time::Instant, invoke: impl FnOnce()) -> bool {
        let mut state = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !state.open || state.requested || std::time::Instant::now() >= deadline {
            return false;
        }
        state.requested = true;
        // Only the final public async invocation is inside this lock. In
        // particular, its callback never takes this lock (even synchronously).
        invoke();
        true
    }
    fn close(&self) -> bool {
        let mut state = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.open = false;
        state.requested
    }
}

// A callback may arrive on any queue. Pump only this caller's run loop when it
// is the CLI main thread; normal first-launch setup waits on its worker instead.
fn wait_for_callback(
    receiver: &std::sync::mpsc::Receiver<DefaultCallback>,
    deadline: std::time::Instant,
    mut pump: impl FnMut(std::time::Duration),
) -> Option<DefaultCallback> {
    loop {
        if std::time::Instant::now() >= deadline {
            return None;
        }
        match receiver.try_recv() {
            Ok(result) => return Some(result),
            Err(std::sync::mpsc::TryRecvError::Disconnected) => return None,
            Err(std::sync::mpsc::TryRecvError::Empty) => {}
        }
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        if remaining.is_zero() {
            return None;
        }
        pump(remaining.min(std::time::Duration::from_millis(20)));
    }
}

pub fn cli_requested(args: &[OsString]) -> bool {
    args.iter().any(|arg| arg == SETUP_ARGUMENT)
}
fn valid_cli(args: &[OsString]) -> bool {
    args.len() == 1 && args[0] == SETUP_ARGUMENT
}

// Only the installed formal release can change user defaults. A renamed isolated
// executable/Info.plist cannot override the independently compiled config check.
fn eligible(
    config_id: &str,
    actual_id: &str,
    executable: &Path,
    bundle: &Path,
    home: &Path,
) -> bool {
    config_id == IDENTIFIER
        && actual_id == IDENTIFIER
        && [
            PathBuf::from("/Applications/QuickFile.app"),
            home.join("Applications/QuickFile.app"),
        ]
        .contains(&bundle.to_path_buf())
        && executable == bundle.join("Contents/MacOS/quickfile")
}

trait Associations {
    fn register(&mut self) -> i32;
    fn set_default_application(&mut self, content_type: &str) -> DefaultApplicationRequest;
    fn resolved_type(&self, extension: &str) -> Option<String>;
    fn handler(&self, content_type: &str, role: u32) -> Option<String>;
    fn application_path(&self, content_type: &str, role: u32) -> Option<PathBuf>;
}
fn configure(backend: &mut impl Associations, bundle: &Path) -> SetupResult {
    let mut result = SetupResult::failed("ASSOCIATION_SETUP_INCOMPLETE");
    result.bundle_path = bundle.to_string_lossy().into_owned();
    result.registration_status = backend.register();
    if result.registration_status != 0 {
        result.error = Some("APPLICATION_REGISTRATION_FAILED".into());
        return result;
    }
    for content_type in [MARKDOWN, PDF] {
        let request = backend.set_default_application(content_type);
        result.setter_status.push((
            content_type.into(),
            if request.completed() {
                0
            } else if request.timed_out {
                -2
            } else {
                -1
            },
        ));
        result.requests.push(request);
    }
    for (extension, content_type) in TARGETS {
        let resolved_content_type = backend.resolved_type(extension);
        // Never set a broad fallback such as public.plain-text if UTI registration
        // differs. The discrepancy is visible and makes installation incomplete.
        let actual = resolved_content_type.as_deref().unwrap_or(content_type);
        let viewer = backend.handler(actual, 2);
        let editor = backend.handler(actual, 4);
        let all = backend.handler(actual, u32::MAX);
        let paths: Vec<_> = [2, 4, u32::MAX]
            .into_iter()
            .map(|role| backend.application_path(actual, role))
            .collect();
        let verified = resolved_content_type.as_deref() == Some(content_type)
            && [&viewer, &editor, &all]
                .iter()
                .all(|value| value.as_deref() == Some(IDENTIFIER))
            && paths.iter().all(|path| path.as_deref() == Some(bundle));
        result.readback.push(HandlerReadback {
            extension: extension.into(),
            content_type: content_type.into(),
            resolved_content_type,
            viewer,
            editor,
            all,
            application_paths: paths
                .into_iter()
                .map(|path| path.map(|p| p.to_string_lossy().into_owned()))
                .collect(),
            verified,
        });
    }
    result.complete = result
        .requests
        .iter()
        .all(DefaultApplicationRequest::completed)
        && result.readback.iter().all(|row| row.verified);
    if result.complete {
        result.error = None;
    }
    result
}

fn marker_path(home: &Path) -> PathBuf {
    home.join("Library/Preferences/dev.quickfile.reader.file-associations-v1.json")
}
fn reserve_marker(path: &Path) -> std::io::Result<fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    // A terminal attempted marker also prevents later launches stealing a default
    // the user changed. Explicit installer CLI is the only repeat setup intent.
    fs::create_dir_all(path.parent().expect("fixed preference parent"))?;
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)?;
    file.write_all(b"{\"schemaVersion\":1,\"complete\":false,\"status\":\"attempted\"}\n")?;
    file.sync_all()?;
    Ok(file)
}
fn persist_marker(file: &mut fs::File, result: &SetupResult) -> std::io::Result<()> {
    use std::io::{Seek, SeekFrom};
    let bytes = serde_json::to_vec_pretty(result)?;
    if bytes.len() > 32 * 1024 {
        return Err(std::io::Error::other("SETUP_REPORT_BOUND"));
    }
    file.seek(SeekFrom::Start(0))?;
    file.set_len(0)?;
    file.write_all(&bytes)?;
    file.write_all(b"\n")?;
    file.sync_all()
}

#[cfg(target_os = "macos")]
mod macos {
    use super::*;
    use objc2::{class, msg_send, rc::Retained, runtime::AnyObject, MainThreadMarker};
    use objc2_foundation::{NSOperationQueue, NSString};
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    };
    use std::time::{Duration, Instant};
    use std::{ffi::c_void, ptr};
    type CF = *const c_void;
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(value: CF);
        fn CFStringCreateWithBytes(
            allocator: CF,
            bytes: *const u8,
            length: isize,
            encoding: u32,
            external: u8,
        ) -> CF;
        fn CFStringGetCString(value: CF, buffer: *mut u8, size: isize, encoding: u32) -> u8;
        fn CFBundleGetMainBundle() -> CF;
        fn CFBundleGetIdentifier(bundle: CF) -> CF;
        fn CFBundleCopyBundleURL(bundle: CF) -> CF;
        fn CFURLGetFileSystemRepresentation(
            url: CF,
            resolve: u8,
            buffer: *mut u8,
            size: isize,
        ) -> u8;
        static kCFRunLoopDefaultMode: CF;
        fn CFRunLoopRunInMode(mode: CF, seconds: f64, return_after_source: u8) -> i32;
    }
    #[link(name = "AppKit", kind = "framework")]
    extern "C" {}
    #[link(name = "UniformTypeIdentifiers", kind = "framework")]
    extern "C" {}
    #[link(name = "CoreServices", kind = "framework")]
    extern "C" {
        fn LSRegisterURL(url: CF, update: u8) -> i32;
        fn LSCopyDefaultRoleHandlerForContentType(content_type: CF, roles: u32) -> CF;
        fn LSCopyDefaultApplicationURLForContentType(
            content_type: CF,
            roles: u32,
            error: *mut CF,
        ) -> CF;
        fn UTTypeCreatePreferredIdentifierForTag(tag: CF, value: CF, conforming: CF) -> CF;
    }
    struct Owned(CF);
    impl Drop for Owned {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    CFRelease(self.0);
                }
            }
        }
    }
    fn string(value: &str) -> Owned {
        Owned(unsafe {
            CFStringCreateWithBytes(
                ptr::null(),
                value.as_ptr(),
                value.len() as isize,
                0x08000100,
                0,
            )
        })
    }
    fn text(value: CF) -> Option<String> {
        if value.is_null() {
            return None;
        }
        let mut buffer = [0u8; 4096];
        if unsafe {
            CFStringGetCString(
                value,
                buffer.as_mut_ptr(),
                buffer.len() as isize,
                0x08000100,
            )
        } == 0
        {
            return None;
        }
        String::from_utf8(buffer[..buffer.iter().position(|x| *x == 0)?].to_vec()).ok()
    }
    pub(super) struct Backend {
        bundle_url: Owned,
        bundle_path: PathBuf,
        setup_deadline: Instant,
    }
    impl Backend {
        pub(super) fn current(config_id: &str) -> Result<Self, String> {
            if cfg!(any(debug_assertions, test, feature = "native-test")) {
                return Err("INSTALLED_RELEASE_REQUIRED".into());
            }
            let home = std::env::var_os("HOME")
                .map(PathBuf::from)
                .ok_or("HOME_UNAVAILABLE")?;
            let main = unsafe { CFBundleGetMainBundle() };
            if main.is_null() {
                return Err("APPLICATION_BUNDLE_REQUIRED".into());
            }
            let id = text(unsafe { CFBundleGetIdentifier(main) }).ok_or("BUNDLE_ID_UNAVAILABLE")?;
            let url = Owned(unsafe { CFBundleCopyBundleURL(main) });
            if url.0.is_null() {
                return Err("BUNDLE_URL_UNAVAILABLE".into());
            }
            let mut bytes = [0u8; 4096];
            if unsafe {
                CFURLGetFileSystemRepresentation(url.0, 1, bytes.as_mut_ptr(), bytes.len() as isize)
            } == 0
            {
                return Err("BUNDLE_PATH_UNAVAILABLE".into());
            }
            use std::os::unix::ffi::OsStrExt;
            let end = bytes
                .iter()
                .position(|x| *x == 0)
                .ok_or("BUNDLE_PATH_BOUND")?;
            let path = PathBuf::from(std::ffi::OsStr::from_bytes(&bytes[..end]))
                .canonicalize()
                .map_err(|_| "BUNDLE_PATH_UNAVAILABLE")?;
            let exe = std::env::current_exe()
                .and_then(|p| p.canonicalize())
                .map_err(|_| "EXECUTABLE_UNAVAILABLE")?;
            if !eligible(config_id, &id, &exe, &path, &home) {
                return Err("FORMAL_INSTALLED_IDENTITY_REQUIRED".into());
            }
            Ok(Self {
                bundle_url: url,
                bundle_path: path,
                setup_deadline: Instant::now() + Duration::from_secs(60),
            })
        }
    }
    impl Associations for Backend {
        fn register(&mut self) -> i32 {
            unsafe { LSRegisterURL(self.bundle_url.0, 1) }
        }
        fn set_default_application(&mut self, content_type: &str) -> DefaultApplicationRequest {
            let deadline = self
                .setup_deadline
                .min(Instant::now() + Duration::from_secs(30));
            let mut result = DefaultApplicationRequest {
                content_type: content_type.into(),
                requested: false,
                callback_received: false,
                timed_out: false,
                pending_after_timeout: false,
                error_domain: None,
                error_code: None,
                error: None,
            };
            if deadline <= Instant::now() {
                result.timed_out = true;
                result.error = Some("SETUP_DEADLINE_EXHAUSTED".into());
                return result;
            }
            let (sender, receiver) = mpsc::channel::<DefaultCallback>();
            let accepting_callback = Arc::new(AtomicBool::new(true));
            let permit = Arc::new(DefaultIssuePermit::new());
            let task_permit = permit.clone();
            let task_accepting_callback = accepting_callback.clone();
            let path = self.bundle_path.to_string_lossy().into_owned();
            let content = content_type.to_owned();
            let task = block2::RcBlock::new(move || {
                // ObjC preparation is outside the issue/timeout critical section.
                // This early deadline check is only an optimization.
                if Instant::now() >= deadline {
                    return;
                }
                let workspace: Retained<AnyObject> =
                    unsafe { msg_send![class!(NSWorkspace), sharedWorkspace] };
                let path = NSString::from_str(&path);
                let content = NSString::from_str(&content);
                let url: Retained<AnyObject> =
                    unsafe { msg_send![class!(NSURL), fileURLWithPath: &*path] };
                let uti: Option<Retained<AnyObject>> =
                    unsafe { msg_send![class!(UTType), typeWithIdentifier: &*content] };
                let Some(uti) = uti else {
                    let _ = sender.send(DefaultCallback {
                        error_domain: None,
                        error_code: None,
                        error: Some("CONTENT_TYPE_UNAVAILABLE".into()),
                    });
                    return;
                };
                let callback_sender = sender.clone();
                let callback_active = task_accepting_callback.clone();
                let callback = block2::RcBlock::new(move |error: *mut AnyObject| {
                    if !callback_active.load(Ordering::SeqCst) {
                        return;
                    }
                    let outcome = if error.is_null() {
                        DefaultCallback {
                            error_domain: None,
                            error_code: None,
                            error: None,
                        }
                    } else {
                        let code: isize = unsafe { msg_send![error, code] };
                        let domain: Retained<NSString> = unsafe { msg_send![error, domain] };
                        DefaultCallback {
                            error_domain: Some(domain.to_string().chars().take(128).collect()),
                            error_code: Some(code as i64),
                            error: Some("SYSTEM_DEFAULT_APPLICATION_REQUEST_FAILED".into()),
                        }
                    };
                    let _ = callback_sender.send(outcome);
                });
                // The public API may ask for system consent before invoking the
                // callback. No user response is generated or bypassed here.
                task_permit.issue(deadline, || unsafe {
                    let _: () = msg_send![&*workspace, setDefaultApplicationAtURL: &*url, toOpenContentType: &*uti, completionHandler: &*callback];
                });
            });
            let main = MainThreadMarker::new().is_some();
            if main {
                task.call(());
            } else {
                unsafe {
                    NSOperationQueue::mainQueue().addOperationWithBlock(&task);
                }
            }
            let outcome = wait_for_callback(&receiver, deadline, |duration| {
                if main {
                    unsafe {
                        CFRunLoopRunInMode(kCFRunLoopDefaultMode, duration.as_secs_f64(), 1);
                    }
                } else {
                    std::thread::sleep(duration);
                }
            });
            // Linearize timeout/reporting against issue. If close wins, the task
            // can never issue, including after a pause during ObjC preparation.
            // If issue wins, close waits for the async method to return before
            // reporting requested=true. That external call has no hard realtime
            // guarantee; callback/run-loop waits are never inside this lock.
            result.requested = permit.close();
            accepting_callback.store(false, Ordering::SeqCst);
            if let Some(callback) = outcome {
                result.callback_received = true;
                result.error_domain = callback.error_domain;
                result.error_code = callback.error_code;
                result.error = callback.error;
            } else {
                result.timed_out = true;
                result.pending_after_timeout = result.requested;
                // The OS has no cancellation API for an issued request. Failure
                // reports that it may still complete; it never retries either API.
                result.error = Some("SYSTEM_DEFAULT_APPLICATION_CALLBACK_TIMEOUT".into());
            }
            result
        }
        fn resolved_type(&self, extension: &str) -> Option<String> {
            let tag = string("public.filename-extension");
            let ext = string(extension);
            if tag.0.is_null() || ext.0.is_null() {
                return None;
            }
            let result =
                Owned(unsafe { UTTypeCreatePreferredIdentifierForTag(tag.0, ext.0, ptr::null()) });
            text(result.0)
        }
        fn handler(&self, content_type: &str, role: u32) -> Option<String> {
            let content = string(content_type);
            if content.0.is_null() {
                return None;
            }
            let result = Owned(unsafe { LSCopyDefaultRoleHandlerForContentType(content.0, role) });
            text(result.0)
        }
        fn application_path(&self, content_type: &str, role: u32) -> Option<PathBuf> {
            let content = string(content_type);
            if content.0.is_null() {
                return None;
            }
            let url = Owned(unsafe {
                LSCopyDefaultApplicationURLForContentType(content.0, role, ptr::null_mut())
            });
            if url.0.is_null() {
                return None;
            }
            let mut bytes = [0u8; 4096];
            if unsafe {
                CFURLGetFileSystemRepresentation(url.0, 1, bytes.as_mut_ptr(), bytes.len() as isize)
            } == 0
            {
                return None;
            }
            use std::os::unix::ffi::OsStrExt;
            let end = bytes.iter().position(|x| *x == 0)?;
            PathBuf::from(std::ffi::OsStr::from_bytes(&bytes[..end]))
                .canonicalize()
                .ok()
        }
    }
    pub(super) fn setup(config_id: &str) -> SetupResult {
        match Backend::current(config_id) {
            Ok(mut backend) => {
                let path = backend.bundle_path.clone();
                configure(&mut backend, &path)
            }
            Err(error) => SetupResult::failed(error),
        }
    }
    pub(super) fn admitted(config_id: &str) -> bool {
        Backend::current(config_id).is_ok()
    }
}

/// Early entry mode: runs before migration, Tauri builder, windows, or document ingress.
/// Status 0 means all extension/role readbacks agree, never just setter status 0.
pub fn cli(args: &[OsString], config_id: &str) -> i32 {
    let mut result = if !valid_cli(args) {
        SetupResult::failed("SETUP_MODE_ACCEPTS_NO_OTHER_ARGUMENTS")
    } else {
        #[cfg(target_os = "macos")]
        {
            macos::setup(config_id)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = config_id;
            SetupResult::failed("MACOS_REQUIRED")
        }
    };
    if !result.bundle_path.is_empty() {
        if let Some(home) = std::env::var_os("HOME") {
            let path = marker_path(Path::new(&home));
            // Explicit install intent may update only this setup marker. No session/settings IO.
            use std::os::unix::fs::OpenOptionsExt;
            let persisted = (|| -> std::io::Result<()> {
                fs::create_dir_all(path.parent().expect("fixed preference parent"))?;
                let mut file = fs::OpenOptions::new()
                    .read(true)
                    .write(true)
                    .create(true)
                    .truncate(false)
                    .mode(0o600)
                    .custom_flags(libc::O_NOFOLLOW)
                    .open(path)?;
                use std::os::unix::fs::MetadataExt;
                let metadata = file.metadata()?;
                if !metadata.is_file()
                    || metadata.uid() != unsafe { libc::getuid() }
                    || metadata.nlink() != 1
                    || metadata.len() > 32 * 1024
                {
                    return Err(std::io::Error::other("SETUP_MARKER_OWNER_OR_BOUND"));
                }
                if metadata.len() > 0 {
                    let old: serde_json::Value = serde_json::from_reader(&mut file)?;
                    if old.get("schemaVersion").and_then(|v| v.as_u64()) != Some(1)
                        || (old.get("status").and_then(|v| v.as_str()) != Some("attempted")
                            && old.get("bundleIdentifier").and_then(|v| v.as_str())
                                != Some(IDENTIFIER))
                    {
                        return Err(std::io::Error::other("SETUP_MARKER_UNRECOGNIZED"));
                    }
                }
                persist_marker(&mut file, &result)
            })();
            if let Err(error) = persisted {
                result.complete = false;
                result.error = Some(format!("SETUP_MARKER_WRITE_FAILED:{error}"));
            }
        } else {
            result.complete = false;
            result.error = Some("HOME_UNAVAILABLE".into());
        }
    }
    println!(
        "{}",
        serde_json::to_string(&result).expect("bounded setup report")
    );
    if result.complete {
        0
    } else {
        1
    }
}

/// First normal launch fallback for drag-copy installation. Runs off the UI thread,
/// once per user; an attempted/successful marker never causes repeated default stealing.
#[cfg(target_os = "macos")]
pub fn first_launch(config_id: &str) {
    if !macos::admitted(config_id) {
        return;
    }
    let Some(home) = std::env::var_os("HOME") else {
        return;
    };
    let path = marker_path(Path::new(&home));
    let Ok(mut marker) = reserve_marker(&path) else {
        return;
    };
    let id = config_id.to_owned();
    let _ = std::thread::Builder::new()
        .name("file-associations-setup".into())
        .spawn(move || {
            let started = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs();
            let result = macos::setup(&id);
            if let Err(error) = persist_marker(&mut marker, &result) {
                eprintln!("QuickFile file-association report write failed: {error}");
            }
            eprintln!(
                "QuickFile file-association first setup at {started}: {}",
                serde_json::to_string(&result).unwrap_or_default()
            );
        });
}

#[cfg(test)]
#[path = "../../tests/platform/associations.rs"]
mod tests;
