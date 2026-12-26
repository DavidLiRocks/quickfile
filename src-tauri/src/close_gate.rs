use crate::{
    error::ReaderError,
    session::SessionStore,
    settings::SettingsStore,
    updater::{self, InstallIntent},
};
use serde::Deserialize;
use std::{
    collections::VecDeque,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Mutex,
    },
};
use tauri::{AppHandle, Emitter, Manager};
use uuid::Uuid;

const CANCELLED_CLOSE_LIMIT: usize = 64;
pub const UPDATE_EXIT_CODE: i32 = 86;
type CloseResult = Result<(), &'static str>;
type Installation = tokio::sync::watch::Receiver<Option<CloseResult>>;

#[derive(Default)]
pub struct CloseGate {
    pub allowed: AtomicBool,
    requests: Mutex<CloseRequests>,
}

#[derive(Default)]
struct CloseRequests {
    pending: Option<PendingClose>,
    startup_checked: bool,
    cancelled: VecDeque<(String, &'static str)>,
    completed: Option<String>,
    finder_generation: u64,
    restart_requests: VecDeque<RestartRequest>,
    exit: Option<UpdateExit>,
}

struct PendingClose {
    id: String,
    intent: Option<InstallIntent>,
    restart: bool,
    finder_generation: u64,
    installing: Option<Installation>,
    swapping: bool,
    relay_failed: bool,
}

struct RestartRequest {
    operation: Uuid,
    candidate_id: String,
    download_id: String,
    id: String,
}

struct UpdateExit {
    decision: Option<mpsc::SyncSender<CloseResult>>,
    attempt_armed: bool,
    drained: mpsc::Receiver<()>,
    target: PathBuf,
    restart: bool,
}

pub struct CommittedUpdate {
    pub target: PathBuf,
    pub restart: bool,
}

enum Finish {
    Done,
    Exit,
    Wait(Installation),
    Install(
        InstallIntent,
        tokio::sync::watch::Sender<Option<CloseResult>>,
        Installation,
    ),
}

impl CloseRequests {
    fn open(&mut self, intent: Option<InstallIntent>, restart: bool) -> String {
        let id = Uuid::new_v4().to_string();
        self.pending = Some(PendingClose {
            id: id.clone(),
            intent,
            restart,
            finder_generation: self.finder_generation,
            installing: None,
            swapping: false,
            relay_failed: false,
        });
        id
    }

    fn cancel(&mut self, reason: &'static str) {
        let pending = self.pending.take().unwrap();
        self.cancelled.push_back((pending.id, reason));
        if self.cancelled.len() > CANCELLED_CLOSE_LIMIT {
            self.cancelled.pop_front();
        }
    }

    fn complete(&mut self) {
        self.completed = self.pending.take().map(|pending| pending.id);
    }
}

impl CloseGate {
    fn startup_request(&self) -> Option<String> {
        let mut requests = self.requests.lock().ok()?;
        if requests.startup_checked {
            return None;
        }
        requests.startup_checked = true;
        let pending = requests.pending.as_ref()?;
        (!pending.restart && pending.installing.is_none()).then(|| pending.id.clone())
    }

    fn request(&self, intent: Option<InstallIntent>) -> Result<String, &'static str> {
        let mut requests = self.requests.lock().map_err(|_| "INTERNAL")?;
        if self.allowed.load(Ordering::SeqCst) {
            return Err("TOKEN_EXPIRED");
        }
        Ok(match &requests.pending {
            Some(pending) => pending.id.clone(),
            None => requests.open(intent, false),
        })
    }

