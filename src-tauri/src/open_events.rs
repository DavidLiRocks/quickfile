//! Acknowledged, ordered OS-open envelopes. Wakeups carry no authoritative data.
use crate::{
    broker::{Broker, RegistrationBatch},
    error::io_code,
};
use serde::Serialize;
use std::{
    collections::VecDeque,
    path::{Path, PathBuf},
    sync::Mutex,
};
#[cfg(test)]
use std::collections::HashSet;
#[cfg(test)]
use uuid::Uuid;
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenEnvelope {
    pub event_id: String,
    pub sequence: u64,
    pub origin: String,
    pub batch: RegistrationBatch,
}
struct Slot {
    event_id: String,
    sequence: u64,
    origin: String,
    batch: Option<RegistrationBatch>,
}
#[derive(Default)]
pub struct OpenEventQueue {
    inner: Mutex<Queue>,
    ready: (Mutex<bool>, std::sync::Condvar),
    pub bulk: std::sync::Arc<crate::bulk_ingress::BulkIngress>,
}
#[derive(Default)]
struct Queue {
    #[cfg(test)]
    sequence: u64,
    slots: VecDeque<Slot>,
    acked: VecDeque<String>,
    failures: VecDeque<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingOpens {
    pub events: Vec<OpenEnvelope>,
    pub failures: Vec<String>,
    pub bulk_batches: Vec<crate::contracts03::bulk::BulkProgress>,
}
impl OpenEventQueue {
    pub fn mark_ready(&self) {
        if let Ok(mut ready) = self.ready.0.lock() {
            *ready = true;
            self.ready.1.notify_all();
        }
    }
    #[cfg(test)]
    pub fn wait_ready(&self) -> Result<(), String> {
        let ready = self.ready.0.lock().map_err(|_| "INTERNAL")?;
        let (ready, _) = self
            .ready
            .1
            .wait_timeout_while(ready, std::time::Duration::from_secs(10), |ready| !*ready)
            .map_err(|_| "INTERNAL")?;
        if *ready {
            Ok(())
        } else {
            Err("OPEN_NOT_READY".into())
        }
    }
    #[cfg(any(test, target_os = "macos"))]
    pub fn reject_input(&self) {
        if let Ok(mut queue) = self.inner.lock() {
            if queue.failures.len() < 128 {
                queue.failures.push_back("OPEN_URL_REJECTED".into());
            }
        }
    }
    #[cfg(test)]
    pub fn reserve(&self, origin: &str, count: usize) -> Result<String, String> {
        let mut q = self.inner.lock().map_err(|_| "INTERNAL")?;
        if !matches!(origin, "system" | "drop") {
            return Err("OPEN_ORIGIN".into());
        }
        if count > 256 || q.slots.len() >= 128 {
            if q.failures.len() < 128 {
                q.failures.push_back("OPEN_QUEUE_LIMIT".into());
            }
            return Err("OPEN_QUEUE_LIMIT".into());
        }
        q.sequence = q.sequence.checked_add(1).ok_or("OPEN_QUEUE_LIMIT")?;
        let sequence = q.sequence;
        let id = Uuid::new_v4().to_string();
        q.slots.push_back(Slot {
            event_id: id.clone(),
            sequence,
            origin: origin.into(),
            batch: None,
        });
        Ok(id)
    }
    #[cfg(test)]
    pub fn complete(&self, event_id: &str, batch: RegistrationBatch) -> Result<(), String> {
        let mut q = self.inner.lock().map_err(|_| "INTERNAL")?;
        let slot = q
            .slots
            .iter_mut()
            .find(|s| s.event_id == event_id)
            .ok_or("OPEN_UNKNOWN")?;
        if slot.batch.is_some() {
            return Err("OPEN_COMPLETED".into());
        }
        slot.batch = Some(batch);
        Ok(())
    }
    pub fn list(&self) -> Result<PendingOpens, String> {
        let (bulk_batches, mut bulk_failures) = self.bulk.discover()?;
        let q = self.inner.lock().map_err(|_| "INTERNAL")?;
        Ok(PendingOpens {
            events: q
                .slots
                .iter()
                .take_while(|s| s.batch.is_some())
                .map(|s| OpenEnvelope {
                    event_id: s.event_id.clone(),
                    sequence: s.sequence,
                    origin: s.origin.clone(),
                    batch: s.batch.clone().unwrap(),
                })
                .collect(),
            failures: {
                bulk_failures.extend(q.failures.iter().cloned());
                bulk_failures
            },
            bulk_batches,
        })
    }
    pub fn ack(&self, broker: &Broker, event_id: &str, accepted: bool) -> Result<(), String> {
        let slot = {
            let mut q = self.inner.lock().map_err(|_| "INTERNAL")?;
            if q.acked.iter().any(|id| id == event_id) {
                return Ok(());
            }
            if q.slots
                .front()
                .is_none_or(|s| s.event_id != event_id || s.batch.is_none())
            {
                return Err("OPEN_ACK_ORDER".into());
            }
            let slot = q.slots.pop_front().unwrap();
            q.acked.push_back(event_id.into());
            if q.acked.len() > 128 {
                q.acked.pop_front();
            }
            slot
        };
        if !accepted {
            for success in slot.batch.unwrap().successes {
                broker.release_owned(
                    &success.document.id,
                    Some(&success.document.registration_id),
                );
            }
        }
        Ok(())
    }
    #[cfg(test)]
    pub fn register_paths(broker: &Broker, paths: &[PathBuf]) -> RegistrationBatch {
        // One canonical document per envelope; repeated OS delivery remains visible
        // as another event, so the consumer must deduplicate by document identity.
        let mut seen = HashSet::new();
        let mut batch = RegistrationBatch::default();
        for (input_index, path) in paths.iter().enumerate() {
            if !seen.insert(path.canonicalize().unwrap_or_else(|_| path.clone())) {
                continue;
            }
            match broker.register_document(path) {
                Ok(document) => batch.successes.push(crate::broker::RegistrationSuccess {
                    input_index,
                    document,
                }),
                Err(code) => batch.failures.push(crate::broker::RegistrationFailure {
                    input_index,
                    display_name: path
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned(),
                    error: crate::error::ReaderError::new(&code, "document", "system-open"),
                }),
            }
        }
        batch
    }
}
pub fn local_file_url(url: &url::Url) -> Result<PathBuf, String> {
    if url.scheme() != "file"
        || url
            .host_str()
            .is_some_and(|host| !host.is_empty() && host != "localhost")
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("OPEN_URL_REJECTED".into());
    }
    let path = url.to_file_path().map_err(|_| "OPEN_URL_REJECTED")?;
    if !path.is_absolute() || path.as_os_str().as_encoded_bytes().contains(&0) {
        return Err("OPEN_URL_REJECTED".into());
    }
    Ok(path)
}

pub fn document_path(input: &str) -> Result<PathBuf, String> {
    if input.contains('\0') {
        return Err("OPEN_URL_REJECTED".into());
    }
    let path = Path::new(input);
    let path = if path.is_absolute() {
        path.to_path_buf()
    } else {
        let (scheme, rest) = input.split_once("://").ok_or("OPEN_URL_REJECTED")?;
        let (authority, _) = rest.split_once('/').ok_or("OPEN_URL_REJECTED")?;
        if !scheme.eq_ignore_ascii_case("file")
            || !(authority.is_empty() || authority.eq_ignore_ascii_case("localhost"))
        {
            return Err("OPEN_URL_REJECTED".into());
        }
        local_file_url(&url::Url::parse(input).map_err(|_| "OPEN_URL_REJECTED")?)?
    };
    let real = path.canonicalize().map_err(|error| io_code(&error, "FILE_NOT_FOUND"))?;
    Broker::validate_explicit_document_path(&real)?;
    Ok(real)
}
#[cfg(test)]
#[path = "../../tests/native-02/open_events.rs"]
mod tests;
