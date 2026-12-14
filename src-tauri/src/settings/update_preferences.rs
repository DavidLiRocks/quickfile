//! Update preferences belong to SettingsStore and use its lock and publisher.
use super::{
    error, json,
    preference_file::{safe_integer, version_one, PreferenceFile, PreferenceSnapshot},
    Result, SettingsStore,
};
use crate::contracts03::Id;
use serde::{Deserialize, Serialize};

const NAME: &str = "update-preferences-v1.json";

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

impl Default for UpdatePreferencesV1 {
    fn default() -> Self {
        Self {
            schema_version: 1,
            revision: 0,
            auto_update: true,
        }
    }
}

impl PreferenceSnapshot for UpdatePreferencesV1 {
    type Value = bool;

    fn revision(&self) -> u64 {
        self.revision
    }
    fn value(&self) -> bool {
        self.auto_update
    }
    fn changed(self, enabled: bool) -> Self {
        Self {
            revision: self.revision + 1,
            auto_update: enabled,
            ..self
        }
    }
}

pub(super) fn file() -> PreferenceFile<UpdatePreferencesV1> {
    PreferenceFile::new(
        NAME,
        "update-preferences-read",
        "UPDATE_PREFERENCES_CORRUPT",
    )
}

impl SettingsStore {
    pub fn read_update_preferences(&self) -> Result<UpdatePreferencesV1> {
        self.update_preferences.with_current(self, Ok)
    }

    pub fn write_update_preferences(
        &self,
        request: WriteUpdatePreferencesRequest,
    ) -> Result<UpdatePreferencesV1> {
        let request: WriteUpdatePreferencesRequest = serde_json::from_value(json(&request))
            .map_err(|_| error("IPC_PAYLOAD_INVALID", "update-preferences-write"))?;
        self.update_preferences.write(
            self,
            &request.operation_id,
            request.expected_revision,
            request.auto_update,
        )
    }
}

#[cfg(all(test, target_os = "macos"))]
use super::LIMIT;
#[cfg(all(test, target_os = "macos"))]
#[path = "update_preferences_tests.rs"]
mod tests;