    fn restart(
        &self,
        candidate_id: &str,
        download_id: &str,
        operation: Uuid,
        available: Option<InstallIntent>,
    ) -> Result<(String, bool), &'static str> {
        let mut requests = self.requests.lock().map_err(|_| "INTERNAL")?;
        if let Some(old) = requests
            .restart_requests
            .iter()
            .find(|old| old.operation == operation)
        {
            if old.candidate_id != candidate_id || old.download_id != download_id {
                return Err("OPERATION_REUSED");
            }
            let waiting = requests
                .pending
                .as_ref()
                .is_some_and(|pending| pending.id == old.id && pending.installing.is_none());
            return Ok((old.id.clone(), waiting));
        }
        let intent = available
            .filter(|intent| {
                intent.candidate_id == candidate_id && intent.download_id == download_id
            })
            .ok_or("UPDATE_CANDIDATE_EXPIRED")?;
        if self.allowed.load(Ordering::SeqCst) {
            return Err("TOKEN_EXPIRED");
        }
        let id = match &requests.pending {
            Some(pending) if pending.restart && pending.intent.as_ref() == Some(&intent) => {
                pending.id.clone()
            }
            Some(_) => return Err("UPDATE_BUSY"),
            None => requests.open(Some(intent), true),
        };
        requests.restart_requests.push_back(RestartRequest {
            operation,
            candidate_id: candidate_id.into(),
            download_id: download_id.into(),
            id: id.clone(),
        });
        if requests.restart_requests.len() > CANCELLED_CLOSE_LIMIT {
            requests.restart_requests.pop_front();
        }
        Ok((id, true))
    }

    fn finish(
        &self,
        id: &str,
        exit: bool,
        proof: bool,
        defer_update: bool,
    ) -> Result<Finish, &'static str> {
        let mut requests = self.requests.lock().map_err(|_| "INTERNAL")?;
        if requests.completed.as_deref() == Some(id) {
            return if exit {
                Ok(Finish::Done)
            } else {
                Err("TOKEN_EXPIRED")
            };
        }
        if let Some((_, reason)) = requests
            .cancelled
            .iter()
            .find(|(cancelled, _)| cancelled == id)
        {
            return if exit { Err(reason) } else { Ok(Finish::Done) };
        }
        let pending = requests
            .pending
            .as_mut()
            .filter(|pending| pending.id == id)
            .ok_or("TOKEN_EXPIRED")?;
        if !exit {
            if pending.swapping {
                return Err("UPDATE_IN_PROGRESS");
            }
            requests.cancel("TOKEN_EXPIRED");
            return Ok(Finish::Done);
        }
        if let Some(existing) = &pending.installing {
            return Ok(Finish::Wait(existing.clone()));
        }
        if let Some(intent) = pending.intent.clone().filter(|_| !defer_update) {
            if proof {
                let (sender, receiver) = tokio::sync::watch::channel(None);
                pending.installing = Some(receiver.clone());
                return Ok(Finish::Install(intent, sender, receiver));
            }
            if pending.restart {
                requests.cancel("UPDATE_CLOSE_UNSAVED");
                return Err("UPDATE_CLOSE_UNSAVED");
            }
        }
        requests.complete();
        self.allowed.store(true, Ordering::SeqCst);
        Ok(Finish::Exit)
    }

    fn commit_swap(&self, id: &str, swap: &mut dyn FnMut() -> CloseResult) -> CloseResult {
        let mut requests = self.requests.lock().map_err(|_| "INTERNAL")?;
        let generation = requests.finder_generation;
        let pending = requests
            .pending
            .as_mut()
            .filter(|pending| pending.id == id)
            .ok_or("UPDATE_CANCELLED")?;
        if pending.finder_generation != generation {
            return Err("UPDATE_FINDER_PENDING");
        }
        swap()?;
        pending.swapping = true;
        Ok(())
    }

    fn complete_revoked_auto_quit(&self, id: &str, has_finder_work: impl FnOnce() -> bool) -> bool {
        let mut requests = self.requests.lock().unwrap();
        if !requests.pending.as_ref().is_some_and(|pending| {
            pending.id == id
                && !pending.restart
                && !pending.swapping
                && pending.installing.is_some()
                && pending.finder_generation == requests.finder_generation
        }) || has_finder_work()
        {
            return false;
        }
        requests.complete();
        self.allowed.store(true, Ordering::SeqCst);
        true
    }

    fn fail_install(&self, id: &str, code: &'static str) {
        let mut requests = self.requests.lock().unwrap();
        if requests
            .pending
            .as_ref()
            .is_some_and(|pending| pending.id == id)
        {
            requests.exit = None;
            requests.cancel(code);
        }
    }

    fn request_verified_exit(
        &self,
        app: &AppHandle,
        id: &str,
        target: &Path,
        drained: mpsc::Receiver<()>,
    ) -> CloseResult {
        let (sender, receiver) = mpsc::sync_channel(1);
        {
            let mut requests = self.requests.lock().map_err(|_| "INTERNAL")?;
            let pending = requests
                .pending
                .as_ref()
                .filter(|pending| pending.id == id && pending.swapping)
                .ok_or("UPDATE_CANCELLED")?;
            let restart = pending.restart;
            requests.exit = Some(UpdateExit {
                decision: Some(sender),
                attempt_armed: false,
                drained,
                target: target.to_owned(),
                restart,
            });
        }
        app.exit(UPDATE_EXIT_CODE);
        receiver.recv().unwrap_or(Err("UPDATE_INSTALL_INTERRUPTED"))
    }

    pub fn is_verified_exit_queued(&self) -> bool {
        self.requests
            .lock()
            .unwrap()
            .exit
            .as_ref()
            .is_some_and(|exit| exit.decision.is_some())
    }

    /// The first request only schedules a checkpoint after Tao drains native
    /// events. The second request, also on the event loop, makes the decision.
    pub fn arm_exit_attempt(&self) -> bool {
        let mut requests = self.requests.lock().unwrap();
        let Some(exit) = requests
            .exit
            .as_mut()
            .filter(|exit| exit.decision.is_some())
        else {
            return false;
        };
        exit.attempt_armed = true;
        true
    }

    pub fn decide_exit_attempt(&self) -> Option<CloseResult> {
        let mut requests = self.requests.lock().unwrap();
        let relay_failed = requests
            .pending
            .as_ref()
            .is_none_or(|pending| pending.relay_failed);
        let exit = requests.exit.as_mut()?;
        if !exit.attempt_armed {
            return None;
        }
        let decision = exit.decision.take()?;
        let result = if relay_failed {
            Err("UPDATE_FINDER_HANDOFF")
        } else {
            requests.complete();
            self.allowed.store(true, Ordering::SeqCst);
            Ok(())
        };
        let _ = decision.send(result);
        Some(result)
    }

    pub fn drain_verified_exit(&self) -> Option<CommittedUpdate> {
        let exit = self.requests.lock().unwrap().exit.take()?;
        // The worker no longer calls the event loop after the exit decision.
        // Drain its installation lock before starting the replacement process.
        let _ = exit.drained.recv();
        Some(CommittedUpdate {
            target: exit.target,
            restart: exit.restart,
        })
    }

    pub fn finder_event(
        &self,
        handoff: impl FnOnce(updater::relay::ExitStage) -> CloseResult,
    ) -> bool {
        let mut requests = self.requests.lock().unwrap();
        if self.allowed.load(Ordering::SeqCst) && requests.exit.is_some() {
            // FinderRelay keeps a failed write for the final drain instead of
            // dropping the event after the event loop has accepted exit.
            if let Err(code @ ("BATCH_CAPACITY" | "BATCH_INPUT_LIMIT")) =
                handoff(updater::relay::ExitStage::Committed)
            {
                eprintln!("QuickFile Finder handoff rejected: {code}");
            }
            return true;
        }
        requests.finder_generation += 1;
        let Some(pending) = requests.pending.as_mut().filter(|pending| pending.swapping) else {
            return false;
        };
        pending.relay_failed |= handoff(updater::relay::ExitStage::Pending).is_err();
        true
    }

    pub fn with_relay_available(&self, pump: impl FnOnce()) {
        let requests = self.requests.lock().unwrap();
        if !self.allowed.load(Ordering::SeqCst)
            && !requests
                .pending
                .as_ref()
                .is_some_and(|pending| pending.swapping)
        {
            pump();
        }
    }
}

