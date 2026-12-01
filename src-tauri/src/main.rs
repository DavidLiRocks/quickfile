#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod broker;
mod error;
mod fullscreen;
mod html_preview;
mod native02;
mod open_events;
mod session;
mod window_geometry;
use broker::{Broker, ReadLeaseDto};
use error::ReaderError;
use serde::Serialize;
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
) -> Result<broker::RegistrationBatch, ReaderError> {
    let picked = rfd::AsyncFileDialog::new()
        .set_title("打开文档")
        .add_filter("文档", &Broker::picker_extensions())
        .add_filter("所有文件（含 README、LICENSE、.gitignore、.env）", &["*"])
        .set_parent(&window)
        .pick_files()
        .await
        .unwrap_or_default();
    let paths: Vec<_> = picked.iter().map(|file| file.path().to_owned()).collect();
    tauri::async_runtime::spawn_blocking(move || app.state::<Broker>().register_batch(&paths))
        .await
        .map_err(|_| failure("INTERNAL".into(), "pick-documents"))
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
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<SessionStore>().restore(&app.state::<Broker>())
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
        app.state::<SessionStore>()
            .save(&app.state::<Broker>(), snapshot)
    })
    .await
    .map_err(|_| failure("INTERNAL".into(), "save-session"))?
    .map(|committed_revision| SaveReply { committed_revision })
    .map_err(|code| failure(code, "save-session"))
}

#[derive(Default)]
struct CloseGate {
    allowed: AtomicBool,
    requests: Mutex<CloseRequests>,
}

const CANCELLED_CLOSE_LIMIT: usize = 64;

#[derive(Default)]
struct CloseRequests {
    pending: Option<String>,
    cancelled: VecDeque<String>,
}

impl CloseGate {
    fn request(&self) -> Result<String, &'static str> {
        let mut requests = self.requests.lock().map_err(|_| "INTERNAL")?;
        Ok(requests
            .pending
            .get_or_insert_with(|| uuid::Uuid::new_v4().to_string())
            .clone())
    }

    fn finish(&self, request_id: &str, exit: bool) -> Result<(), &'static str> {
        let mut requests = self.requests.lock().map_err(|_| "INTERNAL")?;
        // Only an explicitly recorded cancellation is replayable. It never
        // authorizes exit or consumes a newer pending close request.
        if requests.cancelled.iter().any(|id| id == request_id) {
            return if exit { Err("TOKEN_EXPIRED") } else { Ok(()) };
        }
        if requests.pending.as_deref() != Some(request_id) {
            return Err("TOKEN_EXPIRED");
        }
        requests.pending = None;
        if exit {
            self.allowed.store(true, Ordering::SeqCst);
        } else {
            requests.cancelled.push_back(request_id.into());
            if requests.cancelled.len() > CANCELLED_CLOSE_LIMIT {
                requests.cancelled.pop_front();
            }
        }
        Ok(())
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
    if let Ok(id) = state.request() {
        let _ = app.emit_to("main", "fast-file:close-requested", id);
    };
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

#[tauri::command]
fn finish_close(app: tauri::AppHandle, request_id: String, exit: bool) -> Result<(), ReaderError> {
    let state = app.state::<CloseGate>();
    state
        .finish(&request_id, exit)
        .map_err(|code| failure(code.into(), "finish-close"))?;
    if exit {
        app.exit(0);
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
        app.emit_to("main", "fast-file:drop-batch", token)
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
) -> Result<(), ReaderError> {
    use window_geometry::{restore_size, GeometryError, Size};
    let window_failure = || failure("WINDOW_FAILED".into(), "restore-window");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    let viewport = viewport_size(&window, deadline).await?;
    let inner = window.inner_size().map_err(|_| window_failure())?;
    let outer = window.outer_size().map_err(|_| window_failure())?;
    let scale_factor = window.scale_factor().map_err(|_| window_failure())?;
    let monitor = window.current_monitor().map_err(|_| window_failure())?;
    let work_area = monitor.map(|monitor| {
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
        Size::new(width, height),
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
) -> Result<broker::RegisteredDto, ReaderError> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Broker>()
            .resolve_document_link(&read_token, &link_id, &gesture_id)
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
    let booted = AtomicBool::new(false);
    let builder = tauri::Builder::default()
        .manage(html_preview::HtmlPreviews::default())
        .plugin(
            tauri::plugin::Builder::<tauri::Wry, ()>::new("preview-navigation")
                .on_navigation(move |_webview, url| html_preview::allow_navigation(url, &booted))
                .build(),
        )
        .register_asynchronous_uri_scheme_protocol("ff-html", |context, request, responder| {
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
        .setup(|app| {
            let root = app.path().app_data_dir()?;
            let salt = session::identity_salt(&root).map_err(std::io::Error::other)?;
            app.manage(Broker::with_salt(salt));
            app.manage(SessionStore::new(root));
            #[cfg(target_os = "macos")]
            install_native_close_gate(app.handle()).map_err(std::io::Error::other)?;
            {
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
            let quit = MenuItem::with_id(app, "quit", "退出 Fast File", true, Some("CmdOrCtrl+Q"))?;
            let pin = MenuItem::with_id(
                app,
                "pin",
                "固定 / 取消固定",
                true,
                Some("CmdOrCtrl+Shift+P"),
            )?;
            let application = Submenu::with_items(
                app,
                "Fast File",
                true,
                &[
                    &PredefinedMenuItem::about(app, None, None)?,
                    &PredefinedMenuItem::separator(app)?,
                    &PredefinedMenuItem::hide(app, None)?,
                    &PredefinedMenuItem::hide_others(app, None)?,
                    &PredefinedMenuItem::separator(app)?,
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
            if matches!(command, "open" | "close" | "pin" | "save" | "undo" | "redo") {
                #[derive(Clone, Serialize)]
                #[serde(rename_all = "camelCase")]
                struct CommandIntent<'a> {
                    command: &'a str,
                    operation_id: String,
                }
                let _ = app.emit_to(
                    "main",
                    "fast-file:command",
                    CommandIntent {
                        command,
                        operation_id: uuid::Uuid::new_v4().to_string(),
                    },
                );
            }
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
                native02::enqueue(window.app_handle(), paths.clone(), "drop");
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
                native02::begin_text_read,
                native02::retain_text_baseline,
                native02::release_text_baseline,
                native02::transfer_text_baseline,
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
                resolve_resource,
                read_resource_bytes,
                html_preview::create_html_preview,
                html_preview::close_html_preview,
                restore_session,
                save_session,
                finish_close,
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
        .build(tauri::generate_context!())
        .expect("Fast File application")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            match &event {
                tauri::RunEvent::Opened { urls } => {
                    let mut paths = Vec::new();
                    for url in urls {
                        match open_events::local_file_url(url) {
                            Ok(path) => paths.push(path),
                            Err(_) => {
                                app.state::<open_events::OpenEventQueue>().reject_input();
                                let _ = app.emit_to("main", "fast-file:open-events-available", ());
                            }
                        }
                    }
                    native02::foreground(app);
                    if !paths.is_empty() {
                        native02::enqueue(app, paths, "system");
                    }
                }
                tauri::RunEvent::Reopen { .. } => native02::foreground(app),
                _ => {}
            }
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                if !app.state::<CloseGate>().allowed.load(Ordering::SeqCst) && !is_preflight(app) {
                    api.prevent_exit();
                    request_close(app);
                }
            }
        });
}
