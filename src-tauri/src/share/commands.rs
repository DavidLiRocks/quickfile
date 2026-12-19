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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TargetIconRequest {
    target_id: TargetId,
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
        service.with_enabled_share(None, || Ok(()))?;
        Ok(service.discover(request))
    })
    .await
}

// AppKit supplies the exact icon for the verified installed application. The
// non-macOS fallback keeps the command part of the shared IPC surface; the UI
// uses its local share glyph when no platform icon is available.
#[tauri::command]
pub(crate) async fn share_target_icon(
    app: AppHandle,
    window: WebviewWindow,
    request: Request<'_>,
) -> Result<Option<String>, ShareFailure> {
    let request: TargetIconRequest = decode(window.label(), request.body())?;
    #[cfg(target_os = "macos")]
    {
        blocking(app, window.label().into(), move |_, _, _| {
            Ok(crate::share_discovery::target_icon(request.target_id))
        })
        .await
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        let _ = request;
        Ok(None)
    }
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

#[cfg(any(target_os = "macos", test))]
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WeChatSettingsRequest {}

// A synchronous macOS command runs on the main thread. Only check the
// named service here. Discovery and handoff still verify both signatures.
#[cfg(target_os = "macos")]
#[tauri::command]
pub(crate) fn share_wechat_service_available(
    window: WebviewWindow,
    request: Request<'_>,
) -> Result<bool, ShareFailure> {
    let _: WeChatSettingsRequest = decode(window.label(), request.body())?;
    Ok(crate::share_discovery::wechat::service_available())
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub(crate) async fn share_open_wechat_settings(
    window: WebviewWindow,
    request: Request<'_>,
) -> Result<(), ShareFailure> {
    let _: WeChatSettingsRequest = decode(window.label(), request.body())?;
    blocking(
        window.app_handle().clone(),
        window.label().into(),
        |service, _, _| {
            service.with_enabled_share(None, || Ok(()))?;
            crate::share_discovery::wechat::open_settings()
        },
    )
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CodexChatRequest {
    thread_id: uuid::Uuid,
}

#[tauri::command]
pub(crate) async fn share_open_codex_chat(
    window: WebviewWindow,
    request: Request<'_>,
) -> Result<(), ShareFailure> {
    let request: CodexChatRequest = decode(window.label(), request.body())?;
    #[cfg(target_os = "macos")]
    {
        blocking(window.app_handle().clone(), window.label().into(), move |service, _, _| {
            service.with_enabled_share(None, || Ok(()))?;
            open_codex_chat(request.thread_id)
        })
        .await
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = request.thread_id;
        Err(ShareErrorCode::TargetUnsupported.into())
    }
}

#[cfg(target_os = "macos")]
fn open_codex_chat(thread_id: uuid::Uuid) -> Result<(), ShareFailure> {
    use crate::share_discovery::{self, Probe, Route, Target};
    use std::{process::{Command, Stdio}, time::{Duration, Instant}};

    let Probe::Installed(installations) =
        share_discovery::probe(Target::Codex, Instant::now() + Duration::from_secs(1))
    else {
        return Err(ShareErrorCode::TargetNotInstalled.into());
    };
    let app = installations.iter().find(|install| install.route == Route::Desktop)
        .ok_or(ShareErrorCode::TargetNotInstalled)?;
    let status = Command::new("/usr/bin/open")
        .arg("-a")
        .arg(&app.path)
        .arg(format!("codex://threads/{thread_id}"))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|_| ShareErrorCode::TargetRejected)?;
    status.success().then_some(()).ok_or_else(|| ShareErrorCode::TargetRejected.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wechat_settings_is_a_fixed_destination_for_the_main_window_only() {
        let empty = InvokeBody::Json(serde_json::json!({"request": {}}));
        assert!(decode::<WeChatSettingsRequest>("main", &empty).is_ok());
        assert!(decode::<WeChatSettingsRequest>("html-preview", &empty).is_err());
        let custom = InvokeBody::Json(serde_json::json!({"request": {"url": "other"}}));
        assert!(decode::<WeChatSettingsRequest>("main", &custom).is_err());
    }

    #[test]
    fn codex_chat_opening_requires_a_thread_id_and_the_main_window() {
        let request = InvokeBody::Json(serde_json::json!({
            "request": {"threadId": "01910000-1234-7abc-9def-0123456789ab"}
        }));
        assert!(decode::<CodexChatRequest>("main", &request).is_ok());
        assert!(decode::<CodexChatRequest>("html-preview", &request).is_err());
        let request = InvokeBody::Json(serde_json::json!({
            "request": {"threadId": "codex://threads/new?prompt=fixture"}
        }));
        assert!(decode::<CodexChatRequest>("main", &request).is_err());
    }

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
