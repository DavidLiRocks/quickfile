mod bundle;
#[cfg(feature = "updater-fixture")]
pub mod fixture;
mod install;
pub mod relay;
mod release;
#[cfg(test)]
mod tests;
mod transport;
pub mod window;

use crate::{
    contracts03::ContractError,
    settings::{
        update_preferences::{
            UpdateConnectionMode, UpdatePreferencesV1, UpdateReminder,
            WriteUpdatePreferencesRequest,
        },
        SettingsStore,
    },
};
use install::Location;
use release::Source;
use serde::Serialize;
use std::{
    os::unix::fs::PermissionsExt,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio_util::sync::CancellationToken;

pub type Result<T> = std::result::Result<T, &'static str>;
const ARCHIVE_LIMIT: u64 = 64 * 1024 * 1024;
const EXPANDED_LIMIT: u64 = 256 * 1024 * 1024;
const CHECK_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);
const REMINDER_DELAY: Duration = Duration::from_secs(24 * 60 * 60);
const FAILED_CHECK_INTERVAL: Duration = Duration::from_secs(5 * 60);
const EVENT: &str = "quickfile:update-state";

#[derive(Clone)]
struct Candidate {
    id: String,
    update: Update,
    minimum: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Phase {
    Idle,
    Checking,
    Current,
    Available,
    Downloading,
    Verifying,
    Ready,
    Installing,
    Error,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CandidateView<'a> {
    id: &'a str,
    version: &'a str,
    notes: &'a str,
    published: Option<i64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct View<'a> {
    current_version: &'a str,
    state_revision: u64,
    manual_check_generation: u64,
    download_id: Option<&'a str>,
    phase: Phase,
    candidate: Option<CandidateView<'a>>,
    preferences: Option<UpdatePreferencesV1>,
    preference_error: Option<&'a str>,
    startup_notice: Option<&'static str>,
    error: Option<&'static str>,
    received: u64,
    total: Option<u64>,
    automatic_download: bool,
    automatic_pending: bool,
    suppressed: bool,
}

struct Artifact {
    _directory: tempfile::TempDir,
    bundle: PathBuf,
    cdhash: String,
}

struct Download {
    id: String,
    candidate_id: String,
    automatic: bool,
    cancel: CancellationToken,
    staging_path: Option<PathBuf>,
    artifact: Option<Arc<Artifact>>,
}

struct State {
    revision: u64,
    phase: Phase,
    preferences: std::result::Result<UpdatePreferencesV1, ContractError>,
    reminder: Option<UpdateReminder>,
    cancelled_version: Option<String>,
    manual_candidate: Option<String>,
    automatic: bool,
    automatic_generation: u64,
    manual_check_generation: u64,
    manual_pending: bool,
    checked: Option<Instant>,
    last_check_failed: Option<Instant>,
    starting: bool,
    started: bool,
    candidate: Option<Candidate>,
    download: Option<Download>,
    received: u64,
    total: Option<u64>,
    error: Option<&'static str>,
    startup_notice: Option<&'static str>,
    extension_retrying: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InstallIntent {
    pub candidate_id: String,
    pub download_id: String,
    pub(crate) automatic_generation: Option<u64>,
}

fn now_seconds() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

impl State {
    fn suppressed(&self) -> bool {
        self.candidate.as_ref().is_some_and(|item| {
            self.cancelled_version.as_ref() == Some(&item.update.version)
                || self
                    .reminder
                    .as_ref()
                    .is_some_and(|rule| rule.suppresses(&item.update.version, now_seconds()))
        })
    }

    fn should_download(&self) -> bool {
        self.automatic
            && !self.suppressed()
            && self
                .candidate
                .as_ref()
                .is_some_and(|item| self.manual_candidate.as_ref() != Some(&item.id))
    }

