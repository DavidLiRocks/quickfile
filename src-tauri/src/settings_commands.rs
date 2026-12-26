//! Main-window settings adapter and native environment. No external processes.
use crate::{contracts03::*, settings::SettingsStore};
use crate::settings::share_preferences::{invalid_request, SharePreferencesV1, WriteSharePreferencesRequest};
#[cfg(target_os = "macos")]
use crate::settings::update_preferences::{UpdatePreferencesV1, WriteUpdatePreferencesRequest};
use tauri::Manager;
pub(crate) fn error(code: &str, operation: &str) -> ContractError {
    ContractError {
        code: code.into(),
        scope: Scope::Session,
        message_key: format!("error.{}", code.to_ascii_lowercase()),
        retryable: true,
        operation_id: operation.into(),
        detail: None,
    }
}
fn main_only(window: &tauri::WebviewWindow) -> Result<(), ContractError> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err(error("OPERATION_FORBIDDEN", "settings"))
    }
}
pub fn system_languages() -> Vec<String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Globalization::{GetUserPreferredUILanguages, MUI_LANGUAGE_NAME};
        let mut count = 0;
        let mut length = 0;
        let available = unsafe {
            GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &mut count, std::ptr::null_mut(), &mut length)
        };
        if available != 0 && (2..=16_384).contains(&length) {
            let mut names = vec![0; length as usize];
            let read = unsafe {
                GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &mut count, names.as_mut_ptr(), &mut length)
            };
            if read != 0 {
                let languages: Vec<_> = names.split(|&unit| unit == 0)
                    .take_while(|name| !name.is_empty())
                    .take(64)
                    .filter_map(|name| String::from_utf16(name).ok())
                    .collect();
                if !languages.is_empty() {
                    return languages;
                }
            }
        }
    }
    #[cfg(target_os = "macos")]
    unsafe {
        use objc2::{class, msg_send, runtime::AnyObject};
        let values: *mut AnyObject = msg_send![class!(NSLocale), preferredLanguages];
        if values.is_null() {
            return vec!["en".into()];
        }
        let count: usize = msg_send![values, count];
        let mut languages = Vec::new();
        for index in 0..count.min(64) {
            let value: *mut AnyObject = msg_send![values, objectAtIndex: index];
            if value.is_null() {
                continue;
            }
            let text: *const std::ffi::c_char = msg_send![value, UTF8String];
            if !text.is_null() {
                if let Ok(tag) = std::ffi::CStr::from_ptr(text).to_str() {
                    if tag.len() <= 128 {
                        languages.push(tag.into());
                    }
                }
            }
        }
        if !languages.is_empty() {
            return languages;
        }
    }
    vec!["en".into()]
}
pub fn effective_locale(value: &AppSettingsV1) -> String {
    let locale = serde_json::to_value(&value.locale)
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_else(|| "auto".into());
    if locale == "auto" {
        crate::settings::messages::resolve_locale(&system_languages()).into()
    } else {
        locale
    }
}
/// Return button position, never translated button text. Called only from the
/// startup main thread by migration's existing choice loop.
#[cfg(target_os = "macos")]
pub fn startup_choice(title: &str, description: &str, labels: &[String]) -> usize {
    use objc2::{class, msg_send, rc::Retained, runtime::AnyObject};
    use objc2_foundation::NSString;
    unsafe {
        let alert: Retained<AnyObject> = msg_send![class!(NSAlert), new];
        let title = NSString::from_str(title);
        let description = NSString::from_str(description);
        let _: () = msg_send![&*alert, setMessageText: &*title];
        let _: () = msg_send![&*alert, setInformativeText: &*description];
        let _: () = msg_send![&*alert, setAlertStyle: 0_usize];
        for label in labels {
            let label = NSString::from_str(label);
            let _: *mut AnyObject = msg_send![&*alert, addButtonWithTitle: &*label];
        }
        let result: isize = msg_send![&*alert, runModal];
        usize::try_from(result - 1000)
            .ok()
            .filter(|position| *position < labels.len())
            .unwrap_or(labels.len())
    }
}

#[cfg(windows)]
pub fn startup_choice(title: &str, description: &str, labels: &[String]) -> usize {
    use rfd::{MessageButtons, MessageDialog, MessageDialogResult};

    // Tauri's Windows manifest enables Common Controls v6, so RFD uses native
    // task-dialog buttons with these labels. Closing the dialog just exits.
    let buttons = match labels {
        [retry, new_session, quit] => {
            MessageButtons::YesNoCancelCustom(retry.clone(), new_session.clone(), quit.clone())
        }
        [retry, quit] => MessageButtons::OkCancelCustom(retry.clone(), quit.clone()),
        _ => return labels.len(),
    };
    let MessageDialogResult::Custom(selected) = MessageDialog::new()
        .set_title(title)
        .set_description(description)
        .set_buttons(buttons)
        .show()
    else {
        return labels.len();
    };
    // RFD reports the displayed label. Fail closed if labels ever collide.
    let mut matches = labels.iter().enumerate().filter(|(_, label)| *label == &selected);
    match (matches.next(), matches.next()) {
        (Some((index, _)), None) => index,
        _ => labels.len(),
    }
}

