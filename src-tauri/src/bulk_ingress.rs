//! Native path intents wait here while migration establishes the one real
//! Broker/salt. No registration, filesystem validation or default session writes.
use crate::broker::bulk_open::{
    BulkOpenService, IntentStamp, MAX_INPUTS, MAX_QUEUED_PATH_BYTES,
    MAX_RETAINED_INPUTS, SEGMENT_SIZE,
};
use crate::contracts03::bulk::BulkProgress;
use std::{
    collections::VecDeque,
    path::PathBuf,
    sync::{Arc, Mutex},
};

struct Queued {
    stamp: IntentStamp,
    chunks: Vec<Vec<PathBuf>>,
    bytes: usize,
    held: bool,
}
#[derive(Default)]
struct State {
    pending: VecDeque<Queued>,
    bytes: usize,
    service: Option<Arc<BulkOpenService>>,
    failures: VecDeque<String>,
}
#[derive(Default)]
pub struct BulkIngress {
    state: Mutex<State>,
}
impl BulkIngress {
    pub fn enqueue(&self, stamp: IntentStamp, paths: Vec<PathBuf>) -> Result<(), String> {
        self.enqueue_with_hold(stamp, paths, false)
    }
    pub fn enqueue_with_hold(&self, stamp: IntentStamp, paths: Vec<PathBuf>, held: bool) -> Result<(), String> {
        if paths.is_empty() || paths.len() > MAX_INPUTS {
            return self.reject("BATCH_INPUT_LIMIT");
        }
        let bytes = paths
            .iter()
            .try_fold(0usize, |sum, path| {
                sum.checked_add(path.as_os_str().as_encoded_bytes().len())
            })
            .ok_or("BATCH_CAPACITY")?;
        // Split at the native boundary BEFORE any legacy reserve or validation.
        let mut inputs = paths.into_iter();
        let mut chunks = Vec::new();
        loop {
            let chunk: Vec<_> = inputs.by_ref().take(SEGMENT_SIZE).collect();
            if chunk.is_empty() {
                break;
            }
            chunks.push(chunk);
        }
        let mut state = self.state.lock().map_err(|_| "INTERNAL")?;
        let batches = state
            .service
            .as_ref()
            .map(|service| service.list_batches())
            .transpose()?
            .unwrap_or_default();
        let active = batches
            .iter()
            .filter(|batch| batch.status == "active")
            .count();
        let retained=batches.iter().map(|batch|if batch.status=="active"{batch.total_inputs.0 as usize}else{(batch.accepted_count.0+batch.failed_count.0)as usize}).sum::<usize>();
        let queued = state
            .pending
            .iter()
            .flat_map(|intent| &intent.chunks)
            .map(Vec::len)
            .sum::<usize>();
        let inputs = chunks.iter().map(Vec::len).sum::<usize>();
        if state.pending.len() + active >= 8
            || state.bytes.saturating_add(bytes) > MAX_QUEUED_PATH_BYTES
            || retained.saturating_add(queued).saturating_add(inputs) > MAX_RETAINED_INPUTS
        {
            if state.failures.len() < 128 {
                state.failures.push_back("BATCH_CAPACITY".into());
            }
            return Err("BATCH_CAPACITY".into());
        }
        state.bytes += bytes;
        state.pending.push_back(Queued {
            stamp,
            chunks,
            bytes,
            held,
        });
        Self::drain(&mut state)
    }
    #[cfg(windows)]
    pub fn release_held(&self) -> Result<(), String> {
        let mut state = self.state.lock().map_err(|_| "INTERNAL")?;
        for queued in &mut state.pending {
            queued.held = false;
        }
        Self::drain(&mut state)
    }
    #[cfg(target_os = "macos")]
    /// The relay retains its own durable input while capacity is busy.
    pub fn admit_relay(&self, stamp: IntentStamp, paths: Vec<PathBuf>) -> Result<(), String> {
        let mut state = self.state.lock().map_err(|_| "INTERNAL")?;
        Self::drain(&mut state)?;
        let Some(service) = &state.service else { return Err("BATCH_CAPACITY".into()); };
        if !state.pending.is_empty() { return Err("BATCH_CAPACITY".into()); }
        service.begin(stamp, paths).map(|_| ())
    }
    pub fn attach(&self, service: Arc<BulkOpenService>) -> Result<(), String> {
        let mut state = self.state.lock().map_err(|_| "INTERNAL")?;
        if let Some(attached) = &state.service {
            return if Arc::ptr_eq(attached, &service) {
                Ok(())
            } else {
                Err("BULK_ALREADY_READY".into())
            };
        }
        state.service = Some(service);
        Self::drain(&mut state)
    }
    fn drain(state: &mut State) -> Result<(), String> {
        let Some(service) = state.service.as_ref() else {
            return Ok(());
        };
        while let Some(queued) = state.pending.front() {
            if queued.held {
                break;
            }
            // begin only reserves bounded metadata, never reads disk. Keep ALL
            // chunks and the original clock stamp if service capacity is busy.
            let paths = queued.chunks.iter().flatten().cloned().collect();
            match service.defer(queued.stamp.clone(), paths) {
                Ok(_) => {
                    let queued = state.pending.pop_front().ok_or("INTERNAL")?;
                    state.bytes -= queued.bytes;
                }
                Err(code) if code == "BATCH_CAPACITY" => break,
                Err(code) => {
                    let queued = state.pending.pop_front().ok_or("INTERNAL")?;
                    state.bytes -= queued.bytes;
                    #[cfg(windows)]
                    if let Some(delivery) = &queued.stamp.delivery {
                        delivery.rejected();
                    }
                    if state.failures.len() < 128 {
                        state.failures.push_back(code);
                    }
                }
            }
        }
        Ok(())
    }
    pub fn discover(&self) -> Result<(Vec<BulkProgress>, Vec<String>), String> {
        let mut state = self.state.lock().map_err(|_| "INTERNAL")?;
        Self::drain(&mut state)?;
        Ok((
            state
                .service
                .as_ref()
                .map(|service| service.list_batches())
                .transpose()?
                .unwrap_or_default(),
            state.failures.iter().cloned().collect(),
        ))
    }
    pub fn reject(&self, code: &str) -> Result<(), String> {
        let mut state = self.state.lock().map_err(|_| "INTERNAL")?;
        if state.failures.len() < 128 {
            state.failures.push_back(code.into());
        }
        Err(code.into())
    }
    #[cfg(test)]
    pub fn pending_layout(&self) -> Vec<Vec<usize>> {
        self.state
            .lock()
            .unwrap()
            .pending
            .iter()
            .map(|intent| intent.chunks.iter().map(Vec::len).collect())
            .collect()
    }
}
