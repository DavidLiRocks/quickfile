use super::{id, Completion, Identity, Intent, IntentPhase, Result, HISTORY_FILE};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
};

const LIMIT: u64 = 256 * 1024;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct History {
    schema_version: u32,
    pub previous: BTreeMap<String, Identity>,
    pub pending: BTreeMap<String, Intent>,
}

impl History {
    pub fn read(root: &Path) -> Result<Self> {
        match Self::read_file(root) {
            Ok(value) if value.schema_version == 1 => Ok(value),
            Ok(_) => Err("ASSOCIATION_HISTORY_VERSION"),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Self {
                schema_version: 1,
                previous: BTreeMap::new(),
                pending: BTreeMap::new(),
            }),
            Err(_) => Err("ASSOCIATION_HISTORY_UNAVAILABLE"),
        }
    }

    fn read_file(root: &Path) -> std::io::Result<Self> {
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(root.join(HISTORY_FILE))?;
        let metadata = file.metadata()?;
        if !metadata.is_file()
            || metadata.uid() != unsafe { libc::geteuid() }
            || metadata.nlink() != 1
            || metadata.mode() & 0o077 != 0
        {
            return Err(std::io::Error::other("history file is not private"));
        }
        let mut bytes = Vec::new();
        file.take(LIMIT + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > LIMIT {
            return Err(std::io::Error::other("history file exceeds its limit"));
        }
        let mut history: Self = serde_json::from_slice(&bytes)?;
        for intent in history.pending.values_mut() {
            if intent.callback_confirmed && intent.phase == IntentPhase::MayHaveIssued {
                intent.phase = IntentPhase::Completed(Completion::Unconfirmed);
            }
        }
        Ok(history)
    }

    pub fn complete(&mut self, row: &str, operation_id: &str, applied: bool) {
        if self
            .pending
            .get(row)
            .is_none_or(|intent| intent.operation_id != operation_id)
        {
            return;
        }
        let intent = self.pending.remove(row).expect("checked pending operation");
        if let (true, Some(previous)) = (applied, intent.previous) {
            self.previous.insert(row.into(), previous);
        }
    }

    pub fn write(&self, root: &Path) -> std::io::Result<()> {
        // The startup data lock excludes other QuickFile writers for the app-data root.
        let bytes = serde_json::to_vec(self)?;
        if bytes.len() as u64 > LIMIT {
            return Err(std::io::Error::other("history file exceeds its limit"));
        }
        let temporary = root.join(format!(".association-history-{}.tmp", id()));
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(&temporary)?;
        let result = file
            .write_all(&bytes)
            .and_then(|()| file.sync_all())
            .and_then(|()| fs::rename(&temporary, root.join(HISTORY_FILE)))
            .and_then(|()| File::open(root)?.sync_all());
        if result.is_err() {
            let _ = fs::remove_file(temporary);
        }
        result
    }
}
