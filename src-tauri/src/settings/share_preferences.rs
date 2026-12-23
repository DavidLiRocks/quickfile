//! Share with preferences use their own file so older settings readers stay compatible.
use super::{
    error, json,
    preference_file::{safe_integer, version_one, PreferenceFile, PreferenceSnapshot},
    Result, SettingsStore,
};
use crate::contracts03::{ContractError, Id};
use serde::{Deserialize, Serialize};

const NAME: &str = "share-preferences-v1.json";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", try_from = "StoredPreferences")]
pub struct SharePreferencesV1 {
    schema_version: u64,
    pub revision: u64,
    pub enabled: bool,
}

// Read the retired switch only from disk. Early builds lacked an opt-in field.
// A missing switch is allowed, but null and non-boolean values are invalid.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StoredPreferences {
    #[serde(deserialize_with = "version_one")]
    schema_version: u64,
    #[serde(deserialize_with = "safe_integer")]
    revision: u64,
    #[serde(default, deserialize_with = "present_bool")]
    enabled: Option<bool>,
    #[serde(
        default,
        deserialize_with = "present_bool",
        rename = "executeImmediately"
    )]
    retired: Option<bool>,
}

fn present_bool<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<bool>, D::Error> {
    bool::deserialize(d).map(Some)
}

impl TryFrom<StoredPreferences> for SharePreferencesV1 {
    type Error = &'static str;

    fn try_from(stored: StoredPreferences) -> std::result::Result<Self, Self::Error> {
        let enabled = stored
            .enabled
            .or(stored.retired.map(|_| false))
            .ok_or("missing sharing preference")?;
        Ok(Self {
            schema_version: stored.schema_version,
            revision: stored.revision,
            enabled,
        })
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WriteSharePreferencesRequest {
    pub operation_id: Id,
    #[serde(deserialize_with = "safe_integer")]
    pub expected_revision: u64,
    pub enabled: bool,
}

impl Default for SharePreferencesV1 {
    fn default() -> Self {
        Self {
            schema_version: 1,
            revision: 0,
            enabled: false,
        }
    }
}

impl PreferenceSnapshot for SharePreferencesV1 {
    type Value = bool;

    fn revision(&self) -> u64 {
        self.revision
    }
    fn value(&self) -> Self::Value {
        self.enabled
    }
    fn changed(self, enabled: Self::Value) -> Self {
        Self {
            revision: self.revision + 1,
            enabled,
            ..self
        }
    }
}

pub(super) fn file() -> PreferenceFile<SharePreferencesV1> {
    PreferenceFile::new(NAME, "share-preferences-read", "SHARE_PREFERENCES_CORRUPT")
}

pub(crate) fn invalid_request() -> ContractError {
    error("IPC_PAYLOAD_INVALID", "share-preferences-write")
}

impl SettingsStore {
    pub fn read_share_preferences(&self) -> Result<SharePreferencesV1> {
        self.with_share_preferences(Ok)
    }

    /// Check the confirmed revision and reserve dispatch inside the callback. Release
    /// the settings lock before any external work. The callback must not acquire it again.
    pub fn with_share_preferences<T>(
        &self,
        reserve: impl FnOnce(SharePreferencesV1) -> Result<T>,
    ) -> Result<T> {
        self.share_preferences.with_current(self, reserve)
    }

    pub fn write_share_preferences(
        &self,
        request: WriteSharePreferencesRequest,
    ) -> Result<SharePreferencesV1> {
        let request: WriteSharePreferencesRequest =
            serde_json::from_value(json(&request)).map_err(|_| invalid_request())?;
        self.share_preferences.write(
            self,
            &request.operation_id,
            request.expected_revision,
            request.enabled,
        )
    }
}

#[cfg(test)]
#[path = "share_preferences_tests.rs"]
mod tests;
