use super::{
    error, future_version_header, json, read_private, Outcome, Receipt, Result, SettingsStore,
    LIMIT, RECEIPT_CAPACITY, RECEIPT_TTL,
};
use crate::contracts03::{Id, MAX_SAFE_INTEGER};
use serde::{de::DeserializeOwned, de::Error as _, Deserialize, Deserializer, Serialize};
use std::{collections::HashMap, io::ErrorKind, sync::Mutex, time::Instant};

pub(super) fn safe_integer<'de, D: Deserializer<'de>>(d: D) -> std::result::Result<u64, D::Error> {
    let value = f64::deserialize(d)?;
    if value >= 0. && value.fract() == 0. && value <= MAX_SAFE_INTEGER as f64 {
        return Ok(value as u64);
    }
    Err(D::Error::custom("JS safe integer required"))
}

pub(super) fn version_one<'de, D: Deserializer<'de>>(d: D) -> std::result::Result<u64, D::Error> {
    match safe_integer(d)? {
        1 => Ok(1),
        _ => Err(D::Error::custom("schema version 1 required")),
    }
}

pub(super) trait PreferenceSnapshot: Clone + Default + Serialize + DeserializeOwned {
    type Value: PartialEq + Serialize;

    fn revision(&self) -> u64;
    fn value(&self) -> Self::Value;
    fn changed(self, value: Self::Value) -> Self;
}

pub(super) struct PreferenceFile<T> {
    name: &'static str,
    read_operation: &'static str,
    corrupt_code: &'static str,
    receipts: Mutex<HashMap<String, Receipt<T>>>,
}

impl<T: PreferenceSnapshot> PreferenceFile<T> {
    pub(super) fn new(
        name: &'static str,
        read_operation: &'static str,
        corrupt_code: &'static str,
    ) -> Self {
        Self {
            name,
            read_operation,
            corrupt_code,
            receipts: Mutex::default(),
        }
    }

    pub(super) fn with_current<R>(
        &self,
        store: &SettingsStore,
        inspect: impl FnOnce(T) -> Result<R>,
    ) -> Result<R> {
        let operation = self.read_operation;
        let mut receipts = self
            .receipts
            .lock()
            .map_err(|_| error("SETTINGS_READ_FAILED", operation))?;
        let _disk = store
            .lock_disk()
            .map_err(|_| error("SETTINGS_READ_FAILED", operation))?;
        if receipts
            .values()
            .any(|receipt| matches!(receipt.outcome, Outcome::Uncertain(_)))
        {
            store
                .sync_dir()
                .map_err(|_| error("SETTINGS_UNCERTAIN", operation))?;
            for receipt in receipts.values_mut() {
                if let Outcome::Uncertain(value) = &receipt.outcome {
                    receipt.outcome = Outcome::Complete(Ok(value.clone()));
                }
            }
        }
        inspect(self.load(store, operation)?)
    }

    pub(super) fn write(
        &self,
        store: &SettingsStore,
        operation_id: &Id,
        expected_revision: u64,
        value: T::Value,
    ) -> Result<T> {
        let operation = &operation_id.0;
        let identity = json(&(expected_revision, &value));
        let mut receipts = self
            .receipts
            .lock()
            .map_err(|_| error("SETTINGS_WRITE_FAILED", operation))?;
        let _disk = store
            .lock_disk()
            .map_err(|_| error("SETTINGS_WRITE_FAILED", operation))?;
        if let Some(receipt) = receipts.get_mut(operation) {
            if receipt.request != identity {
                return Err(error("OPERATION_REUSED", operation));
            }
            if let Outcome::Uncertain(value) = &receipt.outcome {
                store
                    .sync_dir()
                    .map_err(|_| error("SETTINGS_UNCERTAIN", operation))?;
                receipt.outcome = Outcome::Complete(Ok(value.clone()));
            }
            if let Outcome::Complete(result) = &receipt.outcome {
                return result.clone();
            }
        }
        if receipts
            .values()
            .any(|receipt| matches!(receipt.outcome, Outcome::Uncertain(_)))
        {
            return Err(error("SETTINGS_UNCERTAIN", operation));
        }
        receipts.retain(|_, receipt| receipt.at.elapsed() < RECEIPT_TTL);
        if receipts.len() >= RECEIPT_CAPACITY {
            return Err(error("SETTINGS_BUSY", operation));
        }
        let outcome = match self.load(store, operation) {
            Ok(current) if current.revision() != expected_revision => {
                Outcome::Complete(Err(error("SETTINGS_REVISION", operation)))
            }
            Ok(current) if current.value() == value => Outcome::Complete(Ok(current)),
            Ok(current) if current.revision() == MAX_SAFE_INTEGER => {
                Outcome::Complete(Err(error("SETTINGS_REVISION_EXHAUSTED", operation)))
            }
            Ok(current) => {
                let next = current.changed(value);
                match store.publish(self.name, &next) {
                    Ok(()) => Outcome::Complete(Ok(next)),
                    Err(true) => Outcome::Uncertain(next),
                    Err(false) => Outcome::Complete(Err(error("SETTINGS_WRITE_FAILED", operation))),
                }
            }
            Err(cause) => Outcome::Complete(Err(cause)),
        };
        let result = match &outcome {
            Outcome::Complete(result) => result.clone(),
            Outcome::Uncertain(_) => Err(error("SETTINGS_UNCERTAIN", operation)),
        };
        receipts.insert(
            operation.clone(),
            Receipt {
                request: identity,
                at: Instant::now(),
                outcome,
            },
        );
        result
    }

    fn load(&self, store: &SettingsStore, operation: &str) -> Result<T> {
        let bytes = match read_private(&store.root.join(self.name)) {
            Ok(bytes) => bytes,
            Err(cause) if cause.kind() == ErrorKind::NotFound => return Ok(T::default()),
            Err(_) => return Err(error("SETTINGS_READ_FAILED", operation)),
        };
        if bytes.len() as u64 > LIMIT {
            return Err(error("SETTINGS_TOO_LARGE", operation));
        }
        if future_version_header(&bytes) {
            return Err(error("SETTINGS_VERSION", operation));
        }
        serde_json::from_slice(&bytes).map_err(|_| error(self.corrupt_code, operation))
    }
}
