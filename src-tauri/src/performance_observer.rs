//! Opt-in, bounded, write-only measurement log. No input/action/file-read port.
//! The output is chosen by the process launcher, never by a WebView request.
use crate::{
    broker::bulk_open::{Clock, NativeClock},
    error::ReaderError,
};
use serde::{Deserialize, Serialize};
#[cfg(unix)]
use std::{
    fs::{File, OpenOptions},
    io::Write,
    path::Path,
    sync::{Mutex, OnceLock},
};
#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Event {
    AppReady,
    PdfStage,
    #[serde(skip_deserializing)]
    NativeRead,
    BulkProgress,
    BodyInteractive,
    ImageDecoded,
    DiagramPainted,
    ResourceCounters,
    Failure,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Observation {
    event: Event,
    data: serde_json::Value,
}
impl Serialize for Event {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(match self {
            Self::AppReady => "app-ready",
            Self::PdfStage => "pdf-stage",
            Self::NativeRead => "native-read",
            Self::BulkProgress => "bulk-progress",
            Self::BodyInteractive => "body-interactive",
            Self::ImageDecoded => "image-decoded",
            Self::DiagramPainted => "diagram-painted",
            Self::ResourceCounters => "resource-counters",
            Self::Failure => "failure",
        })
    }
}
#[cfg(unix)]
struct Output {
    file: File,
    bytes: usize,
    sequence: u64,
}
#[cfg(unix)]
struct Observer {
    enabled: bool,
    output: Mutex<Option<Output>>,
    error: Option<&'static str>,
}
#[cfg(unix)]
impl Observer {
    fn shared() -> &'static Self {
        static OBSERVER: OnceLock<Observer> = OnceLock::new();
        OBSERVER.get_or_init(|| {
            let arguments: Vec<_> = std::env::args_os().collect();
            let Some(index) = arguments
                .iter()
                .position(|argument| argument == "--quickfile-observe-root")
            else {
                return Self {
                    enabled: false,
                    output: Mutex::new(None),
                    error: None,
                };
            };
            let Some(root) = arguments.get(index + 1).map(Path::new) else {
                return Self {
                    enabled: false,
                    output: Mutex::new(None),
                    error: Some("OBSERVER_PATH_INVALID"),
                };
            };
            match open_output(root) {
                Ok(output) => Self {
                    enabled: true,
                    output: Mutex::new(Some(output)),
                    error: None,
                },
                Err(code) => Self {
                    enabled: false,
                    output: Mutex::new(None),
                    error: Some(code),
                },
            }
        })
    }
}
#[cfg(unix)]
fn open_output(root: &Path) -> Result<Output, &'static str> {
    use std::os::unix::fs::MetadataExt;
    use std::os::unix::fs::OpenOptionsExt;
    let metadata = std::fs::symlink_metadata(root).map_err(|_| "OBSERVER_PATH_INVALID")?;
    let temp = std::env::temp_dir()
        .canonicalize()
        .map_err(|_| "OBSERVER_PATH_INVALID")?;
    let canonical = root.canonicalize().map_err(|_| "OBSERVER_PATH_INVALID")?;
    if !root.is_absolute()
        || canonical != root
        || canonical.parent() != Some(temp.as_path())
        || !root.file_name().is_some_and(|name| {
            name.to_string_lossy()
                .starts_with("quickfile-m03-5-observe-")
        })
        || !metadata.is_dir()
        || metadata.file_type().is_symlink()
        || metadata.uid() != unsafe { libc::geteuid() }
        || metadata.mode() & 0o077 != 0
    {
        return Err("OBSERVER_PATH_INVALID");
    }
    let pinned = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
        .open(root)
        .map_err(|_| "OBSERVER_PATH_INVALID")?;
    let actual = pinned.metadata().map_err(|_| "OBSERVER_PATH_INVALID")?;
    if actual.dev() != metadata.dev() || actual.ino() != metadata.ino() {
        return Err("OBSERVER_PATH_INVALID");
    }
    let directory = cap_std::fs::Dir::from_std_file(pinned);
    let mut options = cap_std::fs::OpenOptions::new();
    use cap_fs_ext::OpenOptionsFollowExt;
    options
        .write(true)
        .create_new(true)
        .follow(cap_fs_ext::FollowSymlinks::No);
    use cap_std::fs::OpenOptionsExt as CapOpenOptionsExt;
    options.mode(0o600);
    let file = directory
        .open_with(format!("trace-{}.jsonl", std::process::id()), &options)
        .map_err(|_| "OBSERVER_OPEN_FAILED")?
        .into_std();
    Ok(Output {
        file,
        bytes: 0,
        sequence: 0,
    })
}

#[allow(deprecated)] // Same public SDK ABI as the external coalition observer; no new crate.
#[cfg(unix)]
fn mach_ns() -> u64 {
    #[cfg(target_os = "macos")]
    unsafe {
        let mut base = libc::mach_timebase_info { numer: 0, denom: 0 };
        libc::mach_timebase_info(&mut base);
        let ticks = libc::mach_absolute_time();
        ((ticks as u128 * base.numer as u128) / base.denom as u128) as u64
    }
    #[cfg(not(target_os = "macos"))]
    {
        0
    }
}
fn observe(
    window: tauri::WebviewWindow,
    observation: Option<Observation>,
) -> Result<serde_json::Value, ReaderError> {
    let fail = |code| ReaderError::new(code, "performance", "performance-observer");
    if window.label() != "main" {
        return Err(fail("WINDOW_FORBIDDEN"));
    }
    record(observation)
}

