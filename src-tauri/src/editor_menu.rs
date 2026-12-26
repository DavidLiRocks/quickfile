//! The editor owns the selection and editability. Only command ids cross IPC.
use crate::{broker::Broker, settings::messages::message};
use serde::Deserialize;
use tauri::{
    menu::{CheckMenuItem, MenuItem, PredefinedMenuItem, Submenu},
    Manager, Wry,
};

const DEFINITIONS: &str = include_str!("../../src/editor/menu.json");
const FOCUS_MODE: &str = "view-focus-mode";

#[derive(Deserialize)]
struct Definition {
    insert: Vec<Vec<Action>>,
    format: Vec<Vec<Action>>,
    view: Vec<Vec<Action>>,
}
#[derive(Deserialize)]
struct Action {
    id: String,
    label: String,
    key: Option<String>,
    #[serde(rename = "macKey")]
    mac_key: Option<String>,
    #[serde(default)]
    check: bool,
}
impl Action {
    fn is_view(&self) -> bool {
        self.id.starts_with("view-") || self.id.starts_with("zoom-")
    }

    fn shortcut(&self, macos: bool) -> Option<&str> {
        if macos {
            self.mac_key.as_deref().or(self.key.as_deref())
        } else {
            self.key.as_deref()
        }
    }

    fn title(&self, locale: &str) -> String {
        match self.id.strip_prefix("heading-") {
            Some(level) => message(locale, &self.label, &[("level", level)]),
            None => message(locale, &self.label, &[]),
        }
    }
}

enum Item {
    Plain(MenuItem<Wry>),
    Check(CheckMenuItem<Wry>),
}

#[derive(Clone, PartialEq)]
struct FocusModeLabel {
    locale: String,
    active: bool,
}

impl FocusModeLabel {
    fn title(&self) -> String {
        let key = if self.active { "toolbar.exitFullscreen" } else { "toolbar.fullscreen" };
        message(&self.locale, key, &[])
    }
}

