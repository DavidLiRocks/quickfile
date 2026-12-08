//! Windows close control coordinates outstanding Explorer opens with process exit.
use crate::{error::ReaderError, failure, windows_instance};
use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{Emitter, Manager};

#[derive(Default)]
pub(super) struct CloseGate {
    pub(super) allowed: AtomicBool,
    requests: Mutex<CloseRequests>,
}

const CANCELLED_CLOSE_LIMIT: usize = 64;

#[derive(Default)]
struct CloseRequests {
    pending: Option<String>,
    cancelled: VecDeque<String>,
    draining: bool,
}

impl CloseGate {
    pub(super) fn with_pending_close<T>(
        &self,
        request_id: &str,
        action: impl FnOnce(uuid::Uuid) -> Result<T, String>,
    ) -> Result<T, String> {
        let requests = self.requests.lock().map_err(|_| "INTERNAL")?;
        if requests.pending.as_deref() != Some(request_id) {
            return Err("TOKEN_EXPIRED".into());
        }
        // Mark the batch before this native close can be resolved.
        action(uuid::Uuid::parse_str(request_id).map_err(|_| "TOKEN_EXPIRED")?)
    }

    pub(super) fn can_reopen_after_cancel(&self, request_id: uuid::Uuid) -> bool {
        let request_id = request_id.to_string();
        self.requests.lock().is_ok_and(|requests| {
            !requests.draining && requests.pending.is_none() && requests.cancelled.contains(&request_id)
        })
    }

    pub(super) fn with_open_admission<T>(&self, admit: impl FnOnce(bool) -> T) -> Option<T> {
        let requests = self.requests.lock().ok()?;
        if requests.draining || self.allowed.load(Ordering::SeqCst) {
            return None;
        }
        Some(admit(requests.pending.is_some()))
    }

    pub(super) fn request(&self) -> Result<String, &'static str> {
        let mut requests = self.requests.lock().map_err(|_| "INTERNAL")?;
        if requests.draining {
            return Err("CLOSE_ALREADY_COMMITTED");
        }
        Ok(requests
            .pending
            .get_or_insert_with(|| uuid::Uuid::new_v4().to_string())
            .clone())
    }

    pub(super) fn finish(&self, request_id: &str, exit: bool) -> Result<(), &'static str> {
        let mut requests = self.requests.lock().map_err(|_| "INTERNAL")?;
        // Only an explicitly recorded cancellation is replayable. It never
        // authorizes exit or consumes a newer pending close request.
        if requests.cancelled.iter().any(|id| id == request_id) {
            return if exit { Err("TOKEN_EXPIRED") } else { Ok(()) };
        }
        if requests.pending.as_deref() != Some(request_id) {
            return Err("TOKEN_EXPIRED");
        }
        requests.pending = None;
        if exit {
            requests.draining = true;
        } else {
            requests.cancelled.push_back(request_id.into());
            if requests.cancelled.len() > CANCELLED_CLOSE_LIMIT {
                requests.cancelled.pop_front();
            }
        }
        Ok(())
    }

    pub(super) fn allow_exit(&self) {
        self.allowed.store(true, Ordering::SeqCst);
    }
}

pub(super) fn request_close(app: &tauri::AppHandle) {
    let state = app.state::<Arc<CloseGate>>();
    if let Ok(id) = state.request() {
        let _ = app.emit_to("main", "quickfile:close-requested", id);
    };
}

#[tauri::command]
pub fn finish_close(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    request_id: String,
    exit: bool,
) -> Result<(), ReaderError> {
    if window.label() != "main" {
        return Err(failure("IPC_PAYLOAD_INVALID".into(), "finish-close"));
    }
    let state = app.state::<Arc<CloseGate>>();
    state.finish(&request_id, exit)
        .map_err(|code| failure(code.into(), "finish-close"))?;
    let forwarding = app.state::<Arc<windows_instance::Forwarding>>();
    if exit {
        let forwarding = forwarding.inner().clone();
        tauri::async_runtime::spawn(async move {
            forwarding.finish_exit().await;
            let exit = app.clone();
            let _ = app.run_on_main_thread(move || {
                exit.state::<Arc<CloseGate>>().allow_exit();
                exit.exit(0);
            });
        });
    } else {
        forwarding.resume_after_cancel()
            .map_err(|code| failure(code, "finish-close"))?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "../../tests/native-02/close_gate_windows.rs"]
mod tests;