    fn dismiss(
        &mut self,
        candidate_id: &str,
        download_id: Option<&str>,
        action: Dismiss,
    ) -> Result<Option<UpdateReminder>> {
        let candidate = self
            .candidate
            .as_ref()
            .filter(|item| item.id == candidate_id)
            .ok_or("UPDATE_CANDIDATE_EXPIRED")?;
        if self.download.as_ref().map(|job| job.id.as_str()) != download_id {
            return Err("UPDATE_CANDIDATE_EXPIRED");
        }
        let version = candidate.update.version.clone();
        let reminder = match action {
            Dismiss::Cancel
                if download_id.is_some()
                    && matches!(
                        self.phase,
                        Phase::Downloading | Phase::Verifying | Phase::Ready
                    ) =>
            {
                self.cancelled_version = Some(version);
                None
            }
            Dismiss::Skip
                if matches!(self.phase, Phase::Available | Phase::Ready | Phase::Error) =>
            {
                Some(UpdateReminder::Skip { version })
            }
            Dismiss::Later if self.phase == Phase::Available => Some(UpdateReminder::Later {
                version,
                until: now_seconds() + REMINDER_DELAY.as_secs(),
            }),
            _ => return Err("UPDATE_BUSY"),
        };
        if let Some(rule) = &reminder {
            self.reminder = Some(rule.clone());
        }
        // A completion racing with Cancel must neither install nor restart an
        // automatic job. An in-flight worker keeps ownership until cleanup.
        if let Some(job) = &self.download {
            job.cancel.cancel();
        }
        if !matches!(self.phase, Phase::Downloading | Phase::Verifying) {
            self.download = None;
            self.phase = Phase::Available;
            self.error = None;
        }
        Ok(reminder)
    }

    fn stop_automatic(&mut self) {
        self.automatic = false;
        self.automatic_generation += 1;
        if let Some(job) = self.download.as_ref().filter(|job| job.automatic) {
            job.cancel.cancel();
            if self.phase == Phase::Ready {
                self.download = None;
                self.phase = Phase::Available;
                self.error = None;
            }
        }
    }
    fn ready_install(&self) -> Option<InstallIntent> {
        if self.phase != Phase::Ready {
            return None;
        }
        let candidate = self.candidate.as_ref()?;
        let job = self.download.as_ref()?;
        if job.candidate_id != candidate.id
            || job.cancel.is_cancelled()
            || job.artifact.is_none()
            || job.automatic && !self.automatic
        {
            return None;
        }
        Some(InstallIntent {
            candidate_id: candidate.id.clone(),
            download_id: job.id.clone(),
            automatic_generation: job.automatic.then_some(self.automatic_generation),
        })
    }

    fn matches_install(&self, intent: &InstallIntent, preference_revision: u64) -> bool {
        self.candidate
            .as_ref()
            .is_some_and(|row| row.id == intent.candidate_id)
            && self.download.as_ref().is_some_and(|job| {
                job.id == intent.download_id
                    && job.candidate_id == intent.candidate_id
                    && !job.cancel.is_cancelled()
                    && job.artifact.is_some()
                    && job.automatic.then_some(self.automatic_generation)
                        == intent.automatic_generation
                    && (!job.automatic || self.automatic)
            })
            && self.preferences.as_ref().ok().map(|value| value.revision)
                == Some(preference_revision)
    }

    fn mark_manual_check(&mut self) {
        self.manual_check_generation += 1;
        self.manual_pending = !self.started;
    }

    fn connection_mode(&self) -> UpdateConnectionMode {
        self.preferences
            .as_ref()
            .map(|prefs| prefs.connection_mode)
            .unwrap_or_default()
    }

