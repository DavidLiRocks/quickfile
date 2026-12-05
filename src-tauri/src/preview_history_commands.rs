//! No frontend paths, arbitrary IO or preview-to-page action bridge.
#[cfg(target_os = "macos")]
use crate::{broker::Broker, preview_history::PreviewHistory};
use crate::{broker::RegisteredDto, session::SessionStore};
use tauri::Manager;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewEvent {
    pub event_id: String,
    pub document_id: Option<String>,
}

fn main_only(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("OPERATION_FORBIDDEN".into())
    }
}
#[tauri::command]
pub async fn next_preview_history(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Option<PreviewEvent>, String> {
    main_only(&window)?;
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(move || {
            app.state::<PreviewHistory>()
                .next(app.state::<Broker>().inner())
        })
        .await
        .map_err(|_| "INTERNAL")?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Ok(None)
    }
}
#[tauri::command]
pub async fn claim_preview_history(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    event_id: String,
) -> Result<RegisteredDto, String> {
    main_only(&window)?;
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(move || {
            app.state::<PreviewHistory>().claim(
                app.state::<Broker>().inner(),
                &event_id,
                &app.state::<crate::broker::bulk_open::BulkOpenRuntime>()
                    .registration,
            )
        })
        .await
        .map_err(|_| "INTERNAL")?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, event_id);
        Err("FILE_NOT_FOUND".into())
    }
}
#[tauri::command]
pub async fn ack_preview_history(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    event_id: String,
) -> Result<(), String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        if !app.state::<SessionStore>().has_preview_receipt(&event_id) {
            return Err("SESSION_REVISION".into());
        }
        #[cfg(target_os = "macos")]
        {
            app.state::<PreviewHistory>().ack(&event_id)
        }
        #[cfg(not(target_os = "macos"))]
        if crate::session::valid_preview_event_id(&event_id) {
            Ok(())
        } else {
            Err("IPC_PAYLOAD_INVALID".into())
        }
    })
    .await
    .map_err(|_| "INTERNAL")?
}
