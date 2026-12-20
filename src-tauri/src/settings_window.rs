//! A single non-modal settings window. The reader keeps ownership of all
//! preference writes (including retries and the pending-write exit gate).
use crate::contracts03::{Locale, Theme};
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const LABEL: &str = "settings";
const EVENT: &str = "quickfile:settings-window";
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Clone, Deserialize, Serialize)]
pub struct View {
    id: u64,
    title: String,
    content: serde_json::Value,
}

#[derive(Default)]
pub struct Presenter(Mutex<Option<View>>);

fn require(window: &WebviewWindow, label: &str) -> Result<()> {
    (window.label() == label).then_some(()).ok_or("WINDOW_FORBIDDEN")
}

pub fn dismiss(app: &AppHandle) {
    let dismissed = app.state::<Presenter>().0.lock().unwrap().take();
    if let Some(view) = dismissed {
        let _ = app.emit_to("main", "quickfile:settings-dismissed", view.id);
    }
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.hide();
        let _ = window.emit_to(LABEL, EVENT, ());
    }
}

#[tauri::command]
pub async fn publish_settings_window(
    window: WebviewWindow,
    app: AppHandle,
    view: Option<View>,
    activate: bool,
) -> Result<()> {
    require(&window, "main")?;
    let Some(view) = view else {
        dismiss(&app);
        return Ok(());
    };
    let title_changed = {
        let presenter = app.state::<Presenter>();
        let mut current = presenter.0.lock().unwrap();
        // A late save receipt must never reopen a dismissed window.
        if !activate && current.as_ref().map(|v| v.id) != Some(view.id) {
            return Ok(());
        }
        let changed = current.as_ref().is_none_or(|old| old.title != view.title);
        *current = Some(view.clone());
        changed
    };
    if let Some(existing) = app.get_webview_window(LABEL) {
        if title_changed {
            existing.set_title(&view.title).map_err(|_| "SETTINGS_WINDOW")?;
        }
        return existing.emit_to(LABEL, EVENT, view).map_err(|_| "SETTINGS_WINDOW");
    }
    let builder = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("index.html".into()))
        .title(&view.title)
        .visible(false)
        .focused(false)
        .disable_drag_drop_handler()
        .inner_size(760., 560.)
        .min_inner_size(640., 440.)
        .center();
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        // Align the native controls with the 50pt pane heading.
        .traffic_light_position(tauri::LogicalPosition::new(17., 27.));
    builder.build().map_err(|_| "SETTINGS_WINDOW")?;
    Ok(())
}

#[tauri::command]
pub fn read_settings_window(window: WebviewWindow) -> Result<Option<View>> {
    require(&window, LABEL)?;
    let view = window.state::<Presenter>().0.lock().unwrap().clone();
    Ok(view)
}

// Wait until the local UI has loaded its translation and selected the requested
// pane. Only an explicit open (not a state update) raises the window.
#[tauri::command]
pub fn show_settings_window(window: WebviewWindow, id: u64) -> Result<()> {
    require(&window, LABEL)?;
    if window.state::<Presenter>().0.lock().unwrap().as_ref().map(|v| v.id) != Some(id) {
        return Ok(());
    }
    window.unminimize().and_then(|_| window.show()).and_then(|_| window.set_focus())
        .map_err(|_| "SETTINGS_WINDOW")
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Connection {
    System,
    Direct,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "type", content = "value", rename_all = "camelCase")]
pub enum Action {
    Theme(Theme),
    Locale(Locale),
    Retry,
    AutoUpdate(bool),
    Connection(Connection),
    RetryUpdate,
    RefreshUpdate,
    Share(bool),
    Execute(bool),
    RetryShare,
    RefreshShare,
    Close,
}

#[tauri::command]
pub fn settings_window_action(window: WebviewWindow, app: AppHandle, action: Action) -> Result<()> {
    require(&window, LABEL)?;
    if matches!(action, Action::Close) {
        dismiss(&app);
        return Ok(());
    }
    app.emit_to("main", "quickfile:settings-action", action).map_err(|_| "SETTINGS_WINDOW")
}