    fn apply_preferences(
        &mut self,
        persisted: std::result::Result<UpdatePreferencesV1, ContractError>,
        result: &std::result::Result<UpdatePreferencesV1, ContractError>,
        fresh_intent: bool,
        auto: bool,
        future_for: Option<String>,
    ) {
        let previous_mode = self.connection_mode();
        self.preferences = persisted;
        if self.connection_mode() != previous_mode {
            self.checked = None;
            self.last_check_failed = None;
        }
        if self.preferences.is_err() {
            self.stop_automatic();
        }
        if let Ok(value) = result {
            // A durable operation receipt may predate a newer preference write.
            if self.preferences.as_ref().ok() == Some(value) && (fresh_intent || !auto) {
                if value.auto_update && !self.automatic {
                    self.automatic_generation += 1;
                }
                self.automatic = value.auto_update;
                self.manual_candidate = future_for;
            }
        }
    }
}

pub struct Service {
    current_version: String,
    source: Option<Source>,
    key: Option<&'static str>,
    location: Result<Location>,
    state: Mutex<State>,
    preference_write: Mutex<()>,
    close_intent: Mutex<Option<InstallIntent>>,
}

impl Service {
    pub fn new(
        app: &AppHandle,
        preferences: std::result::Result<UpdatePreferencesV1, ContractError>,
        reminder: Option<UpdateReminder>,
    ) -> Self {
        let current_version = app.package_info().version.to_string();
        #[cfg(not(feature = "updater-fixture"))]
        let (source, key, location) = {
            let production = app.config().identifier == bundle::APP_ID
                && cfg!(target_arch = "aarch64")
                && !cfg!(debug_assertions);
            let key = option_env!("QUICKFILE_UPDATE_PUBLIC_KEY")
                .filter(|key| production && !key.is_empty());
            let location = app
                .path()
                .home_dir()
                .map_err(|_| "UPDATE_DESTINATION_UNSUPPORTED")
                .and_then(|home| Location::running(&home, &current_version, false));
            (key.and_then(|_| Source::production().ok()), key, location)
        };
        #[cfg(feature = "updater-fixture")]
        let (source, key, location) = (
            fixture::source().ok(),
            option_env!("QUICKFILE_FIXTURE_PUBLIC_KEY").filter(|value| !value.is_empty()),
            fixture::root().and_then(|root| Location::running(&root, &current_version, true)),
        );
        Self {
            current_version,
            source,
            key,
            location,
            preference_write: Mutex::new(()),
            close_intent: Mutex::new(None),
            state: Mutex::new(State {
                revision: 0,
                phase: Phase::Idle,
                reminder,
                cancelled_version: None,
                manual_candidate: None,
                automatic: preferences.as_ref().is_ok_and(|value| value.auto_update),
                automatic_generation: 0,
                manual_check_generation: 0,
                manual_pending: false,
                preferences,
                checked: None,
                last_check_failed: None,
                starting: false,
                started: false,
                candidate: None,
                download: None,
                received: 0,
                total: None,
                error: None,
                startup_notice: None,
                extension_retrying: false,
            }),
        }
    }

    fn view<'a>(&'a self, state: &'a State) -> View<'a> {
        View {
            current_version: &self.current_version,
            state_revision: state.revision,
            manual_check_generation: state.manual_check_generation,
            download_id: state.download.as_ref().map(|job| job.id.as_str()),
            phase: state.phase,
            candidate: state.candidate.as_ref().map(|item| CandidateView {
                id: &item.id,
                version: &item.update.version,
                notes: item.update.body.as_deref().unwrap_or_default(),
                published: item.update.date.map(|date| date.unix_timestamp()),
            }),
            preferences: state.preferences.as_ref().ok().cloned(),
            preference_error: state
                .preferences
                .as_ref()
                .err()
                .map(|cause| cause.code.as_str()),
            startup_notice: state.startup_notice,
            error: state.error,
            received: state.received,
            total: state.total,
            suppressed: state.suppressed(),
            automatic_pending: state.should_download(),
            automatic_download: state.download.as_ref().is_some_and(|job| job.automatic),
        }
    }

    fn changed(&self, app: &AppHandle, state: &mut State) {
        self.cache_close_intent(state);
        state.revision += 1;
        let _ = app.emit_to("main", EVENT, self.view(state));
    }

    fn start(app: &AppHandle) {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let service = app.state::<Self>();
            {
                let mut state = service.state.lock().unwrap();
                if state.starting || state.started {
                    return;
                }
                state.starting = true;
            }
            if let Ok(location) = &service.location {
                let notice = match location.acknowledge_startup() {
                    Ok(true) => install::refresh_extension(location).err(),
                    Ok(false) => None,
                    Err(code) => Some(code),
                };
                if let Some(notice) = notice {
                    let mut state = service.state.lock().unwrap();
                    state.startup_notice = Some(notice);
                    service.changed(&app, &mut state);
                }
            }
            {
                let mut state = service.state.lock().unwrap();
                if !state.starting {
                    return;
                }
                state.starting = false;
                state.started = true;
            }
            Self::check(&app, false);
        });
    }

