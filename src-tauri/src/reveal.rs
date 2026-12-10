use crate::{broker::Broker, error::ReaderError};
use std::path::Path;
use tauri::Manager;

fn reveal_in_shell(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        // Pass one literal native-authorized path; never interpret display text
        // as a command, URL, or shell argument list. -R opens its parent and selects it.
        let status = std::process::Command::new("/usr/bin/open")
            .args(["-R", "--"])
            .arg(path)
            .status()
            .map_err(|_| "FINDER_OPEN_FAILED")?;
        if status.success() {
            Ok(())
        } else {
            Err("FINDER_OPEN_FAILED".into())
        }
    }
    #[cfg(windows)]
    {
        crate::windows_shell::reveal(path).map_err(|_| "EXPLORER_OPEN_FAILED".into())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = path;
        Err("REVEAL_UNSUPPORTED".into())
    }
}

#[tauri::command]
pub async fn reveal_document(
    app: tauri::AppHandle,
    document_id: String,
    registration_id: String,
) -> Result<(), ReaderError> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = app
            .state::<Broker>()
            .reveal_path(&document_id, &registration_id)?;
        reveal_in_shell(&path)
    })
    .await
    .map_err(|_| ReaderError::new("INTERNAL", "document", "reveal-document"))?
    .map_err(|code| ReaderError::new(&code, "document", "reveal-document"))
}
