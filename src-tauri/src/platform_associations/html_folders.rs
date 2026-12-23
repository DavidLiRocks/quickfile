//! Folder rules use per-file Launch Services overrides. The agent lock protects
//! the per-file journal even when the installed app has to run a single scan.
use super::*;
use notify::{event::ModifyKind, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use sha2::{Digest, Sha256};
use std::os::macos::fs::MetadataExt as MacMetadataExt;
use std::{
    collections::VecDeque,
    ffi::OsStr,
    fs::{self, File, OpenOptions},
    io::{self, ErrorKind, Write},
    os::unix::{
        fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
        io::AsRawFd,
    },
    sync::atomic::{AtomicBool, Ordering},
};

const LABEL: &str = "dev.quickfile.reader.html-folder-agent.plist";
const DIRECTORY: &str = "html-folder-rules";
const RULES: &str = "rules.json";
const STATUS: &str = "status.json";
const REGISTRATION: &str = "launcher-registration.json";
const AGENT_LOCK: &str = "agent.lock";
const STARTUP_GRACE: Duration = Duration::from_secs(4);
static STARTING: AtomicBool = AtomicBool::new(false);
const OPEN_WITH: &std::ffi::CStr = c"com.apple.LaunchServices.OpenWith";
// Finder copies the Open With attribute when duplicating a file. Keep the
// original choice beside it so a new inode can inherit the rollback too.
const MANAGED_OPEN_WITH: &std::ffi::CStr = c"com.dev.quickfile.reader.html-folder-binding";
const MAX_ATTRIBUTE: usize = 64 * 1024;
static RULE_EDIT: Mutex<()> = Mutex::new(());

#[link(name = "ServiceManagement", kind = "framework")]
extern "C" {}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Rules {
    revision: String,
    enabled: bool,
    folders: Vec<PathBuf>,
}
impl Rules {
    fn includes(&self, path: &Path) -> bool {
        self.enabled && self.folders.iter().any(|folder| path.starts_with(folder))
    }

    fn needs_agent(&self, root: &Path) -> bool {
        (self.enabled && !self.folders.is_empty()) || root.join("journal").exists()
    }
}

#[derive(Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct StatusReport {
    revision: String,
    scanning: bool,
    confirmed: usize,
    pending_restore: usize,
    failures: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HtmlFolderRules {
    enabled: bool,
    folders: Vec<PathBuf>,
    service: &'static str,
    processing: bool,
    confirmed: usize,
    pending_restore: usize,
    failures: usize,
    writable: bool,
}

fn read<T: Default + serde::de::DeserializeOwned>(path: &Path) -> io::Result<T> {
    match fs::read(path) {
        Ok(data) => Ok(serde_json::from_slice(&data)?),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(T::default()),
        Err(error) => Err(error),
    }
}

fn write(path: &Path, value: &impl Serialize) -> io::Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::other("missing parent"))?;
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    serde_json::to_writer(&mut file, value)?;
    file.write_all(b"\n")?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    File::open(parent)?.sync_all()
}

fn root(app: &tauri::AppHandle) -> Result<PathBuf> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|_| "HTML_RULES_UNAVAILABLE")?
        .join(DIRECTORY))
}

fn service() -> Object {
    let label = NSString::from_str(LABEL);
    unsafe { msg_send![class!(SMAppService), agentServiceWithPlistName: &*label] }
}

fn service_state() -> &'static str {
    autoreleasepool(|_| {
        let state: isize = unsafe { msg_send![&*service(), status] };
        match state {
            1 => "enabled",
            2 => "requiresApproval",
            3 => "unavailable",
            _ => "inactive",
        }
    })
}

// SMAppService.enabled only means launchd may start the job. On Darwin,
// F_GETLK observes the agent's exclusive flock without ever taking a lock
// that could prevent the agent itself from starting.
fn agent_running(directory: &Path) -> io::Result<bool> {
    let file = match OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK)
        .open(directory.join(AGENT_LOCK))
    {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error),
    };
    let mut lock = libc::flock {
        l_start: 0,
        l_len: 0,
        l_pid: 0,
        l_type: libc::F_RDLCK,
        l_whence: libc::SEEK_SET as _,
    };
    if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_GETLK, &mut lock) } == -1 {
        return Err(io::Error::last_os_error());
    }
    Ok(lock.l_type != libc::F_UNLCK)
}

fn registration_is_current(directory: &Path, executable: &str) -> bool {
    read::<Option<String>>(&directory.join(REGISTRATION))
        .ok()
        .flatten()
        .as_deref()
        == Some(executable)
        && !matches!(agent_running(directory), Ok(false))
}

fn register_agent(directory: &Path) {
    autoreleasepool(|_| {
        let Ok(launcher) = std::env::current_exe()
            .and_then(|path| fs::read(path.with_file_name("QuickFileHtmlLauncher")))
        else {
            return;
        };
        let executable = format!("{:x}", Sha256::digest(launcher));
        let stamp = directory.join(REGISTRATION);
        let service = service();
        let state: isize = unsafe { msg_send![&*service, status] };
        if state == 2 {
            return;
        }
        if state == 1 {
            if registration_is_current(directory, &executable) {
                return;
            }
            // A replacement bundle can leave launchd with a stale signing
            // requirement even when our cached launcher digest matches.
            let mut error: *mut AnyObject = ptr::null_mut();
            let removed: bool =
                unsafe { msg_send![&*service, unregisterAndReturnError: &mut error] };
            if !removed {
                log_service_error(error);
                return;
            }
        }
        let mut error: *mut AnyObject = ptr::null_mut();
        let registered: bool = unsafe { msg_send![&*service, registerAndReturnError: &mut error] };
        if registered {
            if let Err(error) = write(&stamp, &Some(executable)) {
                eprintln!(
                    "QuickFile could not remember the HTML folder agent registration: {error}"
                );
            }
        } else {
            log_service_error(error);
        }
    });
}

