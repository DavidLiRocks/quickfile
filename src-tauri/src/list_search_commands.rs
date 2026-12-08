use crate::broker::{
    list_search::{Envelope, Finish, Push, SearchRequest, SearchService, Target},
    Broker,
};
use tauri::{
    ipc::{Channel, Response},
    Manager, WebviewWindow,
};

fn main_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("FILE_FORBIDDEN".into())
    }
}

#[tauri::command]
pub fn start_list_search(
    window: WebviewWindow,
    request: SearchRequest,
    events: Channel<Envelope>,
) -> Result<(), String> {
    main_only(&window)?;
    window.state::<SearchService>().start(
        window.state::<Broker>().inner().clone(),
        request,
        Box::new(move |event| events.send(event).is_ok()),
    )
}

#[tauri::command]
pub fn append_list_search_targets(
    window: WebviewWindow,
    request_id: u64,
    offset: usize,
    targets: Vec<Target>,
) -> Result<(), String> {
    main_only(&window)?;
    window
        .state::<SearchService>()
        .append_targets(request_id, offset, targets)
}

#[tauri::command]
pub fn cancel_list_search(window: WebviewWindow, request_id: u64) -> Result<(), String> {
    main_only(&window)?;
    if request_id > 9_007_199_254_740_991 {
        return Err("LIST_SEARCH_INVALID".into());
    }
    window.state::<SearchService>().cancel(Some(request_id));
    Ok(())
}

#[tauri::command]
pub async fn read_list_search_pdf(
    window: WebviewWindow,
    request_id: u64,
    lease_id: String,
    offset: u64,
    length: u64,
) -> Result<Response, String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        window
            .state::<SearchService>()
            .read_pdf(
                &window.state::<Broker>(),
                request_id,
                &lease_id,
                offset,
                length,
            )
            .map(Response::new)
    })
    .await
    .map_err(|_| "INTERNAL".to_string())?
}

#[tauri::command]
pub fn push_list_search_pdf_text(
    window: WebviewWindow,
    request_id: u64,
    lease_id: String,
    text: String,
) -> Result<Push, String> {
    main_only(&window)?;
    window
        .state::<SearchService>()
        .push_pdf(&window.state::<Broker>(), request_id, &lease_id, text)
}

#[tauri::command]
pub fn finish_list_search_pdf(
    window: WebviewWindow,
    request_id: u64,
    lease_id: String,
    status: Finish,
) -> Result<Push, String> {
    main_only(&window)?;
    window.state::<SearchService>().finish_pdf(
        &window.state::<Broker>(),
        request_id,
        &lease_id,
        status,
    )
}
