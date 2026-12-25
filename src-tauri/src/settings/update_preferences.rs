//! Update preferences belong to SettingsStore and use its lock and publisher.
use super::{
    error, json,
    preference_file::{safe_integer, version_one, PreferenceFile, PreferenceSnapshot},
    Result, SettingsStore,
};
use crate::contracts03::Id;
use serde::{Deserialize, Serialize};

const NAME: &str = "update-preferences-v1.json";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UpdateConnectionMode {
    #[default]
    System,
    Direct,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdatePreferencesV1 {
    #[serde(deserialize_with = "version_one")]
    schema_version: u64,
    #[serde(deserialize_with = "safe_integer")]
    pub revision: u64,
    pub auto_update: bool,
    #[serde(default)]
    pub connection_mode: UpdateConnectionMode,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WriteUpdatePreferencesRequest {
    pub operation_id: Id,
    #[serde(deserialize_with = "safe_integer")]
    pub expected_revision: u64,
    pub auto_update: bool,
    pub connection_mode: UpdateConnectionMode,
}

impl Default for UpdatePreferencesV1 {
    fn default() -> Self {
        Self {
            schema_version: 1,
            revision: 0,
            auto_update: true,
            connection_mode: UpdateConnectionMode::System,
        }
    }
}

impl PreferenceSnapshot for UpdatePreferencesV1 {
    type Value = (bool, UpdateConnectionMode);

    fn revision(&self) -> u64 {
        self.revision
    }
    fn value(&self) -> Self::Value {
        (self.auto_update, self.connection_mode)
    }
    fn changed(self, (auto_update, connection_mode): Self::Value) -> Self {
        Self {
            revision: self.revision + 1,
            auto_update,
            connection_mode,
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
            (request.auto_update, request.connection_mode),
        )
    }
}

// A reminder is not a general preference. Saving it must never advance the
// revision used by the settings dialog or the exit commit proof.
const REMINDER: &str = "update-reminder-v1.json";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub enum UpdateReminder {
    Skip { version: String },
    Later { version: String, until: u64 },
}

impl UpdateReminder {
    pub fn suppresses(&self, candidate: &str, now: u64) -> bool {
        match self {
            Self::Skip { version } => version == candidate,
            Self::Later { version, until } => version == candidate && now < *until,
        }
    }
}

impl SettingsStore {
    pub fn update_reminder(&self) -> Option<UpdateReminder> {
        let bytes = super::read_private(&self.root.join(REMINDER)).ok()?;
        serde_json::from_slice(&bytes).ok()
    }

    pub fn save_update_reminder(
        &self,
        reminder: &UpdateReminder,
    ) -> std::result::Result<(), &'static str> {
        let _disk = self.lock_disk().map_err(|_| "UPDATE_REMINDER_FAILED")?;
        self.publish(REMINDER, reminder)
            .map_err(|_| "UPDATE_REMINDER_FAILED")
    }
}

#[cfg(all(test, target_os = "macos"))]
use super::LIMIT;
#[cfg(all(test, target_os = "macos"))]
#[path = "update_preferences_tests.rs"]
mod tests;
