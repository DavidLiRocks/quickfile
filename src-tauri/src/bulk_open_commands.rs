//! Only main can query or mutate a batch. Worker dispatch keeps native FS/locks
//! off the WK/UI event loop. No command accepts filesystem paths or stage tokens.
use crate::{
    bulk_retirement::{RetireOpenBatch,RetireReply},
    broker::bulk_open::BulkOpenRuntime,
    contracts03::bulk::{BulkAck, BulkProgress, BulkSegment, CancelBatch},
    error::ReaderError,
};
fn main_window(window: &tauri::WebviewWindow) -> Result<(), ReaderError> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err(ReaderError::new(
            "WINDOW_FORBIDDEN",
            "document",
            "bulk-open",
        ))
    }
}
#[tauri::command]
pub async fn retire_open_batch(window:tauri::WebviewWindow,app:tauri::AppHandle,request:RetireOpenBatch)->Result<RetireReply,ReaderError>{
    use tauri::{Manager,Emitter};
    main_window(&window)?;
    tauri::async_runtime::spawn_blocking(move||{
        let(revision,refs)=app.state::<crate::session::SessionStore>().committed_bulk_publication(request.committed_revision.0).map_err(|code|ReaderError::new(&code,"session","bulk-retire"))?;
        app.state::<BulkOpenRuntime>().service.record_session_commit(revision,&refs).map_err(|code|ReaderError::new(&code,"session","bulk-retire"))?;
        let reply=app.state::<BulkOpenRuntime>().service.retire(request,revision,&refs).map_err(|code|ReaderError::new(&code,"document","bulk-retire"))?;
        #[cfg(target_os = "macos")]
        {
            if let Some(relay) = app.try_state::<crate::updater::relay::FinderRelay>() {
                relay.retire(&reply.batch_id.0).map_err(|code|ReaderError::new(code,"document","bulk-retire"))?;
            }
            crate::updater::relay::pump(&app);
        }
        app.state::<crate::open_events::OpenEventQueue>().bulk.discover().map_err(|code|ReaderError::new(&code,"document","bulk-retire"))?;
        let _=app.emit_to("main","quickfile:open-events-available",());
        Ok(reply)
    }).await.map_err(|_|ReaderError::new("INTERNAL","document","bulk-retire"))?
}
#[tauri::command]
pub async fn get_open_batch_segment(
    window: tauri::WebviewWindow,
    runtime: tauri::State<'_, BulkOpenRuntime>,
    batch_id: String,
    segment_index: u64,
) -> Result<BulkSegment, ReaderError> {
    main_window(&window)?;
    let service = runtime.service.clone();
    tauri::async_runtime::spawn_blocking(move || service.get_segment(&batch_id, segment_index))
        .await
        .map_err(|_| ReaderError::new("INTERNAL", "document", "bulk-pull"))?
        .map_err(|code| ReaderError::new(&code, "document", "bulk-pull"))
}
#[tauri::command]
pub async fn ack_open_batch_segment(
    window: tauri::WebviewWindow,
    runtime: tauri::State<'_, BulkOpenRuntime>,
    request: BulkAck,
) -> Result<BulkProgress, ReaderError> {
    main_window(&window)?;
    let service = runtime.service.clone();
    tauri::async_runtime::spawn_blocking(move || service.ack(request))
        .await
        .map_err(|_| ReaderError::new("INTERNAL", "document", "bulk-ack"))?
        .map_err(|code| ReaderError::new(&code, "document", "bulk-ack"))
}
#[tauri::command]
pub async fn cancel_open_batch(
    window: tauri::WebviewWindow,
    runtime: tauri::State<'_, BulkOpenRuntime>,
    request: CancelBatch,
    close_request_id: Option<String>,
) -> Result<BulkProgress, ReaderError> {
    main_window(&window)?;
    let service = runtime.service.clone();
    #[cfg(windows)]
    let close = {
        use tauri::Manager;
        close_request_id.map(|id| {
            let gate = window.state::<std::sync::Arc<crate::CloseGate>>().inner().clone();
            (gate, id)
        })
    };
    #[cfg(not(windows))]
    let _ = close_request_id;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        if let Some((gate, id)) = close {
            return gate.with_pending_close(&id, |token| service.cancel_for_close(request, token));
        }
        service.cancel(request)
    })
    .await
    .map_err(|_| ReaderError::new("INTERNAL", "document", "bulk-cancel"))?
    .map_err(|code| ReaderError::new(&code, "document", "bulk-cancel"))
}
#[tauri::command]
pub async fn get_open_batch_state(
    window: tauri::WebviewWindow,
    runtime: tauri::State<'_, BulkOpenRuntime>,
    batch_id: String,
) -> Result<BulkProgress, ReaderError> {
    main_window(&window)?;
    let service = runtime.service.clone();
    tauri::async_runtime::spawn_blocking(move || service.get_state(&batch_id))
        .await
        .map_err(|_| ReaderError::new("INTERNAL", "document", "bulk-query"))?
        .map_err(|code| ReaderError::new(&code, "document", "bulk-query"))
}
