//! No frontend paths, arbitrary IO or preview-to-page action bridge.
use crate::{broker::{Broker, RegisteredDto}, preview_history::{PreviewEvent, PreviewHistory}, session::SessionStore};
use tauri::Manager;
fn main_only(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() == "main" { Ok(()) } else { Err("OPERATION_FORBIDDEN".into()) }
}
#[tauri::command]
pub async fn next_preview_history(app: tauri::AppHandle, window: tauri::WebviewWindow) -> Result<Option<PreviewEvent>, String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || app.state::<PreviewHistory>().next(app.state::<Broker>().inner())).await.map_err(|_| "INTERNAL")?
}
#[tauri::command]
pub async fn claim_preview_history(app: tauri::AppHandle, window: tauri::WebviewWindow, event_id: String) -> Result<RegisteredDto, String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || app.state::<PreviewHistory>().claim(app.state::<Broker>().inner(), &event_id, &app.state::<crate::broker::bulk_open::BulkOpenRuntime>().registration)).await.map_err(|_| "INTERNAL")?
}
#[tauri::command]
pub async fn ack_preview_history(app: tauri::AppHandle, window: tauri::WebviewWindow, event_id: String) -> Result<(), String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        if !app.state::<SessionStore>().has_preview_receipt(&event_id) { return Err("SESSION_REVISION".into()); }
        app.state::<PreviewHistory>().ack(&event_id)
    }).await.map_err(|_| "INTERNAL")?
}
