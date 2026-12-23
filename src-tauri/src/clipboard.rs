//! Copy the original file using a registered document, never a display path.
use crate::{broker::Broker, error::ReaderError};
use tauri::Manager;

#[cfg(target_os = "macos")]
use objc2_app_kit::NSPasteboard;

#[cfg(target_os = "macos")]
#[derive(Debug, PartialEq)]
pub(crate) enum PasteboardError {
    Changed,
    Unavailable,
}

#[cfg(target_os = "macos")]
pub(crate) fn write_file_url(
    board: &NSPasteboard,
    expected: isize,
    path: &std::path::Path,
) -> Result<isize, PasteboardError> {
    use objc2::runtime::ProtocolObject;
    use objc2_app_kit::NSPasteboardContentsOptions;
    use objc2_foundation::{NSArray, NSURL};

    let url = NSURL::from_file_path(path).ok_or(PasteboardError::Unavailable)?;
    let items = NSArray::from_slice(&[ProtocolObject::from_ref(&*url)]);
    if board.changeCount() != expected {
        return Err(PasteboardError::Changed);
    }
    let generation =
        board.prepareForNewContentsWithOptions(NSPasteboardContentsOptions::CurrentHostOnly);
    if !board.writeObjects(&items) || board.changeCount() != generation {
        return Err(PasteboardError::Unavailable);
    }
    Ok(generation)
}

#[tauri::command]
pub async fn copy_document_file(
    window: tauri::WebviewWindow,
    document_id: String,
    registration_id: String,
) -> Result<(), ReaderError> {
    #[cfg(target_os = "macos")]
    let expected = NSPasteboard::generalPasteboard().changeCount();
    #[cfg(windows)]
    let expected =
        unsafe { windows_sys::Win32::System::DataExchange::GetClipboardSequenceNumber() };

    tauri::async_runtime::spawn_blocking(move || {
        let path = window
            .state::<Broker>()
            .clipboard_path(&document_id, &registration_id)?;
        #[cfg(target_os = "macos")]
        {
            objc2::rc::autoreleasepool(|_| {
                write_file_url(&NSPasteboard::generalPasteboard(), expected, &path)
                    .map(|_| ())
                    .map_err(|_| String::from("COPY_FAILED"))
            })
        }
        #[cfg(windows)]
        {
            let hwnd = window.hwnd().map_err(|_| "COPY_FAILED")?;
            crate::windows_shell::copy_file(hwnd.0, expected, &path)
                .map_err(|_| String::from("COPY_FAILED"))
        }
    })
    .await
    .map_err(|_| ReaderError::new("INTERNAL", "document", "copy-file"))?
    .map_err(|code| ReaderError::new(&code, "document", "copy-file"))
}
