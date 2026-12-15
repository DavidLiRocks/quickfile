//! One lazy, local-only macOS window. The reader owns decisions, drafts and
//! preferences. The secondary webview only receives display data and sends intents.
use super::{main_window, Result};
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

pub const LABEL: &str = "update";
const EVENT: &str = "quickfile:update-window";

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Presentation {
    id: u64,
    sequence: u64,
    compact: bool,
    title: String,
    dark: bool,
    focus: bool,
    content: serde_json::Value,
}

#[derive(Default)]
pub struct Presenter {
    current: Mutex<Option<Presentation>>,
    shown: Mutex<Option<u64>>,
}

fn update_only(window: &WebviewWindow) -> Result<()> {
    if window.label() == LABEL {
        Ok(())
    } else {
        Err("IPC_PAYLOAD_INVALID")
    }
}

#[tauri::command]
pub async fn publish_update_window(
    window: WebviewWindow,
    app: AppHandle,
    view: Option<Presentation>,
) -> Result<()> {
    main_window(&window)?;
    let presenter = app.state::<Presenter>();
    *presenter.current.lock().unwrap() = view.clone();
    let existing = app.get_webview_window(LABEL);
    let Some(view) = view else {
        *presenter.shown.lock().unwrap() = None;
        if let Some(window) = existing {
            window.hide().map_err(|_| "UPDATE_WINDOW")?;
        }
        return Ok(());
    };
    if let Some(window) = existing {
        return window
            .emit_to(LABEL, EVENT, view)
            .map_err(|_| "UPDATE_WINDOW");
    }
    WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("index.html".into()))
        .title(&view.title)
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(10., 16.))
        .visible(false)
        .focused(false)
        .resizable(false)
        .maximizable(false)
        .closable(!view.compact)
        .disable_drag_drop_handler()
        .inner_size(550., 380.)
        .center()
        .build()
        .map_err(|_| "UPDATE_WINDOW")?;
    Ok(())
}

#[tauri::command]
pub fn read_update_window(window: WebviewWindow, app: AppHandle) -> Result<Option<Presentation>> {
    update_only(&window)?;
    let view = app.state::<Presenter>().current.lock().unwrap().clone();
    Ok(view)
}

// Show only after the new webview has subscribed and laid out the translated
// content. Subsequent progress events must never raise a minimized window.
#[tauri::command]
pub fn layout_update_window(
    window: WebviewWindow,
    app: AppHandle,
    id: u64,
    height: u32,
) -> Result<()> {
    update_only(&window)?;
    let presenter = app.state::<Presenter>();
    let Some(view) = presenter
        .current
        .lock()
        .unwrap()
        .clone()
        .filter(|v| v.id == id)
    else {
        return Ok(());
    };
    let layout = || -> tauri::Result<()> {
        window.set_theme(Some(if view.dark {
            tauri::Theme::Dark
        } else {
            tauri::Theme::Light
        }))?;
        window.set_title(&view.title)?;
        window.set_closable(!view.compact)?;
        window.set_size(LogicalSize::new(
            if view.compact { 412. } else { 550. },
            height.clamp(108, 590) as f64,
        ))?;
        let previous = presenter.shown.lock().unwrap().replace(id);
        if previous.is_none() {
            window.center()?;
        }
        if previous != Some(id) {
            if view.focus {
                window.unminimize()?;
                window.show()?;
                window.set_focus()?;
            } else {
                // Tauri show() calls makeKeyAndOrderFront. A background
                // discovery must not take keyboard focus from the editor.
                let target = window.clone();
                window.run_on_main_thread(move || {
                    if target.state::<Presenter>().shown.lock().unwrap().as_ref() != Some(&id) {
                        return;
                    }
                    if let Ok(ptr) = target.ns_window() {
                        // SAFETY: Tauri owns this live NSWindow on the AppKit thread.
                        unsafe {
                            let ns = &*ptr.cast::<objc2::runtime::AnyObject>();
                            let _: () = objc2::msg_send![ns, orderFront: std::ptr::null::<objc2::runtime::AnyObject>()];
                        }
                    }
                })?;
            }
        }
        Ok(())
    };
    layout().map_err(|_| "UPDATE_WINDOW")
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Close,
    Skip,
    Later,
    Download,
    Cancel,
    Restart,
    Release,
    Check,
    Toggle,
}

#[derive(Clone, Serialize)]
struct Intent {
    id: u64,
    action: Action,
}

#[tauri::command]
pub fn update_window_action(
    window: WebviewWindow,
    app: AppHandle,
    id: u64,
    action: Action,
) -> Result<()> {
    update_only(&window)?;
    app.emit_to("main", "quickfile:update-action", Intent { id, action })
        .map_err(|_| "UPDATE_WINDOW")
}

pub fn close(app: &AppHandle) {
    let view = app.state::<Presenter>().current.lock().unwrap().clone();
    if let Some(view) = view.filter(|v| !v.compact) {
        let _ = app.emit_to(
            "main",
            "quickfile:update-action",
            Intent {
                id: view.id,
                action: Action::Close,
            },
        );
    }
}
