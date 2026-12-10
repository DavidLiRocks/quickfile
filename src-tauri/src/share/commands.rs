//! Local main-WebView commands. The raw body lets us reject unknown envelope keys.
use super::{contracts::*, ShareService};
use crate::broker::Broker;
use serde::Deserialize;
use std::sync::Arc;
use tauri::{
    ipc::{InvokeBody, Request},
    AppHandle, Manager, WebviewWindow,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope<T> {
    request: T,
}

fn decode<'a, T: Deserialize<'a>>(label: &str, body: &'a InvokeBody) -> Result<T, ShareFailure> {
    if label != "main" {
        return Err(ShareErrorCode::OperationForbidden.into());
    }
    let InvokeBody::Json(value) = body else {
        return Err(ShareErrorCode::IpcPayloadInvalid.into());
    };
    Envelope::deserialize(value)
        .map(|value| value.request)
        .map_err(|_| ShareErrorCode::IpcPayloadInvalid.into())
}

async fn blocking<T: Send + 'static>(
    app: AppHandle,
    label: String,
    run: impl FnOnce(&Arc<ShareService>, &Broker, &str) -> Result<T, ShareFailure> + Send + 'static,
) -> Result<T, ShareFailure> {
    let service = app.state::<Arc<ShareService>>().inner().clone();
    let broker = app.state::<Broker>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || run(&service, &broker, &label))
        .await
        .map_err(|_| ShareErrorCode::Internal)?
}

#[tauri::command]
pub(crate) async fn discover_share_targets(
    app: AppHandle,
    window: WebviewWindow,
    request: Request<'_>,
) -> Result<ShareDiscovery, ShareFailure> {
    let label = window.label();
    let request = decode(label, request.body())?;
    blocking(app, label.into(), move |service, _, _| {
        Ok(service.discover(request))
    })
    .await
}

#[tauri::command]
pub(crate) async fn prepare_share(
    app: AppHandle,
    window: WebviewWindow,
    request: Request<'_>,
) -> Result<SharePlan, ShareFailure> {
    let label = window.label();
    let request = decode(label, request.body())?;
    blocking(app, label.into(), move |service, broker, owner| {
        service.prepare(owner, broker, request)
    })
    .await
}

#[tauri::command]
pub(crate) async fn submit_share(
    app: AppHandle,
    window: WebviewWindow,
    request: Request<'_>,
) -> Result<ShareReceipt, ShareFailure> {
    let label = window.label();
    let request: SubmitShareRequest = decode(label, request.body())?;
    if request.action == ShareAction::MessageCompose && request.source_base_version.is_some() {
        return Err(ShareErrorCode::IpcPayloadInvalid.into());
    }
    blocking(app, label.into(), move |service, broker, owner| {
        service.submit(owner, broker, request)
    })
    .await
}

#[tauri::command]
pub(crate) async fn get_share_status(
    app: AppHandle,
    window: WebviewWindow,
    request: Request<'_>,
) -> Result<ShareReceipt, ShareFailure> {
    let label = window.label();
    let request = decode(label, request.body())?;
    blocking(app, label.into(), move |service, _, owner| {
        service.status(owner, request)
    })
    .await
}

#[tauri::command]
pub(crate) async fn share_agent_read_result(
    app: AppHandle,
    window: WebviewWindow,
    request: Request<'_>,
) -> Result<String, ShareFailure> {
    let label = window.label();
    let request: ShareAgentResultRequest = decode(label, request.body())?;
    blocking(app, label.into(), move |service, _, owner| {
        service.read_agent_result(owner, &request.result_token)
    })
    .await
}

#[tauri::command]
pub(crate) async fn share_agent_release_result(
    app: AppHandle,
    window: WebviewWindow,
    request: Request<'_>,
) -> Result<(), ShareFailure> {
    let label = window.label();
    let request: ShareAgentResultRequest = decode(label, request.body())?;
    blocking(app, label.into(), move |service, _, owner| {
        service.release_agent_result(owner, &request.result_token)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn share_ipc_requires_main_and_one_request_envelope() {
        let request = serde_json::json!({"scanId": "b3b8a5b9-a40c-4385-977c-1a91a14f6120"});
        let valid = InvokeBody::Json(serde_json::json!({"request": request}));
        assert!(decode::<DiscoverShareRequest>("main", &valid).is_ok());
        assert_eq!(
            decode::<DiscoverShareRequest>("html-preview", &valid)
                .unwrap_err()
                .code,
            ShareErrorCode::OperationForbidden,
        );
        let unexpected =
            InvokeBody::Json(serde_json::json!({"request": request, "path": "/private"}));
        assert_eq!(
            decode::<DiscoverShareRequest>("main", &unexpected)
                .unwrap_err()
                .code,
            ShareErrorCode::IpcPayloadInvalid,
        );
    }
}
