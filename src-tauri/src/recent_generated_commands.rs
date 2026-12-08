use crate::{
    broker::{
        bulk_open::{BulkOpenRuntime, IntentStamp, Origin},
        recent_generated::{RecentGenerated, RecentGeneratedList},
    },
    contracts03::bulk::BulkProgress,
    error::ReaderError,
};
use tauri::Manager;
use uuid::Uuid;

fn check_window(window: &tauri::WebviewWindow) -> Result<(), ReaderError> {
    if window.label() == "main" {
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
    check_window(&window)?;
    run("list-recent-generated", move || app.state::<RecentGenerated>().list()).await
}

#[tauri::command]
pub async fn choose_recent_generated_directory(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Option<RecentGeneratedList>, ReaderError> {
    check_window(&window)?;
    let Some(picked) = rfd::AsyncFileDialog::new().set_parent(&window).pick_folder().await else {
        return Ok(None);
    };
    run("choose-recent-generated-directory", move || {
        app.state::<RecentGenerated>().choose(picked.path()).map(Some)
    }).await
}

#[tauri::command]
pub async fn remove_recent_generated_directory(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    id: Uuid,
) -> Result<RecentGeneratedList, ReaderError> {
    check_window(&window)?;
    run("remove-recent-generated-directory", move || {
        app.state::<RecentGenerated>().remove(id)
    }).await
}

#[tauri::command]
pub async fn open_recent_generated(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    id: String,
) -> Result<BulkProgress, ReaderError> {
    check_window(&window)?;
    let stamp = IntentStamp::capture(Origin::Picker);
    run("open-recent-generated", move || {
        let candidate = app.state::<RecentGenerated>().candidate(&id)?;
        app.state::<BulkOpenRuntime>().service.begin_recent(stamp, candidate)
    }).await
}