fn request_agent(app: &tauri::AppHandle, directory: PathBuf, install: Identity) -> Result<()> {
    // Only launch, rule edits and explicit retries request registration.
    // Settings polling must never unregister a job or start another scan.
    if STARTING.swap(true, Ordering::AcqRel) {
        return Ok(());
    }
    app.run_on_main_thread(move || start_agent(directory, install))
        .map_err(|_| {
            STARTING.store(false, Ordering::Release);
            "HTML_RULES_UNAVAILABLE"
        })
}

fn start_agent(directory: PathBuf, install: Identity) {
    register_agent(&directory);
    if service_state() != "enabled" || !matches!(agent_running(&directory), Ok(false)) {
        STARTING.store(false, Ordering::Release);
        return;
    }
    std::thread::spawn(move || {
        std::thread::sleep(STARTUP_GRACE);
        let lock = try_agent_lock(&directory);
        STARTING.store(false, Ordering::Release);
        let result = match lock {
            Ok(Some(lock)) => {
                scan_in_app(directory, install, lock, || service_state() == "enabled")
            }
            Ok(None) => return, // The background agent won the race.
            Err(error) => Err(error),
        };
        if let Err(error) = result {
            eprintln!("QuickFile HTML folder scan: {error}");
        }
    });
}

fn watcher_state(directory: &Path, state: &'static str, starting: bool) -> &'static str {
    if state == "enabled" && !starting && !matches!(agent_running(directory), Ok(true)) {
        "unavailable"
    } else {
        state
    }
}

fn log_service_error(error: *mut AnyObject) {
    if let Some(error) = unsafe { error.as_ref() } {
        let description: Retained<NSString> = unsafe { msg_send![error, localizedDescription] };
        eprintln!("QuickFile HTML folder agent registration: {description}");
    }
}

pub(crate) fn resume_at_launch(app: &tauri::AppHandle) {
    let Ok(directory) = root(app) else { return };
    let Ok(rules) = read::<Rules>(&directory.join(RULES)) else {
        return;
    };
    let pending = read::<StatusReport>(&directory.join(STATUS)).is_ok_and(|status| {
        status.pending_restore > 0
            || (directory.join("journal").exists()
                && (status.scanning || status.revision != rules.revision))
    });
    if (rules.enabled && !rules.folders.is_empty()) || pending {
        if let Some(install) = installed(app) {
            let _ = request_agent(app, directory, install);
        }
    }
}

fn snapshot(app: &tauri::AppHandle) -> Result<HtmlFolderRules> {
    let root = root(app)?;
    let rules: Rules = read(&root.join(RULES)).map_err(|_| "HTML_RULES_UNAVAILABLE")?;
    let status: StatusReport = read(&root.join(STATUS)).map_err(|_| "HTML_RULES_UNAVAILABLE")?;
    let writable = autoreleasepool(|_| installed(app).is_some());
    Ok(HtmlFolderRules {
        enabled: rules.enabled,
        service: if writable {
            watcher_state(&root, service_state(), STARTING.load(Ordering::Acquire))
        } else {
            "unavailable"
        },
        processing: if rules.revision == status.revision {
            status.scanning
        } else {
            rules.needs_agent(&root)
        },
        confirmed: if rules.revision == status.revision {
            status.confirmed
        } else {
            0
        },
        folders: rules.folders,
        pending_restore: status.pending_restore,
        failures: status.failures,
        writable,
    })
}

fn change(
    app: &tauri::AppHandle,
    update: impl FnOnce(&mut Rules) -> bool,
) -> Result<HtmlFolderRules> {
    let install = autoreleasepool(|_| installed(app)).ok_or("INSTALLED_RELEASE_REQUIRED")?;
    let root = root(app)?;
    let _edit = RULE_EDIT.lock().map_err(|_| "HTML_RULES_UNAVAILABLE")?;
    let path = root.join(RULES);
    let mut rules: Rules = read(&path).map_err(|_| "HTML_RULES_UNAVAILABLE")?;
    if update(&mut rules) {
        fs::create_dir_all(&root).map_err(|_| "HTML_RULES_UNAVAILABLE")?;
        // The main app and the agent share only private per-user state.
        fs::set_permissions(&root, fs::Permissions::from_mode(0o700))
            .map_err(|_| "HTML_RULES_UNAVAILABLE")?;
        rules.revision = id();
        write(&path, &rules).map_err(|_| "HTML_RULES_UNAVAILABLE")?;
    }
    if rules.needs_agent(&root) {
        request_agent(app, root, install)?;
    }
    snapshot(app)
}

#[tauri::command]
pub async fn read_html_folder_rules(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<HtmlFolderRules> {
    settings_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || snapshot(&app))
        .await
        .map_err(|_| "HTML_RULES_UNAVAILABLE")?
}

#[tauri::command]
pub async fn retry_html_folder_agent(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<HtmlFolderRules> {
    settings_only(&window)?;
    // Retry the saved rules without submitting a potentially stale UI choice.
    tauri::async_runtime::spawn_blocking(move || change(&app, |_| false))
        .await
        .map_err(|_| "HTML_RULES_UNAVAILABLE")?
}

#[tauri::command]
pub async fn set_html_folder_mode(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    enabled: bool,
) -> Result<HtmlFolderRules> {
    settings_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        change(&app, |rules| {
            let changed = rules.enabled != enabled;
            rules.enabled = enabled;
            changed
        })
    })
    .await
    .map_err(|_| "HTML_RULES_UNAVAILABLE")?
}

#[tauri::command]
pub async fn add_html_folder(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<HtmlFolderRules> {
    settings_only(&window)?;
    autoreleasepool(|_| installed(&app)).ok_or("INSTALLED_RELEASE_REQUIRED")?;
    let Some(folder) = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .pick_folder()
        .await
    else {
        return snapshot(&app);
    };
    let path = folder.path().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let path = path.canonicalize().map_err(|_| "HTML_RULES_UNAVAILABLE")?;
        if path.to_str().is_none() || !path.is_dir() {
            return Err("HTML_RULES_UNAVAILABLE");
        }
        change(&app, |rules| {
            if !rules.enabled || rules.folders.contains(&path) {
                return false;
            }
            rules.folders.push(path);
            true
        })
    })
    .await
    .map_err(|_| "HTML_RULES_UNAVAILABLE")?
}

