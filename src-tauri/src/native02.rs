//! Product IPC bindings. Test helpers below remain native-test only.
use crate::{
    broker::{
        save::{SaveBeginRequest, SaveResult},
        text_read::{ResourceScopeDto, TextReadDto},
        Broker,
    },
    fullscreen::{FullscreenService, FullscreenState},
    open_events::{OpenEventQueue, PendingOpens},
};
use tauri::{Emitter, Manager};
#[tauri::command]
pub async fn begin_text_read(
    app: tauri::AppHandle,
    document_id: String,
    registration_id: String,
    generation: u64,
) -> Result<TextReadDto, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Broker>()
            .begin_text_read(&document_id, &registration_id, generation)
    })
    .await
    .map_err(|_| "INTERNAL")?
}
#[tauri::command]
pub fn retain_text_baseline(
    broker: tauri::State<Broker>,
    document_id: String,
    registration_id: String,
    base_version: String,
) -> Result<(), String> {
    broker.retain_text_baseline(&document_id, &registration_id, &base_version)
}
#[tauri::command]
pub fn release_text_baseline(
    broker: tauri::State<Broker>,
    document_id: String,
    registration_id: String,
    base_version: String,
) -> Result<(), String> {
    broker.release_text_baseline(&document_id, &registration_id, &base_version)
}
#[tauri::command]
pub fn transfer_text_baseline(
    broker: tauri::State<Broker>,
    document_id: String,
    previous_registration_id: String,
    registration_id: String,
    base_version: String,
) -> Result<(), String> {
    broker.transfer_text_baseline(
        &document_id,
        &previous_registration_id,
        &registration_id,
        &base_version,
    )
}
#[tauri::command]
pub fn open_document_resources(
    broker: tauri::State<Broker>,
    document_id: String,
    registration_id: String,
    generation: u64,
) -> Result<ResourceScopeDto, String> {
    broker.open_document_resources(&document_id, &registration_id, generation)
}
#[tauri::command]
pub fn close_document_resources(broker: tauri::State<Broker>, resource_scope_token: String) {
    broker.close_document_resources(&resource_scope_token);
}
#[tauri::command]
pub async fn begin_document_save(
    app: tauri::AppHandle,
    request: SaveBeginRequest,
) -> Result<SaveResult, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<Broker>().begin_document_save(request))
        .await
        .map_err(|_| "INTERNAL")?
}
#[tauri::command]
pub async fn write_document_save_chunk(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<SaveResult, String> {
    let token = request
        .headers()
        .get("x-save-token")
        .and_then(|v| v.to_str().ok())
        .filter(|s| s.len() <= 128)
        .ok_or("SAVE_CHUNK_INVALID")?
        .to_string();
    let offset = request
        .headers()
        .get("x-save-offset")
        .and_then(|v| v.to_str().ok())
        .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
        .and_then(|s| s.parse::<u64>().ok())
        .ok_or("SAVE_CHUNK_INVALID")?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("SAVE_RAW_REQUIRED".into());
    };
    if bytes.len() as u64 > crate::broker::MAX_RANGE {
        return Err("RANGE_LIMIT".into());
    }
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Broker>()
            .write_document_save_chunk(&token, offset, &bytes)
    })
    .await
    .map_err(|_| "INTERNAL")?
}
#[tauri::command]
pub async fn commit_document_save(
    app: tauri::AppHandle,
    save_token: String,
) -> Result<SaveResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Broker>().commit_document_save(&save_token)
    })
    .await
    .map_err(|_| "INTERNAL")?
}
#[tauri::command]
pub async fn abort_document_save(
    app: tauri::AppHandle,
    save_token: String,
) -> Result<SaveResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Broker>().abort_document_save(&save_token)
    })
    .await
    .map_err(|_| "INTERNAL")?
}
#[tauri::command]
pub async fn get_document_save_result(
    app: tauri::AppHandle,
    document_id: String,
    registration_id: String,
    save_operation_id: String,
) -> Result<SaveResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Broker>().get_document_save_result(
            &document_id,
            &registration_id,
            &save_operation_id,
        )
    })
    .await
    .map_err(|_| "INTERNAL")?
}
#[tauri::command]
pub fn list_pending_open_events(
    queue: tauri::State<OpenEventQueue>,
) -> Result<PendingOpens, String> {
    queue.list()
}
#[tauri::command]
pub fn ack_open_event(
    queue: tauri::State<OpenEventQueue>,
    broker: tauri::State<Broker>,
    event_id: String,
    accepted: bool,
) -> Result<(), String> {
    queue.ack(&broker, &event_id, accepted)
}
#[tauri::command]
pub async fn get_reader_fullscreen_state(
    window: tauri::WebviewWindow,
) -> Result<FullscreenState, String> {
    tauri::async_runtime::spawn_blocking(move || crate::fullscreen::current(&window, String::new()))
        .await
        .map_err(|_| "INTERNAL")?
}
#[tauri::command]
pub async fn set_reader_fullscreen(
    window: tauri::WebviewWindow,
    service: tauri::State<'_, FullscreenService>,
    operation_id: String,
    fullscreen: bool,
) -> Result<FullscreenState, String> {
    crate::fullscreen::set(window, &service, operation_id, fullscreen).await
}
pub fn enqueue(app: &tauri::AppHandle, paths: Vec<std::path::PathBuf>, origin: &str) {
    let queue = app.state::<OpenEventQueue>();
    let Ok(id) = queue.reserve(origin, paths.len()) else {
        let _ = app.emit_to("main", "fast-file:open-events-available", ());
        return;
    };
    let app = app.clone();
    // One FIFO worker keeps registration ownership and delivery in receipt order.
    type Task = Box<dyn FnOnce() + Send>;
    static WORKER: std::sync::OnceLock<std::sync::mpsc::Sender<Task>> = std::sync::OnceLock::new();
    let worker = WORKER.get_or_init(|| {
        let (sender, receiver) = std::sync::mpsc::channel::<Task>();
        std::thread::spawn(move || {
            for task in receiver {
                task();
            }
        });
        sender
    });
    let _ = worker.send(Box::new(move || {
        if app.state::<OpenEventQueue>().wait_ready().is_err() {
            app.state::<OpenEventQueue>().reject_input();
            return;
        }
        let batch = OpenEventQueue::register_paths(&app.state::<Broker>(), &paths);
        let _ = app.state::<OpenEventQueue>().complete(&id, batch);
        let _ = app.emit_to("main", "fast-file:open-events-available", ());
    }));
}
pub fn foreground(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[cfg(all(feature = "native-test", target_os = "macos"))]
#[tauri::command]
pub async fn native_test_html_escape(window: tauri::WebviewWindow) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || crate::fullscreen::send_test_escape(&window))
        .await
        .map_err(|_| "INTERNAL")?
}