pub struct EditorMenus {
    pub reload: MenuItem<Wry>,
    pub find: MenuItem<Wry>,
    pub replace: MenuItem<Wry>,
    pub insert: Submenu<Wry>,
    pub format: Submenu<Wry>,
    pub view: Submenu<Wry>,
    focus_mode: MenuItem<Wry>,
    focus_label: std::sync::Mutex<FocusModeLabel>,
    items: Vec<(Action, Item)>,
}
impl EditorMenus {
    pub fn new(app: &tauri::App, locale: &str) -> tauri::Result<Self> {
        let mut definitions: Definition = serde_json::from_str(DEFINITIONS).expect("valid editor menus");
        if !cfg!(target_os = "macos") {
            definitions.view.retain(|group| !group.iter().all(|a| a.id.starts_with("zoom-")));
        }
        let reload = MenuItem::with_id(
            app,
            "reload",
            message(locale, "common.reload", &[]),
            false,
            Some("CmdOrCtrl+R"),
        )?;
        let find = MenuItem::with_id(
            app,
            "find",
            message(locale, "menu.find", &[]),
            false,
            Some("CmdOrCtrl+F"),
        )?;
        let replace_key = if cfg!(target_os = "macos") {
            "CmdOrCtrl+Alt+F"
        } else {
            "Ctrl+H"
        };
        let replace = MenuItem::with_id(
            app,
            "replace",
            message(locale, "menu.findReplace", &[]),
            false,
            Some(replace_key),
        )?;
        let insert = Submenu::new(app, message(locale, "menu.insert", &[]), true)?;
        let format = Submenu::new(app, message(locale, "menu.format", &[]), true)?;
        let view = Submenu::new(app, message(locale, "menu.view", &[]), true)?;
        let mut items = vec![];
        for (menu, groups) in [
            (&insert, definitions.insert),
            (&format, definitions.format),
            (&view, definitions.view),
        ] {
            for (index, group) in groups.into_iter().enumerate() {
                if index != 0 {
                    menu.append(&PredefinedMenuItem::separator(app)?)?;
                }
                for action in group {
                    let title = action.title(locale);
                    let key = action.shortcut(cfg!(target_os = "macos"));
                    let item = if action.check {
                        let item = CheckMenuItem::with_id(app, &action.id, title, false, false, key)?;
                        menu.append(&item)?;
                        Item::Check(item)
                    } else {
                        let item = MenuItem::with_id(app, &action.id, title, false, key)?;
                        menu.append(&item)?;
                        Item::Plain(item)
                    };
                    items.push((action, item));
                }
            }
        }
        let focus_label = FocusModeLabel { locale: locale.to_owned(), active: false };
        let focus_mode = MenuItem::with_id(app, FOCUS_MODE, focus_label.title(), false, None::<&str>)?;
        view.append(&PredefinedMenuItem::separator(app)?)?;
        view.append(&focus_mode)?;
        Ok(Self {
            reload,
            find,
            replace,
            insert,
            format,
            view,
            focus_mode,
            focus_label: std::sync::Mutex::new(focus_label),
            items,
        })
    }
    fn update_focus_label(&self, update: impl FnOnce(&mut FocusModeLabel) + Send + 'static) {
        // Serialize language and reader state changes on the UI thread.
        let app = self.view.app_handle().clone();
        let _ = self.view.app_handle().run_on_main_thread(move || {
            let menus = app.state::<EditorMenus>();
            let Ok(mut label) = menus.focus_label.lock() else { return };
            let previous = label.clone();
            update(&mut label);
            if *label == previous { return; }
            let title = label.title();
            drop(label);
            let _ = menus.focus_mode.set_text(title);
        });
    }
    pub fn update_locale(&self, locale: &str) {
        let _ = self.reload.set_text(message(locale, "common.reload", &[]));
        let _ = self.find.set_text(message(locale, "menu.find", &[]));
        let _ = self.replace.set_text(message(locale, "menu.findReplace", &[]));
        let _ = self.insert.set_text(message(locale, "menu.insert", &[]));
        let _ = self.format.set_text(message(locale, "menu.format", &[]));
        let _ = self.view.set_text(message(locale, "menu.view", &[]));
        {
            let locale = locale.to_owned();
            self.update_focus_label(move |label| label.locale = locale);
        }
        for (action, item) in &self.items {
            let title = action.title(locale);
            let _ = match item {
                Item::Plain(i) => i.set_text(title),
                Item::Check(i) => i.set_text(title),
            };
        }
    }
    pub fn contains(&self, id: &str) -> bool {
        matches!(id, "reload" | "find" | "replace" | FOCUS_MODE) || self.items.iter().any(|(action, _)| action.id == id)
    }
}

#[tauri::command]
pub fn sync_file_menu(
    window: tauri::WebviewWindow,
    menus: tauri::State<EditorMenus>,
    reload: bool,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("WINDOW_FORBIDDEN".into());
    }
    menus.reload.set_enabled(reload).map_err(|e| e.to_string())
}

// Search is available in previews and PDFs even when the source editor isn't loaded.
#[tauri::command]
pub fn sync_search_menu(
    window: tauri::WebviewWindow,
    menus: tauri::State<EditorMenus>,
    find: bool,
    replace: bool,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("WINDOW_FORBIDDEN".into());
    }
    menus.find.set_enabled(find).map_err(|e| e.to_string())?;
    menus.replace.set_enabled(replace).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn sync_editor_menu(
    window: tauri::WebviewWindow,
    menus: tauri::State<EditorMenus>,
    enabled: Vec<String>,
    checked: Vec<String>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("WINDOW_FORBIDDEN".into());
    }
    for (action, item) in &menus.items {
        if !action.is_view() {
            item.sync(enabled.contains(&action.id), checked.contains(&action.id))?;
        }
    }
    Ok(())
}