#[tauri::command]
pub async fn remove_html_folder(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    folder: PathBuf,
) -> Result<HtmlFolderRules> {
    settings_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        change(&app, |rules| {
            let count = rules.folders.len();
            rules.folders.retain(|path| path != &folder);
            rules.folders.len() != count
        })
    })
    .await
    .map_err(|_| "HTML_RULES_UNAVAILABLE")?
}

#[tauri::command]
pub fn open_html_background_settings(window: tauri::WebviewWindow) -> Result<()> {
    settings_only(&window)?;
    window
        .run_on_main_thread(|| unsafe {
            let _: () = msg_send![class!(SMAppService), openSystemSettingsLoginItems];
        })
        .map_err(|_| "HTML_RULES_UNAVAILABLE")
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
struct FileIdentity {
    volume: u64,
    inode: u64,
    created: i64,
    created_ns: i64,
}
impl FileIdentity {
    fn from_metadata(metadata: &fs::Metadata) -> Self {
        Self {
            volume: metadata.dev(),
            inode: metadata.ino(),
            created: metadata.st_birthtime(),
            created_ns: metadata.st_birthtime_nsec(),
        }
    }

    fn name(&self) -> String {
        format!(
            "{}-{}-{}-{}.json",
            self.volume, self.inode, self.created, self.created_ns
        )
    }
}

struct LocalHtml {
    file: File,
    identity: FileIdentity,
}
impl LocalHtml {
    fn open(path: &Path) -> io::Result<Self> {
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK)
            .open(path)?;
        let metadata = file.metadata()?;
        if !metadata.is_file() {
            return Err(io::Error::other("not a regular file"));
        }
        Ok(Self {
            file,
            identity: FileIdentity::from_metadata(&metadata),
        })
    }

    fn open_with(&self) -> io::Result<Option<Vec<u8>>> {
        self.attribute(OPEN_WITH)
    }

    fn attribute(&self, name: &std::ffi::CStr) -> io::Result<Option<Vec<u8>>> {
        let fd = self.file.as_raw_fd();
        let size = unsafe { libc::fgetxattr(fd, name.as_ptr(), ptr::null_mut(), 0, 0, 0) };
        if size < 0 {
            let error = io::Error::last_os_error();
            return if error.raw_os_error() == Some(libc::ENOATTR) {
                Ok(None)
            } else {
                Err(error)
            };
        }
        if size as usize > MAX_ATTRIBUTE {
            return Err(io::Error::other("file association attribute is too large"));
        }
        let mut bytes = vec![0; size as usize];
        let actual = unsafe {
            libc::fgetxattr(
                fd,
                name.as_ptr(),
                bytes.as_mut_ptr().cast(),
                bytes.len(),
                0,
                0,
            )
        };
        if actual < 0 {
            return Err(io::Error::last_os_error());
        }
        if actual != size {
            return Err(io::Error::other(
                "file association attribute changed during read",
            ));
        }
        Ok(Some(bytes))
    }

    fn restore(&self, original: Option<&[u8]>) -> io::Result<()> {
        let fd = self.file.as_raw_fd();
        let result = unsafe {
            match original {
                Some(bytes) => libc::fsetxattr(
                    fd,
                    OPEN_WITH.as_ptr(),
                    bytes.as_ptr().cast(),
                    bytes.len(),
                    0,
                    libc::XATTR_REPLACE,
                ),
                None => libc::fremovexattr(fd, OPEN_WITH.as_ptr(), 0),
            }
        };
        if result == 0 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    }

    fn managed_open_with(&self) -> io::Result<Option<ManagedOpenWith>> {
        self.attribute(MANAGED_OPEN_WITH)?
            .map(|bytes| serde_json::from_slice(&bytes).map_err(io::Error::from))
            .transpose()
    }

    fn mark(&self, setting: &ManagedOpenWith) -> io::Result<()> {
        let bytes = serde_json::to_vec(setting)?;
        if bytes.len() > MAX_ATTRIBUTE {
            return Err(io::Error::other("file association marker is too large"));
        }
        let result = unsafe {
            libc::fsetxattr(
                self.file.as_raw_fd(),
                MANAGED_OPEN_WITH.as_ptr(),
                bytes.as_ptr().cast(),
                bytes.len(),
                0,
                0,
            )
        };
        if result == 0 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    }

    fn clear_marker(&self) -> io::Result<()> {
        let result =
            unsafe { libc::fremovexattr(self.file.as_raw_fd(), MANAGED_OPEN_WITH.as_ptr(), 0) };
        if result == 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        if error.raw_os_error() == Some(libc::ENOATTR) {
            Ok(())
        } else {
            Err(error)
        }
    }
}

