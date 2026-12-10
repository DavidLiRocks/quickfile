//! Update preferences belong to SettingsStore and use its lock and publisher.
use super::{
    error, future_version_header, json, read_private, Outcome, Receipt, Result, SettingsStore,
    LIMIT, RECEIPT_CAPACITY, RECEIPT_TTL,
};
use crate::contracts03::{Id, MAX_SAFE_INTEGER};
use serde::{de::Error as _, Deserialize, Deserializer, Serialize};
use std::{collections::HashMap, io::ErrorKind, time::Instant};

const NAME: &str = "update-preferences-v1.json";
pub(super) type Receipts = HashMap<String, Receipt<UpdatePreferencesV1>>;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdatePreferencesV1 {
    #[serde(deserialize_with = "version_one")]
    schema_version: u64,
    #[serde(deserialize_with = "safe_integer")]
    pub revision: u64,
    pub auto_update: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WriteUpdatePreferencesRequest {
    pub operation_id: Id,
    #[serde(deserialize_with = "safe_integer")]
    pub expected_revision: u64,
    pub auto_update: bool,
}

fn safe_integer<'de, D: Deserializer<'de>>(d: D) -> std::result::Result<u64, D::Error> {
    let value = f64::deserialize(d)?;
    if value >= 0. && value.fract() == 0. && value <= MAX_SAFE_INTEGER as f64 {
        return Ok(value as u64);
    }
    Err(D::Error::custom("JS safe integer required"))
}

fn version_one<'de, D: Deserializer<'de>>(d: D) -> std::result::Result<u64, D::Error> {
    match safe_integer(d)? {
        1 => Ok(1),
        _ => Err(D::Error::custom("schema version 1 required")),
    }
}

impl SettingsStore {
    /// Use the default only when the preference file is missing.
    pub fn read_update_preferences(&self) -> Result<UpdatePreferencesV1> {
        let operation = "update-preferences-read";
        let mut receipts = self
            .update_receipts
            .lock()
            .map_err(|_| error("SETTINGS_READ_FAILED", operation))?;
        let _disk = self
            .lock_disk()
            .map_err(|_| error("SETTINGS_READ_FAILED", operation))?;
        if receipts
            .values()
            .any(|receipt| matches!(receipt.outcome, Outcome::Uncertain(_)))
        {
            self.sync_dir()
                .map_err(|_| error("SETTINGS_UNCERTAIN", operation))?;
            for receipt in receipts.values_mut() {
                if let Outcome::Uncertain(value) = &receipt.outcome {
                    receipt.outcome = Outcome::Complete(Ok(value.clone()));
                }
            }
        }
        self.load_update_preferences(operation)
    }

    pub fn write_update_preferences(
        &self,
        request: WriteUpdatePreferencesRequest,
    ) -> Result<UpdatePreferencesV1> {
        let request: WriteUpdatePreferencesRequest = serde_json::from_value(json(&request))
            .map_err(|_| error("IPC_PAYLOAD_INVALID", "update-preferences-write"))?;
        let operation = &request.operation_id.0;
        let identity = json(&request);
        let mut receipts = self
            .update_receipts
            .lock()
            .map_err(|_| error("SETTINGS_WRITE_FAILED", operation))?;
        let _disk = self
            .lock_disk()
            .map_err(|_| error("SETTINGS_WRITE_FAILED", operation))?;
        if let Some(receipt) = receipts.get_mut(operation) {
            if receipt.request != identity {
                return Err(error("OPERATION_REUSED", operation));
            }
            if let Outcome::Uncertain(value) = &receipt.outcome {
                self.sync_dir()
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
        let outcome = match self.load_update_preferences(operation) {
            Ok(current) if current.revision != request.expected_revision => {
                Outcome::Complete(Err(error("SETTINGS_REVISION", operation)))
            }
            Ok(current) if current.auto_update == request.auto_update => {
                Outcome::Complete(Ok(current))
            }
            Ok(current) if current.revision == MAX_SAFE_INTEGER => {
                Outcome::Complete(Err(error("SETTINGS_REVISION_EXHAUSTED", operation)))
            }
            Ok(current) => {
                let next = UpdatePreferencesV1 {
                    revision: current.revision + 1,
                    auto_update: request.auto_update,
                    ..current
                };
                match self.publish(NAME, &next) {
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

    fn load_update_preferences(&self, operation: &str) -> Result<UpdatePreferencesV1> {
        let bytes = match read_private(&self.root.join(NAME)) {
            Ok(bytes) => bytes,
            Err(cause) if cause.kind() == ErrorKind::NotFound => {
                return Ok(UpdatePreferencesV1 {
                    schema_version: 1,
                    revision: 0,
                    auto_update: true,
                });
            }
            Err(_) => return Err(error("SETTINGS_READ_FAILED", operation)),
        };
        if bytes.len() as u64 > LIMIT {
            return Err(error("SETTINGS_TOO_LARGE", operation));
        }
        if future_version_header(&bytes) {
            return Err(error("SETTINGS_VERSION", operation));
        }
        serde_json::from_slice(&bytes).map_err(|_| error("UPDATE_PREFERENCES_CORRUPT", operation))
    }
}

#[cfg(all(test, target_os = "macos"))]
#[path = "update_preferences_tests.rs"]
mod tests;