    pub fn schedule_check(app: &AppHandle, manual: bool) {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            Self::check(&app, manual);
            if manual {
                Self::retry_extension(&app);
            }
        });
    }

    fn retry_extension(app: &AppHandle) {
        let service = app.state::<Self>();
        let Ok(location) = &service.location else {
            return;
        };
        {
            let mut state = service.state.lock().unwrap();
            if state.startup_notice != Some(install::EXTENSION_REGISTRATION_ERROR)
                || state.extension_retrying
            {
                return;
            }
            state.extension_retrying = true;
        }
        let notice = install::refresh_extension(location).err();
        let mut state = service.state.lock().unwrap();
        state.extension_retrying = false;
        state.startup_notice = notice;
        service.changed(app, &mut state);
    }

    fn check(app: &AppHandle, manual: bool) {
        let service = app.state::<Self>();
        {
            let mut state = service.state.lock().unwrap();
            if manual {
                state.mark_manual_check();
            }
            if !state.started {
                if manual {
                    service.changed(app, &mut state);
                }
                return;
            }
            let requested = std::mem::take(&mut state.manual_pending) || manual;
            if matches!(
                state.phase,
                Phase::Checking
                    | Phase::Downloading
                    | Phase::Verifying
                    | Phase::Ready
                    | Phase::Installing
            ) {
                if requested {
                    service.changed(app, &mut state);
                }
                return;
            }
            if !requested
                && (service.source.is_none()
                    || state
                        .checked
                        .is_some_and(|time| time.elapsed() < CHECK_INTERVAL)
                    || state
                        .last_check_failed
                        .is_some_and(|time| time.elapsed() < FAILED_CHECK_INTERVAL))
            {
                return;
            }
            state.error = None;
            if service.source.is_none() {
                state.phase = Phase::Error;
                state.error = Some("UPDATE_UNAVAILABLE");
                service.changed(app, &mut state);
                return;
            }
            state.phase = Phase::Checking;
            service.changed(app, &mut state);
        }
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let service = app.state::<Self>();
            let result = service.find(&app).await;
            let automatic = {
                let mut state = service.state.lock().unwrap();
                match result {
                    Ok(Some((update, minimum))) => {
                        state.checked = Some(Instant::now());
                        state.last_check_failed = None;
                        let id = state
                            .candidate
                            .as_ref()
                            .filter(|old| {
                                old.update.version == update.version
                                    && old.update.signature == update.signature
                                    && old.update.download_url == update.download_url
                                    && old.minimum == minimum
                            })
                            .map(|old| old.id.clone())
                            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
                        if state
                            .download
                            .as_ref()
                            .is_some_and(|job| job.candidate_id != id)
                        {
                            state.download = None;
                        }
                        state.candidate = Some(Candidate {
                            id: id.clone(),
                            update,
                            minimum,
                        });
                        state.phase = Phase::Available;
                        service.changed(&app, &mut state);
                        state.should_download().then_some(id)
                    }
                    Ok(None) => {
                        state.checked = Some(Instant::now());
                        state.last_check_failed = None;
                        state.candidate = None;
                        state.download = None;
                        state.phase = Phase::Current;
                        service.changed(&app, &mut state);
                        None
                    }
                    Err(code) => {
                        state.last_check_failed = Some(Instant::now());
                        state.phase = Phase::Error;
                        state.error = Some(code);
                        service.changed(&app, &mut state);
                        None
                    }
                }
            };
            if let Some(id) = automatic {
                let _ = Self::download(&app, &id, true);
            }
        });
    }

    async fn find(&self, app: &AppHandle) -> Result<Option<(Update, String)>> {
        let current = &app.package_info().version;
        let output = tauri::async_runtime::spawn_blocking(|| {
            std::process::Command::new("/usr/bin/sw_vers")
                .arg("-productVersion")
                .output()
        })
        .await
        .map_err(|_| "UPDATE_UNAVAILABLE")?
        .map_err(|_| "UPDATE_UNAVAILABLE")?;
        if !output.status.success() {
            return Err("UPDATE_UNAVAILABLE");
        }
        let system = release::system_version(String::from_utf8_lossy(&output.stdout).trim())?;
        let source = self.source.as_ref().ok_or("UPDATE_UNAVAILABLE")?;
        let updater = app
            .updater_builder()
            .pubkey(self.key.ok_or("UPDATE_UNAVAILABLE")?)
            .target(release::TARGET)
            .endpoints(vec![release::updater_endpoint()])
            .map_err(|_| "UPDATE_UNAVAILABLE")?
            .build()
            .map_err(|_| "UPDATE_UNAVAILABLE")?;
        let mode = self.state.lock().unwrap().connection_mode();
        source.check(&updater, current, &system, mode).await
    }

    fn download(app: &AppHandle, candidate_id: &str, automatic: bool) -> Result<()> {
        let service = app.state::<Self>();
        let source = service.source.clone().ok_or("UPDATE_UNAVAILABLE")?;
        let (candidate, cancel, job_id, mode) = {
            let mut state = service.state.lock().unwrap();
            if !state.started {
                return Err("UPDATE_CANCELLED");
            }
            let candidate = state
                .candidate
                .as_ref()
                .filter(|item| item.id == candidate_id)
                .ok_or("UPDATE_CANDIDATE_EXPIRED")?
                .clone();
            if automatic && !state.should_download() {
                return Ok(());
            }
            if state.phase == Phase::Installing || state.phase == Phase::Checking {
                return Err("UPDATE_BUSY");
            }
            if let Some(job) = &mut state.download {
                if !job.cancel.is_cancelled() {
                    if !automatic {
                        job.automatic = false;
                        if job.artifact.is_some() {
                            state.phase = Phase::Ready;
                            state.error = None;
                        }
                        service.changed(app, &mut state);
                    }
                    return Ok(());
                }
                return Err("UPDATE_BUSY");
            }
            let cancel = CancellationToken::new();
            let id = uuid::Uuid::new_v4().to_string();
            let mode = state.connection_mode();
            state.download = Some(Download {
                id: id.clone(),
                candidate_id: candidate.id.clone(),
                automatic,
                cancel: cancel.clone(),
                staging_path: None,
                artifact: None,
            });
            state.received = 0;
            state.total = None;
            state.error = None;
            state.phase = Phase::Downloading;
            service.changed(app, &mut state);
            (candidate, cancel, id, mode)
        };
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let result = Self::prepare(&app, source, mode, &candidate, &job_id, &cancel).await;
            let service = app.state::<Self>();
            let mut state = service.state.lock().unwrap();
            let automatic = state.should_download();
            let Some(job) = state.download.as_mut().filter(|job| job.id == job_id) else {
                return;
            };
            let cancelled = job.cancel.is_cancelled();
            let restart_auto = cancelled && automatic;
            if cancelled || result.is_err() {
                state.download = None;
                state.phase = if cancelled {
                    Phase::Available
                } else {
                    Phase::Error
                };
                state.error = if cancelled { None } else { result.err() };
            } else {
                job.artifact = result.ok().map(Arc::new);
                state.phase = Phase::Ready;
            }
            service.changed(&app, &mut state);
            drop(state);
            if restart_auto {
                let _ = Self::download(&app, &candidate.id, true);
            }
        });
        Ok(())
    }

    async fn prepare(
        app: &AppHandle,
        source: Source,
        mode: UpdateConnectionMode,
        candidate: &Candidate,
        job: &str,
        cancel: &CancellationToken,
    ) -> Result<Artifact> {
        let dir = tempfile::Builder::new()
            .prefix("quickfile-update-")
            .permissions(std::fs::Permissions::from_mode(0o700))
            .tempdir()
            .map_err(|_| "UPDATE_STAGING_FAILED")?;
        let root = dir
            .path()
            .canonicalize()
            .map_err(|_| "UPDATE_STAGING_FAILED")?;
        let archive = root.join("archive.tar.gz");
        let service = app.state::<Self>();
        {
            let mut state = service.state.lock().unwrap();
            let work = state
                .download
                .as_mut()
                .filter(|work| work.id == job && !cancel.is_cancelled())
                .ok_or("UPDATE_CANCELLED")?;
            work.staging_path = Some(root.clone());
        }
        let mut last = Instant::now() - Duration::from_secs(1);
        let progress_app = app.clone();
        let progress_job = job.to_owned();
        source
            .download(&candidate.update, &archive, mode, cancel, move |received, total| {
                if last.elapsed() < Duration::from_millis(150) {
                    return;
                }
                last = Instant::now();
                let progress_service = progress_app.state::<Self>();
                let mut state = progress_service.state.lock().unwrap();
                if state
                    .download
                    .as_ref()
                    .is_some_and(|work| work.id == progress_job && !work.cancel.is_cancelled())
                {
                    state.received = received;
                    state.total = total;
                    progress_service.changed(&progress_app, &mut state);
                }
            })
            .await?;
        {
            let mut state = service.state.lock().unwrap();
            if cancel.is_cancelled() {
                return Err("UPDATE_CANCELLED");
            }
            state.phase = Phase::Verifying;
            service.changed(app, &mut state);
        }
        let cancel = cancel.clone();
        let candidate = candidate.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let bytes = std::fs::read(&archive).map_err(|_| "UPDATE_STAGING_FAILED")?;
            if bytes.len() as u64 > ARCHIVE_LIMIT || candidate.update.verify(&bytes).is_err() {
                return Err("UPDATE_SIGNATURE_INVALID");
            }
            let bundle = bundle::unpack(&bytes, &root, &cancel)?;
            let cdhash =
                bundle::validate(&bundle, &candidate.update.version, Some(&candidate.minimum))?;
            let _ = std::fs::remove_file(archive);
            Ok(Artifact {
                _directory: dir,
                bundle,
                cdhash,
            })
        })
        .await
        .map_err(|_| "UPDATE_STAGING_FAILED")?
    }

    pub fn shutdown(&self) {
        let work = {
            let mut state = self.state.lock().unwrap();
            state.started = false;
            state.starting = false;
            let work = state.download.take();
            self.cache_close_intent(&state);
            work
        };
        if let Some(work) = work {
            work.cancel.cancel();
            if let Some(root) = work.staging_path {
                let _ = std::fs::remove_dir_all(root);
            }
        }
    }

    pub fn automatic_install_revoked(&self, intent: &InstallIntent) -> bool {
        let state = self.state.lock().unwrap();
        intent
            .automatic_generation
            .is_some_and(|generation| !state.automatic || state.automatic_generation != generation)
    }

    fn cache_close_intent(&self, state: &State) {
        *self.close_intent.lock().unwrap() = state.ready_install();
    }

    /// Only samples the ready download. The install worker validates the
    /// current job and persisted revisions before it can exchange bundles.
    pub fn close_intent(&self) -> Option<InstallIntent> {
        self.close_intent.lock().unwrap().clone()
    }

    pub fn install(
        &self,
        app: &AppHandle,
        intent: &InstallIntent,
        preference_revision: u64,
        commit_swap: impl FnOnce(&mut dyn FnMut() -> Result<()>) -> Result<()>,
        finalize: impl FnOnce(&std::path::Path) -> Result<()>,
    ) -> Result<()> {
        let (candidate, artifact) = {
            let mut state = self.state.lock().unwrap();
            if state.phase != Phase::Ready || !state.matches_install(intent, preference_revision) {
                return Err("UPDATE_CANDIDATE_EXPIRED");
            }
            let candidate = state.candidate.as_ref().unwrap().clone();
            let artifact = state
                .download
                .as_ref()
                .unwrap()
                .artifact
                .as_ref()
                .unwrap()
                .clone();
            state.phase = Phase::Installing;
            self.changed(app, &mut state);
            (candidate, artifact)
        };
        let result = self
            .location
            .as_ref()
            .map_err(|code| *code)
            .and_then(|location| {
                location.install(
                    &artifact.bundle,
                    &artifact.cdhash,
                    &candidate.update.version,
                    &candidate.minimum,
                    |swap| {
                        // Order the final validation and exchange against preference
                        // writes without holding the updater state across disk I/O.
                        let _preference_write = self.preference_write.lock().unwrap();
                        if !self
                            .state
                            .lock()
                            .unwrap()
                            .matches_install(intent, preference_revision)
                        {
                            return Err("UPDATE_CANCELLED");
                        }
                        commit_swap(swap)
                    },
                    finalize,
                )
            });
        let mut state = self.state.lock().unwrap();
        if let Err(code) = result {
            if state
                .download
                .as_ref()
                .is_some_and(|job| job.cancel.is_cancelled())
            {
                state.phase = Phase::Available;
                state.download = None;
            } else {
                state.phase = Phase::Error;
                state.error = Some(code);
            }
            self.changed(app, &mut state);
            Err(code)
        } else {
            state.download = None;
            Ok(())
        }
    }

    // The existing settings IPC calls this method, so persistence and runtime
    // revocation share the same ordering as the install permit.
    #[allow(clippy::result_large_err)]
    pub fn preferences(
        app: &AppHandle,
        request: WriteUpdatePreferencesRequest,
        future_for: Option<String>,
    ) -> std::result::Result<UpdatePreferencesV1, ContractError> {
        let service = app.state::<Self>();
        let _preference_write = service.preference_write.lock().unwrap();
        let expected = request.expected_revision;
        let auto = request.auto_update;
        let fresh_intent = {
            let mut state = service.state.lock().unwrap();
            if let Some(id) = &future_for {
                if state
                    .candidate
                    .as_ref()
                    .is_none_or(|candidate| &candidate.id != id)
                    || state.phase != Phase::Available
                {
                    return Err(crate::settings_commands::error(
                        "UPDATE_CANDIDATE_EXPIRED",
                        "update-preferences-write",
                    ));
                }
            }
            let fresh = state
                .preferences
                .as_ref()
                .ok()
                .is_none_or(|value| value.revision == expected);
            if !auto && fresh {
                state.stop_automatic();
                service.cache_close_intent(&state);
            }
            fresh
        };
        let store = app.state::<SettingsStore>();
        let result = store.write_update_preferences(request);
        let persisted = store.read_update_preferences();
        let mut state = service.state.lock().unwrap();
        state.apply_preferences(persisted, &result, fresh_intent, auto, future_for);
        let start =
            state.should_download() && matches!(state.phase, Phase::Available | Phase::Error);
        let candidate = state
            .candidate
            .as_ref()
            .map(|candidate| candidate.id.clone());
        service.changed(app, &mut state);
        drop(state);
        if start {
            if let Some(candidate) = candidate {
                let _ = Self::download(app, &candidate, true);
            }
        }
        result
    }
}