pub fn reopen_verified_app(
    update: CommittedUpdate,
    late_files: Vec<Vec<PathBuf>>,
) -> Option<std::process::ChildStdin> {
    match launch_after_exit(&update, late_files, Path::new("/usr/bin/open")) {
        Ok((_, pipe)) => Some(pipe),
        Err(_) => {
            eprintln!("QuickFile UPDATE_FINDER_HANDOFF: could not start LaunchServices handoff");
            if update.restart
                && !std::process::Command::new("/usr/bin/open")
                    .arg("-n")
                    .arg(update.target)
                    .status()
                    .is_ok_and(|status| status.success())
            {
                eprintln!("QuickFile UPDATE_RESTART_FAILED");
            }
            None
        }
    }
}

fn launch_after_exit(
    update: &CommittedUpdate,
    late_files: Vec<Vec<PathBuf>>,
    open: &Path,
) -> std::io::Result<(std::process::Child, std::process::ChildStdin)> {
    use std::{
        io::Write,
        os::unix::ffi::OsStrExt,
        process::{Command, Stdio},
    };
    let mut child = Command::new("/bin/bash")
        .args([
            "--noprofile",
            "--norc",
            "-c",
            include_str!("updater/relaunch.sh"),
            "QuickFile updater",
        ])
        .env_remove("BASH_ENV")
        .arg(open)
        .arg(&update.target)
        .arg(if update.restart { "yes" } else { "no" })
        .stdin(Stdio::piped())
        .spawn()?;
    let mut pipe = child.stdin.take().unwrap();
    let transfer = (|| {
        for paths in late_files {
            let mut seen = std::collections::HashSet::new();
            for file in &paths {
                if seen.insert(file) {
                    pipe.write_all(file.as_os_str().as_bytes())?;
                    pipe.write_all(&[0])?;
                }
            }
            // An empty record ends one Finder delivery. File paths are nonempty.
            pipe.write_all(&[0])?;
        }
        Ok(())
    })();
    if let Err(error) = transfer {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }
    // The child reads the full pipe but waits for EOF before using LaunchServices.
    // The caller keeps it open until the old application process exits.
    Ok((child, pipe))
}

