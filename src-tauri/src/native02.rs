//! Product IPC bindings. Test helpers below remain native-test only.
use crate::{
    broker::{
        document_history::{HistoryList, HistoryListRequest, HistoryRead, HistoryReadRequest},
        save::{SaveBeginRequest, SaveResult},
        text_read::{HtmlPage, ResourceScopeDto, TextReadDto},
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
    allow_large_html: Option<bool>,
) -> Result<TextReadDto, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let broker = app.state::<Broker>();
        if allow_large_html == Some(true) {
            broker.begin_text_read_with_options(&document_id, &registration_id, generation, true)
        } else {
            broker.begin_text_read(&document_id, &registration_id, generation)
        }
    })
    .await
    .map_err(|_| "INTERNAL")?
}
#[tauri::command]
pub async fn read_html_page(
    app: tauri::AppHandle,
    document_id: String,
    registration_id: String,
    index: u64,
    expected_revision: Option<String>,
) -> Result<HtmlPage, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Broker>().read_html_page(
            &document_id, &registration_id, index, expected_revision.as_deref(),
        )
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
    end_unconfirmed: Option<bool>,
) -> Result<SaveResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let broker = app.state::<Broker>();
        if end_unconfirmed == Some(true) {
            broker.end_document_save(&document_id, &registration_id, &save_operation_id)
        } else {
            broker.get_document_save_result(&document_id, &registration_id, &save_operation_id)
        }
    })
    .await
    .map_err(|_| "INTERNAL")?
}
#[tauri::command]
pub async fn list_document_history(
    window: tauri::WebviewWindow,
    request: HistoryListRequest,
) -> Result<HistoryList, String> {
    if window.label() != "main" {
        return Err("WINDOW_FORBIDDEN".into());
    }
    let broker = window.state::<Broker>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || broker.list_document_history(request))
        .await
        .map_err(|_| "INTERNAL")?
}

#[tauri::command]
pub async fn read_document_history(
    window: tauri::WebviewWindow,
    request: HistoryReadRequest,
) -> Result<HistoryRead, String> {
    if window.label() != "main" {
        return Err("WINDOW_FORBIDDEN".into());
    }
    let broker = window.state::<Broker>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || broker.read_document_history(request))
        .await
        .map_err(|_| "INTERNAL")?
}

#[tauri::command]
pub async fn list_pending_open_events(app: tauri::AppHandle) -> Result<PendingOpens, String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        crate::updater::relay::pump(&app);
        let queue = app.state::<OpenEventQueue>();
        #[cfg(windows)]
        {
            // The first discovery follows session recovery. Start the idle clock then.
            let service = app.state::<crate::broker::bulk_open::BulkOpenRuntime>().service.clone();
            queue.bulk.attach(service)?;
        }
        queue.list()
    }).await.map_err(|_| "INTERNAL")?
}
#[tauri::command]
pub async fn ack_open_event(
    app: tauri::AppHandle,
    event_id: String,
    accepted: bool,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<OpenEventQueue>().ack(&app.state::<Broker>(), &event_id, accepted)
    })
    .await
    .map_err(|_| "INTERNAL")?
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
pub fn enqueue_stamped(app:&tauri::AppHandle,stamp:crate::broker::bulk_open::IntentStamp,paths:Vec<std::path::PathBuf>){
    // The ingress owns ALL <=256 chunks even when migration is not Ready.
    // Never pass a large count through the old reserve or register_batch path.
    if let Err(code)=app.state::<OpenEventQueue>().bulk.enqueue(stamp,paths){
        // Hard admission failures are discoverable and visible to the main
        // consumer. Soft service capacity keeps the actual paths in ingress.
        eprintln!("QuickFile open input admission: {code}");
    }
    let _ = app.emit_to("main","quickfile:open-events-available",());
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
