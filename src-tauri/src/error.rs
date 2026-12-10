use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReaderError {
    pub code: String,
    pub scope: String,
    pub message_key: String,
    pub retryable: bool,
    pub operation_id: String,
}

impl ReaderError {
    pub fn new(code: &str, scope: &str, operation: &str) -> Self {
        Self {
            code: code.into(),
            scope: scope.into(),
            message_key: if code == "SAVE_SHARING_VIOLATION" {
                "error.file_in_use".into()
            } else {
                format!("error.{}", code.to_ascii_lowercase())
            },
            retryable: matches!(
                code,
                "FILE_NOT_FOUND"
                    | "FILE_FORBIDDEN"
                    | "FILE_CHANGED"
                    | "SESSION_WRITE_FAILED"
                    | "FILE_HANDLE_LIMIT"
                    | "FD_BUDGET_UNAVAILABLE"
                    | "SAVE_SHARING_VIOLATION"
                    | "FILE_IN_USE"
            ),
            operation_id: operation.into(),
        }
    }
}

pub fn file_handle_limit(error: &std::io::Error) -> bool {
    #[cfg(unix)]
    return matches!(
        error.raw_os_error(),
        Some(libc::EMFILE) | Some(libc::ENFILE)
    );
    #[cfg(windows)]
    return error.raw_os_error() == Some(windows_sys::Win32::Foundation::ERROR_TOO_MANY_OPEN_FILES as i32);
}

pub fn file_access_error(error: &std::io::Error) -> Option<&'static str> {
    #[cfg(windows)]
    if windows_sharing_violation(error) {
        return Some("FILE_IN_USE");
    }
    file_handle_limit(error).then_some("FILE_HANDLE_LIMIT")
}

pub fn io_code(error: &std::io::Error, missing: &'static str) -> String {
    if let Some(code) = file_access_error(error) {
        return code.into();
    }
    match error.kind() {
        std::io::ErrorKind::NotFound => missing.into(),
        std::io::ErrorKind::PermissionDenied => "FILE_FORBIDDEN".into(),
        _ => "FILE_FORBIDDEN".into(),
    }
}

#[cfg(windows)]
pub fn windows_sharing_violation(error: &std::io::Error) -> bool {
    use windows_sys::Win32::Foundation::{
        ERROR_LOCK_VIOLATION, ERROR_SHARING_VIOLATION, ERROR_TRANSACTIONAL_CONFLICT,
    };
    matches!(
        error.raw_os_error().map(|code| code as u32),
        Some(ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION | ERROR_TRANSACTIONAL_CONFLICT)
    )
}