#[derive(Default, Serialize, Deserialize)]
struct Journal {
    entry: Option<Binding>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Binding {
    identity: FileIdentity,
    path: PathBuf,
    reference: Option<String>,
    original: Option<Vec<u8>>,
    applied: Option<Vec<u8>>,
}

impl Binding {
    fn mark(&self, html: &LocalHtml) -> io::Result<()> {
        html.mark(&ManagedOpenWith {
            original: self.original.clone(),
            applied: self.applied.clone(),
        })
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ManagedOpenWith {
    original: Option<Vec<u8>>,
    applied: Option<Vec<u8>>,
}

impl ManagedOpenWith {
    fn owns(&self, current: Option<&[u8]>) -> bool {
        owned_open_with(self.applied.as_deref(), current)
    }
}

fn owned_open_with(applied: Option<&[u8]>, current: Option<&[u8]>) -> bool {
    current.is_some_and(|bytes| {
        quickfile_attribute(bytes) && applied.is_none_or(|expected| bytes == expected)
    })
}

fn reference(path: &Path) -> Option<String> {
    autoreleasepool(|_| {
        let url = file_url(path.to_str()?);
        let reference: Option<Object> = unsafe { msg_send![&*url, fileReferenceURL] };
        let address: Option<Retained<NSString>> =
            unsafe { msg_send![&**reference.as_ref()?, absoluteString] };
        address.map(|value| value.to_string())
    })
}

fn resolve_reference(reference: &str) -> Option<PathBuf> {
    autoreleasepool(|_| {
        let reference = NSString::from_str(reference);
        let url: Option<Object> = unsafe { msg_send![class!(NSURL), URLWithString: &*reference] };
        let path: Option<Object> = unsafe { msg_send![&**url.as_ref()?, filePathURL] };
        let string: Option<Retained<NSString>> = unsafe { msg_send![&**path.as_ref()?, path] };
        string.map(|value| PathBuf::from(value.to_string()))
    })
}

fn queue_on_main(action: impl Fn() + Send + Sync + 'static) {
    autoreleasepool(|_| {
        let queue: Object = unsafe { msg_send![class!(NSOperationQueue), mainQueue] };
        let block = block2::RcBlock::new(action);
        let _: () = unsafe { msg_send![&*queue, addOperationWithBlock: &*block] };
    });
}

fn set_file(reference: &str, installation: &Identity) -> Completion {
    let (complete, wait) = mpsc::channel();
    let deadline = Instant::now() + TIMEOUT;
    let permit = Arc::new(IssuePermit::default());
    let main_permit = permit.clone();
    let reference = reference.to_owned();
    let target = installation.path.clone();
    queue_on_main(move || {
        let reference = NSString::from_str(&reference);
        let document: Option<Object> =
            unsafe { msg_send![class!(NSURL), URLWithString: &*reference] };
        let Some(document) = document else {
            let _ = complete.send(Completion::NotSent);
            return;
        };
        let app = file_url(&target);
        let complete = complete.clone();
        let callback = block2::RcBlock::new(move |error: *mut AnyObject| {
            let _ = complete.send(callback_outcome(error));
        });
        main_permit.issue(deadline, || unsafe {
            let _: () = msg_send![&*workspace(), setDefaultApplicationAtURL: &*app,
                toOpenFileAtURL: &*document, completionHandler: &*callback];
        });
    });
    match wait.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
        Ok(result) => result,
        // Once AppKit presents consent, wait for its answer before moving to
        // another file or restoring this one. A late approval can still write.
        Err(mpsc::RecvTimeoutError::Timeout) if permit.close() => {
            wait.recv().unwrap_or(Completion::Unconfirmed)
        }
        Err(_) => Completion::NotSent,
    }
}

fn quickfile_attribute(bytes: &[u8]) -> bool {
    let Ok(value) = plist::Value::from_reader(std::io::Cursor::new(bytes)) else {
        return false;
    };
    value.as_dictionary().is_some_and(|attributes| {
        attributes
            .get("bundleidentifier")
            .and_then(plist::Value::as_string)
            == Some(IDENTIFIER)
    })
}

fn is_html(path: &Path) -> bool {
    path.extension()
        .and_then(OsStr::to_str)
        .is_some_and(|ext| ext.eq_ignore_ascii_case("html") || ext.eq_ignore_ascii_case("htm"))
}

fn is_inside_package(path: &Path) -> bool {
    path.ancestors().any(|part| {
        part.extension()
            .and_then(OsStr::to_str)
            .is_some_and(|extension| {
                [
                    "app",
                    "appex",
                    "bundle",
                    "framework",
                    "pkg",
                    "plugin",
                    "xpc",
                ]
                .iter()
                .any(|kind| extension.eq_ignore_ascii_case(kind))
            })
    })
}

struct Agent {
    root: PathBuf,
    journal: PathBuf,
    install: Identity,
    rules: Rules,
    failed: BTreeSet<PathBuf>,
    confirmed: BTreeSet<PathBuf>,
}

impl Agent {
    fn new(root: PathBuf, install: Identity) -> Self {
        Self {
            journal: root.join("journal"),
            root,
            install,
            rules: Rules::default(),
            failed: BTreeSet::new(),
            confirmed: BTreeSet::new(),
        }
    }

    fn covers(&self, path: &Path) -> bool {
        self.rules.includes(path) && !path.starts_with(&self.root) && !is_inside_package(path)
    }

    fn bind(&mut self, path: &Path) -> io::Result<()> {
        let local = LocalHtml::open(path)?;
        let record = self.journal.join(local.identity.name());
        let previous = local.open_with()?;
        let mark = local.managed_open_with()?;
        let current = previous.as_deref();
        let is_quickfile = current.is_some_and(quickfile_attribute);
        if is_quickfile {
            self.confirmed.insert(path.to_owned());
        } else {
            self.confirmed.remove(path);
        }
        if let Some(mut entry) = read::<Journal>(&record)?.entry {
            // Existing files from before the marker was introduced already
            // have a verified journal entry. Give future copies that history.
            if mark.is_none() && owned_open_with(entry.applied.as_deref(), current) {
                entry.applied = previous;
                entry.mark(&local)?;
            }
            return Ok(());
        }
        let (original, applied) = match mark {
            Some(mark) if mark.owns(current) => (mark.original, previous),
            // Keep an explicit QuickFile choice or a later manual change.
            Some(_) => return Ok(()),
            None if is_quickfile => return Ok(()),
            None => (previous, None),
        };
        if read::<Rules>(&self.root.join(RULES))?.revision != self.rules.revision {
            return Ok(());
        }
        let reference =
            reference(path).ok_or_else(|| io::Error::other("the file has no stable reference"))?;
        if LocalHtml::open(path)?.identity != local.identity {
            return Err(io::Error::other("the selected file changed"));
        }
        let mut entry = Binding {
            identity: local.identity.clone(),
            path: path.to_owned(),
            reference: Some(reference.clone()),
            original,
            applied,
        };
        write(
            &record,
            &Journal {
                entry: Some(entry.clone()),
            },
        )?;
        if let Err(error) = entry.mark(&local) {
            fs::remove_file(&record)?;
            return Err(error);
        }
        if entry.applied.is_some() {
            return Ok(());
        }
        let outcome = set_file(&reference, &self.install);
        if let Some(applied) = local
            .open_with()?
            .filter(|value| quickfile_attribute(value))
        {
            entry.applied = Some(applied);
            entry.mark(&local)?;
            write(&record, &Journal { entry: Some(entry) })?;
            self.confirmed.insert(path.to_owned());
            return Ok(());
        }
        if outcome != Completion::Unconfirmed {
            local.clear_marker()?;
            fs::remove_file(&record)?;
        }
        Err(io::Error::other(
            "the system did not confirm the file association",
        ))
    }

