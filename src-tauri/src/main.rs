#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
// Frozen 0.3 contracts are consumed by the main-window adapters below.
// The frozen wire error contains owned detail fields. Keep the public DTO shape
// at these low-frequency IPC/store boundaries; other Clippy checks stay enabled.
#[allow(clippy::result_large_err)]
mod active_document_commands;
mod active_document_resume;
mod active_watch;
mod broker;
mod bulk_ingress;
mod bulk_retirement;
mod bulk_open_commands;
#[cfg(target_os = "macos")]
mod close_gate;
#[cfg(windows)]
#[path = "close_gate_windows.rs"]
mod close_gate;
#[allow(dead_code)]
mod contracts03;
mod error;
mod fullscreen;
#[cfg(unix)]
mod fd_budget;
mod html_preview;
#[cfg(target_os = "macos")]
mod html_print;
mod immutable_snapshot;
#[cfg(target_os = "macos")]
mod list_search_commands;
#[cfg(target_os = "macos")]
mod main_window_shortcuts;
mod native_fs;
// M03-0 limitation reproductions are preserved as historical evidence. M03-2
// now asserts corrected production behavior, rather than rerunning mixed bytes.
#[cfg(test)]
#[path = "../../tests/m03-2/broker.rs"]
mod m03_active_document_tests;
#[cfg(test)]
#[path = "../../tests/m03-2/native.rs"]
mod m03_watch_tests;
#[cfg(test)]
#[path = "../../tests/m03-2/snapshot.rs"]
mod m03_snapshot_tests;
#[cfg(test)]
#[path = "../../tests/m03-2/receipts.rs"]
mod m03_receipt_tests;
#[cfg(all(test, unix))]
#[path = "../../tests/m03-2/fd-budget.rs"]
mod m03_fd_budget_tests;
#[cfg(test)]
#[path = "../../tests/m03-5/bulk-open-native.rs"]
mod m03_bulk_tests;
#[cfg(test)]
#[path = "../../tests/m03-5/session-bulk-native.rs"]
mod m03_bulk_session_tests;
#[cfg(all(test, windows))]
#[path = "../../tests/platform/windows.rs"]
mod windows_tests;
mod migration;
mod native02;
mod open_events;
mod probe_receipts;
mod reveal;
mod clipboard;
mod session;
mod share;
#[cfg(target_os = "macos")]
mod preview_history;
mod preview_history_commands;
#[cfg(target_os = "macos")]
mod recent_generated_commands;
mod performance_observer;
#[cfg(target_os = "macos")]
mod platform_associations;
#[allow(clippy::result_large_err)]
mod settings;
#[allow(clippy::result_large_err)]
mod settings_commands;
mod settings_window;
mod editor_menu;
mod share_discovery;
mod window_geometry;
#[cfg(target_os = "macos")]
mod window_placement;
#[cfg(target_os = "macos")]
mod updater;
#[cfg(windows)]
mod windows_identity;
#[cfg(windows)]
mod windows_instance;
#[cfg(windows)]
mod windows_preview_runtimes;
#[cfg(windows)]
mod windows_shell;
use broker::{Broker, ReadLeaseDto};
use close_gate::{request_close, CloseGate};
use error::ReaderError;
use serde::Serialize;
use session::{RestoreResult, SessionSnapshot, SessionStore};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::{Emitter, Manager};

#[cfg(feature = "native-test")]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Sample {
    document_id: String,
    label: String,
}

#[cfg(feature = "native-test")]
#[tauri::command]
async fn preflight_samples(app: tauri::AppHandle) -> Result<Vec<Sample>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = app
            .path()
            .resource_dir()
            .map_err(|_| "RESOURCE_MISSING")?
            .join("samples");
        ["binary.md", "range.pdf", "cjk.pdf"]
            .iter()
            .map(|name| {
                Ok(Sample {
                    document_id: app.state::<Broker>().register(&root.join(name))?,
                    label: name.to_string(),
                })
            })
            .collect()
    })
    .await
    .map_err(|_| "INTERNAL".to_string())?
}
#[tauri::command]
async fn begin_document_read(
    app: tauri::AppHandle,
    document_id: String,
    generation: u64,
    history: Option<broker::document_history::PdfHistorySelection>,
) -> Result<ReadLeaseDto, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let broker = app.state::<Broker>();
        let stage = if history.is_some() { "history" } else { "snapshot" };
        let trace = |status: &str| performance_observer::native_read(|| serde_json::json!({
            "stage": stage, "status": status, "documentId": document_id, "generation": generation
        }));
        trace("start");
        let result = match history {
            Some(selection) => broker.begin_pdf_history(&document_id, generation, selection),
            None => broker.begin(&document_id, generation),
        };
        trace(if result.is_ok() { "ok" } else { "error" });
        result
    })
    .await
    .map_err(|_| "INTERNAL".to_string())?
}
#[tauri::command]
async fn read_document_bytes(
    app: tauri::AppHandle,
    read_token: String,
    offset: u64,
    length: u64,
) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let trace = |status: &str| performance_observer::native_read(|| serde_json::json!({
            "stage": "range", "status": status, "offset": offset, "length": length
        }));
        trace("start");
        let bytes = app.state::<Broker>().read(&read_token, offset, length);
        trace(if bytes.is_ok() { "ok" } else { "error" });
        bytes.map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|_| "INTERNAL".to_string())?
}
#[tauri::command]
fn end_document_read(broker: tauri::State<Broker>, read_token: String) {
    broker.end(&read_token);
    performance_observer::native_read(|| serde_json::json!({"stage": "release"}));
}

fn failure(code: String, operation: &str) -> ReaderError {
    ReaderError::new(
        &code,
        if operation.contains("session") {
            "session"
        } else {
            "document"
        },
        operation,
    )
}

