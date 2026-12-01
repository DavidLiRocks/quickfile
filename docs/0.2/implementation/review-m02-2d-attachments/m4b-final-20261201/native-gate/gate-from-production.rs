//! Exact production excerpt; generated independently for Rust gate review.
use std::sync::{Mutex, atomic::{AtomicBool, Ordering}};
use std::collections::VecDeque;
#[derive(Default)]
struct CloseGate {
    allowed: AtomicBool,
    requests: Mutex<CloseRequests>,
}

const CANCELLED_CLOSE_LIMIT: usize = 64;

#[derive(Default)]
struct CloseRequests {
    pending: Option<String>,
    cancelled: VecDeque<String>,
}

impl CloseGate {
    fn request(&self) -> Result<String, &'static str> {
        let mut requests = self.requests.lock().map_err(|_| "INTERNAL")?;
        Ok(requests
            .pending
            .get_or_insert_with(|| uuid::Uuid::new_v4().to_string())
            .clone())
    }

    fn finish(&self, request_id: &str, exit: bool) -> Result<(), &'static str> {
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
            self.allowed.store(true, Ordering::SeqCst);
        } else {
            requests.cancelled.push_back(request_id.into());
            if requests.cancelled.len() > CANCELLED_CLOSE_LIMIT {
                requests.cancelled.pop_front();
            }
        }
        Ok(())
    }
}

include!("gate-tests.rs");
