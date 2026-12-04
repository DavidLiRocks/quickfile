//! Startup-only, single-direction identity/session migration. All paths are
//! private constants/platform roots; no new filesystem or recovery IPC command.
#[path = "migration_fs.rs"]
mod fsio;
#[path = "migration_records.rs"]
mod records;
use crate::{error::ReaderError, session};
pub(crate) use fsio::StartupLock;
use records::*;
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
const SESSION_LIMIT: usize = 16 * 1024 * 1024;
const SETTINGS_LIMIT: usize = 64 * 1024;
const CONTROL_LIMIT: usize = 64 * 1024;
const TARGETS: [&str; 3] = ["identity-salt-v1", "session-v2.json", "settings-v1.json"];
const JOURNAL: &str = "migration-v1.json";
const INITIALIZATION: &str = "initialization-v1.json";
const CHOICE: &str = "recovery-choice-v1.json";
const RECOVERY_FILES: [&str; 7] = [
    "identity-salt-v1",
    "session-v1.json",
    "session-v2.json",
    "settings-v1.json",
    JOURNAL,
    INITIALIZATION,
    "migration-diagnostic-v1.json",
];
// The only legacy application root. Test bundles never inspect the production root.
const LEGACY_BUNDLE: &str = "dev.fast-file.reader";
type Result<T> = std::result::Result<T, Issue>;
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Issue {
    pub diagnostic: Box<ReaderError>,
    pub stage: String,
    pub can_start_new: bool,
}
impl Issue {
    fn new(code: &str, stage: &str, can_start_new: bool) -> Self {
        let mut diagnostic = ReaderError::new(code, "session", "migration-startup");
        diagnostic.retryable = true;
        Self {
            diagnostic: Box::new(diagnostic),
            stage: stage.into(),
            can_start_new,
        }
    }
    fn io(stage: &str) -> Self {
        Self::new("MIGRATION_IO", stage, true)
    }
    fn from_io(error: &std::io::Error, stage: &str) -> Self {
        let code = if error.kind() == std::io::ErrorKind::PermissionDenied {
            "MIGRATION_PERMISSION"
        } else if matches!(error.kind(), std::io::ErrorKind::StorageFull | std::io::ErrorKind::QuotaExceeded) {
            "MIGRATION_DISK_FULL"
        } else {
            "MIGRATION_IO"
        };
        Self::new(code, stage, true)
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RecoveryAction {
    Retry,
    NewSession,
    Quit,
}
// Tauri creates configured webviews before setup. A native recovery dialog runs
// a nested AppKit loop, so defer the actual app document (and all frontend IPC)
// until the Broker and session stores exist. Queue events remain native-owned.
#[derive(Clone, Default)]
pub(crate) struct StartupNavigation(std::sync::Arc<std::sync::Mutex<NavigationState>>);
#[derive(Default)]
struct NavigationState {
    ready: bool,
    deferred: Option<url::Url>,
}
impl StartupNavigation {
    pub(crate) fn allow(&self, url: &url::Url) -> bool {
        let Ok(mut state) = self.0.lock() else {
            return false;
        };
        if state.ready {
            return true;
        }
        if url.scheme() == "about" && url.path() == "blank" {
            return true;
        }
        let probe = std::sync::atomic::AtomicBool::new(false);
        if !matches!(url.scheme(), "about" | "qf-html")
            && url.host_str() != Some("qf-html.localhost")
            && crate::html_preview::allow_navigation(url, &probe)
        {
            state.deferred.get_or_insert_with(|| url.clone());
        }
        false
    }
    pub(crate) fn finish(&self) -> Option<url::Url> {
        let Ok(mut state) = self.0.lock() else {
            return None;
        };
        state.ready = true;
        state.deferred.take()
    }
}
#[derive(Debug)]
pub(crate) struct Ready {
    pub salt: Vec<u8>,
    pub lock: StartupLock,
}
struct Inputs {
    files: Vec<FileRecord>,
    bytes: Vec<Vec<u8>>,
}
impl Inputs {
    fn get(&self, name: &str) -> Option<&[u8]> {
        self.files
            .iter()
            .position(|f| f.name == name)
            .map(|i| self.bytes[i].as_slice())
    }
}
#[cfg(test)]
type FaultHook = dyn FnMut(&str) -> Result<()>;
struct Service {
    root: PathBuf,
    legacy: Option<PathBuf>,
    lock: StartupLock,
    #[cfg(test)]
    hook: Option<Box<FaultHook>>,
    #[cfg(test)]
    legacy_running_override: bool,
}
impl Service {
    fn open(root: PathBuf, legacy: Option<PathBuf>) -> Result<Self> {
        fsio::ensure_root(&root, true).map_err(|mut issue| {
            issue.can_start_new = false;
            issue
        })?;
        let lock = StartupLock::acquire(&root).map_err(|mut issue| {
            issue.can_start_new = false;
            issue
        })?;
        Ok(Self {
            root,
            legacy,
            lock,
            #[cfg(test)]
            hook: None,
            #[cfg(test)]
            legacy_running_override: false,
        })
    }
    fn point(&mut self, label: &str) -> Result<()> {
        #[cfg(test)]
        if let Some(hook) = self.hook.as_mut() {
            hook(label)?;
        }
        #[cfg(not(test))]
        let _ = label;
        Ok(())
    }
    fn old_running(&self) -> bool {
        #[cfg(test)]
        {
            self.legacy_running_override
        }
        #[cfg(not(test))]
        {
            self.legacy.is_some() && legacy_is_running()
        }
    }
    fn ensure_legacy_stopped(&self) -> Result<()> {
        if self.old_running() {
            Err(Issue::new(
                "MIGRATION_LEGACY_RUNNING",
                "legacy-process",
                false,
            ))
        } else {
            Ok(())
        }
    }
    fn inputs(&self, root: &Path, existing: bool) -> Result<Option<Inputs>> {
        if !fsio::ensure_root(root, false)? {
            return Ok(None);
        }
        let salt = fsio::read(&root.join(TARGETS[0]), 32)?;
        let mut name = "session-v2.json";
        let mut session = fsio::read(&root.join(name), SESSION_LIMIT)?;
        if session.is_none() {
            name = "session-v1.json";
            session = fsio::read(&root.join(name), SESSION_LIMIT)?;
        }
        let settings = if existing {
            fsio::read(&root.join(TARGETS[2]), SETTINGS_LIMIT)?
        } else {
            None
        };
        if salt.is_none() && session.is_none() && settings.is_none() {
            return Ok(None);
        }
        let (Some(salt), Some(session)) = (salt, session) else {
            return Err(Issue::new("MIGRATION_INCOMPLETE", "source-pair", true));
        };
        if salt.len() != 32 {
            return Err(Issue::new("SESSION_CORRUPT", "source-salt", true));
        }
        let mut values = vec![(TARGETS[0], salt), (name, session)];
        if let Some(settings) = settings {
            values.push((TARGETS[2], settings));
        }
        let files = values
            .iter()
            .map(|(name, bytes)| FileRecord {
                name: (*name).into(),
                sha256: sha(bytes),
                bytes: bytes.len(),
            })
            .collect();
        Ok(Some(Inputs {
            files,
            bytes: values.into_iter().map(|(_, bytes)| bytes).collect(),
        }))
    }
    fn payloads(
        &self,
        origin: &Origin,
        input: Option<&Inputs>,
        seed: Option<&str>,
        at: f64,
    ) -> Result<Vec<Vec<u8>>> {
        if let Some(input) = input {
            let salt = input
                .get(TARGETS[0])
                .ok_or_else(|| Issue::new("MIGRATION_INCOMPLETE", "source-salt", true))?;
            let raw = input
                .get("session-v2.json")
                .or_else(|| input.get("session-v1.json"))
                .ok_or_else(|| Issue::new("MIGRATION_INCOMPLETE", "source-session", true))?;
            let validated = session::validate_migration_session(raw, salt, at)
                .map_err(|code| Issue::new(&code, "source-validate", true))?;
            let content = if *origin == Origin::Existing && input.get("session-v2.json").is_some() {
                raw.to_vec()
            } else {
                convert_anchors(&validated)?
            };
            // Validate the converted snapshot as well; conversion never creates capabilities.
            session::validate_migration_session(&content, salt, at)
                .map_err(|code| Issue::new(&code, "converted-validate", true))?;
            let settings = match input.get(TARGETS[2]) {
                Some(bytes) if *origin == Origin::Existing => bytes.to_vec(),
                _ => default_settings()?,
            };
            return Ok(vec![salt.to_vec(), content, settings]);
        }
        let seed = seed.ok_or_else(|| Issue::new("MIGRATION_CORRUPT", "fresh-salt", true))?;
        if !hash(seed) {
            return Err(Issue::new("MIGRATION_CORRUPT", "fresh-salt", true));
        }
        let salt = (0..32)
            .map(|i| {
                u8::from_str_radix(&seed[i * 2..i * 2 + 2], 16)
                    .map_err(|_| Issue::new("MIGRATION_CORRUPT", "fresh-salt", true))
            })
            .collect::<Result<Vec<_>>>()?;
        let content = encode(&session::SessionSnapshot::empty())?;
        session::validate_migration_session(&content, &salt, at)
            .map_err(|code| Issue::new(&code, "fresh-validate", true))?;
        Ok(vec![salt, content, default_settings()?])
    }
    fn plan(&mut self, origin: Origin, input: Option<Inputs>) -> Result<Journal> {
        let at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as f64;
        let seed = if input.is_none() {
            Some(format!(
                "{}{}",
                uuid::Uuid::new_v4().simple(),
                uuid::Uuid::new_v4().simple()
            ))
        } else {
            None
        };
        let payloads = self.payloads(&origin, input.as_ref(), seed.as_deref(), at)?;
        let sources = input.map(|i| i.files).unwrap_or_default();
        let journal = Journal {
            schema_version: 1,
            transaction_id: uuid::Uuid::new_v4().to_string(),
            origin,
            source_digest: sha(&encode(&sources)?),
            sources,
            targets: TARGETS
                .into_iter()
                .zip(&payloads)
                .map(|(name, bytes)| FileRecord {
                    name: name.into(),
                    sha256: sha(bytes),
                    bytes: bytes.len(),
                })
                .collect(),
            phase: Phase::Validated,
            published: 0,
            migration_at: at,
            fresh_salt: seed,
        };
        self.save_journal(&journal, "validated")?;
        Ok(journal)
    }
    fn save_journal(&mut self, journal: &Journal, label: &str) -> Result<()> {
        let target = self.root.join(JOURNAL);
        let previous = fsio::read(&target, CONTROL_LIMIT)?;
        if let Some(bytes) = &previous {
            let existing = decode_journal(bytes)?;
            if existing.transaction_id != journal.transaction_id {
                return Err(Issue::new(
                    "MIGRATION_TARGET_CHANGED",
                    "journal-owner",
                    true,
                ));
            }
        }
        self.point(&format!("before:journal-{label}"))?;
        fsio::replace_control(&target, &encode(journal)?, previous.as_deref())?;
        self.point(&format!("after:journal-{label}"))
    }
    fn source_for(&self, journal: &Journal) -> Result<Option<Inputs>> {
        match journal.origin {
            Origin::Fresh | Origin::NewSession => Ok(None),
            Origin::Migration => {
                self.ensure_legacy_stopped()?;
                let root = self
                    .legacy
                    .as_ref()
                    .ok_or_else(|| Issue::new("MIGRATION_SOURCE_CHANGED", "source-root", true))?;
                let input = self.inputs(root, false)?.ok_or_else(|| {
                    Issue::new("MIGRATION_SOURCE_CHANGED", "source-missing", true)
                })?;
                if sha(&encode(&input.files)?) != journal.source_digest {
                    return Err(Issue::new(
                        "MIGRATION_SOURCE_CHANGED",
                        "source-digest",
                        true,
                    ));
                }
                Ok(Some(input))
            }
            Origin::Existing => {
                let mut files = Vec::new();
                let mut bytes = Vec::new();
                for row in &journal.sources {
                    let content = fsio::read(
                        &self.root.join(&row.name),
                        if row.name == TARGETS[2] {
                            SETTINGS_LIMIT
                        } else {
                            SESSION_LIMIT
                        },
                    )?
                    .ok_or_else(|| {
                        Issue::new("MIGRATION_TARGET_CHANGED", "existing-source", true)
                    })?;
                    if sha(&content) != row.sha256 {
                        return Err(Issue::new(
                            "MIGRATION_TARGET_CHANGED",
                            "existing-source",
                            true,
                        ));
                    }
                    files.push(row.clone());
                    bytes.push(content);
                }
                Ok(Some(Inputs { files, bytes }))
            }
        }
    }
    fn check_source(&self, journal: &Journal) -> Result<()> {
        if journal.origin == Origin::NewSession {
            self.ensure_legacy_stopped()?;
        }
        if matches!(journal.origin, Origin::Migration) {
            self.source_for(journal)?;
        }
        if matches!(journal.origin, Origin::Fresh) {
            self.ensure_legacy_stopped()?;
            if let Some(root) = &self.legacy {
                if self.inputs(root, false)?.is_some() {
                    return Err(Issue::new(
                        "MIGRATION_SOURCE_CHANGED",
                        "late-legacy-source",
                        true,
                    ));
                }
            }
        }
        Ok(())
    }
    fn authoritative(&self, marker: &Initialization) -> Result<Vec<u8>> {
        let salt = fsio::read(&self.root.join(TARGETS[0]), 32)?
            .ok_or_else(|| Issue::new("MIGRATION_INCOMPLETE", "initialized-salt", true))?;
        if salt.len() != 32 || sha(&salt) != marker.files[0].sha256 {
            return Err(Issue::new("SESSION_CORRUPT", "initialized-salt", true));
        }
        let bytes = fsio::read(&self.root.join(TARGETS[1]), SESSION_LIMIT)?
            .ok_or_else(|| Issue::new("MIGRATION_INCOMPLETE", "initialized-session", true))?;
        session::validate_migration_session(&bytes, &salt, 0.0)
            .map_err(|code| Issue::new(&code, "initialized-session", true))?;
        Ok(salt)
    }
    fn choice_state(&self) -> Result<Option<FreshChoice>> {
        fsio::read(&self.root.join(CHOICE), CONTROL_LIMIT)
            .and_then(|bytes| bytes.map(|value| decode_choice(&value)).transpose())
            .map_err(|mut issue| {
                issue.can_start_new = false;
                issue
            })
    }
    fn prepare(&mut self) -> Result<Vec<u8>> {
        let choice = self.choice_state()?;
        if let Some(choice) = choice.as_ref() {
            self.resume_archive(choice.clone())?;
        }
        let raw_journal = fsio::read(&self.root.join(JOURNAL), CONTROL_LIMIT)?;
        let marker = fsio::read(&self.root.join(INITIALIZATION), CONTROL_LIMIT)?
            .map(|b| decode_initialization(&b))
            .transpose()?;
        // Pending journal takes priority over an apparently valid session/marker.
        if let Some(raw) = raw_journal {
            let journal = decode_journal(&raw)?;
            if let Some(marker) = marker {
                if marker.transaction_id != journal.transaction_id
                    || marker.source != journal.origin
                {
                    return Err(Issue::new(
                        "MIGRATION_TARGET_CHANGED",
                        "initialization-owner",
                        true,
                    ));
                }
                let salt = self.authoritative(&marker)?;
                self.finish(journal)?;
                return Ok(salt);
            }
            if journal.phase == Phase::Committed {
                return Err(Issue::new(
                    "MIGRATION_INCOMPLETE",
                    "missing-commit-marker",
                    true,
                ));
            }
            return self.publish(journal);
        }
        if let Some(marker) = marker {
            let salt = self.authoritative(&marker)?;
            self.finish_choice()?;
            return Ok(salt);
        }
        if choice
            .as_ref()
            .is_some_and(|c| c.purpose == RecoveryPurpose::NewSession)
        {
            let journal = self.plan(Origin::NewSession, None)?;
            return self.publish(journal);
        }
        if let Some(input) = self.inputs(&self.root, true)? {
            let journal = self.plan(Origin::Existing, Some(input))?;
            return self.publish(journal);
        }
        self.ensure_legacy_stopped()?;
        if let Some(root) = &self.legacy {
            if let Some(input) = self.inputs(root, false)? {
                let journal = self.plan(Origin::Migration, Some(input))?;
                return self.publish(journal);
            }
        }
        if choice
            .as_ref()
            .is_some_and(|c| c.purpose == RecoveryPurpose::RetryMigration)
        {
            return Err(Issue::new(
                "MIGRATION_SOURCE_CHANGED",
                "retry-source-unavailable",
                true,
            ));
        }
        let journal = self.plan(Origin::Fresh, None)?;
        self.publish(journal)
    }
    fn publish(&mut self, mut journal: Journal) -> Result<Vec<u8>> {
        self.check_source(&journal)?;
        let input = self.source_for(&journal)?;
        let payloads = self.payloads(
            &journal.origin,
            input.as_ref(),
            journal.fresh_salt.as_deref(),
            journal.migration_at,
        )?;
        for (i, bytes) in payloads.iter().enumerate() {
            if bytes.len() != journal.targets[i].bytes || sha(bytes) != journal.targets[i].sha256 {
                return Err(Issue::new(
                    "MIGRATION_SOURCE_CHANGED",
                    "reconstructed-stage",
                    true,
                ));
            }
            let stage = self.stage_path(&journal, i);
            self.point(&format!("before:stage-{i}"))?;
            match fsio::read(
                &stage,
                if i == 2 {
                    SETTINGS_LIMIT
                } else {
                    SESSION_LIMIT
                },
            )? {
                Some(existing) if existing == *bytes => {}
                Some(_) => return Err(Issue::new("MIGRATION_STAGE_CHANGED", "stage-digest", true)),
                None => fsio::stage(&stage, bytes)?,
            }
            self.point(&format!("after:stage-{i}"))?;
        }
        if journal.phase == Phase::Validated {
            journal.phase = Phase::Staged;
        }
        self.save_journal(&journal, "staged")?;
        for (i, bytes) in payloads.iter().enumerate() {
            self.point(&format!("before:publish-{i}"))?;
            self.check_source(&journal)?;
            let target = self.root.join(TARGETS[i]);
            match fsio::read(
                &target,
                if i == 2 {
                    SETTINGS_LIMIT
                } else {
                    SESSION_LIMIT
                },
            )? {
                Some(existing) if existing == *bytes => {}
                Some(_) => {
                    return Err(Issue::new(
                        "MIGRATION_TARGET_CHANGED",
                        "publish-target",
                        true,
                    ))
                }
                None => fsio::create_file(&target, bytes)?,
            }
            self.point(&format!("after:publish-{i}"))?;
            journal.phase = Phase::Publishing;
            journal.published = journal.published.max(i + 1);
            self.save_journal(&journal, &format!("published-{i}"))?;
        }
        self.point("before:initialization")?;
        self.check_source(&journal)?;
        for (i, bytes) in payloads.iter().enumerate() {
            if fsio::read(
                &self.root.join(TARGETS[i]),
                if i == 2 {
                    SETTINGS_LIMIT
                } else {
                    SESSION_LIMIT
                },
            )?
            .as_deref()
                != Some(bytes.as_slice())
            {
                return Err(Issue::new(
                    "MIGRATION_TARGET_CHANGED",
                    "commit-validation",
                    true,
                ));
            }
        }
        let marker = Initialization {
            schema_version: 1,
            transaction_id: journal.transaction_id.clone(),
            source: journal.origin.clone(),
            files: journal.targets.clone(),
        };
        fsio::create_file(&self.root.join(INITIALIZATION), &encode(&marker)?)?;
        self.point("after:initialization")?;
        let salt = self.authoritative(&marker)?;
        self.finish(journal)?;
        Ok(salt)
    }
    fn stage_path(&self, journal: &Journal, index: usize) -> PathBuf {
        self.root.join(format!(
            ".migration-{}-{index}.stage",
            journal.transaction_id
        ))
    }
    fn finish(&mut self, mut journal: Journal) -> Result<()> {
        // The marker is the commit point. Later legitimate writes must not be
        // compared to the initial session/settings digests during journal cleanup.
        journal.phase = Phase::Committed;
        journal.published = 3;
        self.save_journal(&journal, "committed")?;
        let receipt = self.root.join(format!(
            "migration-receipt-v1-{}.json",
            journal.transaction_id
        ));
        let content = encode(&journal)?;
        self.point("before:receipt")?;
        match fsio::read(&receipt, CONTROL_LIMIT)? {
            Some(bytes) if bytes == content => {}
            Some(_) => return Err(Issue::new("MIGRATION_TARGET_CHANGED", "receipt", true)),
            None => fsio::create_file(&receipt, &content)?,
        }
        self.point("after:receipt")?;
        for i in 0..3 {
            let stage = self.stage_path(&journal, i);
            if let Some(bytes) = fsio::read(&stage, SESSION_LIMIT)? {
                if sha(&bytes) == journal.targets[i].sha256 {
                    fs::remove_file(stage)
                        .map_err(|error| Issue::from_io(&error, "stage-cleanup"))?;
                }
            }
        }
        self.point("before:journal-cleanup")?;
        if let Some(bytes) = fsio::read(&self.root.join(JOURNAL), CONTROL_LIMIT)? {
            if bytes != content {
                return Err(Issue::new(
                    "MIGRATION_TARGET_CHANGED",
                    "journal-cleanup",
                    true,
                ));
            }
            fs::remove_file(self.root.join(JOURNAL))
                .map_err(|error| Issue::from_io(&error, "journal-cleanup"))?;
            fsio::sync_dir(&self.root)?;
        }
        self.point("after:journal-cleanup")?;
        self.finish_choice()
    }
    fn start_new(&mut self) -> Result<Vec<u8>> {
        self.ensure_legacy_stopped()?;
        self.begin_choice(RecoveryPurpose::NewSession)?;
        self.prepare()
    }
    // Called only after an explicit Retry. It may abandon a failed immutable
    // snapshot if every already-published target is still owned by that journal.
    // Independent target state is never reset by Retry.
    fn retry_after(&mut self, issue: &Issue) -> Result<()> {
        if !["MIGRATION_SOURCE_CHANGED", "MIGRATION_STAGE_CHANGED"]
            .contains(&issue.diagnostic.code.as_str())
            || self.root.join(INITIALIZATION).exists()
        {
            return Ok(());
        }
        let Some(bytes) = fsio::read(&self.root.join(JOURNAL), CONTROL_LIMIT)? else {
            return Ok(());
        };
        let journal = decode_journal(&bytes)?;
        if issue.diagnostic.code == "MIGRATION_STAGE_CHANGED" {
            return self.retry_staging(journal, &bytes);
        }
        if !matches!(journal.origin, Origin::Migration | Origin::Fresh) {
            return Ok(());
        }
        self.ensure_legacy_stopped()?;
        self.validate_retry_targets(&journal)?;
        self.begin_choice(RecoveryPurpose::RetryMigration)
    }
    fn validate_retry_targets(&self, journal: &Journal) -> Result<()> {
        for (i, target) in journal.targets.iter().enumerate() {
            if let Some(bytes) = fsio::read(
                &self.root.join(&target.name),
                if i == 2 {
                    SETTINGS_LIMIT
                } else {
                    SESSION_LIMIT
                },
            )? {
                if sha(&bytes) != target.sha256 {
                    return Err(Issue::new(
                        "MIGRATION_TARGET_CHANGED",
                        "retry-independent-target",
                        true,
                    ));
                }
            }
        }
        Ok(())
    }
    // Partial write_all failures leave short staging files. Retry keeps the same
    // origin, identity salt, source snapshot and user NewSession decision. Only
    // the private staging namespace changes; every failed file stays untouched.
    fn retry_staging(&mut self, mut journal: Journal, previous: &[u8]) -> Result<()> {
        self.validate_retry_targets(&journal)?;
        self.check_source(&journal)?;
        self.source_for(&journal)?;
        let receipt = self.root.join(format!(
            "migration-retry-v1-{}-{}.json",
            journal.transaction_id,
            uuid::Uuid::new_v4()
        ));
        self.point("before:retry-receipt")?;
        fsio::create_file(&receipt, previous)?;
        self.point("after:retry-receipt")?;
        journal.transaction_id = uuid::Uuid::new_v4().to_string();
        journal.phase = Phase::Validated;
        journal.published = 0;
        self.point("before:retry-journal")?;
        // CAS only the control record under the held startup lock. Published
        // salt/session/settings remain in place and must still match on resume.
        fsio::replace_control(&self.root.join(JOURNAL), &encode(&journal)?, Some(previous))?;
        self.point("after:retry-journal")
    }
    fn begin_choice(&mut self, purpose: RecoveryPurpose) -> Result<()> {
        if let Some(previous) = self.choice_state()? {
            if !previous.archived {
                if previous.purpose == purpose {
                    return Ok(());
                }
                self.resume_archive(previous)?;
            }
            // An additional explicit choice preserves the preceding decision and
            // its archive before recording another independent recovery action.
            self.finish_choice()?;
        }
        let mut files = Vec::new();
        for name in RECOVERY_FILES {
            if let Some(stamp) = fsio::stamp(&self.root.join(name))? {
                files.push(ArchiveEntry {
                    name: name.into(),
                    stamp,
                });
            }
        }
        let choice = FreshChoice {
            schema_version: 1,
            purpose,
            transaction_id: uuid::Uuid::new_v4().to_string(),
            archived: false,
            files,
        };
        self.point("before:fresh-choice")?;
        fsio::create_file(&self.root.join(CHOICE), &encode(&choice)?)?;
        self.point("after:fresh-choice")
    }
    fn resume_archive(&mut self, mut choice: FreshChoice) -> Result<()> {
        if choice.archived {
            return Ok(());
        }
        self.ensure_legacy_stopped()?;
        let directory = self
            .root
            .join(format!(".recovery-{}", choice.transaction_id));
        fsio::ensure_root(&directory, true)?;
        for (i, entry) in choice.files.iter().enumerate() {
            self.point(&format!("before:archive-{i}"))?;
            let source = self.root.join(&entry.name);
            let target = directory.join(&entry.name);
            let old = fsio::stamp(&source)?;
            let saved = fsio::stamp(&target)?;
            match (old, saved) {
                (Some(current), None) if current.same_archived_file(&entry.stamp) => {
                    fsio::archive_no_replace(&source, &target)?
                }
                (None, Some(current)) if current.same_archived_file(&entry.stamp) => {}
                _ => {
                    return Err(Issue::new(
                        "MIGRATION_TARGET_CHANGED",
                        "archive-identity",
                        false,
                    ))
                }
            }
            self.point(&format!("after:archive-{i}"))?;
        }
        choice.archived = true;
        self.point("before:archive-commit")?;
        let target = self.root.join(CHOICE);
        let old = fsio::read(&target, CONTROL_LIMIT)?
            .ok_or_else(|| Issue::new("MIGRATION_INCOMPLETE", "fresh-choice", false))?;
        fsio::replace_control(&target, &encode(&choice)?, Some(&old))?;
        self.point("after:archive-commit")
    }
    fn finish_choice(&mut self) -> Result<()> {
        if let Some(bytes) = fsio::read(&self.root.join(CHOICE), CONTROL_LIMIT)? {
            let choice = decode_choice(&bytes)?;
            if !choice.archived {
                return Err(Issue::new(
                    "MIGRATION_INCOMPLETE",
                    "choice-not-archived",
                    false,
                ));
            }
            let directory = self
                .root
                .join(format!(".recovery-{}", choice.transaction_id));
            fsio::ensure_root(&directory, true)?;
            let receipt = directory.join("choice.json");
            match fsio::read(&receipt, CONTROL_LIMIT)? {
                Some(existing) if existing == bytes => {}
                Some(_) => {
                    return Err(Issue::new(
                        "MIGRATION_TARGET_CHANGED",
                        "choice-receipt",
                        false,
                    ))
                }
                None => fsio::create_file(&receipt, &bytes)?,
            }
            self.point("before:choice-cleanup")?;
            fs::remove_file(self.root.join(CHOICE))
                .map_err(|error| Issue::from_io(&error, "choice-cleanup"))?;
            fsio::sync_dir(&self.root)?;
            self.point("after:choice-cleanup")?;
        }
        Ok(())
    }
}

#[cfg(all(target_os = "macos", not(test)))]
fn legacy_is_running() -> bool {
    use objc2::{class, msg_send, runtime::AnyObject};
    use objc2_foundation::NSString;
    // Foundation process metadata is read on the startup IO thread. Keep its
    // autoreleased array bounded to this one observation; no AppKit UI here.
    objc2::rc::autoreleasepool(|_| {
        let name = NSString::from_str(LEGACY_BUNDLE);
        unsafe {
            let applications: *mut AnyObject = msg_send![class!(NSRunningApplication),runningApplicationsWithBundleIdentifier:&*name];
            let count: usize = msg_send![applications, count];
            count != 0
        }
    })
}
#[cfg(all(not(target_os = "macos"), not(test)))]
fn legacy_is_running() -> bool {
    false
}
fn choose_native(issue: &Issue) -> RecoveryAction {
    // Existing bootstrap calls this on the main thread, while worker IO waits
    // for the enum. Read ordered OS preferences only; settings are not Ready.
    let locale =
        crate::settings::messages::resolve_locale(&crate::settings_commands::system_languages());
    let text = |key: &str| crate::settings::messages::message(locale, key, &[]);
    let reason_key = match issue.diagnostic.code.as_str() {
        "MIGRATION_LEGACY_RUNNING" => "migration.legacyRunning",
        "MIGRATION_PERMISSION" => "migration.permission",
        "MIGRATION_DISK_FULL" => "migration.diskFull",
        "SESSION_VERSION" | "MIGRATION_VERSION" => "migration.version",
        "MIGRATION_SOURCE_CHANGED" => "migration.sourceChanged",
        "MIGRATION_STAGE_CHANGED" => "migration.stageChanged",
        "MIGRATION_TARGET_CHANGED" => "migration.targetChanged",
        "MIGRATION_BUSY" => "migration.busy",
        "SESSION_CORRUPT" | "MIGRATION_CORRUPT" => "migration.corrupt",
        _ => "migration.notReady",
    };
    let reason = text(reason_key);
    let action = text(if issue.can_start_new {
        "migration.startNewHint"
    } else {
        "migration.notReady"
    });
    let description = crate::settings::messages::message(
        locale,
        "migration.preserved",
        &[
            ("reason", &reason),
            ("action", &action),
            ("code", &issue.diagnostic.code),
        ],
    );
    let mut actions = vec![(RecoveryAction::Retry, text("common.retry"))];
    if issue.can_start_new {
        actions.push((RecoveryAction::NewSession, text("migration.newSession")));
    }
    actions.push((RecoveryAction::Quit, text("migration.quit")));
    let labels: Vec<_> = actions.iter().map(|(_, label)| label.clone()).collect();
    #[cfg(any(target_os = "macos", windows))]
    let position =
        crate::settings_commands::startup_choice(&text("migration.title"), &description, &labels);
    #[cfg(not(any(target_os = "macos", windows)))]
    let position = {
        use rfd::{MessageButtons, MessageDialog, MessageDialogResult};
        let result = MessageDialog::new()
            .set_title(text("migration.title"))
            .set_description(description)
            .set_buttons(if labels.len() == 3 {
                MessageButtons::YesNoCancel
            } else {
                MessageButtons::OkCancel
            })
            .show();
        match result {
            MessageDialogResult::Yes | MessageDialogResult::Ok => 0,
            MessageDialogResult::No if labels.len() == 3 => 1,
            _ => labels.len() - 1,
        }
    };
    actions
        .get(position)
        .map(|(action, _)| *action)
        .unwrap_or(RecoveryAction::Quit)
}

#[cfg(windows)]
pub(crate) fn resolve_startup_root(resolve: impl FnMut() -> tauri::Result<PathBuf>) -> PathBuf {
    resolve_startup_root_with(resolve, choose_native).unwrap_or_else(|| std::process::exit(0))
}

#[cfg(windows)]
fn resolve_startup_root_with(
    mut resolve: impl FnMut() -> tauri::Result<PathBuf>,
    mut choose: impl FnMut(&Issue) -> RecoveryAction,
) -> Option<PathBuf> {
    loop {
        if let Ok(root) = resolve() {
            return Some(root);
        }
        let issue = Issue::new("MIGRATION_ROOT", "app-local-data", false);
        if choose(&issue) != RecoveryAction::Retry {
            return None;
        }
    }
}

fn initialize_with(
    root: &Path,
    production: bool,
    mut choose: impl FnMut(&Issue) -> RecoveryAction,
) -> std::result::Result<Ready, ()> {
    loop {
        let legacy = if production {
            root.parent().map(|parent| parent.join(LEGACY_BUNDLE))
        } else {
            None
        };
        let mut service = match Service::open(root.to_owned(), legacy) {
            Ok(value) => value,
            Err(issue) => match choose(&issue) {
                RecoveryAction::Retry => continue,
                _ => return Err(()),
            },
        };
        let mut fresh = false;
        let mut pending_issue = None;
        loop {
            let outcome = if let Some(issue) = pending_issue.take() {
                Err(issue)
            } else if fresh {
                service.start_new()
            } else {
                service.prepare()
            };
            fresh = false;
            match outcome {
                Ok(salt) => {
                    return Ok(Ready {
                        salt,
                        lock: service.lock,
                    })
                }
                Err(issue) => match choose(&issue) {
                    RecoveryAction::Retry => {
                        if let Err(next) = service.retry_after(&issue) {
                            pending_issue = Some(next);
                        }
                    }
                    RecoveryAction::NewSession if issue.can_start_new => fresh = true,
                    _ => return Err(()),
                },
            }
        }
    }
}
enum StartupEvent {
    NeedsChoice(Issue),
    Ready(Ready),
    Cancelled,
}
type StartupChannels = (
    std::sync::mpsc::Receiver<StartupEvent>,
    std::sync::mpsc::SyncSender<RecoveryAction>,
);
fn start_worker(root: PathBuf, production: bool) -> Result<StartupChannels> {
    let (events, receiver) = std::sync::mpsc::sync_channel(1);
    let (actions, choices) = std::sync::mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("quickfile-startup-io".into())
        .spawn(move || {
            let result = initialize_with(&root, production, |issue| {
                if events
                    .send(StartupEvent::NeedsChoice(issue.clone()))
                    .is_err()
                {
                    return RecoveryAction::Quit;
                }
                choices.recv().unwrap_or(RecoveryAction::Quit)
            });
            let event = match result {
                Ok(ready) => StartupEvent::Ready(ready),
                Err(()) => StartupEvent::Cancelled,
            };
            let _ = events.send(event);
        })
        .map_err(|_| Issue::new("MIGRATION_WORKER", "startup-thread", false))?;
    Ok((receiver, actions))
}
pub(crate) fn bootstrap(root: &Path, production: bool) -> Ready {
    loop {
        let (events, actions) = match start_worker(root.to_owned(), production) {
            Ok(channels) => channels,
            Err(issue) => match choose_native(&issue) {
                RecoveryAction::Retry => continue,
                _ => std::process::exit(0),
            },
        };
        loop {
            match events.recv() {
                Ok(StartupEvent::Ready(ready)) => return ready,
                Ok(StartupEvent::NeedsChoice(issue)) => {
                    let _ = actions.send(choose_native(&issue));
                }
                Ok(StartupEvent::Cancelled) => std::process::exit(0),
                Err(_) => {
                    let issue = Issue::new("MIGRATION_WORKER", "startup-thread-ended", false);
                    if choose_native(&issue) == RecoveryAction::Retry {
                        break;
                    }
                    std::process::exit(0);
                }
            }
        }
    }
}
#[cfg(test)]
#[path = "../../tests/m03-b/migration.rs"]
mod tests;