#[tauri::command]
async fn pick_documents(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Option<contracts03::bulk::BulkProgress>, ReaderError> {
    if window.label()!="main" {return Err(failure("WINDOW_FORBIDDEN".into(),"pick-documents"));}
    let picked = rfd::AsyncFileDialog::new()
        .set_title("打开文档")
        .add_filter("文档", &Broker::picker_extensions())
        .add_filter("所有文件（含 README、LICENSE、.gitignore、.env）", &["*"])
        .set_parent(&window)
        .pick_files()
        .await
        .unwrap_or_default();
    // Confirmation callback: BEFORE collecting/canonicalizing/checking paths.
    let stamp=broker::bulk_open::IntentStamp::capture(broker::bulk_open::Origin::Picker);
    if picked.is_empty(){return Ok(None);}
    let paths: Vec<_> = picked.iter().map(|file| file.path().to_owned()).collect();
    let service=app.state::<broker::bulk_open::BulkOpenRuntime>().service.clone();
    tauri::async_runtime::spawn_blocking(move || service.begin(stamp,paths).map(Some))
        .await
        .map_err(|_| failure("INTERNAL".into(), "pick-documents"))?
        .map_err(|code|failure(code,"pick-documents"))
}

#[tauri::command]
async fn open_document_path(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    path: String,
) -> Result<contracts03::bulk::BulkProgress, ReaderError> {
    const OPERATION: &str = "open-document-path";
    use broker::bulk_open::{BulkOpenRuntime, IntentStamp, Origin};
    if window.label() != "main" {
        return Err(failure("WINDOW_FORBIDDEN".into(), OPERATION));
    }
    let stamp = IntentStamp::capture(Origin::Picker);
    let service = app.state::<BulkOpenRuntime>().service.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let validated = open_events::document_path(&path)?;
        service.begin(stamp, vec![validated])
    })
    .await
    .map_err(|_| failure("INTERNAL".into(), OPERATION))?
    .map_err(|code| failure(code, OPERATION))
}

#[tauri::command]
fn claim_drop_batch(
    broker: tauri::State<Broker>,
    batch_token: String,
) -> Result<broker::RegistrationBatch, ReaderError> {
    broker
        .claim_drop(&batch_token)
        .map_err(|code| failure(code, "claim-drop"))
}

#[tauri::command]
async fn reselect_document(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    document_id: String,
) -> Result<Option<broker::RegisteredDto>, ReaderError> {
    if !app.state::<Broker>().contains(&document_id) {
        return Err(failure("DOCUMENT_NOT_REGISTERED".into(), "reselect"));
    }
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_title("重新选择文档")
        .add_filter("文档", &Broker::picker_extensions())
        .add_filter("所有文件（含 README、LICENSE、.gitignore、.env）", &["*"])
        .set_parent(&window)
        .pick_file()
        .await
    else {
        return Ok(None);
    };
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Broker>().register_document(file.path())
    })
    .await
    .map_err(|_| failure("INTERNAL".into(), "reselect"))?
    .map(Some)
    .map_err(|code| failure(code, "reselect"))
}

#[tauri::command]
async fn release_document(
    app: tauri::AppHandle,
    document_id: String,
    registration_id: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Broker>().release_owned(&document_id, registration_id.as_deref());
    })
    .await
    .map_err(|_| "INTERNAL".into())
}

#[tauri::command]
async fn resolve_resource(
    app: tauri::AppHandle,
    read_token: String,
    base_resource_id: Option<String>,
    relative_url: String,
) -> Result<broker::ResourceDescriptor, ReaderError> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Broker>().resolve_resource(
            &read_token,
            base_resource_id.as_deref(),
            &relative_url,
        )
    })
    .await
    .map_err(|_| failure("INTERNAL".into(), "resolve-resource"))?
    .map_err(|code| ReaderError::new(&code, "resource", "resolve-resource"))
}

#[tauri::command]
async fn read_resource_bytes(
    app: tauri::AppHandle,
    resource_token: String,
    offset: u64,
    length: u64,
) -> Result<tauri::ipc::Response, ReaderError> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Broker>()
            .read_resource(&resource_token, offset, length)
            .map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|_| failure("INTERNAL".into(), "read-resource"))?
    .map_err(|code| ReaderError::new(&code, "resource", "read-resource"))
}

#[tauri::command]
async fn restore_session<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<RestoreResult, ReaderError> {
    // The main controller awaits its close listener before requesting restore.
    // Deliver an early quit even if reading the session stalls or fails.
    #[cfg(target_os = "macos")]
    close_gate::replay_startup_close(&app);
    let stamp=broker::bulk_open::IntentStamp::capture(broker::bulk_open::Origin::Session);
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<SessionStore>().restore_bulk(&app.state::<Broker>(),&app.state::<broker::bulk_open::BulkOpenRuntime>().service,stamp)
    })
    .await
    .map_err(|_| failure("INTERNAL".into(), "restore-session"))?
    .map_err(|code| failure(code, "restore-session"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveReply {
    committed_revision: u64,
}

#[tauri::command]
async fn save_session(
    app: tauri::AppHandle,
    revision: u64,
    snapshot: SessionSnapshot,
) -> Result<SaveReply, ReaderError> {
    if revision != snapshot.revision {
        return Err(failure("SESSION_REVISION".into(), "save-session"));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let(revision,refs)=app.state::<SessionStore>().save_with_publication(&app.state::<Broker>(),snapshot)?;
        app.state::<broker::bulk_open::BulkOpenRuntime>().service.record_session_commit(revision,&refs)?;
        Ok(revision)
    })
    .await
    .map_err(|_| failure("INTERNAL".into(), "save-session"))?
    .map(|committed_revision| SaveReply { committed_revision })
    .map_err(|code| failure(code, "save-session"))
}

fn emit_command(app: &tauri::AppHandle, command: &str) {
    #[derive(Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct CommandIntent<'a> {
        command: &'a str,
        operation_id: String,
    }
    let _ = app.emit_to(
        "main",
        "quickfile:command",
        CommandIntent {
            command,
            operation_id: uuid::Uuid::new_v4().to_string(),
        },
    );
}

fn is_preflight(app: &tauri::AppHandle) -> bool {
    // A compatibility feature must never disable the product's dirty-close gate.
    #[cfg(feature = "native-test")]
    return app
        .get_webview_window("main")
        .and_then(|window| window.url().ok())
        .is_some_and(|url| url.path().ends_with("/preflight.html") || cfg!(feature = "native-02"));
    #[cfg(not(feature = "native-test"))]
    {
        let _ = app;
        false
    }
}
#[cfg(target_os = "macos")]
fn install_native_close_gate(app: &tauri::AppHandle) -> Result<(), String> {
    use objc2::{class, msg_send, runtime::AnyObject, sel};
    use std::{ffi::c_void, sync::OnceLock};
    static APPLICATION: OnceLock<tauri::AppHandle> = OnceLock::new();
    unsafe extern "C" fn should_terminate(
        _: *mut AnyObject,
        _: objc2::runtime::Sel,
        _: *mut AnyObject,
    ) -> usize {
        let Some(app) = APPLICATION.get() else {
            return 0; // NSTerminateCancel: never exit before the gate exists.
        };
        if is_preflight(app) || app.state::<CloseGate>().allowed.load(Ordering::SeqCst) {
            1 // NSTerminateNow
        } else {
            request_close(app);
            0
        }
    }
    unsafe extern "C" {
        fn class_addMethod(
            class: *const c_void,
            selector: objc2::runtime::Sel,
            implementation: *const c_void,
            types: *const std::ffi::c_char,
        ) -> objc2::runtime::Bool;
    }
    APPLICATION
        .set(app.clone())
        .map_err(|_| "CLOSE_GATE_INSTALLED")?;
    // Tao 0.35 has applicationWillTerminate but no should-terminate veto.
    // Add the missing method to this process's existing delegate class only;
    // never replace an existing implementation if the runtime changes.
    let installed = unsafe {
        let application: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
        let delegate: *mut AnyObject = msg_send![application, delegate];
        if delegate.is_null() {
            return Err("CLOSE_GATE_UNAVAILABLE".into());
        }
        class_addMethod(
            (&*delegate).class() as *const _ as *const c_void,
            sel!(applicationShouldTerminate:),
            should_terminate as *const c_void,
            c"Q@:@".as_ptr(),
        )
    };
    if !installed.as_bool() {
        return Err("CLOSE_GATE_UNAVAILABLE".into());
    }
    Ok(())
}