pub struct NativeMenuLabels {
    pub items: Vec<(tauri::menu::MenuItem<tauri::Wry>, &'static str)>,
    #[cfg(target_os = "macos")]
    pub predefined_items: [(tauri::menu::PredefinedMenuItem<tauri::Wry>, &'static str); 3],
    pub submenus: Vec<(tauri::menu::Submenu<tauri::Wry>, &'static str)>,
    pub app_name: String,
}
impl NativeMenuLabels {
    pub fn update(&self, locale: &str) {
        let label = |key| crate::settings::messages::native_menu_message(locale, key, &self.app_name);
        for (item, key) in &self.items {
            let _ = item.set_text(label(key));
        }
        #[cfg(target_os = "macos")]
        for (item, key) in &self.predefined_items {
            let _ = item.set_text(label(key));
        }
        for (item, key) in &self.submenus {
            let _ = item.set_text(label(key));
        }
    }
}
#[tauri::command]
pub async fn read_app_settings(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<SettingsReadResult, ContractError> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || app.state::<SettingsStore>().read())
        .await
        .map_err(|_| error("SETTINGS_READ_FAILED", "settings-read"))
}
#[tauri::command]
pub async fn write_app_settings(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    request: WriteSettingsRequest,
) -> Result<AppSettingsV1, ContractError> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let value = app.state::<SettingsStore>().write(request)?;
        if let Some(menu) = app.try_state::<NativeMenuLabels>() {
            menu.update(&effective_locale(&value));
        }
        if let Some(menu) = app.try_state::<crate::editor_menu::EditorMenus>() {
            menu.update_locale(&effective_locale(&value));
        }
        Ok(value)
    })
    .await
    .map_err(|_| error("SETTINGS_WRITE_FAILED", "settings-write"))?
}
#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn read_update_preferences(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<UpdatePreferencesV1, ContractError> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || app.state::<SettingsStore>().read_update_preferences())
        .await
        .map_err(|_| error("SETTINGS_READ_FAILED", "update-preferences-read"))?
}
#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn write_update_preferences(
    future_for: Option<String>,
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    request: serde_json::Value,
) -> Result<UpdatePreferencesV1, ContractError> {
    main_only(&window)?;
    let request: WriteUpdatePreferencesRequest = serde_json::from_value(request)
        .map_err(|_| error("IPC_PAYLOAD_INVALID", "update-preferences-write"))?;
    tauri::async_runtime::spawn_blocking(move || crate::updater::Service::preferences(&app, request, future_for))
        .await
        .map_err(|_| error("SETTINGS_UNCERTAIN", "update-preferences-write"))?
}
#[tauri::command]
pub async fn read_share_preferences(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<SharePreferencesV1, ContractError> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<SettingsStore>().read_share_preferences()
    })
    .await
    .map_err(|_| error("SETTINGS_READ_FAILED", "share-preferences-read"))?
}
#[tauri::command]
pub async fn write_share_preferences(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    request: serde_json::Value,
) -> Result<SharePreferencesV1, ContractError> {
    main_only(&window)?;
    let request: WriteSharePreferencesRequest = serde_json::from_value(request)
        .map_err(|_| invalid_request())?;
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<SettingsStore>().write_share_preferences(request)
    })
    .await
    .map_err(|_| error("SETTINGS_UNCERTAIN", "share-preferences-write"))?
}
#[tauri::command]
pub fn get_system_languages(window: tauri::WebviewWindow) -> Result<Vec<String>, ContractError> {
    main_only(&window)?;
    Ok(system_languages())
}
#[tauri::command]
pub fn show_main_window(
    window: tauri::WebviewWindow,
    theme: Option<Theme>,
) -> Result<Option<String>, ContractError> {
    main_only(&window)?;
    // A focus-only request omits the preference. Auto explicitly releases any override.
    if let Some(theme) = theme {
        let theme = match theme {
            Theme::Auto => None,
            Theme::Light => Some(tauri::Theme::Light),
            Theme::Dark => Some(tauri::Theme::Dark),
        };
        window
            .set_theme(theme)
            .map_err(|_| error("WINDOW_FAILED", "show-window"))?;
    }
    window
        .show()
        .and_then(|_| window.unminimize())
        .and_then(|_| window.set_focus())
        .map_err(|_| error("WINDOW_FAILED", "show-window"))?;
    // The main title bar can abbreviate this user's home without granting
    // the webview general access to the path resolver.
    Ok(window
        .path()
        .home_dir()
        .ok()
        .and_then(|path| path.into_os_string().into_string().ok()))
}