// Workspace and window controls publish independently. An omitted command is
// unchanged; a null value disables it and clears any previous checkmark.
#[tauri::command]
pub fn sync_view_menu(
    window: tauri::WebviewWindow,
    menus: tauri::State<EditorMenus>,
    state: std::collections::HashMap<String, Option<bool>>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("WINDOW_FORBIDDEN".into());
    }
    if let Some(&value) = state.get(FOCUS_MODE) {
        menus.focus_mode.set_enabled(value.is_some()).map_err(|e| e.to_string())?;
        menus.update_focus_label(move |label| label.active = value == Some(true));
    }
    for (action, item) in &menus.items {
        if action.is_view() {
            if let Some(value) = state.get(&action.id) {
                item.sync(value.is_some(), *value == Some(true))?;
            }
        }
    }
    Ok(())
}

impl Item {
    fn sync(&self, on: bool, checked: bool) -> Result<(), String> {
        match self {
            Item::Plain(i) => {
                if i.is_enabled().ok() != Some(on) {
                    i.set_enabled(on).map_err(|e| e.to_string())?;
                }
            }
            Item::Check(i) => {
                if i.is_enabled().ok() != Some(on) {
                    i.set_enabled(on).map_err(|e| e.to_string())?;
                }
                // A native click toggles a checkbox even if the edit was a no-op.
                let tick = on && checked;
                if i.is_checked().ok() != Some(tick) {
                    i.set_checked(tick).map_err(|e| e.to_string())?;
                }
            }
        }
        Ok(())
    }
}

#[tauri::command]
pub async fn pick_editor_image(
    window: tauri::WebviewWindow,
    document_id: String,
    registration_id: String,
) -> Result<Option<String>, String> {
    if window.label() != "main" {
        return Err("WINDOW_FORBIDDEN".into());
    }
    let broker = window.state::<Broker>().inner().clone();
    let path = tauri::async_runtime::spawn_blocking(move || {
        broker.reveal_path(&document_id, &registration_id)
    })
    .await
    .map_err(|_| "INTERNAL")??;
    let root = path.parent().ok_or("FILE_FORBIDDEN")?.to_owned();
    let Some(image) = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_directory(&root)
        .add_filter(
            "PNG, JPEG, GIF, WebP, SVG",
            &["png", "jpg", "jpeg", "gif", "webp", "svg"],
        )
        .pick_file()
        .await
    else {
        return Ok(None);
    };
    // Never copy the asset or grant preview access beyond the document root.
    tauri::async_runtime::spawn_blocking(move || {
        let selected = image.path().canonicalize().map_err(|_| "RESOURCE_MISSING")?;
        image_reference(&root, &selected).map(Some)
    })
    .await
    .map_err(|_| "INTERNAL")?
}

