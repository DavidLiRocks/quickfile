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
#[allow(dead_code)]
mod contracts03;
mod error;
mod fullscreen;
mod fd_budget;
mod html_preview;
mod immutable_snapshot;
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
#[cfg(test)]
#[path = "../../tests/m03-2/fd-budget.rs"]
mod m03_fd_budget_tests;
#[cfg(test)]
#[path = "../../tests/m03-5/bulk-open-native.rs"]
mod m03_bulk_tests;
#[cfg(test)]
#[path = "../../tests/m03-5/session-bulk-native.rs"]
mod m03_bulk_session_tests;
mod migration;
mod native02;
mod open_events;
mod probe_receipts;
mod reveal;
mod session;
mod preview_history;
mod preview_history_commands;
mod performance_observer;
#[cfg(target_os = "macos")]
mod platform_associations;
#[allow(clippy::result_large_err)]
mod settings;
#[allow(clippy::result_large_err)]
mod settings_commands;
mod window_geometry;
mod updater;
use broker::{Broker, ReadLeaseDto};
use error::ReaderError;
use serde::{Deserialize, Serialize};
use session::{RestoreResult, SessionSnapshot, SessionStore};
use std::collections::VecDeque;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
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
) -> Result<ReadLeaseDto, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Broker>().begin(&document_id, generation)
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
        app.state::<Broker>()
            .read(&read_token, offset, length)
            .map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|_| "INTERNAL".to_string())?
}
#[tauri::command]
fn end_document_read(broker: tauri::State<Broker>, read_token: String) {
    broker.end(&read_token);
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
fn release_document(
    broker: tauri::State<Broker>,
    document_id: String,
    registration_id: Option<String>,
) {
    broker.release_owned(&document_id, registration_id.as_deref());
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
async fn restore_session(app: tauri::AppHandle) -> Result<RestoreResult, ReaderError> {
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

#[derive(Default)]
struct CloseGate {
    allowed: AtomicBool,
    restart: AtomicBool,
    requests: Mutex<CloseRequests>,
}

const CANCELLED_CLOSE_LIMIT: usize = 64;
type CloseResult = Result<(), &'static str>;
type Installation = tokio::sync::watch::Receiver<Option<CloseResult>>;

#[derive(Default)]
struct CloseRequests {
    pending: Option<String>,
    cancelled: VecDeque<String>,
    completed: Option<String>,
    candidate: Option<String>,
    restart: bool,
    open_generation: u64,
    request_generation: u64,
    installing: Option<Installation>,
    swapping: bool,
    relay_failed: bool,
}

impl CloseGate {
    fn request(&self) -> Result<String, &'static str> { self.request_with(None, false) }

    fn request_with(&self, candidate: Option<String>, restart: bool) -> Result<String, &'static str> {
        let mut requests = self.requests.lock().map_err(|_| "INTERNAL")?;
        if self.allowed.load(Ordering::SeqCst) { return Err("TOKEN_EXPIRED"); }
        if let Some(id) = &requests.pending {
            if restart && (!requests.restart || requests.candidate != candidate) { return Err("UPDATE_BUSY"); }
            return Ok(id.clone());
        }
        let id = uuid::Uuid::new_v4().to_string();
        requests.pending = Some(id.clone());
        requests.candidate = candidate;
        requests.restart = restart;
        requests.request_generation = requests.open_generation;
        Ok(id)
    }

    fn cancel(requests: &mut CloseRequests, id: &str) {
        requests.pending = None;
        requests.installing = None;
        requests.swapping = false;
        requests.relay_failed = false;
        requests.cancelled.push_back(id.into());
        if requests.cancelled.len() > CANCELLED_CLOSE_LIMIT { requests.cancelled.pop_front(); }
    }

    fn finish(&self, request_id: &str, exit: bool) -> CloseResult {
        let mut requests = self.requests.lock().map_err(|_| "INTERNAL")?;
        if requests.cancelled.iter().any(|id| id == request_id) {
            return if exit { Err("TOKEN_EXPIRED") } else { Ok(()) };
        }
        if requests.completed.as_deref() == Some(request_id) && exit { return Ok(()); }
        if requests.pending.as_deref() != Some(request_id) { return Err("TOKEN_EXPIRED"); }
        if requests.swapping || exit && requests.installing.is_some() { return Err("UPDATE_IN_PROGRESS"); }
        if exit {
            requests.pending = None;
            requests.completed = Some(request_id.into());
            self.allowed.store(true, Ordering::SeqCst);
        } else {
            Self::cancel(&mut requests, request_id);
        }
        Ok(())
    }

    fn permit_swap(&self, id: &str) -> CloseResult {
        let mut requests = self.requests.lock().map_err(|_| "INTERNAL")?;
        if requests.pending.as_deref() != Some(id) { return Err("UPDATE_CANCELLED"); }
        if requests.open_generation != requests.request_generation { return Err("UPDATE_FINDER_PENDING"); }
        requests.swapping = true;
        Ok(())
    }

    fn finish_install(&self, id: &str, result: CloseResult) -> CloseResult {
        let mut requests = self.requests.lock().map_err(|_| "INTERNAL")?;
        if requests.pending.as_deref() != Some(id) { return Err("UPDATE_CANCELLED"); }
        if result.is_ok() {
            self.restart.store(requests.restart, Ordering::SeqCst);
            requests.completed = requests.pending.take();
            requests.installing = None;
            self.allowed.store(true, Ordering::SeqCst);
        } else {
            Self::cancel(&mut requests, id);
        }
        result
    }
}

#[cfg(test)]
#[path = "../../tests/native-02/close_gate.rs"]
mod close_gate_tests;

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
fn request_close(app: &tauri::AppHandle) {
    let state = app.state::<CloseGate>();
    let candidate = app.try_state::<updater::Service>().and_then(|updates| updates.ready_candidate());
    if let Ok(id) = if candidate.is_some() { state.request_with(candidate, false) } else { state.request() } {
        let _ = app.emit_to("main", "quickfile:close-requested", id);
    }
}

fn request_update_close(app: &tauri::AppHandle, candidate: String) -> Result<String, &'static str> {
    let id = app.state::<CloseGate>().request_with(Some(candidate), true)?;
    app.emit_to("main", "quickfile:close-requested", &id).map_err(|_| "UPDATE_BUSY")?;
    Ok(id)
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

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UpdateCloseProof {
    session_revision: u64,
    settings_revision: u64,
    preference_revision: u64,
}

impl UpdateCloseProof {
    fn check(self, app: &tauri::AppHandle) -> CloseResult {
        if !app.state::<SessionStore>().has_close_revision(self.session_revision) {
            return Err("UPDATE_CLOSE_UNSAVED");
        }
        let settings = app.state::<settings::SettingsStore>();
        let general = settings.read();
        if !general.writable || !general.diagnostics.is_empty() || general.value.revision.0 != self.settings_revision
            || !settings.read_update_preferences().is_ok_and(|prefs| prefs.revision == self.preference_revision)
        {
            return Err("UPDATE_CLOSE_UNSAVED");
        }
        Ok(())
    }
}

fn install_for_close(app: &tauri::AppHandle, id: &str, proof: UpdateCloseProof) -> Result<Option<Installation>, &'static str> {
    let gate = app.state::<CloseGate>();
    let mut requests = gate.requests.lock().map_err(|_| "INTERNAL")?;
    if requests.pending.as_deref() != Some(id) { return Ok(None); }
    if let Some(existing) = &requests.installing { return Ok(Some(existing.clone())); }
    let Some(candidate) = requests.candidate.clone() else { return Ok(None); };
    let (sender, receiver) = tokio::sync::watch::channel(None);
    requests.installing = Some(receiver.clone());
    let restart = requests.restart;
    let app = app.clone();
    let id = id.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let gate = app.state::<CloseGate>();
        let service = app.state::<updater::Service>();
        let result = if !restart && service.ready_candidate().as_deref() != Some(&candidate) {
            // A completed opt-out makes the normal quit an ordinary quit.
            let mut requests = gate.requests.lock().unwrap();
            if requests.pending.as_deref() == Some(&id) && requests.open_generation == requests.request_generation {
                requests.restart = false;
                Ok(())
            } else {
                Err("UPDATE_FINDER_PENDING")
            }
        } else {
            proof.check(&app).and_then(|()| service.install(&app, &candidate, proof.preference_revision,
                || { proof.check(&app)?; gate.permit_swap(&id) },
                || {
                    let requests = gate.requests.lock().unwrap();
                    if requests.relay_failed { Err("UPDATE_FINDER_HANDOFF") } else { Ok(()) }
                },
            ))
        };
        let result = gate.finish_install(&id, result);
        if result.is_err() {
            if app.state::<updater::relay::FinderRelay>().replay(&app).is_err() {
                let _ = app.state::<open_events::OpenEventQueue>().bulk.reject("UPDATE_FINDER_HANDOFF");
            }
            let _ = app.emit_to("main", "quickfile:open-events-available", ());
        }
        let _ = sender.send(Some(result));
        if result.is_ok() {
            if gate.restart.load(Ordering::SeqCst) { app.request_restart(); } else { app.exit(0); }
        }
    });
    Ok(Some(receiver))
}