pub fn request_close<R: tauri::Runtime>(app: &AppHandle<R>) {
    let intent = app
        .try_state::<updater::Service>()
        .and_then(|updates| updates.close_intent());
    if let Ok(id) = app.state::<CloseGate>().request(intent) {
        let _ = app.emit_to("main", "quickfile:close-requested", id);
    }
}

// Tauri accepts emits with no listeners. Only repeat an outstanding ordinary
// quit, without opening a new gate or changing the original update intent.
pub fn replay_startup_close<R: tauri::Runtime>(app: &AppHandle<R>) {
    if let Some(id) = app.state::<CloseGate>().startup_request() {
        let _ = app.emit_to("main", "quickfile:close-requested", id);
    }
}

pub fn request_update_close(
    app: &AppHandle,
    candidate_id: &str,
    download_id: &str,
    operation: Uuid,
) -> Result<String, &'static str> {
    let available = app.state::<updater::Service>().close_intent();
    let (id, waiting) =
        app.state::<CloseGate>()
            .restart(candidate_id, download_id, operation, available)?;
    if waiting {
        app.emit_to("main", "quickfile:close-requested", &id)
            .map_err(|_| "UPDATE_BUSY")?;
    }
    Ok(id)
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateCloseProof {
    session_revision: u64,
    settings_revision: u64,
    preference_revision: u64,
}

