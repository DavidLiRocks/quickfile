use super::contracts::ShareErrorCode;
use std::{
    sync::{
        atomic::{AtomicUsize, Ordering},
        mpsc, Arc,
    },
    thread,
    time::{Duration, Instant},
};

pub(super) struct Workers {
    active: Arc<AtomicUsize>,
    limit: usize,
}

impl Workers {
    pub(super) fn new(limit: usize) -> Self {
        Self {
            active: Arc::new(AtomicUsize::new(0)),
            limit,
        }
    }

    // Share the count with the original pool, including work from earlier calls.
    pub(super) fn limited_to(&self, limit: usize) -> Self {
        Self {
            active: self.active.clone(),
            limit: self.limit.min(limit),
        }
    }

    pub(super) fn start<T: Send + 'static>(
        &self,
        timeout: Duration,
        run: impl FnOnce(Instant) -> T + Send + 'static,
    ) -> Result<Job<T>, ShareErrorCode> {
        self.active
            .try_update(Ordering::AcqRel, Ordering::Acquire, |active| {
                (active < self.limit).then_some(active + 1)
            })
            .map_err(|_| ShareErrorCode::ShareBusy)?;
        let permit = Permit(self.active.clone());
        let (tx, rx) = mpsc::sync_channel(1);
        let deadline = Instant::now() + timeout;
        thread::Builder::new()
            .name("quickfile-share".into())
            .spawn(move || {
                let value = run(deadline);
                drop(permit);
                let _ = tx.send(value);
            })
            .map_err(|_| ShareErrorCode::Internal)?;
        Ok(Job { rx, deadline })
    }
}

struct Permit(Arc<AtomicUsize>);
impl Drop for Permit {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Release);
    }
}

pub(super) struct Job<T> {
    rx: mpsc::Receiver<T>,
    deadline: Instant,
}

impl<T> Job<T> {
    pub(super) fn wait(self) -> Result<T, ShareErrorCode> {
        self.rx
            .recv_timeout(self.deadline.saturating_duration_since(Instant::now()))
            .map_err(|error| match error {
                mpsc::RecvTimeoutError::Timeout => ShareErrorCode::TargetProbeTimeout,
                mpsc::RecvTimeoutError::Disconnected => ShareErrorCode::Internal,
            })
    }
}