    fn scan(
        &mut self,
        paths: impl IntoIterator<Item = PathBuf>,
        scanning: bool,
        pending: usize,
        restoring: bool,
    ) -> io::Result<()> {
        let mut queue: VecDeque<_> = paths.into_iter().collect();
        let mut visited = 0usize;
        let mut progress = Instant::now();
        while let Some(path) = queue.pop_front() {
            // The UI can switch back to System during a long initial scan.
            if visited.is_multiple_of(64)
                && !matches!(read::<Rules>(&self.root.join(RULES)), Ok(next) if next.revision == self.rules.revision)
            {
                return Ok(());
            }
            visited += 1;
            if self.covers(&path) == restoring
                || path.starts_with(&self.root)
                || is_inside_package(&path)
            {
                continue;
            }
            match fs::symlink_metadata(&path) {
                Ok(info) if info.is_dir() => match fs::read_dir(&path) {
                    Ok(children) => {
                        for child in children {
                            match child {
                                Ok(child) => {
                                    let kind = child.file_type();
                                    let path = child.path();
                                    if kind.map_or(true, |kind| {
                                        kind.is_dir() || (kind.is_file() && is_html(&path))
                                    }) {
                                        queue.push_back(path);
                                    }
                                }
                                Err(_) => {
                                    self.failed.insert(path.clone());
                                }
                            }
                        }
                    }
                    Err(_) => {
                        self.failed.insert(path);
                    }
                },
                Ok(info) if info.is_file() && is_html(&path) && !self.failed.contains(&path) => {
                    let result = if restoring {
                        self.restore_untracked(&path)
                    } else {
                        self.bind(&path)
                    };
                    if result.is_err() {
                        self.failed.insert(path);
                    }
                }
                Ok(_) => {}
                Err(error) if error.kind() == ErrorKind::NotFound => {
                    if scanning {
                        self.confirmed.remove(&path);
                    } else {
                        self.confirmed.retain(|known| !known.starts_with(&path));
                    }
                }
                Err(_) => {
                    self.failed.insert(path);
                }
            }
            if scanning && progress.elapsed() >= Duration::from_millis(500) {
                self.report(scanning, pending)?;
                progress = Instant::now();
            }
        }
        Ok(())
    }

    fn restore_outside_rules(&mut self) -> usize {
        let Ok(records) = fs::read_dir(&self.journal) else {
            return 1;
        };
        let mut pending = 0;
        for record in records {
            let Ok(record) = record else {
                pending += 1;
                continue;
            };
            let path = record.path();
            if path.extension() != Some(OsStr::new("json")) {
                continue;
            }
            match self.restore_record(&path) {
                Ok(_) => {}
                Err(_) => pending += 1,
            }
        }
        pending
    }

    fn restore_record(&self, path: &Path) -> io::Result<()> {
        let Some(entry) = read::<Journal>(path)?.entry else {
            return Ok(());
        };
        let location = entry
            .reference
            .as_deref()
            .and_then(resolve_reference)
            .unwrap_or(entry.path);
        if self.covers(&location) {
            return Ok(());
        }
        let local = LocalHtml::open(&location)?;
        if local.identity != entry.identity {
            return Err(io::Error::other("original file unavailable"));
        }
        let current = local.open_with()?;
        self.restore_override(
            &local,
            entry.original.as_deref(),
            owned_open_with(entry.applied.as_deref(), current.as_deref()),
        )?;
        fs::remove_file(path)
    }

    fn restore_untracked(&self, path: &Path) -> io::Result<()> {
        let local = LocalHtml::open(path)?;
        if self.journal.join(local.identity.name()).exists() {
            return Ok(());
        }
        let Some(mark) = local.managed_open_with()? else {
            return Ok(());
        };
        let current = local.open_with()?;
        self.restore_override(
            &local,
            mark.original.as_deref(),
            mark.owns(current.as_deref()),
        )
    }

    fn restore_override(
        &self,
        local: &LocalHtml,
        original: Option<&[u8]>,
        owned: bool,
    ) -> io::Result<()> {
        if owned {
            local.restore(original)?;
            if local.open_with()?.as_deref() != original {
                return Err(io::Error::other("restore not confirmed"));
            }
        }
        local.clear_marker()
    }

    fn report(&self, scanning: bool, pending: usize) -> io::Result<()> {
        let path = self.root.join(STATUS);
        let status = StatusReport {
            revision: self.rules.revision.clone(),
            scanning,
            confirmed: self.confirmed.len(),
            pending_restore: pending,
            failures: self.failed.len(),
        };
        if read::<StatusReport>(&path)? != status {
            write(&path, &status)?;
        }
        Ok(())
    }

    fn refresh(
        &mut self,
        rules: Rules,
        mut pending: usize,
        watches: Option<(&mut RecommendedWatcher, &mut BTreeSet<PathBuf>)>,
    ) -> io::Result<usize> {
        fs::create_dir_all(&self.journal)?;
        if self.rules.revision != rules.revision {
            self.failed.clear();
        }
        let restore_folders = if rules.enabled {
            self.rules
                .folders
                .iter()
                .filter(|folder| !rules.includes(folder))
                .cloned()
                .collect()
        } else {
            rules.folders.clone()
        };
        self.rules = rules;
        self.confirmed
            .retain(|path| self.rules.includes(path) && !is_inside_package(path));
        let next: BTreeSet<_> = self
            .rules
            .folders
            .iter()
            .filter(|path| self.covers(path))
            .cloned()
            .collect();
        if let Some((watcher, watched)) = watches {
            for path in watched.difference(&next) {
                let _ = watcher.unwatch(path);
            }
            watched.retain(|path| next.contains(path));
            for path in next.difference(watched).cloned().collect::<Vec<_>>() {
                if watcher.watch(&path, RecursiveMode::Recursive).is_ok() {
                    self.failed.remove(&path);
                    watched.insert(path);
                } else {
                    self.failed.insert(path);
                }
            }
        }
        self.report(true, pending)?;
        pending = self.restore_outside_rules();
        // A copy can arrive just before the mode switch, before its
        // filesystem event ever reached the journal.
        self.scan(restore_folders, true, pending, true)?;
        self.scan(next, true, pending, false)?;
        self.report(false, pending)?;
        Ok(pending)
    }