fn main_window(window: &WebviewWindow) -> Result<()> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("IPC_PAYLOAD_INVALID")
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Dismiss {
    Cancel,
    Later,
    Skip,
}

#[tauri::command]
pub async fn dismiss_app_update(
    window: WebviewWindow,
    app: AppHandle,
    candidate_id: String,
    download_id: Option<String>,
    action: Dismiss,
) -> Result<()> {
    main_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let service = app.state::<Service>();
        let _write = service.preference_write.lock().unwrap();
        let rule = {
            let mut state = service.state.lock().unwrap();
            let rule = state.dismiss(&candidate_id, download_id.as_deref(), action)?;
            service.changed(&app, &mut state);
            rule
        };
        if let Some(rule) = rule {
            app.state::<SettingsStore>().save_update_reminder(&rule)?;
        }
        Ok(())
    })
    .await
    .map_err(|_| "UPDATE_REMINDER_FAILED")?
}

#[tauri::command]
pub fn start_app_updater(window: WebviewWindow, app: AppHandle) -> Result<()> {
    main_window(&window)?;
    Service::start(&app);
    Ok(())
}

#[tauri::command]
pub async fn read_update_state(window: WebviewWindow, app: AppHandle) -> Result<serde_json::Value> {
    main_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let service = app.state::<Service>();
        let state = service.state.lock().unwrap();
        serde_json::to_value(service.view(&state)).map_err(|_| "INTERNAL")
    })
    .await
    .map_err(|_| "INTERNAL")?
}

