mod bundle;
mod install;
pub mod relay;
mod release;
#[cfg(test)]
mod tests;

use crate::{
    contracts03::ContractError,
    settings::{
        update_preferences::{UpdatePreferencesV1, WriteUpdatePreferencesRequest},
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
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct View<'a> {
    state_revision: u64,
    phase: Phase,
    candidate: Option<CandidateView<'a>>,
    preferences: Option<UpdatePreferencesV1>,
    preference_error: Option<&'a str>,
    startup_notice: Option<&'static str>,
    error: Option<&'static str>,
    received: u64,
    total: Option<u64>,
    automatic_download: bool,
}

struct Artifact {
    _directory: tempfile::TempDir,
    bundle: PathBuf,
    cdhash: String,
}

struct Download {
    id: String,
    automatic: bool,
    cancel: CancellationToken,
    staging_path: Option<PathBuf>,
    artifact: Option<Arc<Artifact>>,
}

struct State {
    revision: u64,
    phase: Phase,
    preferences: std::result::Result<UpdatePreferencesV1, ContractError>,
    automatic: bool,
    checked: Option<Instant>,
    started: bool,
    candidate: Option<Candidate>,
    download: Option<Download>,
    received: u64,
    total: Option<u64>,
    error: Option<&'static str>,
    startup_notice: Option<&'static str>,
}

impl State {
    fn stop_automatic(&mut self) {
        self.automatic = false;
        if let Some(job) = self.download.as_ref().filter(|job| job.automatic) {
            job.cancel.cancel();
            if self.phase == Phase::Ready {
                self.download = None;
                self.phase = Phase::Available;
                self.error = None;
            }
        }
    }
}

pub struct Service {
    source: Option<Source>,
    key: Option<&'static str>,
    location: Result<Location>,
    state: Mutex<State>,
}

impl Service {
    pub fn new(
        app: &AppHandle,
        preferences: std::result::Result<UpdatePreferencesV1, ContractError>,
    ) -> Self {
        let production = app.config().identifier == bundle::APP_ID
            && cfg!(target_arch = "aarch64")
            && !cfg!(debug_assertions);
        let key =
            option_env!("QUICKFILE_UPDATE_PUBLIC_KEY").filter(|key| production && !key.is_empty());
        let location = app
            .path()
            .home_dir()
            .map_err(|_| "UPDATE_DESTINATION_UNSUPPORTED")
            .and_then(|home| Location::running(&home, &app.package_info().version.to_string()));
        Self {
            source: key.and_then(|_| Source::production().ok()),
            key,
            location,
            state: Mutex::new(State {
                revision: 0,
                phase: Phase::Idle,
                automatic: preferences.as_ref().is_ok_and(|value| value.auto_update),
                preferences,
                checked: None,
                started: false,
                candidate: None,
                download: None,
                received: 0,
                total: None,
                error: None,
                startup_notice: None,
            }),
        }
    }

    fn view<'a>(&self, state: &'a State) -> View<'a> {
        View {
            state_revision: state.revision,
            phase: state.phase,
            candidate: state.candidate.as_ref().map(|item| CandidateView {
                id: &item.id,
                version: &item.update.version,
                notes: item.update.body.as_deref().unwrap_or_default(),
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
            automatic_download: state.download.as_ref().is_some_and(|job| job.automatic),
        }
    }

    fn changed(&self, app: &AppHandle, state: &mut State) {
        state.revision += 1;
        let _ = app.emit_to("main", EVENT, self.view(state));
    }

    fn start(app: &AppHandle) {
        let service = app.state::<Self>();
        let mut state = service.state.lock().unwrap();
        if state.started {
            return;
        }
        state.started = true;
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let service = app.state::<Self>();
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
            Self::check(&app, false);
        });
    }

    pub fn check(app: &AppHandle, manual: bool) {
        let service = app.state::<Self>();
        {
            let mut state = service.state.lock().unwrap();
            if !state.started {
                return;
            }
            if matches!(
                state.phase,
                Phase::Checking
                    | Phase::Downloading
                    | Phase::Verifying
                    | Phase::Ready
                    | Phase::Installing
            ) {
                return;
            }
            if !manual
                && (service.source.is_none()
                    || state
                        .checked
                        .is_some_and(|time| time.elapsed() < CHECK_INTERVAL))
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
            state.checked = Some(Instant::now());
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
                        state.candidate = Some(Candidate {
                            id: id.clone(),
                            update,
                            minimum,
                        });
                        state.phase = Phase::Available;
                        service.changed(&app, &mut state);
                        state.automatic.then_some(id)
                    }
                    Ok(None) => {
                        state.candidate = None;
                        state.phase = Phase::Current;
                        service.changed(&app, &mut state);
                        None
                    }
                    Err(code) => {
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
            .endpoints(vec![source.endpoint()])
            .map_err(|_| "UPDATE_UNAVAILABLE")?
            .build()
            .map_err(|_| "UPDATE_UNAVAILABLE")?;
        source.check(&updater, current, &system).await
    }

    fn download(app: &AppHandle, candidate_id: &str, automatic: bool) -> Result<()> {
        let service = app.state::<Self>();
        let source = service.source.clone().ok_or("UPDATE_UNAVAILABLE")?;
        let (candidate, cancel, job_id) = {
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
            if automatic && !state.automatic {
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
            state.download = Some(Download {
                id: id.clone(),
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
            (candidate, cancel, id)
        };
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let result = Self::prepare(&app, source, &candidate, &job_id, &cancel).await;
            let service = app.state::<Self>();
            let mut state = service.state.lock().unwrap();
            let automatic = state.automatic;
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
        source
            .download(&candidate.update, &archive, cancel, |received, total| {
                if last.elapsed() < Duration::from_millis(150) {
                    return;
                }
                last = Instant::now();
                let mut state = service.state.lock().unwrap();
                if state
                    .download
                    .as_ref()
                    .is_some_and(|work| work.id == job && !work.cancel.is_cancelled())
                {
                    state.received = received;
                    state.total = total;
                    service.changed(app, &mut state);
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
            state.download.take()
        };
        if let Some(work) = work {
            work.cancel.cancel();
            if let Some(root) = work.staging_path {
                let _ = std::fs::remove_dir_all(root);
            }
        }
    }

    pub fn ready_candidate(&self) -> Option<String> {
        let state = self.state.lock().unwrap();
        (state.phase == Phase::Ready)
            .then(|| {
                state
                    .candidate
                    .as_ref()
                    .map(|candidate| candidate.id.clone())
            })
            .flatten()
    }

    pub fn install(
        &self,
        app: &AppHandle,
        id: &str,
        preference_revision: u64,
        permit: impl FnOnce() -> Result<()>,
        finalize: impl FnOnce() -> Result<()>,
    ) -> Result<()> {
        let (candidate, artifact, cancel) = {
            let mut state = self.state.lock().unwrap();
            if state.phase != Phase::Ready
                || state.preferences.as_ref().ok().map(|value| value.revision)
                    != Some(preference_revision)
            {
                return Err("UPDATE_CANDIDATE_EXPIRED");
            }
            let candidate = state
                .candidate
                .as_ref()
                .filter(|item| item.id == id)
                .ok_or("UPDATE_CANDIDATE_EXPIRED")?
                .clone();
            let job = state
                .download
                .as_ref()
                .filter(|job| !job.cancel.is_cancelled())
                .ok_or("UPDATE_CANDIDATE_EXPIRED")?;
            let artifact = job.artifact.clone().ok_or("UPDATE_CANDIDATE_EXPIRED")?;
            let cancel = job.cancel.clone();
            state.phase = Phase::Installing;
            self.changed(app, &mut state);
            (candidate, artifact, cancel)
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
                    || {
                        // Serialize opt out with the CloseGate transition into the swap.
                        let state = self.state.lock().unwrap();
                        if cancel.is_cancelled()
                            || state.preferences.as_ref().ok().map(|value| value.revision)
                                != Some(preference_revision)
                        {
                            return Err("UPDATE_CANCELLED");
                        }
                        permit()
                    },
                    finalize,
                )
            });
        let mut state = self.state.lock().unwrap();
        if let Err(code) = result {
            if cancel.is_cancelled() {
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
    ) -> std::result::Result<UpdatePreferencesV1, ContractError> {
        let service = app.state::<Self>();
        let mut state = service.state.lock().unwrap();
        let expected = request.expected_revision;
        let auto = request.auto_update;
        let fresh_intent = state
            .preferences
            .as_ref()
            .ok()
            .is_none_or(|value| value.revision == expected);
        if !auto && fresh_intent {
            state.stop_automatic();
        }
        let store = app.state::<SettingsStore>();
        let result = store.write_update_preferences(request);
        state.preferences = store.read_update_preferences();
        if state.preferences.is_err() {
            state.automatic = false;
        }
        if let Ok(value) = &result {
            // A durable operation receipt may predate a newer preference write.
            if state.preferences.as_ref().ok() == Some(value) && (fresh_intent || !auto) {
                state.automatic = value.auto_update;
            }
        }
        let start = state.automatic && matches!(state.phase, Phase::Available | Phase::Error);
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

#[tauri::command]
pub fn start_app_updater(window: WebviewWindow, app: AppHandle) -> Result<()> {
    main_window(&window)?;
    Service::start(&app);
    Ok(())
}

#[tauri::command]
pub fn read_update_state(window: WebviewWindow, app: AppHandle) -> Result<serde_json::Value> {
    main_window(&window)?;
    let service = app.state::<Service>();
    let state = service.state.lock().unwrap();
    serde_json::to_value(service.view(&state)).map_err(|_| "INTERNAL")
}

#[tauri::command]
pub fn check_app_update(
    window: WebviewWindow,
    app: AppHandle,
    operation_id: uuid::Uuid,
) -> Result<()> {
    main_window(&window)?;
    let _ = operation_id;
    Service::check(&app, true);
    Ok(())
}

#[tauri::command]
pub fn download_app_update(
    window: WebviewWindow,
    app: AppHandle,
    candidate_id: String,
    operation_id: uuid::Uuid,
) -> Result<()> {
    main_window(&window)?;
    let _ = operation_id;
    Service::download(&app, &candidate_id, false)
}

#[tauri::command]
pub async fn open_update_release(window: WebviewWindow, app: AppHandle) -> Result<()> {
    main_window(&window)?;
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
    tauri::async_runtime::spawn_blocking(move || {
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
    operation_id: uuid::Uuid,
) -> Result<String> {
    main_window(&window)?;
    let _ = operation_id;
    if app.state::<Service>().ready_candidate().as_deref() != Some(&candidate_id) {
        return Err("UPDATE_CANDIDATE_EXPIRED");
    }
    crate::request_update_close(&app, candidate_id)
}