#[cfg(feature = "native-test")]
#[tauri::command]
async fn native_test_register(
    app: tauri::AppHandle,
    paths: Vec<std::path::PathBuf>,
) -> Result<broker::RegistrationBatch, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let broker = app.state::<Broker>();
        let batch = broker.register_batch(&paths);
        let token = broker.queue_drop(batch.clone())?;
        app.emit_to("main", "quickfile:drop-batch", token)
            .map_err(|_| "INTERNAL")?;
        Ok(batch)
    })
    .await
    .map_err(|_| "INTERNAL".to_string())?
}

#[cfg(feature = "native-test")]
#[tauri::command]
fn native_test_request_close(app: tauri::AppHandle) {
    request_close(&app);
}

#[cfg(feature = "native-test")]
#[tauri::command]
fn native_test_focus(window: tauri::WebviewWindow) -> Result<(), String> {
    window.show().map_err(|_| "WINDOW_FAILED".to_string())?;
    window
        .unminimize()
        .map_err(|_| "WINDOW_FAILED".to_string())?;
    window.set_focus().map_err(|_| "WINDOW_FAILED".to_string())
}

async fn viewport_size(
    window: &tauri::WebviewWindow,
    deadline: std::time::Instant,
) -> Result<window_geometry::Size, ReaderError> {
    // A WKWebView frame can include the titlebar inset even though its CSS
    // viewport does not. Read the same dimensions that the session persists.
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    window
        .eval_with_callback("[window.innerWidth, window.innerHeight]", move |result| {
            let _ = sender.try_send(serde_json::from_str::<[f64; 2]>(&result));
        })
        .map_err(|_| failure("WINDOW_FAILED".into(), "restore-window"))?;
    // Never block the WebView or an async executor thread. All reads in this
    // restoration share a deadline, including a callback that never arrives.
    let size = tauri::async_runtime::spawn_blocking(move || {
        window_geometry::receive_before(receiver, deadline)
    })
    .await
    .ok()
    .and_then(Result::ok)
    .and_then(Result::ok)
    .ok_or_else(|| failure("WINDOW_FAILED".into(), "restore-window"))?;
    Ok(window_geometry::Size::new(size[0], size[1]))
}

#[tauri::command]
async fn restore_window_size(
    window: tauri::WebviewWindow,
    width: f64,
    height: f64,
    fit_screen: Option<bool>,
) -> Result<(), ReaderError> {
    use window_geometry::{restore_size, GeometryError, Size};
    let window_failure = || failure("WINDOW_FAILED".into(), "restore-window");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    let fit_screen = fit_screen == Some(true);
    #[cfg(windows)]
    if fit_screen {
        // Win32 places a maximized window in the monitor work area. A hidden
        // WebView has no settled CSS viewport for the resize loop below.
        if !window.is_maximized().map_err(|_| window_failure())? {
            window.maximize().map_err(|_| window_failure())?;
        }
        return Ok(());
    }
    if !fit_screen && window.is_maximized().map_err(|_| window_failure())? {
        window.unmaximize().map_err(|_| window_failure())?;
    }
    let viewport = viewport_size(&window, deadline).await?;
    let inner = window.inner_size().map_err(|_| window_failure())?;
    let outer = window.outer_size().map_err(|_| window_failure())?;
    let scale_factor = window.scale_factor().map_err(|_| window_failure())?;
    let monitor = match window.current_monitor().map_err(|_| window_failure())? {
        Some(monitor) => Some(monitor),
        None => window.primary_monitor().map_err(|_| window_failure())?,
    };
    let work_area = monitor.as_ref().map(|monitor| {
        Size::new(
            monitor.work_area().size.width as f64 / monitor.scale_factor(),
            monitor.work_area().size.height as f64 / monitor.scale_factor(),
        )
    });
    // Tauri 2.11's macOS Visible/Overlay styles enable FullSizeContentView.
    // Its setter uses NSWindow.setContentSize. WKWebView's frame/inner_size
    // still includes an inset absent from CSS, so frame subtraction alone is
    // insufficient. Convert from the actual CSS viewport, without a constant.
    #[cfg(target_os = "macos")]
    let setter_includes_chrome = window
        .app_handle()
        .config()
        .app
        .windows
        .iter()
        .find(|configured| configured.label == window.label())
        .is_some_and(|configured| {
            matches!(
                configured.title_bar_style,
                tauri::TitleBarStyle::Visible | tauri::TitleBarStyle::Overlay
            )
        });
    #[cfg(not(target_os = "macos"))]
    let setter_includes_chrome = false;
    let plan = restore_size(
        if fit_screen { work_area.unwrap_or(Size::new(width, height)) } else { Size::new(width, height) },
        viewport,
        Size::new(inner.width as f64, inner.height as f64),
        Size::new(outer.width as f64, outer.height as f64),
        scale_factor,
        work_area,
        setter_includes_chrome,
    )
    .map_err(|error| match error {
        GeometryError::InvalidSavedSize => failure("SESSION_CORRUPT".into(), "restore-window"),
        _ => window_failure(),
    })?;
    #[cfg(feature = "native-test")]
    eprintln!(
        "[window-restore] saved={width}x{height} css={viewport:?} native-inner={inner:?} outer={outer:?} scale={scale_factor} work-area={work_area:?} fullsize={setter_includes_chrome} plan={plan:?}"
    );
    window
        .set_min_size(Some(tauri::LogicalSize::new(
            plan.minimum_setter.width,
            plan.minimum_setter.height,
        )))
        .map_err(|_| window_failure())?;
    window
        .set_size(tauri::LogicalSize::new(
            plan.setter.width,
            plan.setter.height,
        ))
        .map_err(|_| window_failure())?;
    // set_size only queues the Cocoa change. Each callback runs on the WebView
    // thread after layout; acknowledge restoration only after its CSS viewport
    // matches the plan, rather than persisting a transitional frame size.
    for _ in 0..8 {
        let applied = viewport_size(&window, deadline).await?;
        if applied == plan.viewport {
            if fit_screen {
                if let Some(monitor) = monitor.as_ref() {
                    let area = monitor.work_area();
                    let outer = window.outer_size().map_err(|_| window_failure())?;
                    window.set_position(tauri::PhysicalPosition::new(
                        area.position.x + (area.size.width as i32 - outer.width as i32) / 2,
                        area.position.y + (area.size.height as i32 - outer.height as i32) / 2,
                    )).map_err(|_| window_failure())?;
                }
            }
            #[cfg(feature = "native-test")]
            eprintln!("[window-restore-applied] css={applied:?}");
            return Ok(());
        }
    }
    Err(window_failure())
}