#[tauri::command]
pub fn check_app_update(
    window: WebviewWindow,
    app: AppHandle,
    operation_id: uuid::Uuid,
) -> Result<()> {
    main_window(&window)?;
    let _ = operation_id;
    Service::schedule_check(&app, true);
    Ok(())
}

#[tauri::command]
pub async fn download_app_update(
    window: WebviewWindow,
    app: AppHandle,
    candidate_id: String,
    operation_id: uuid::Uuid,
) -> Result<()> {
    main_window(&window)?;
    let _ = operation_id;
    tauri::async_runtime::spawn_blocking(move || Service::download(&app, &candidate_id, false))
        .await
        .map_err(|_| "INTERNAL")?
}

#[tauri::command]
pub async fn open_update_release(window: WebviewWindow, app: AppHandle) -> Result<()> {
    main_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let url = {
            let service = app.state::<Service>();
            let state = service.state.lock().unwrap();
            release::release_page(
                state
                    .candidate
                    .as_ref()
                    .map(|candidate| candidate.update.version.as_str()),
            )
        };
        if std::process::Command::new("/usr/bin/open")
            .arg(url)
            .status()
            .is_ok_and(|status| status.success())
        {
            Ok(())
        } else {
            Err("UPDATE_OPEN_RELEASE")
        }
    })
    .await
    .map_err(|_| "UPDATE_OPEN_RELEASE")?
}

#[tauri::command]
pub fn request_update_restart(
    window: WebviewWindow,
    app: AppHandle,
    candidate_id: String,
    download_id: String,
    operation_id: uuid::Uuid,
) -> Result<String> {
    main_window(&window)?;
    crate::close_gate::request_update_close(&app, &candidate_id, &download_id, operation_id)
}
