//! The editor owns the selection and editability. Only command ids cross IPC.
use crate::{broker::Broker, settings::messages::message};
use serde::Deserialize;
use tauri::{
    menu::{CheckMenuItem, MenuItem, PredefinedMenuItem, Submenu},
    Manager, Wry,
};

const DEFINITIONS: &str = include_str!("../../src/editor/menu.json");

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
    #[serde(default)]
    check: bool,
}
impl Action {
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
pub struct EditorMenus {
    pub reload: MenuItem<Wry>,
    pub find: MenuItem<Wry>,
    pub replace: MenuItem<Wry>,
    pub insert: Submenu<Wry>,
    pub format: Submenu<Wry>,
    pub view: Submenu<Wry>,
    items: Vec<(Action, Item)>,
}
impl EditorMenus {
    pub fn new(app: &tauri::App, locale: &str) -> tauri::Result<Self> {
        let definitions: Definition = serde_json::from_str(DEFINITIONS).expect("valid editor menus");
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
                    let key = action.key.as_ref().map(|key| format!("CmdOrCtrl+{key}"));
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
        view.append(&PredefinedMenuItem::separator(app)?)?;
        view.append(&PredefinedMenuItem::fullscreen(app, None)?)?;
        Ok(Self {
            reload,
            find,
            replace,
            insert,
            format,
            view,
            items,
        })
    }
    pub fn update_locale(&self, locale: &str) {
        let _ = self.reload.set_text(message(locale, "common.reload", &[]));
        let _ = self.find.set_text(message(locale, "menu.find", &[]));
        let _ = self.replace.set_text(message(locale, "menu.findReplace", &[]));
        let _ = self.insert.set_text(message(locale, "menu.insert", &[]));
        let _ = self.format.set_text(message(locale, "menu.format", &[]));
        let _ = self.view.set_text(message(locale, "menu.view", &[]));
        for (action, item) in &self.items {
            let title = action.title(locale);
            let _ = match item {
                Item::Plain(i) => i.set_text(title),
                Item::Check(i) => i.set_text(title),
            };
        }
    }
    pub fn contains(&self, id: &str) -> bool {
        matches!(id, "reload" | "find" | "replace") || self.items.iter().any(|(action, _)| action.id == id)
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
        if !action.id.starts_with("view-") {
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
    for (action, item) in &menus.items {
        if action.id.starts_with("view-") {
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
    fn commands_are_unique_and_labels_resolve_in_every_language() {
        let menus: Definition = serde_json::from_str(DEFINITIONS).unwrap();
        assert_eq!(menus.format[0].len(), 7);
        assert!(menus.format[0].iter().all(|a| a.check));
        let mut ids = HashSet::new();
        let mut keys = HashSet::new();
        assert!(menus.view.iter().flatten().all(|a| a.check && a.id.starts_with("view-")));
        for action in menus.insert.iter().chain(&menus.format).chain(&menus.view).flatten() {
            assert!(ids.insert(&action.id));
            if let Some(key) = &action.key {
                assert!(keys.insert(key));
            }
            for locale in crate::settings::messages::LOCALES {
                assert_ne!(action.title(locale), message(locale, "common.failed", &[]));
            }
        }
        assert_eq!(menus.format[0][6].title("zh-Hans"), "正文");
        assert!(menus.format[0][0].title("en").contains('1'));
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
