use crate::{
    broker::{
        bulk_open::{BulkOpenRuntime, IntentStamp, Origin},
        recent_generated::{RecentGenerated, RecentGeneratedDirectory, RecentGeneratedList},
    },
    contracts03::bulk::BulkProgress,
    error::ReaderError,
};
use tauri::Manager;
use uuid::Uuid;

fn check_window(window: &tauri::WebviewWindow, expected: &str) -> Result<(), ReaderError> {
    if window.label() == expected {
        Ok(())
    } else {
        Err(ReaderError::new("WINDOW_FORBIDDEN", "document", "recent-generated"))
    }
}

async fn run<T: Send + 'static>(
    operation: &'static str,
    task: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, ReaderError> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|_| ReaderError::new("INTERNAL", "document", operation))?
        .map_err(|code| ReaderError::new(&code, "document", operation))
}

#[tauri::command]
pub async fn list_recent_generated(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<RecentGeneratedList, ReaderError> {
    check_window(&window, "main")?;
    run("list-recent-generated", move || app.state::<RecentGenerated>().list()).await
}

#[tauri::command]
pub async fn list_recent_generated_directories(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Vec<RecentGeneratedDirectory>, ReaderError> {
    check_window(&window, crate::settings_window::LABEL)?;
    run("list-recent-generated-directories", move || {
        app.state::<RecentGenerated>().list_directories()
    }).await
}

#[tauri::command]
pub async fn add_recent_generated_directory(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Option<Vec<RecentGeneratedDirectory>>, ReaderError> {
    check_window(&window, crate::settings_window::LABEL)?;
    let Some(picked) = rfd::AsyncFileDialog::new().set_parent(&window).pick_folder().await else {
        return Ok(None);
    };
    run("add-recent-generated-directory", move || {
        app.state::<RecentGenerated>().add_directory(picked.path()).map(Some)
    }).await
}

#[tauri::command]
pub async fn delete_recent_generated_directory(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    id: Uuid,
) -> Result<Vec<RecentGeneratedDirectory>, ReaderError> {
    check_window(&window, crate::settings_window::LABEL)?;
    run("delete-recent-generated-directory", move || {
        app.state::<RecentGenerated>().delete_directory(id)
    }).await
}

#[tauri::command]
pub async fn open_recent_generated(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    id: String,
) -> Result<BulkProgress, ReaderError> {
    check_window(&window, "main")?;
    let stamp = IntentStamp::capture(Origin::Picker);
    run("open-recent-generated", move || {
        let candidate = app.state::<RecentGenerated>().candidate(&id)?;
        app.state::<BulkOpenRuntime>().service.begin_recent(stamp, candidate)
    }).await
}
