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
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SharePreferencesV1 {
    #[serde(deserialize_with = "version_one")]
    schema_version: u64,
    #[serde(deserialize_with = "safe_integer")]
    pub revision: u64,
    // Early development builds only persisted the Agent execution preference.
    #[serde(default)]
    pub enabled: bool,
    pub execute_immediately: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WriteSharePreferencesRequest {
    pub operation_id: Id,
    #[serde(deserialize_with = "safe_integer")]
    pub expected_revision: u64,
    pub enabled: bool,
    pub execute_immediately: bool,
}

impl Default for SharePreferencesV1 {
    fn default() -> Self {
        Self {
            schema_version: 1,
            revision: 0,
            enabled: false,
            execute_immediately: true,
        }
    }
}

impl PreferenceSnapshot for SharePreferencesV1 {
    type Value = (bool, bool);

    fn revision(&self) -> u64 {
        self.revision
    }
    fn value(&self) -> Self::Value {
        (self.enabled, self.execute_immediately)
    }
    fn changed(self, (enabled, execute_immediately): Self::Value) -> Self {
        Self {
            revision: self.revision + 1,
            enabled,
            execute_immediately,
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
            (request.enabled, request.execute_immediately),
        )
    }
}

#[cfg(test)]
#[path = "share_preferences_tests.rs"]
mod tests;