fn image_reference(root: &std::path::Path, selected: &std::path::Path) -> Result<String, String> {
    let relative = selected
        .strip_prefix(root)
        .map_err(|_| "RESOURCE_OUTSIDE_ROOT")?;
    let mut segments = vec![];
    for part in relative {
        let name = part.to_str().ok_or("RESOURCE_URL")?;
        if name.contains(['%', ':', '\\']) || name == ".." {
            return Err("RESOURCE_URL".to_owned());
        }
        segments.push(name);
    }
    Ok(segments.join("/"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{collections::HashSet, path::Path};

    #[test]
    fn focus_mode_menu_names_the_next_action_in_the_current_language() {
        let mut label = FocusModeLabel { locale: "en".into(), active: false };
        assert_eq!(label.title(), "Enter Focus Mode");
        label.active = true;
        assert_eq!(label.title(), "Exit Focus Mode");
        label.locale = "zh-Hans".into();
        assert_eq!(label.title(), "退出沉浸阅读模式");
        label.active = false;
        assert_eq!(label.title(), "进入沉浸阅读模式");
    }

    #[test]
    fn commands_are_unique_and_labels_resolve_in_every_language() {
        let menus: Definition = serde_json::from_str(DEFINITIONS).unwrap();
        let mut ids = HashSet::from([FOCUS_MODE]);
        let mut keys = HashSet::new();
        let mut mac_keys = HashSet::from(["CmdOrCtrl+K"]); // Reserved for sidebar search.
        assert!(menus.view.iter().flatten().all(|a| a.is_view() && a.check == a.id.starts_with("view-")));
        for action in menus.insert.iter().chain(&menus.format).chain(&menus.view).flatten() {
            assert!(ids.insert(action.id.as_str()));
            if let Some(key) = action.shortcut(false) {
                assert!(keys.insert(key));
            }
            if let Some(key) = action.shortcut(true) {
                assert!(mac_keys.insert(key));
            }
            for locale in crate::settings::messages::LOCALES {
                assert_ne!(action.title(locale), message(locale, "common.failed", &[]));
            }
        }
    }

    #[test]
    fn mac_view_zoom_shortcuts_are_plain_actions_and_do_not_format_text() {
        let menus: Definition = serde_json::from_str(DEFINITIONS).unwrap();
        let zoom = menus.view.iter().flatten().filter(|a| a.id.starts_with("zoom-"))
            .map(|a| (a.id.as_str(), a.title("zh-Hans"), a.shortcut(true).unwrap()))
            .collect::<Vec<_>>();
        assert_eq!(zoom, [
            ("zoom-in", "放大".to_owned(), "CmdOrCtrl+NumpadAdd"),
            ("zoom-out", "缩小".to_owned(), "CmdOrCtrl+-"),
            ("zoom-reset", "恢复至 100%".to_owned(), "CmdOrCtrl+0"),
        ]);
        let body = menus.format.iter().flatten().find(|a| a.id == "body").unwrap();
        assert_eq!(body.shortcut(true), Some("CmdOrCtrl+Alt+0"));
        assert_eq!(body.shortcut(false), Some("CmdOrCtrl+0"));
    }

    #[test]
    fn english_menu_commands_use_title_case() {
        let menus: Definition = serde_json::from_str(DEFINITIONS).unwrap();
        let actions = menus.insert.iter().chain(&menus.format).chain(&menus.view).flatten();
        let labels = crate::settings::messages::NATIVE_KEYS.into_iter()
            .filter(|key| key.starts_with("menu.") || *key == "update.check")
            .map(|key| crate::settings::messages::native_menu_message("en", key, "ExampleReader"))
            .chain(actions.map(|action| action.title("en")));
        for label in labels {
            for word in label.split_whitespace() {
                let minor = matches!(word, "and" | "or" | "for" | "in" | "to" | "from" | "with" | "the" | "of");
                assert!(minor || !word.starts_with(char::is_lowercase), "{label}");
            }
        }
    }

    #[test]
    fn format_starts_with_source_and_keeps_paragraph_styles_together() {
        let menus: Definition = serde_json::from_str(DEFINITIONS).unwrap();
        let [source] = menus.format[0].as_slice() else { panic!("expected a standalone source command") };
        assert_eq!(source.id, "format-source");
        assert_eq!(source.title("en"), "Format Source");
        assert_eq!(source.key.as_deref(), Some("Alt+Shift+F"));

        let styles = menus.format.iter().find(|group| group[0].id == "body").unwrap();
        assert_eq!(styles[0].title("zh-Hans"), "正文");
        assert!(styles[..7].iter().all(|a| a.check));
        for level in 1..=6 {
            assert_eq!(styles[level].id, format!("heading-{level}"));
            assert!(styles[level].title("en").contains(&level.to_string()));
        }
    }

    #[test]
    fn only_returns_relative_image_names_inside_the_document_folder() {
        let root = Path::new("notes");
        assert_eq!(
            image_reference(root, Path::new("notes/images/一 二.png")).unwrap(),
            "images/一 二.png"
        );
        assert!(image_reference(root, Path::new("notes-other/pic.png")).is_err());
        assert!(image_reference(root, Path::new("notes/../pic.png")).is_err());
    }
}