#[tauri::command]
fn register_link(
    broker: tauri::State<Broker>,
    read_token: String,
    reference: String,
) -> Result<broker::LinkDescriptor, ReaderError> {
    broker
        .register_link(&read_token, &reference)
        .map_err(|code| failure(code, "register-link"))
}
#[tauri::command]
fn issue_link_gesture(
    broker: tauri::State<Broker>,
    read_token: String,
    link_id: String,
) -> Result<String, ReaderError> {
    broker
        .link_gesture(&read_token, &link_id)
        .map_err(|code| failure(code, "link-gesture"))
}
#[tauri::command]
async fn resolve_document_link(
    app: tauri::AppHandle,
    read_token: String,
    link_id: String,
    gesture_id: String,
    batch: Option<bool>,
) -> Result<serde_json::Value, ReaderError> {
    let stamp = broker::bulk_open::IntentStamp::capture(broker::bulk_open::Origin::Link);
    tauri::async_runtime::spawn_blocking(move || {
        if batch == Some(true) {
            let path = app.state::<Broker>().resolve_document_link_path(&read_token, &link_id, &gesture_id)?;
            let progress = app.state::<broker::bulk_open::BulkOpenRuntime>().service.begin(stamp, vec![path])?;
            serde_json::to_value(progress).map_err(|_| "INTERNAL".into())
        } else {
            let document = app.state::<Broker>().resolve_document_link(&read_token, &link_id, &gesture_id)?;
            serde_json::to_value(document).map_err(|_| "INTERNAL".into())
        }
    })
    .await
    .map_err(|_| failure("INTERNAL".into(), "document-link"))?
    .map_err(|code| failure(code, "document-link"))
}
#[tauri::command]
async fn open_external_link(
    app: tauri::AppHandle,
    read_token: String,
    link_id: String,
    gesture_id: String,
) -> Result<(), ReaderError> {
    tauri::async_runtime::spawn_blocking(move || {
        let url = app
            .state::<Broker>()
            .external_link(&read_token, &link_id, &gesture_id)?;
        #[cfg(target_os = "macos")]
        {
            let status = std::process::Command::new("/usr/bin/open")
                .arg(url)
                .status()
                .map_err(|_| "EXTERNAL_OPEN_FAILED")?;
            if status.success() {
                Ok(())
            } else {
                Err("EXTERNAL_OPEN_FAILED".into())
            }
        }
        #[cfg(windows)]
        {
            windows_shell::open_external(&url).map_err(|_| "EXTERNAL_OPEN_FAILED".into())
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        {
            let _ = url;
            Err("EXTERNAL_UNSUPPORTED".into())
        }
    })
    .await
    .map_err(|_| failure("INTERNAL".into(), "external-link"))?
    .map_err(|code| failure(code, "external-link"))
}

fn main() {
    #[cfg(windows)]
    struct StartupDataRoot(std::path::PathBuf);

    #[cfg(target_os = "macos")]
    if std::env::args_os().nth(1).is_some_and(|arg| arg == "--html-folder-agent") {
        platform_associations::macos::html_folders::run_agent();
        return;
    }
    #[cfg(target_os = "macos")]
    if platform_associations::retired_cli(std::env::args_os().skip(1)) {
        eprintln!("Manage default applications in QuickFile Settings.");
        std::process::exit(2);
    }
    let context = tauri::generate_context!();
    let open_events = open_events::OpenEventQueue::default();
    #[cfg(windows)]
    let close_gate = Arc::new(CloseGate::default());
    #[cfg(target_os = "macos")]
    let close_gate = CloseGate::default();
    #[cfg(windows)]
    let instance = match windows_instance::start(&context.config().identifier, open_events.bulk.clone(), close_gate.clone()) {
        Ok(Some(instance)) => instance,
        Ok(None) => return,
        Err(error) if error.raw_os_error() == Some(windows_sys::Win32::Foundation::ERROR_CANCELLED as i32) => {
            std::process::exit(windows_sys::Win32::Foundation::ERROR_CANCELLED as i32);
        }
        Err(error) => {
            rfd::MessageDialog::new()
                .set_title("QuickFile")
                .set_description(format!("Could not start QuickFile or forward the files to its open window. {error}"))
                .show();
            std::process::exit(1);
        }
    };
    #[cfg(windows)]
    let context = windows_preview_runtimes::with_csp_hashes(context);
    let booted = AtomicBool::new(false);
    let settings_booted = AtomicBool::new(false);
    #[cfg(target_os = "macos")]
    let update_booted = AtomicBool::new(false);
    let startup_navigation = migration::StartupNavigation::default();
    let navigation_guard = startup_navigation.clone();
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder
        .manage(updater::window::Presenter::default())
        .plugin(tauri_plugin_updater::Builder::new().build());
    let builder = builder
        .manage(settings_window::Presenter::default())
        .manage(html_preview::HtmlPreviews::default())
        .plugin(
            tauri::plugin::Builder::<tauri::Wry, ()>::new("preview-navigation")
                .on_navigation(move |_webview, url| {
                    if _webview.label() == settings_window::LABEL {
                        return matches!(url.path(), "" | "/" | "/index.html")
                            && matches!(url.scheme(), "tauri" | "http")
                            && url.host_str() != Some("qf-html.localhost")
                            && html_preview::allow_navigation(url, &settings_booted);
                    }
                    #[cfg(target_os = "macos")]
                    if _webview.label() == updater::window::LABEL {
                        return matches!(url.path(), "" | "/" | "/index.html")
                            && matches!(url.scheme(), "tauri" | "http")
                            && url.host_str() != Some("qf-html.localhost")
                            && html_preview::allow_navigation(url, &update_booted);
                    }
                    navigation_guard.allow(url) && html_preview::allow_navigation(url, &booted)
                })
                .build(),
        )
        .register_asynchronous_uri_scheme_protocol("qf-html", |context, request, responder| {
            let app = context.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(
                    app.state::<html_preview::HtmlPreviews>()
                        .respond(&app.state::<Broker>(), request),
                )
            });
        })
        .manage(close_gate)
        .manage(open_events)
        .manage(fullscreen::FullscreenService::default());
    #[cfg(target_os = "macos")]
    let builder = builder.manage(broker::list_search::SearchService::default());
    let builder = builder.setup(move |app| {
            #[cfg(unix)]
            {
                let budget = fd_budget::initialize_process_fd_budget().map_err(|code| {
                    let locale = settings::messages::resolve_locale(&settings_commands::system_languages());
                    let message = settings::messages::message(locale, "error.fd_budget_unavailable", &[]);
                    rfd::MessageDialog::new().set_title("QuickFile").set_description(format!("{message} ({code})")).show();
                    std::io::Error::other(code)
                })?;
                debug_assert!(budget.actual_soft >= fd_budget::MINIMUM_SOFT && budget.actual_soft >= budget.previous_soft.min(fd_budget::MINIMUM_SOFT));
                let _retained_hard_limit = budget.hard;
            }
            #[cfg(windows)]
            let root = app.state::<StartupDataRoot>().inner().0.clone();
            #[cfg(all(target_os = "macos", not(feature = "updater-fixture")))]
            let root = app.path().app_data_dir()?;
            #[cfg(all(target_os = "macos", feature = "updater-fixture"))]
            let root = updater::fixture::root().map_err(std::io::Error::other)?.join("data");
            let production = cfg!(target_os = "macos") && app.config().identifier == "dev.quickfile.reader" && !cfg!(feature = "updater-fixture");
            let ready = migration::bootstrap(&root, production);
            // Keep the startup/data lock for the entire process, including retry recovery.
            app.manage(Mutex::new(Some(ready.lock)));
            let settings = settings::SettingsStore::open_after_migration(root.clone()).map_err(|e| std::io::Error::other(e.code))?;
            #[cfg(target_os = "macos")]
            if let Some(window) = app.get_webview_window("main") {
                match window_placement::Placement::install(&window, settings.read_window_frame()) {
                    Ok(placement) => { app.manage(placement); }
                    Err(error) => eprintln!("QuickFile could not restore the main window frame: {error}"),
                }
            }
            let initial_locale = settings_commands::effective_locale(&settings.read().value);
            #[cfg(target_os = "macos")]
            let updates = updater::Service::new(app.handle(), settings.read_update_preferences(), settings.update_reminder());
            app.manage(settings);
            #[cfg(target_os = "macos")]
            app.manage(updates);
            #[cfg(target_os = "macos")]
            app.manage(updater::relay::FinderRelay::new(&root));
            let broker = Broker::with_salt(ready.salt).with_document_history(&root);
            let bulk=broker::bulk_open::BulkOpenRuntime::new(std::sync::Arc::new(broker.clone())).map_err(std::io::Error::other)?;
            let bulk_wake_app=app.handle().clone();
            bulk.service.on_worker_available(move||{let _=bulk_wake_app.emit_to("main","quickfile:open-events-available",());}).map_err(std::io::Error::other)?;
            #[cfg(not(windows))]
            app.state::<open_events::OpenEventQueue>().bulk.attach(bulk.service.clone()).map_err(std::io::Error::other)?;
            app.manage(bulk);
            let watch_app = app.handle().clone();
            let watch = broker
                .start_active_watch(move |hint| {
                    let _ = watch_app.emit_to("main", "quickfile:file-change", hint);
                })
                .map_err(std::io::Error::other)?;
            #[cfg(target_os = "macos")]
            app.manage(active_document_resume::observe(app.handle(), &watch).map_err(std::io::Error::other)?);
            app.manage(broker);
            let share_preferences = share::adapter::SettingsSharePreference(app.handle().clone());
            let share = Arc::new(share::ShareService::new(
                share_discovery::adapters(app.handle()), Arc::new(share_preferences)
            ));
            app.manage(share);
            app.manage(watch);
            #[cfg(target_os = "macos")]
            app.manage(platform_associations::FileAssociations::new(root.clone()));
            #[cfg(target_os = "macos")]
            platform_associations::macos::html_folders::resume_at_launch(app.handle());
            #[cfg(target_os = "macos")]
            app.manage(broker::recent_generated::RecentGenerated::new(&root));
            app.manage(SessionStore::new(root));
            #[cfg(target_os = "macos")]
            {
                #[cfg(not(feature = "updater-fixture"))]
                let preview_root = preview_history::production_root(&app.path().home_dir()?, &app.config().identifier);
                #[cfg(feature = "updater-fixture")]
                let preview_root = None;
                app.manage(preview_history::PreviewHistory::new(preview_root));
            }
            #[cfg(target_os = "macos")]
            install_native_close_gate(app.handle()).map_err(std::io::Error::other)?;
            {
                #[cfg(target_os = "macos")]
                updater::relay::pump(app.handle());
                app.state::<open_events::OpenEventQueue>().mark_ready();
                if let Some(window) = app.get_webview_window("main") {
                    fullscreen::observe(&window, &app.state::<fullscreen::FullscreenService>())
                        .map_err(std::io::Error::other)?;
                }
            }
            use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
            // Default macOS labels can use the lowercase executable name instead of productName.
            let app_name = app.package_info().name.replace('&', "&&");
            let label = |key| settings::messages::native_menu_message(&initial_locale, key, &app_name);
            #[cfg(target_os = "macos")]
            let about = PredefinedMenuItem::about(app, Some(&label("menu.about")), None)?;
            #[cfg(not(target_os = "macos"))]
            let about = PredefinedMenuItem::about(app, None, None)?;
            #[cfg(target_os = "macos")]
            let hide = PredefinedMenuItem::hide(app, Some(&label("menu.hide")))?;
            #[cfg(target_os = "macos")]
            let hide_others = PredefinedMenuItem::hide_others(app, Some(&label("menu.hideOthers")))?;
            let open = MenuItem::with_id(app, "open", "打开文件…", true, Some("CmdOrCtrl+O"))?;
            #[cfg(target_os = "macos")]
            let recent_generated = MenuItem::with_id(
                app,
                "recent-generated",
                settings::messages::message(&initial_locale, "menu.openRecentGenerated", &[]),
                true,
                Some("CmdOrCtrl+Shift+O"),
            )?;
            let save = MenuItem::with_id(app, "save", "保存", true, Some("CmdOrCtrl+S"))?;
            let close = MenuItem::with_id(app, "close", "关闭", true, Some("CmdOrCtrl+W"))?;
            let quit = MenuItem::with_id(app, "quit", label("menu.quit"), true, Some("CmdOrCtrl+Q"))?;
            let settings_item = MenuItem::with_id(app, "settings", "Settings…", true, Some("CmdOrCtrl+,"))?;
            #[cfg(target_os = "macos")]
            let check_update = MenuItem::with_id(app, "check-update",
                settings::messages::message(&initial_locale, "update.check", &[]), true, None::<&str>)?;
            let pin = MenuItem::with_id(
                app,
                "pin",
                "固定 / 取消固定",
                true,
                Some("CmdOrCtrl+Shift+P"),
            )?;
            let application = Submenu::with_items(
                app,
                &app_name,
                true,
                &[
                    &about,
                    #[cfg(target_os = "macos")]
                    &check_update,
                    &PredefinedMenuItem::separator(app)?,
                    &settings_item,
                    // The predefined Hide shortcut would shadow Find and Replace (Ctrl+H) on Windows.
                    #[cfg(target_os = "macos")]
                    &PredefinedMenuItem::separator(app)?,
                    #[cfg(target_os = "macos")]
                    &hide,
                    #[cfg(target_os = "macos")]
                    &hide_others,
                    &PredefinedMenuItem::separator(app)?,
                    &quit,
                ],
            )?;
            let editor_menus = editor_menu::EditorMenus::new(app, &initial_locale)?;
            let file = Submenu::with_items(
                app,
                "文件",
                true,
                &[
                    &open,
                    #[cfg(target_os = "macos")]
                    &recent_generated,
                    &PredefinedMenuItem::separator(app)?,
                    &save,
                    &editor_menus.reload,
                    &PredefinedMenuItem::separator(app)?,
                    &pin,
                    &PredefinedMenuItem::separator(app)?,
                    &close,
                ],
            )?;
            // Custom history items dispatch one intent to CodeMirror. AppKit's
            // predefined Undo/Redo would also invoke the WebView undo manager.
            let undo = MenuItem::with_id(app, "undo", "撤销", true, Some("CmdOrCtrl+Z"))?;
            let redo = MenuItem::with_id(app, "redo", "重做", true, Some("CmdOrCtrl+Shift+Z"))?;
            let edit = Submenu::with_items(
                app,
                "编辑",
                true,
                &[
                    &undo,
                    &redo,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::cut(app, None)?,
                    &PredefinedMenuItem::copy(app, None)?,
                    &PredefinedMenuItem::paste(app, None)?,
                    &PredefinedMenuItem::select_all(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &editor_menus.find,
                    &editor_menus.replace,
                ],
            )?;
            let window = Submenu::with_items(
                app,
                "窗口",
                true,
                &[
                    &PredefinedMenuItem::minimize(app, None)?,
                    &PredefinedMenuItem::maximize(app, None)?,
                ],
            )?;
            app.set_menu(Menu::with_items(
                app,
                &[&application, &file, &edit, &editor_menus.insert, &editor_menus.format, &editor_menus.view, &window],
            )?)?;
            app.manage(editor_menus);
            let menu_labels = settings_commands::NativeMenuLabels {
                items: vec![
                    (open, "menu.open"),
                    #[cfg(target_os = "macos")]
                    (recent_generated, "menu.openRecentGenerated"),
                    (save, "common.save"),
                    (close, "common.close"),
                    (quit, "menu.quit"),
                    (pin, "menu.pin"),
                    (undo, "common.undo"),
                    (redo, "common.redo"),
                    (settings_item, "menu.settings"),
                    #[cfg(target_os = "macos")]
                    (check_update, "update.check"),
                ],
                #[cfg(target_os = "macos")]
                predefined_items: [
                    (about, "menu.about"),
                    (hide, "menu.hide"),
                    (hide_others, "menu.hideOthers"),
                ],
                submenus: vec![(file, "menu.file"), (edit, "menu.edit"), (window, "menu.window")],
                app_name,
            };
            menu_labels.update(&initial_locale); app.manage(menu_labels);
            if let Some(url) = startup_navigation.finish() {
                if let Some(window) = app.get_webview_window("main") {
                    window.navigate(url)?;
                }
            }
            Ok(())
        })
        .on_menu_event(|app, event| {
            let command = event.id().as_ref();
            if command == "quit" {
                if is_preflight(app) {
                    app.exit(0);
                } else {
                    request_close(app);
                }
                return;
            }
            #[cfg(target_os = "macos")]
            if command == "check-update" && !is_preflight(app) {
                native02::foreground(app);
                updater::Service::schedule_check(app, true);
                return;
            }
            #[cfg(target_os = "macos")]
            if command == "close" && app.get_webview_window(updater::window::LABEL).is_some_and(|w| w.is_focused().unwrap_or(false)) {
                updater::window::close(app);
                return;
            }
            if app.get_webview_window(settings_window::LABEL).is_some_and(|w| w.is_focused().unwrap_or(false)) {
                match command {
                    "close" => return settings_window::dismiss(app),
                    "settings" => {}
                    _ => return,
                }
            }
            let editor_action = app.try_state::<editor_menu::EditorMenus>().is_some_and(|menus| menus.contains(command));
            if editor_action && !app.get_webview_window("main").is_some_and(|w| w.is_focused().unwrap_or(false)) {
                return;
            }
            if editor_action || matches!(
                command,
                "open" | "recent-generated" | "close" | "pin" | "save" | "undo" | "redo" | "settings"
            ) {
                emit_command(app, command);
            }
        })
        .on_window_event(|window, event| match event {
            #[cfg(target_os = "macos")]
            tauri::WindowEvent::Destroyed if window.label() == "main" => {
                window.state::<broker::list_search::SearchService>().cancel(None);
            }
            tauri::WindowEvent::Focused(true) if window.label() == "main" => {
                if let Some(service) = window.app_handle().try_state::<std::sync::Arc<active_watch::ActiveFileWatchService>>() { service.resume_current_native(); }
                #[cfg(target_os = "macos")]
                if window.app_handle().try_state::<updater::Service>().is_some() { updater::Service::schedule_check(window.app_handle(), false); }
            }
            tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
                if window.label()=="main" {
                    let stamp=broker::bulk_open::IntentStamp::capture(broker::bulk_open::Origin::Drop);
                    native02::enqueue_stamped(window.app_handle(),stamp,paths.clone());
                }
            }
            #[cfg(target_os = "macos")]
            tauri::WindowEvent::CloseRequested { api, .. } if window.label() == updater::window::LABEL => {
                api.prevent_close();
                updater::window::close(window.app_handle());
            }
            tauri::WindowEvent::CloseRequested { api, .. } if window.label() == settings_window::LABEL => {
                api.prevent_close();
                settings_window::dismiss(window.app_handle());
            }
            tauri::WindowEvent::CloseRequested { api, .. } if !is_preflight(window.app_handle()) => {
                #[cfg(windows)]
                let gate = window.state::<Arc<CloseGate>>();
                #[cfg(target_os = "macos")]
                let gate = window.state::<CloseGate>();
                if !gate.allowed.load(Ordering::SeqCst) {
                    api.prevent_close();
                    request_close(window.app_handle());
                }
            }
            _ => {}
        });
    #[cfg(feature = "native-test")]
    let builder = builder.plugin(tauri_plugin_wdio_webdriver::init());
    macro_rules! product_handler {
        ($($test:path),* $(,)?) => {
            tauri::generate_handler![
                editor_menu::sync_editor_menu,
                editor_menu::sync_file_menu,
                editor_menu::sync_search_menu,
                editor_menu::sync_view_menu,
                editor_menu::pick_editor_image,
                preview_history_commands::next_preview_history,
                preview_history_commands::claim_preview_history,
                preview_history_commands::ack_preview_history,
                share::commands::discover_share_targets,
                share::commands::share_target_icon,
                share::commands::prepare_share,
                share::commands::submit_share,
                share::commands::get_share_status,
                #[cfg(target_os = "macos")]
                share::commands::share_open_wechat_settings,
                #[cfg(target_os = "macos")]
                share::commands::share_wechat_service_available,
                #[cfg(target_os = "macos")]
                platform_associations::macos::list_file_associations,
                #[cfg(target_os = "macos")]
                platform_associations::macos::list_association_handlers,
                #[cfg(target_os = "macos")]
                platform_associations::macos::set_file_association,
                #[cfg(target_os = "macos")]
                platform_associations::macos::html_folders::read_html_folder_rules,
                #[cfg(target_os = "macos")]
                platform_associations::macos::html_folders::retry_html_folder_agent,
                #[cfg(target_os = "macos")]
                platform_associations::macos::html_folders::set_html_folder_mode,
                #[cfg(target_os = "macos")]
                platform_associations::macos::html_folders::add_html_folder,
                #[cfg(target_os = "macos")]
                platform_associations::macos::html_folders::remove_html_folder,
                #[cfg(target_os = "macos")]
                platform_associations::macos::html_folders::open_html_background_settings,
                settings_commands::read_app_settings,
                settings_commands::write_app_settings,
                settings_commands::read_share_preferences,
                settings_commands::write_share_preferences,
                #[cfg(target_os = "macos")]
                settings_commands::read_update_preferences,
                #[cfg(target_os = "macos")]
                settings_commands::write_update_preferences,
                settings_commands::get_system_languages,
                settings_commands::show_main_window,
                settings_window::publish_settings_window,
                settings_window::read_settings_window,
                settings_window::show_settings_window,
                settings_window::settings_window_action,
                bulk_open_commands::get_open_batch_segment,
                bulk_open_commands::ack_open_batch_segment,
                bulk_open_commands::cancel_open_batch,
                bulk_open_commands::get_open_batch_state,
                bulk_open_commands::retire_open_batch,
                native02::begin_text_read,
                native02::read_html_page,
                native02::retain_text_baseline,
                native02::release_text_baseline,
                active_document_commands::transfer_text_baseline,
                active_document_commands::set_active_watch,
                active_document_commands::get_active_watch_state,
                active_document_commands::probe_active_document,
                active_document_commands::adopt_document_probe,
                active_document_commands::release_document_probe,
                active_document_commands::get_document_probe_result,
                active_document_commands::get_text_baseline_transfer_result,
                active_document_commands::get_text_baseline_owner,
                native02::open_document_resources,
                native02::close_document_resources,
                native02::begin_document_save,
                native02::write_document_save_chunk,
                native02::commit_document_save,
                native02::abort_document_save,
                native02::get_document_save_result,
                native02::list_document_history,
                native02::read_document_history,
                native02::list_pending_open_events,
                native02::ack_open_event,
                native02::get_reader_fullscreen_state,
                native02::set_reader_fullscreen,
                #[cfg(target_os = "macos")]
                list_search_commands::start_list_search,
                #[cfg(target_os = "macos")]
                list_search_commands::append_list_search_targets,
                #[cfg(target_os = "macos")]
                list_search_commands::cancel_list_search,
                #[cfg(target_os = "macos")]
                list_search_commands::read_list_search_pdf,
                #[cfg(target_os = "macos")]
                list_search_commands::push_list_search_pdf_text,
                #[cfg(target_os = "macos")]
                list_search_commands::finish_list_search_pdf,
                begin_document_read,
                read_document_bytes,
                end_document_read,
                pick_documents,
                open_document_path,
                #[cfg(target_os = "macos")]
                recent_generated_commands::list_recent_generated,
                #[cfg(target_os = "macos")]
                recent_generated_commands::list_recent_generated_directories,
                #[cfg(target_os = "macos")]
                recent_generated_commands::add_recent_generated_directory,
                #[cfg(target_os = "macos")]
                recent_generated_commands::delete_recent_generated_directory,
                #[cfg(target_os = "macos")]
                recent_generated_commands::open_recent_generated,
                claim_drop_batch,
                reselect_document,
                release_document,
                reveal::reveal_document,
                clipboard::copy_document_file,
                resolve_resource,
                read_resource_bytes,
                html_preview::create_html_preview,
                html_preview::close_html_preview,
                #[cfg(target_os = "macos")]
                html_print::print_html_preview,
                #[cfg(windows)]
                windows_preview_runtimes::read_preview_runtime,
                restore_session,
                performance_observer::performance_observer_state,
                performance_observer::record_performance_observation,
                save_session,
                close_gate::finish_close,
                #[cfg(target_os = "macos")]
                updater::window::publish_update_window,
                #[cfg(target_os = "macos")]
                updater::window::read_update_window,
                #[cfg(target_os = "macos")]
                updater::window::layout_update_window,
                #[cfg(target_os = "macos")]
                updater::window::update_window_action,
                #[cfg(target_os = "macos")]
                updater::dismiss_app_update,
                #[cfg(target_os = "macos")]
                updater::start_app_updater,
                #[cfg(target_os = "macos")]
                updater::read_update_state,
                #[cfg(target_os = "macos")]
                updater::check_app_update,
                #[cfg(target_os = "macos")]
                updater::download_app_update,
                #[cfg(target_os = "macos")]
                updater::open_update_release,
                #[cfg(target_os = "macos")]
                updater::request_update_restart,
                restore_window_size,
                register_link,
                issue_link_gesture,
                resolve_document_link,
                open_external_link,
                $($test),*
            ]
        };
    }
    #[cfg(all(feature = "native-test", target_os = "macos"))]
    let builder = builder.invoke_handler(product_handler![
        preflight_samples,
        native_test_register,
        native_test_request_close,
        native_test_focus,
        native02::native_test_html_escape,
    ]);
    #[cfg(all(feature = "native-test", not(target_os = "macos")))]
    let builder = builder.invoke_handler(product_handler![
        preflight_samples,
        native_test_register,
        native_test_request_close,
        native_test_focus,
    ]);
    #[cfg(not(feature = "native-test"))]
    let builder = builder.invoke_handler(product_handler![]);
    let app = builder.build(context).unwrap_or_else(|error| {
        eprintln!("QuickFile startup failed: {error}");
        std::process::exit(1);
    });
    #[cfg(windows)]
    {
        // Tauri creates configured WebViews before invoking setup. Diagnose
        // a missing Local AppData before WebView2 can try a fallback profile.
        let root = migration::resolve_startup_root(|| app.path().app_local_data_dir());
        app.manage(StartupDataRoot(root));
        instance.bind(app.handle());
    }
    #[cfg(target_os = "macos")]
    let committed_update = std::sync::Arc::new(Mutex::new(None));
    #[cfg(target_os = "macos")]
    let exit_update = committed_update.clone();
    #[cfg(target_os = "macos")]
    let mut check_verified_exit = false;
    #[cfg(target_os = "macos")]
    let mut window_shortcuts = None;
    let exit_code = app.run_return(move |app, event| {
            #[cfg(target_os = "macos")]
            match &event {
                tauri::RunEvent::Ready => {
                    if let Some(main) = app.get_webview_window("main").and_then(|w| w.ns_window().ok()) {
                        let app = app.clone();
                        window_shortcuts = main_window_shortcuts::Shortcut::install(main.cast(), move |command| {
                            emit_command(&app, command);
                        });
                    }
                }
                tauri::RunEvent::Exit => drop(window_shortcuts.take()),
                tauri::RunEvent::Opened { urls } => {
                    performance_observer::native_read(|| serde_json::json!({"stage": "opened", "count": urls.len()}));
                    let id = uuid::Uuid::new_v4();
                    let stamp = broker::bulk_open::IntentStamp::capture_with_id(broker::bulk_open::Origin::Finder, id);
                    let mut paths = Vec::new();
                    for url in urls {
                        if url.scheme() != "file" { continue; }
                        match open_events::local_file_url(url) {
                            Ok(path) => paths.push(path),
                            Err(_) => {
                                app.state::<open_events::OpenEventQueue>().reject_input();
                                let _ = app.emit_to("main", "quickfile:open-events-available", ());
                            }
                        }
                    }
                    if !paths.is_empty() {
                        native02::foreground(app);
                        if !app.state::<CloseGate>().finder_event(|stage| {
                            let result = app.state::<updater::relay::FinderRelay>().persist_or_hold(id, &paths, stage);
                            if let Err(code @ ("BATCH_CAPACITY" | "BATCH_INPUT_LIMIT")) = result {
                                let _ = app.state::<open_events::OpenEventQueue>().bulk.reject(code);
                            }
                            result
                        }) {
                            native02::enqueue_stamped(app, stamp, paths);
                        }
                    }
                }
                tauri::RunEvent::Reopen { .. } => native02::foreground(app),
                _ => {}
            }
            #[cfg(windows)]
            if let tauri::RunEvent::ExitRequested { ref api, .. } = event {
                if !app.state::<Arc<CloseGate>>().allowed.load(Ordering::SeqCst) && !is_preflight(app) {
                    api.prevent_exit();
                    request_close(app);
                }
            }
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::ExitRequested { code, ref api, .. } = event {
                let gate = app.state::<CloseGate>();
                if code == Some(close_gate::UPDATE_EXIT_CODE) {
                    match gate.decide_exit_attempt() {
                        Some(Ok(())) => {}
                        Some(Err(_)) => api.prevent_exit(),
                        None if !gate.allowed.load(Ordering::SeqCst) => {
                            api.prevent_exit();
                            check_verified_exit |= gate.is_verified_exit_queued();
                        }
                        None => {}
                    }
                } else if !gate.allowed.load(Ordering::SeqCst) && !is_preflight(app) {
                    api.prevent_exit();
                    request_close(app);
                }
            }
            #[cfg(target_os = "macos")]
            if matches!(&event, tauri::RunEvent::MainEventsCleared) && std::mem::take(&mut check_verified_exit) {
                if app.state::<CloseGate>().arm_exit_attempt() {
                    app.exit(close_gate::UPDATE_EXIT_CODE);
                }
            }
            if let tauri::RunEvent::Exit = event {
                #[cfg(target_os = "macos")]
                {
                    share_discovery::wechat::clear();
                    share_discovery::file_handoff::clear();
                }
                #[cfg(target_os = "macos")]
                if let Some(frame) = app.try_state::<window_placement::Placement>().and_then(|placement| placement.frame()) {
                    app.state::<settings::SettingsStore>().save_window_frame(frame);
                }
                #[cfg(target_os = "macos")]
                app.state::<broker::list_search::SearchService>().shutdown(std::time::Duration::from_millis(500));
                performance_observer::shutdown();
                #[cfg(target_os = "macos")]
                if let Some(update) = app.state::<CloseGate>().drain_verified_exit() {
                    let late_files = app.state::<updater::relay::FinderRelay>().finish_exit();
                    if update.restart || !late_files.is_empty() {
                        app.state::<Mutex<Option<migration::StartupLock>>>().lock().unwrap().take();
                        *exit_update.lock().unwrap() = Some((update, late_files));
                    }
                }
                #[cfg(target_os = "macos")]
                if let Some(updates) = app.try_state::<updater::Service>() { updates.shutdown(); }
            }
        });
    #[cfg(target_os = "macos")]
    let _handoff_until_exit = committed_update
        .lock()
        .unwrap()
        .take()
        .and_then(|(update, late_files)| close_gate::reopen_verified_app(update, late_files));
    #[cfg(target_os = "macos")]
    std::process::exit(if exit_code == close_gate::UPDATE_EXIT_CODE { 0 } else { exit_code });
    #[cfg(windows)]
    std::process::exit(exit_code);
}