impl UpdateCloseProof {
    fn check_workspace(self, app: &AppHandle) -> CloseResult {
        if !app
            .state::<SessionStore>()
            .has_close_revision(self.session_revision)
        {
            return Err("UPDATE_CLOSE_UNSAVED");
        }
        let settings = app.state::<SettingsStore>();
        let general = settings.read();
        if !general.writable
            || !general.diagnostics.is_empty()
            || general.value.revision.0 != self.settings_revision
        {
            return Err("UPDATE_CLOSE_UNSAVED");
        }
        Ok(())
    }

    fn check(self, app: &AppHandle) -> CloseResult {
        self.check_workspace(app)?;
        if !app
            .state::<SettingsStore>()
            .read_update_preferences()
            .is_ok_and(|prefs| prefs.revision == self.preference_revision)
        {
            return Err("UPDATE_CLOSE_UNSAVED");
        }
        Ok(())
    }
}

fn install_for_close(
    app: AppHandle,
    id: String,
    proof: UpdateCloseProof,
    intent: InstallIntent,
    sender: tokio::sync::watch::Sender<Option<CloseResult>>,
) {
    tauri::async_runtime::spawn_blocking(move || {
        let gate = app.state::<CloseGate>();
        let service = app.state::<updater::Service>();
        let (drained, wait_for_drain) = mpsc::channel();
        let relay = app.state::<updater::relay::FinderRelay>();
        let result = proof.check(&app).and_then(|()| {
            service.install(
                &app,
                &intent,
                proof.preference_revision,
                |swap| {
                    proof.check(&app)?;
                    if relay.has_volatile_events() {
                        return Err("UPDATE_FINDER_PENDING");
                    }
                    gate.commit_swap(&id, swap)
                },
                |target| gate.request_verified_exit(&app, &id, target, wait_for_drain),
            )
        });
        let ordinary_quit = matches!(
            result,
            Err("UPDATE_CLOSE_UNSAVED" | "UPDATE_CANDIDATE_EXPIRED" | "UPDATE_CANCELLED")
        ) && service.automatic_install_revoked(&intent)
            && proof.check_workspace(&app).is_ok()
            && gate.complete_revoked_auto_quit(&id, || relay.has_volatile_events());
        if ordinary_quit {
            let _ = sender.send(Some(Ok(())));
            app.exit(0);
            return;
        }
        if let Err(code) = result {
            gate.fail_install(&id, code);
            updater::relay::pump(&app);
            let _ = app.emit_to("main", "quickfile:open-events-available", ());
        }
        let _ = sender.send(Some(result));
        let _ = drained.send(());
    });
}

#[tauri::command]
pub async fn finish_close(
    window: tauri::WebviewWindow,
    app: AppHandle,
    request_id: String,
    exit: bool,
    update_proof: Option<UpdateCloseProof>,
    defer_update: Option<bool>,
) -> Result<(), ReaderError> {
    let error = |code: &str| crate::failure(code.into(), "finish-close");
    if window.label() != "main" {
        return Err(error("IPC_PAYLOAD_INVALID"));
    }
    let action = app
        .state::<CloseGate>()
        .finish(
            &request_id,
            exit,
            update_proof.is_some(),
            defer_update == Some(true),
        )
        .map_err(error)?;
    let mut installation = match action {
        Finish::Done => return Ok(()),
        Finish::Exit => {
            app.exit(0);
            return Ok(());
        }
        Finish::Wait(receiver) => receiver,
        Finish::Install(intent, sender, receiver) => {
            install_for_close(app, request_id, update_proof.unwrap(), intent, sender);
            receiver
        }
    };
    loop {
        if let Some(result) = *installation.borrow_and_update() {
            return result.map_err(error);
        }
        installation
            .changed()
            .await
            .map_err(|_| error("UPDATE_INSTALL_INTERRUPTED"))?;
    }
}

#[cfg(test)]
#[path = "../../tests/native-02/close_gate.rs"]
mod tests;