    fn run(mut self) -> io::Result<()> {
        let (sender, events) = mpsc::sync_channel::<notify::Result<Event>>(256);
        let overflow = Arc::new(AtomicBool::new(false));
        let mut watched = BTreeSet::new();
        let mut watcher: RecommendedWatcher = notify::recommended_watcher({
            let overflow = overflow.clone();
            let root = self.root.clone();
            move |event: notify::Result<Event>| {
                if event.as_ref().is_ok_and(|event| {
                    !event.need_rescan()
                        && !event.paths.is_empty()
                        && event.paths.iter().all(|path| {
                            if path.starts_with(&root) {
                                *path != root.join(RULES)
                            } else {
                                matches!(
                                    event.kind,
                                    EventKind::Access(_)
                                        | EventKind::Modify(ModifyKind::Metadata(_))
                                )
                            }
                        })
                }) {
                    return;
                }
                if sender.try_send(event).is_err() {
                    overflow.store(true, Ordering::Release);
                }
            }
        })
        .map_err(io::Error::other)?;
        watcher
            .watch(&self.root, RecursiveMode::NonRecursive)
            .map_err(io::Error::other)?;
        let mut event: Option<notify::Result<Event>> = None;
        let mut refresh = true;
        let mut pending = 0;
        loop {
            let rules: Rules = read(&self.root.join(RULES))?;
            let changed = rules.revision != self.rules.revision;
            if refresh || changed || overflow.swap(false, Ordering::AcqRel) {
                pending = self.refresh(rules, pending, Some((&mut watcher, &mut watched)))?;
            } else if let Some(Ok(event)) = event.take() {
                self.scan(event.paths, false, pending, false)?;
                self.report(false, pending)?;
            }
            event = match if pending > 0 || !self.failed.is_empty() {
                events.recv_timeout(Duration::from_secs(60))
            } else {
                events
                    .recv()
                    .map_err(|_| mpsc::RecvTimeoutError::Disconnected)
            } {
                Ok(event) => {
                    refresh = event.as_ref().map_or(true, Event::need_rescan);
                    Some(event)
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    refresh = true;
                    None
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err(io::Error::other("file watcher stopped"))
                }
            };
        }
    }
}

struct AgentLock(File);

impl Drop for AgentLock {
    fn drop(&mut self) {
        // A concurrent fork can keep the open file description alive until exec.
        // Release the flock now so the next journal writer can take over.
        if let Err(error) = self.0.unlock() {
            eprintln!("QuickFile HTML folder agent unlock: {error}");
        }
    }
}

fn open_agent_lock(root: &Path) -> io::Result<File> {
    OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW_ANY)
        .open(root.join(AGENT_LOCK))
}

fn lock_agent(root: &Path) -> io::Result<AgentLock> {
    let lock = open_agent_lock(root)?;
    lock.lock()?;
    Ok(AgentLock(lock))
}

fn try_agent_lock(root: &Path) -> io::Result<Option<AgentLock>> {
    let lock = open_agent_lock(root)?;
    match lock.try_lock() {
        Ok(()) => Ok(Some(AgentLock(lock))),
        Err(fs::TryLockError::WouldBlock) => Ok(None),
        Err(fs::TryLockError::Error(error)) => Err(error),
    }
}

fn scan_in_app(
    root: PathBuf,
    install: Identity,
    lock: AgentLock,
    approved: impl Fn() -> bool,
) -> io::Result<()> {
    let mut agent = Agent::new(root, install);
    let mut pending = 0;
    // Recheck consent after the startup delay and before applying edited rules.
    while approved() && agent.root.join(RULES).is_file() {
        let rules = read(&agent.root.join(RULES))?;
        pending = agent.refresh(rules, pending, None)?;
        // scan() stops early on an edit. Pick up the new rules even if the
        // request to start another agent was coalesced during this pass.
        let _edit = RULE_EDIT
            .lock()
            .map_err(|_| io::Error::other("rule edit failed"))?;
        if read::<Rules>(&agent.root.join(RULES))?.revision == agent.rules.revision {
            drop(lock);
            return Ok(());
        }
    }
    Ok(())
}

pub(crate) fn run_agent() {
    let Some((root, install)) = autoreleasepool(|_| {
        let manager: Object = unsafe { msg_send![class!(NSFileManager), defaultManager] };
        let home: Object = unsafe { msg_send![&*manager, homeDirectoryForCurrentUser] };
        let path: Retained<NSString> = unsafe { msg_send![&*home, path] };
        let home = PathBuf::from(path.to_string());
        Some((
            home.join("Library/Application Support")
                .join(IDENTIFIER)
                .join(DIRECTORY),
            installed_at(&home)?,
        ))
    }) else {
        return;
    };
    if !root.join(RULES).is_file() {
        return;
    }
    std::thread::spawn(move || {
        let run = || -> io::Result<()> {
            // If launchd starts late, wait for the in-app scan to finish,
            // then take over watching. Only one writer ever owns the journal.
            let _lock = lock_agent(&root)?;
            Agent::new(root, install).run()
        };
        if let Err(error) = run() {
            eprintln!("QuickFile HTML folder agent: {error}");
            std::process::exit(1);
        }
    });
    autoreleasepool(|_| unsafe {
        // Keep a main run loop for AppKit callbacks without registering this
        // helper as the GUI instance with Launch Services.
        let run_loop: Object = msg_send![class!(NSRunLoop), mainRunLoop];
        let port: Object = msg_send![class!(NSMachPort), new];
        let mode = NSString::from_str("kCFRunLoopDefaultMode");
        let _: () = msg_send![&*run_loop, addPort: &*port, forMode: &*mode];
        let _: () = msg_send![&*run_loop, run];
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn attribute(bundle: &str) -> Vec<u8> {
        let mut data = Vec::new();
        let mut value = plist::Dictionary::new();
        value.insert("bundleidentifier".into(), bundle.into());
        plist::to_writer_binary(&mut data, &value).unwrap();
        data
    }

    fn put(file: &LocalHtml, data: &[u8]) {
        let result = unsafe {
            libc::fsetxattr(
                file.file.as_raw_fd(),
                OPEN_WITH.as_ptr(),
                data.as_ptr().cast(),
                data.len(),
                0,
                0,
            )
        };
        assert_eq!(result, 0);
    }

    #[test]
    fn enabled_registration_with_a_matching_stamp_still_needs_a_live_agent() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        write(&root.join(REGISTRATION), &"unchanged").unwrap();
        assert!(!registration_is_current(&root, "unchanged"));
        assert_eq!(watcher_state(&root, "enabled", true), "enabled");
        assert_eq!(watcher_state(&root, "enabled", false), "unavailable");
        assert_eq!(
            watcher_state(&root, "requiresApproval", true),
            "requiresApproval"
        );

        let lock = lock_agent(&root).unwrap();
        let inherited = lock.0.try_clone().unwrap();
        assert!(registration_is_current(&root, "unchanged"));
        assert!(!registration_is_current(&root, "replacement"));
        assert_eq!(watcher_state(&root, "enabled", false), "enabled");
        // A late launchd start wins the race with the in-app scan.
        assert!(try_agent_lock(&root).unwrap().is_none());
        drop(lock);
        assert!(!registration_is_current(&root, "unchanged"));
        assert_eq!(watcher_state(&root, "enabled", false), "unavailable");
        assert!(try_agent_lock(&root).unwrap().is_some());
        drop(inherited);
    }

    #[test]
    fn in_app_scan_rechecks_approval_replaces_stale_progress_and_restores_owned_files() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap().join("rules");
        let folder = root.with_file_name("reports");
        fs::create_dir(&root).unwrap();
        fs::create_dir(&folder).unwrap();
        let path = folder.join("example.HTM");
        fs::write(&path, "HTML fixture").unwrap();
        let file = LocalHtml::open(&path).unwrap();
        let applied = attribute(IDENTIFIER);
        let original = attribute("com.apple.Safari");
        put(&file, &applied);
        file.mark(&ManagedOpenWith {
            original: Some(original.clone()),
            applied: Some(applied.clone()),
        })
        .unwrap();
        let mut rules = Rules {
            revision: id(),
            enabled: true,
            folders: vec![folder],
        };
        write(&root.join(RULES), &rules).unwrap();
        let status = root.join(STATUS);
        write(
            &status,
            &StatusReport {
                revision: "old".into(),
                confirmed: 13,
                ..Default::default()
            },
        )
        .unwrap();
        let scan = |approved| {
            let lock = try_agent_lock(&root).unwrap().unwrap();
            // Model a concurrently spawned process retaining the descriptor until exec.
            let inherited = lock.0.try_clone().unwrap();
            let install = Identity {
                bundle_id: IDENTIFIER.into(),
                path: String::new(),
            };
            scan_in_app(root.clone(), install, lock, || approved).unwrap();
            assert!(!agent_running(&root).unwrap());
            assert!(try_agent_lock(&root).unwrap().is_some());
            drop(inherited);
            read::<StatusReport>(&status).unwrap()
        };
        assert_eq!(scan(false).revision, "old");
        assert!(!root.join("journal").exists());
        let report = scan(true);
        assert_eq!(report.revision, rules.revision);
        assert!(!report.scanning);
        assert_eq!((report.confirmed, report.failures), (1, 0));
        assert_eq!(file.open_with().unwrap(), Some(applied));

        rules.revision = id();
        rules.enabled = false;
        write(&root.join(RULES), &rules).unwrap();
        let report = scan(true);
        assert_eq!(report.revision, rules.revision);
        assert!(!report.scanning);
        assert_eq!(
            (report.confirmed, report.pending_restore, report.failures),
            (0, 0, 0)
        );
        assert_eq!(file.open_with().unwrap(), Some(original));
        assert!(file.managed_open_with().unwrap().is_none());
    }

    #[test]
    fn system_restores_only_owned_file_overrides_even_after_rename() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let folder = root.join("reports");
        let journal = root.join("journal");
        fs::create_dir(&folder).unwrap();
        fs::create_dir(&journal).unwrap();
        let installed = attribute(IDENTIFIER);
        let original = attribute("com.apple.Safari");
        let manual = attribute("com.google.Chrome");
        let mut files = Vec::new();
        for (name, before) in [
            ("one.html", None),
            ("two.HTM", Some(original.clone())),
            ("three.html", None),
        ] {
            let path = folder.join(name);
            fs::write(&path, "HTML fixture").unwrap();
            let file = LocalHtml::open(&path).unwrap();
            put(&file, &installed);
            let entry = Binding {
                identity: file.identity.clone(),
                reference: reference(&path),
                path,
                original: before,
                applied: Some(installed.clone()),
            };
            write(
                &journal.join(file.identity.name()),
                &Journal { entry: Some(entry) },
            )
            .unwrap();
            files.push(file);
        }
        let moved = folder.join("renamed.HTM");
        fs::rename(folder.join("two.HTM"), moved).unwrap();
        put(&files[2], &manual);

        let mut agent = Agent {
            journal,
            root: root.join("rules"),
            install: Identity {
                bundle_id: IDENTIFIER.into(),
                path: "/Applications/QuickFile.app".into(),
            },
            rules: Rules {
                enabled: true,
                folders: vec![folder],
                ..Rules::default()
            },
            failed: BTreeSet::new(),
            confirmed: BTreeSet::new(),
        };
        assert_eq!(agent.restore_outside_rules(), 0);
        assert_eq!(files[0].open_with().unwrap(), Some(installed));
        agent.rules.enabled = false;
        assert_eq!(agent.restore_outside_rules(), 0);
        assert_eq!(files[0].open_with().unwrap(), None);
        assert_eq!(files[1].open_with().unwrap(), Some(original));
        assert_eq!(files[2].open_with().unwrap(), Some(manual));
        assert_eq!(fs::read_dir(&agent.journal).unwrap().count(), 0);
    }

