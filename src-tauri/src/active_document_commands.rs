//! Main-window-only IPC adapter. The service never accepts a frontend path.
use crate::{
    broker::{active_document::contract_error, Broker},
    contracts03::*,
};
use tauri::Manager;
fn main_only(window: &tauri::WebviewWindow) -> Result<(), ContractError> {
    if window.label() != "main" {
        return Err(contract_error("OPERATION_FORBIDDEN", "active-document"));
    }
    Ok(())
}
async fn blocking<T: Send + 'static>(
    app: tauri::AppHandle,
    operation: &str,
    run: impl FnOnce(Broker) -> Result<T, String> + Send + 'static,
) -> Result<T, ContractError> {
    let broker = app.state::<Broker>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || run(broker))
        .await
        .map_err(|_| contract_error("INTERNAL", operation))?
        .map_err(|code| contract_error(&code, operation))
}
#[tauri::command]
pub async fn set_active_watch(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    request: SetActiveWatchRequest,
) -> Result<SetWatchResult, ContractError> {
    main_only(&window)?;
    let operation = request.operation_id.0.clone();
    blocking(app, &operation, move |broker| {
        broker.set_active_watch(request)
    })
    .await
}
#[tauri::command]
pub async fn get_active_watch_state(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<WatchControlState, ContractError> {
    main_only(&window)?;
    blocking(app, "watch-state", |broker| broker.get_active_watch_state()).await
}
#[tauri::command]
pub async fn probe_active_document(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    request: ProbeRequest,
) -> Result<ProbeResult, ContractError> {
    main_only(&window)?;
    let operation = request.request_id.0.clone();
    blocking(app, &operation, move |broker| {
        broker.probe_active_document(request)
    })
    .await
}
#[tauri::command]
pub async fn adopt_document_probe(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    request: AdoptProbeRequest,
) -> Result<AdoptProbeResult, ContractError> {
    main_only(&window)?;
    let operation = request.operation_id.0.clone();
    blocking(app, &operation, move |broker| {
        broker.adopt_document_probe(request)
    })
    .await
}
#[tauri::command]
pub async fn release_document_probe(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    request: ReleaseProbeRequest,
) -> Result<ProbeOperationResult, ContractError> {
    main_only(&window)?;
    let operation = request.operation_id.0.clone();
    blocking(app, &operation, move |broker| {
        broker.release_document_probe(request)
    })
    .await
}
#[tauri::command]
pub async fn get_document_probe_result(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    request: OperationQuery,
) -> Result<ProbeOperationResult, ContractError> {
    main_only(&window)?;
    let operation = request.operation_id.0.clone();
    blocking(app, &operation, move |broker| {
        broker.get_document_probe_result(request)
    })
    .await
}
#[tauri::command]
pub async fn transfer_text_baseline(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    request: TransferBaselineRequest,
) -> Result<TransferBaselineResult, ContractError> {
    main_only(&window)?;
    let operation = request.operation_id.0.clone();
    blocking(app, &operation, move |broker| {
        broker.transfer_text_baseline_v03(request)
    })
    .await
}
#[tauri::command]
pub async fn get_text_baseline_transfer_result(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    request: OperationQuery,
) -> Result<TransferBaselineResult, ContractError> {
    main_only(&window)?;
    let operation = request.operation_id.0.clone();
    blocking(app, &operation, move |broker| {
        broker.get_text_baseline_transfer_result(request)
    })
    .await
}
#[tauri::command]
pub async fn get_text_baseline_owner(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    request: BaselineOwnerQuery,
) -> Result<BaselineOwnerState, ContractError> {
    main_only(&window)?;
    blocking(app, "baseline-owner", move |broker| {
        broker.get_text_baseline_owner(request)
    })
    .await
}