#[tauri::command]
async fn finish_close(window: tauri::WebviewWindow, app: tauri::AppHandle, request_id: String, exit: bool,
    update_proof: Option<UpdateCloseProof>, defer_update: Option<bool>) -> Result<(), ReaderError> {
    let error = |code: &str| failure(code.into(), "finish-close");
    if window.label() != "main" { return Err(error("IPC_PAYLOAD_INVALID")); }
    if exit && defer_update != Some(true) {
        if let Some(proof) = update_proof {
            if let Some(mut result) = install_for_close(&app, &request_id, proof).map_err(error)? {
                loop {
                    if let Some(outcome) = *result.borrow_and_update() { return outcome.map_err(error); }
                    result.changed().await.map_err(|_| error("UPDATE_INSTALL_INTERRUPTED"))?;
                }
            }
        } else {
            let gate = app.state::<CloseGate>();
            let mut requests = gate.requests.lock().map_err(|_| error("INTERNAL"))?;
            if requests.pending.as_deref() == Some(&request_id) && requests.restart {
                if requests.installing.is_some() { return Err(error("UPDATE_IN_PROGRESS")); }
                CloseGate::cancel(&mut requests, &request_id);
                return Err(error("UPDATE_CLOSE_UNSAVED"));
            }
        }
    }
    app.state::<CloseGate>().finish(&request_id, exit).map_err(error)?;
    if exit { app.exit(0); }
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
        #[cfg(not(target_os = "macos"))]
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
    let context = tauri::generate_context!();
    #[cfg(target_os = "macos")]
    {
        let args: Vec<_> = std::env::args_os().skip(1).collect();
        if platform_associations::cli_requested(&args) {
            std::process::exit(platform_associations::cli(&args, &context.config().identifier));
        }
    }
    let booted = AtomicBool::new(false);
    let startup_navigation = migration::StartupNavigation::default();
    let navigation_guard = startup_navigation.clone();
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(html_preview::HtmlPreviews::default())
        .plugin(
            tauri::plugin::Builder::<tauri::Wry, ()>::new("preview-navigation")
                .on_navigation(move |_webview, url| {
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
        .manage(CloseGate::default())
        .manage(open_events::OpenEventQueue::default())
        .manage(fullscreen::FullscreenService::default())
        .setup(move |app| {
            let budget = fd_budget::initialize_process_fd_budget().map_err(|code| {
                let locale = settings::messages::resolve_locale(&settings_commands::system_languages());
                let message = settings::messages::message(locale, "error.fd_budget_unavailable", &[]);
                rfd::MessageDialog::new().set_title("QuickFile").set_description(format!("{message} ({code})")).show();
                std::io::Error::other(code)
            })?;
            debug_assert!(budget.actual_soft >= fd_budget::MINIMUM_SOFT && budget.actual_soft >= budget.previous_soft.min(fd_budget::MINIMUM_SOFT));
            let _retained_hard_limit = budget.hard;
            let root = app.path().app_data_dir()?;
            let ready =
                migration::bootstrap(&root, app.config().identifier == "dev.quickfile.reader");
            // Keep the startup/data lock for the entire process, including retry recovery.
            app.manage(Mutex::new(Some(ready.lock)));
            let settings = settings::SettingsStore::open_after_migration(root.clone()).map_err(|e| std::io::Error::other(e.code))?;
            let initial_locale = settings_commands::effective_locale(&settings.read().value);
            let updates = updater::Service::new(app.handle(), settings.read_update_preferences());
            app.manage(settings);
            app.manage(updates);
            app.manage(updater::relay::FinderRelay::new(&root));
            let broker = Broker::with_salt(ready.salt);
            let bulk=broker::bulk_open::BulkOpenRuntime::new(std::sync::Arc::new(broker.clone())).map_err(std::io::Error::other)?;
            let bulk_wake_app=app.handle().clone();
            bulk.service.on_worker_available(move||{let _=bulk_wake_app.emit_to("main","quickfile:open-events-available",());}).map_err(std::io::Error::other)?;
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
            app.manage(watch);
            app.manage(SessionStore::new(root));
            app.manage(preview_history::PreviewHistory::new(preview_history::production_root(&app.path().home_dir()?, &app.config().identifier)));
            #[cfg(target_os = "macos")]
            install_native_close_gate(app.handle()).map_err(std::io::Error::other)?;
            {
                if app.state::<updater::relay::FinderRelay>().replay(app.handle()).is_err() {
                    let _ = app.state::<open_events::OpenEventQueue>().bulk.reject("UPDATE_FINDER_HANDOFF");
                }
                app.state::<open_events::OpenEventQueue>().mark_ready();
                if let Some(window) = app.get_webview_window("main") {
                    fullscreen::observe(&window, &app.state::<fullscreen::FullscreenService>())
                        .map_err(std::io::Error::other)?;
                }
            }
            use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
            let open = MenuItem::with_id(app, "open", "打开文件…", true, Some("CmdOrCtrl+O"))?;
            let save = MenuItem::with_id(app, "save", "保存", true, Some("CmdOrCtrl+S"))?;
            let close = MenuItem::with_id(app, "close", "关闭文档", true, Some("CmdOrCtrl+W"))?;
            let quit = MenuItem::with_id(app, "quit", "退出 QuickFile", true, Some("CmdOrCtrl+Q"))?;
            let settings_item = MenuItem::with_id(app, "settings", "Settings…", true, Some("CmdOrCtrl+,"))?;
            let check_update = MenuItem::with_id(app, "check-update", "Check for Updates…", true, None::<&str>)?;
            let pin = MenuItem::with_id(
                app,
                "pin",
                "固定 / 取消固定",
                true,
                Some("CmdOrCtrl+Shift+P"),
            )?;
            let application = Submenu::with_items(
                app,
                "QuickFile",
                true,
                &[
                    &PredefinedMenuItem::about(app, None, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::hide(app, None)?,
                    &PredefinedMenuItem::hide_others(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &settings_item,
                    &check_update,
                    &quit,
                ],
            )?;
            let file = Submenu::with_items(app, "文件", true, &[&open, &save, &close, &pin])?;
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
                ],
            )?;
            let window = Submenu::with_items(
                app,
                "窗口",
                true,
                &[
                    &PredefinedMenuItem::minimize(app, None)?,
                    &PredefinedMenuItem::maximize(app, None)?,
                    &PredefinedMenuItem::fullscreen(app, None)?,
                ],
            )?;
            app.set_menu(Menu::with_items(
                app,
                &[&application, &file, &edit, &window],
            )?)?;
            let menu_labels = settings_commands::NativeMenuLabels { items: vec![(open, "menu.open"), (save, "common.save"),
                (close, "menu.close"), (quit, "menu.quit"), (pin, "menu.pin"), (undo, "common.undo"), (redo, "common.redo"), (settings_item, "menu.settings"), (check_update, "update.check")],
                submenus: vec![(file, "menu.file"), (edit, "menu.edit"), (window, "menu.window")] };
            menu_labels.update(&initial_locale); app.manage(menu_labels);
            if let Some(url) = startup_navigation.finish() {
                if let Some(window) = app.get_webview_window("main") {
                    window.navigate(url)?;
                }
            }
            #[cfg(target_os = "macos")]
            platform_associations::first_launch(&app.config().identifier);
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
            if command == "check-update" && !is_preflight(app) {
                native02::foreground(app);
                let _ = app.emit_to("main", "quickfile:show-update", ());
                updater::Service::check(app, true);
                return;
            }
            if matches!(command, "open" | "close" | "pin" | "save" | "undo" | "redo" | "settings") {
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
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::Focused(true) if window.label() == "main" => {
                if let Some(service) = window.app_handle().try_state::<std::sync::Arc<active_watch::ActiveFileWatchService>>() { service.resume_current_native(); }
                if window.app_handle().try_state::<updater::Service>().is_some() { updater::Service::check(window.app_handle(), false); }
            }
            tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
                if window.label()=="main" {
                    let stamp=broker::bulk_open::IntentStamp::capture(broker::bulk_open::Origin::Drop);
                    native02::enqueue_stamped(window.app_handle(),stamp,paths.clone());
                }
            }
            tauri::WindowEvent::CloseRequested { api, .. }
                if !is_preflight(window.app_handle())
                    && !window.state::<CloseGate>().allowed.load(Ordering::SeqCst) =>
            {
                api.prevent_close();
                request_close(window.app_handle());
            }
            _ => {}
        });
    #[cfg(feature = "native-test")]
    let builder = builder.plugin(tauri_plugin_wdio_webdriver::init());
    macro_rules! product_handler {
        ($($test:path),* $(,)?) => {
            tauri::generate_handler![
                preview_history_commands::next_preview_history,
                preview_history_commands::claim_preview_history,
                preview_history_commands::ack_preview_history,
                settings_commands::read_app_settings,
                settings_commands::write_app_settings,
                settings_commands::read_update_preferences,
                settings_commands::write_update_preferences,
                settings_commands::get_system_languages,
                settings_commands::show_main_window,
                bulk_open_commands::get_open_batch_segment,
                bulk_open_commands::ack_open_batch_segment,
                bulk_open_commands::cancel_open_batch,
                bulk_open_commands::get_open_batch_state,
                bulk_open_commands::retire_open_batch,
                native02::begin_text_read,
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
                native02::list_pending_open_events,
                native02::ack_open_event,
                native02::get_reader_fullscreen_state,
                native02::set_reader_fullscreen,
                begin_document_read,
                read_document_bytes,
                end_document_read,
                pick_documents,
                claim_drop_batch,
                reselect_document,
                release_document,
                reveal::reveal_document,
                resolve_resource,
                read_resource_bytes,
                html_preview::create_html_preview,
                html_preview::close_html_preview,
                restore_session,
                performance_observer::performance_observer_state,
                performance_observer::record_performance_observation,
                save_session,
                finish_close,
                updater::start_app_updater,
                updater::read_update_state,
                updater::check_app_update,
                updater::download_app_update,
                updater::open_update_release,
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
    builder
        .build(context)
        .unwrap_or_else(|error| {
            // Setup has already shown the localized resource/recovery error.
            // Do not turn a known startup refusal into a panic/crash report.
            eprintln!("QuickFile startup failed: {error}");
            std::process::exit(1);
        })
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            match &event {
                tauri::RunEvent::Opened { urls } => {
                    let id = uuid::Uuid::new_v4();
                    let stamp = broker::bulk_open::IntentStamp::capture_with_id(broker::bulk_open::Origin::Finder, id);
                    let mut paths = Vec::new();
                    for url in urls {
                        match open_events::local_file_url(url) {
                            Ok(path) => paths.push(path),
                            Err(_) => {
                                app.state::<open_events::OpenEventQueue>().reject_input();
                                let _ = app.emit_to("main", "quickfile:open-events-available", ());
                            }
                        }
                    }
                    native02::foreground(app);
                    if !paths.is_empty() {
                        let gate = app.state::<CloseGate>();
                        let mut close = gate.requests.lock().unwrap();
                        close.open_generation += 1;
                        if !close.swapping || app.state::<updater::relay::FinderRelay>().record(id, &paths).is_err() {
                            close.relay_failed |= close.swapping;
                            if close.swapping {
                                let _ = app.state::<open_events::OpenEventQueue>().bulk.reject("UPDATE_FINDER_HANDOFF");
                            }
                            native02::enqueue_stamped(app, stamp, paths);
                        }
                    }
                }
                tauri::RunEvent::Reopen { .. } => native02::foreground(app),
                _ => {}
            }
            if let tauri::RunEvent::ExitRequested { ref api, .. } = event {
                if !app.state::<CloseGate>().allowed.load(Ordering::SeqCst) && !is_preflight(app) {
                    api.prevent_exit();
                    request_close(app);
                }
            }
            if let tauri::RunEvent::Exit = event {
                performance_observer::shutdown();
                app.state::<updater::Service>().shutdown();
                if app.state::<CloseGate>().restart.load(Ordering::SeqCst) {
                    // The replacement process must be able to acquire migration's startup lock.
                    app.state::<Mutex<Option<migration::StartupLock>>>().lock().unwrap().take();
                }
            }
        });
}