// Use the same private, capped trace as WebKit. Do not expose lease tokens,
// paths or document bytes, and never let the observer fail a document read.
pub(crate) fn native_read(data: impl FnOnce() -> serde_json::Value) {
    #[cfg(unix)]
    if Observer::shared().enabled {
        let _ = record(Some(Observation {
            event: Event::NativeRead,
            data: data(),
        }));
    }
    #[cfg(not(unix))]
    let _ = data;
}

fn record(observation: Option<Observation>) -> Result<serde_json::Value, ReaderError> {
    let fail = |code| ReaderError::new(code, "performance", "performance-observer");
    #[cfg(not(unix))]
    let enabled = {
        let _ = observation;
        false
    };
    #[cfg(unix)]
    let enabled = {
        let observer = Observer::shared();
        if let Some(code) = observer.error {
            return Err(fail(code));
        }
        let mut output = observer.output.lock().map_err(|_| fail("INTERNAL"))?;
        let enabled = output.is_some();
        if let (Some(output), Some(observation)) = (output.as_mut(), observation) {
            let value =
                serde_json::to_value(&observation).map_err(|_| fail("OBSERVER_PAYLOAD_INVALID"))?;
            if serde_json::to_vec(&value)
                .map_err(|_| fail("OBSERVER_PAYLOAD_INVALID"))?
                .len()
                > 16 * 1024
            {
                return Err(fail("OBSERVER_PAYLOAD_INVALID"));
            }
            let clock = NativeClock::shared();
            let now = clock.now_ns();
            let mut bytes=serde_json::to_vec(&serde_json::json!({"sequence":output.sequence,"pid":std::process::id(),"clockId":clock.id(),"observedAtNs":now.to_string(),"machAbsoluteNs":mach_ns().to_string(),"observation":value})).map_err(|_|fail("INTERNAL"))?;
            bytes.push(b'\n');
            if output.sequence >= 100_000 || output.bytes + bytes.len() > 64 * 1024 * 1024 {
                return Err(fail("OBSERVER_CAPACITY"));
            }
            output
                .file
                .write_all(&bytes)
                .and_then(|()| output.file.flush())
                .map_err(|_| fail("OBSERVER_WRITE_FAILED"))?;
            output.bytes += bytes.len();
            output.sequence += 1;
        }
        enabled
    };
    Ok(
        serde_json::json!({"enabled":enabled,"method":"native-receipt-after-WK-paint; overhead retained; no input driver","clockId":NativeClock::shared().id()}),
    )
}

#[tauri::command]
pub fn performance_observer_state(
    window: tauri::WebviewWindow,
) -> Result<serde_json::Value, ReaderError> {
    observe(window, None)
}
#[tauri::command]
pub fn record_performance_observation(
    window: tauri::WebviewWindow,
    observation: Observation,
) -> Result<serde_json::Value, ReaderError> {
    observe(window, Some(observation))
}
pub fn shutdown() {
    #[cfg(unix)]
    if let Ok(mut output) = Observer::shared().output.lock() {
        if let Some(mut current) = output.take() {
            let _ = current.file.flush();
            let _ = current.file.sync_all();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;
    #[cfg(unix)]
    fn root() -> std::path::PathBuf {
        let root = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("quickfile-m03-5-observe-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o700)).unwrap();
        root
    }
    #[test]
    #[cfg(unix)]
    fn private_pinned_trace_is_create_new_no_follow_and_mode_600() {
        let root = root();
        let output = open_output(&root).unwrap();
        let trace = root.join(format!("trace-{}.jsonl", std::process::id()));
        assert_eq!(
            std::fs::metadata(&trace).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert!(open_output(&root).is_err());
        drop(output);
        std::fs::remove_file(&trace).unwrap();
        let victim = root.join("victim");
        std::fs::write(&victim, b"original").unwrap();
        std::os::unix::fs::symlink(&victim, &trace).unwrap();
        assert!(open_output(&root).is_err());
        assert_eq!(std::fs::read(&victim).unwrap(), b"original");
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    #[cfg(unix)]
    fn nonprivate_or_symlink_root_never_creates_trace() {
        let root = root();
        std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(open_output(&root).is_err());
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 0);
        std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o700)).unwrap();
        let alias = root.with_extension("alias");
        std::os::unix::fs::symlink(&root, &alias).unwrap();
        assert!(open_output(&alias).is_err());
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 0);
        std::fs::remove_file(alias).unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn ipc_schema_has_no_path_action_or_script_fields() {
        assert!(serde_json::from_value::<Observation>(
            serde_json::json!({"event":"native-read","data":{}})
        )
        .is_err());
        assert!(serde_json::from_value::<Observation>(
            serde_json::json!({"event":"execute-js","data":{}})
        )
        .is_err());
        assert!(serde_json::from_value::<Observation>(
            serde_json::json!({"event":"app-ready","data":{},"path":"/tmp/not-authorized"})
        )
        .is_err());
    }
}