    #[test]
    fn system_restores_inherited_overrides_even_when_a_copy_event_has_not_arrived() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let folder = root.join("reports");
        let rules_path = root.join("rules");
        let journal = rules_path.join("journal");
        fs::create_dir(&folder).unwrap();
        fs::create_dir_all(&journal).unwrap();
        let source = folder.join("source.html");
        let copy = folder.join("observed copy.html");
        let missed = folder.join("unobserved copy.htm");
        let manual = folder.join("manual.html");
        let changed = folder.join("changed.html");
        let quickfile = attribute(IDENTIFIER);
        let original = attribute("com.apple.Safari");
        let later = attribute("com.google.Chrome");
        fs::write(&source, "HTML fixture").unwrap();
        let opened = LocalHtml::open(&source).unwrap();
        put(&opened, &quickfile);

        // Migrate an existing journal entry from a build that kept the
        // original association only in the journal.
        write(
            &journal.join(opened.identity.name()),
            &Journal {
                entry: Some(Binding {
                    identity: opened.identity.clone(),
                    path: source.clone(),
                    reference: reference(&source),
                    original: Some(original.clone()),
                    applied: Some(quickfile.clone()),
                }),
            },
        )
        .unwrap();
        let mut agent = Agent {
            root: rules_path.clone(),
            journal,
            install: Identity {
                bundle_id: IDENTIFIER.into(),
                path: String::new(),
            },
            rules: Rules {
                enabled: true,
                folders: vec![folder.clone()],
                ..Rules::default()
            },
            failed: BTreeSet::new(),
            confirmed: BTreeSet::new(),
        };
        agent.bind(&source).unwrap();
        for path in [&copy, &missed, &changed] {
            assert!(std::process::Command::new("/bin/cp")
                .arg("-p")
                .arg(&source)
                .arg(path)
                .status()
                .unwrap()
                .success());
            assert!(LocalHtml::open(path)
                .unwrap()
                .managed_open_with()
                .unwrap()
                .is_some());
        }
        fs::write(&manual, "manual fixture").unwrap();
        put(&LocalHtml::open(&manual).unwrap(), &quickfile);
        put(&LocalHtml::open(&changed).unwrap(), &later);
        agent.bind(&copy).unwrap();
        agent.bind(&manual).unwrap();
        agent.bind(&changed).unwrap();
        assert_eq!(fs::read_dir(&agent.journal).unwrap().count(), 2);

        agent.rules.enabled = false;
        write(&rules_path.join(RULES), &agent.rules).unwrap();
        assert_eq!(agent.restore_outside_rules(), 0);
        agent.scan([folder], true, 0, true).unwrap();
        assert_eq!(agent.failed.len(), 0);
        for path in [&source, &copy, &missed] {
            let file = LocalHtml::open(path).unwrap();
            assert_eq!(file.open_with().unwrap().as_ref(), Some(&original));
            assert!(file.managed_open_with().unwrap().is_none());
        }
        assert_eq!(
            LocalHtml::open(&manual).unwrap().open_with().unwrap(),
            Some(quickfile)
        );
        assert_eq!(
            LocalHtml::open(&changed).unwrap().open_with().unwrap(),
            Some(later)
        );
        assert_eq!(fs::read_dir(&agent.journal).unwrap().count(), 0);
    }

    #[test]
    fn recovery_does_not_touch_a_replacement_at_the_old_path() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let journal = root.join("journal");
        fs::create_dir(&journal).unwrap();
        let path = root.join("reused.html");
        fs::write(&path, "original").unwrap();
        let file = LocalHtml::open(&path).unwrap();
        let installed = attribute(IDENTIFIER);
        assert!(quickfile_attribute(&installed));
        put(&file, &installed);
        write(
            &journal.join(file.identity.name()),
            &Journal {
                entry: Some(Binding {
                    identity: file.identity.clone(),
                    reference: None,
                    path: path.clone(),
                    original: None,
                    applied: Some(installed.clone()),
                }),
            },
        )
        .unwrap();
        fs::remove_file(&path).unwrap();
        fs::write(&path, "replacement").unwrap();
        let replacement = LocalHtml::open(&path).unwrap();
        put(&replacement, &installed);
        let mut agent = Agent {
            root,
            journal,
            install: Identity {
                bundle_id: IDENTIFIER.into(),
                path: String::new(),
            },
            rules: Rules::default(),
            failed: BTreeSet::new(),
            confirmed: BTreeSet::new(),
        };
        assert_eq!(agent.restore_outside_rules(), 1);
        assert_eq!(replacement.open_with().unwrap(), Some(installed));
    }

    #[test]
    fn skips_packages_but_restores_an_override_from_an_older_build() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let journal = root.join("rules/journal");
        let reports = root.join("downloads");
        let package = reports.join("Example.APP/Contents/Resources");
        fs::create_dir_all(&journal).unwrap();
        fs::create_dir_all(&package).unwrap();
        let path = package.join("help.htm");
        fs::write(&path, "package resource").unwrap();
        let file = LocalHtml::open(&path).unwrap();
        let applied = attribute(IDENTIFIER);
        put(&file, &applied);
        write(
            &journal.join(file.identity.name()),
            &Journal {
                entry: Some(Binding {
                    identity: file.identity.clone(),
                    path: path.clone(),
                    reference: reference(&path),
                    original: None,
                    applied: Some(applied),
                }),
            },
        )
        .unwrap();
        let mut agent = Agent {
            root: root.join("rules"),
            journal,
            install: Identity {
                bundle_id: IDENTIFIER.into(),
                path: String::new(),
            },
            rules: Rules {
                enabled: true,
                folders: vec![reports],
                ..Rules::default()
            },
            failed: BTreeSet::new(),
            confirmed: BTreeSet::new(),
        };
        assert!(!agent.covers(&path));
        assert_eq!(agent.restore_outside_rules(), 0);
        assert_eq!(file.open_with().unwrap(), None);
    }
}
