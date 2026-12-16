//! Stage a local file URL for the user to paste in Feishu or Teams. Launching
//! the client and preparing the pasteboard cannot establish delivery.
mod hint;

use super::*;
use crate::share::{
    adapter::{
        Candidate, DispatchResult, EncodedShare, InstallationIdentity, ShareAdapter, ShareInput,
        FILE_ONLY,
    },
    contracts::{ShareErrorCode as Error, ShareFailure, TargetId},
};
use objc2::runtime::ProtocolObject;
use objc2_app_kit::{
    NSApplicationActivationOptions, NSPasteboard, NSPasteboardContentsOptions,
    NSRunningApplication, NSWorkspace, NSWorkspaceOpenConfiguration,
};
use objc2_foundation::{NSArray, NSError, NSURL};
use std::{cell::RefCell, sync::mpsc, time::Duration};
use tauri::{AppHandle, Manager};
use tempfile::TempDir;

// This fixed AppLink opens the global search panel on the verified desktop
// release. Neither the file name nor the selected text belongs in the URL.
const FEISHU_SEARCH: &str = "feishu://applink.feishu.cn/client/search/open";
const LEASE: Duration = Duration::from_secs(15 * 60);
const MAX_LEASES: usize = 16;

pub(crate) fn adapter(app: AppHandle, target: Target) -> Arc<dyn ShareAdapter> {
    Arc::new(ClipboardAdapter { app, target })
}

struct ClipboardAdapter {
    app: AppHandle,
    target: Target,
}

fn supported(found: &Probe) -> Option<&Installation> {
    let Probe::Installed(installs) = found else {
        return None;
    };
    let [install] = installs.as_slice() else {
        return None;
    };
    (install.route == Route::Desktop && install.capabilities == MESSAGE_FILE_ONLY)
        .then_some(install)
}

pub(super) fn candidate(target: Target, found: Probe) -> adapter::Probe {
    let identity = supported(&found).map(|install| InstallationIdentity(install.identity));
    let mut result = unavailable_candidate(target.id(), found);
    if let (Some(identity), adapter::Probe::Installed(candidate)) = (identity, &mut result) {
        candidate.identity = identity;
        candidate.target.actions[0].support = FILE_ONLY;
    }
    result
}

impl ShareAdapter for ClipboardAdapter {
    fn target_id(&self) -> TargetId {
        self.target.id()
    }

    fn probe(&self, deadline: Instant) -> adapter::Probe {
        candidate(self.target, probe(self.target, deadline))
    }

    fn encode(
        &self,
        candidate: &Candidate,
        input: ShareInput<'_>,
    ) -> Result<Box<dyn EncodedShare>, ShareFailure> {
        let (directory, path) = input.stage_file_only()?;
        Ok(Box::new(FileShare {
            app: self.app.clone(),
            target: self.target,
            identity: candidate.identity,
            directory,
            path,
        }))
    }
}

struct FileShare {
    app: AppHandle,
    target: Target,
    identity: InstallationIdentity,
    directory: TempDir,
    path: PathBuf,
}

impl EncodedShare for FileShare {
    fn encoded_bytes(&self) -> usize {
        0
    }

    fn dispatch(self: Box<Self>, deadline: Instant) -> DispatchResult {
        let found = probe(self.target, deadline);
        let Some(install) = supported(&found).filter(|i| i.identity == self.identity.0) else {
            return DispatchResult::Rejected(Error::TargetChanged.into());
        };
        let settings = self.app.state::<crate::settings::SettingsStore>().read();
        let locale =
            autoreleasepool(|_| crate::settings_commands::effective_locale(&settings.value));
        let bundle = install.path.clone();
        let (sender, receiver) = mpsc::channel();
        if self
            .app
            .run_on_main_thread(move || launch(bundle, deadline, sender))
            .is_err()
        {
            return DispatchResult::Rejected(Error::TargetRejected.into());
        }
        // Waiting on the worker keeps the staged file out of AppKit's callback.
        // A missing or late launch reply cannot retain or publish the file.
        let launch = match receiver.recv_timeout(deadline.saturating_duration_since(Instant::now()))
        {
            Ok(Ok(launch)) => launch,
            Ok(Err(code)) => return DispatchResult::Rejected(code.into()),
            Err(_) => return DispatchResult::Rejected(Error::TargetProbeTimeout.into()),
        };
        let (sender, receiver) = mpsc::channel();
        let app = self.app.clone();
        if app
            .run_on_main_thread(move || {
                let _ = sender.send(self.publish(launch, deadline, &locale));
            })
            .is_err()
        {
            return DispatchResult::Rejected(Error::TargetRejected.into());
        }
        match receiver.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok(Ok(())) => DispatchResult::HandedOff,
            Ok(Err(code)) => DispatchResult::Rejected(code.into()),
            Err(_) => DispatchResult::Unknown,
        }
    }
}

// A new copy must not delete a file that a client may still be uploading.
// Track ownership by pasteboard generation and release every copy on exit.
thread_local! {
    static FILES: RefCell<BTreeMap<isize, TempDir>> = const { RefCell::new(BTreeMap::new()) };
}

fn clear_if_owned(board: &NSPasteboard, generation: isize) {
    if board.changeCount() == generation {
        board.clearContents();
    }
}

pub(crate) fn clear() {
    hint::hide();
    let files = FILES.with(RefCell::take);
    if let Some(&latest) = files.keys().next_back() {
        clear_if_owned(&NSPasteboard::generalPasteboard(), latest);
    }
}

fn copy_file(board: &NSPasteboard, expected: isize, path: &Path) -> Result<isize, Error> {
    let url = NSURL::from_file_path(path).ok_or(Error::AttachmentUnavailable)?;
    let items = NSArray::from_slice(&[ProtocolObject::from_ref(&*url)]);
    if board.changeCount() != expected {
        return Err(Error::TargetRejected);
    }
    let generation =
        board.prepareForNewContentsWithOptions(NSPasteboardContentsOptions::CurrentHostOnly);
    if !board.writeObjects(&items) || board.changeCount() != generation {
        return Err(Error::AttachmentUnavailable);
    }
    Ok(generation)
}

struct Launch {
    client: Retained<NSRunningApplication>,
    clipboard_generation: isize,
}

fn launch(bundle: PathBuf, deadline: Instant, sender: mpsc::Sender<Result<Launch, Error>>) {
    let Some(url) = NSURL::from_file_path(&bundle) else {
        let _ = sender.send(Err(Error::TargetChanged));
        return;
    };
    if Instant::now() >= deadline {
        let _ = sender.send(Err(Error::TargetProbeTimeout));
        return;
    }
    let clipboard_generation = NSPasteboard::generalPasteboard().changeCount();
    let config = NSWorkspaceOpenConfiguration::configuration();
    // The user can press ⌘V as soon as the client comes forward. Keep it in the
    // background until the clipboard holds this attachment.
    config.setActivates(false);
    config.setAllowsRunningApplicationSubstitution(false);
    config.setAddsToRecentItems(false);
    let callback = block2::RcBlock::new(
        move |running: *mut NSRunningApplication, error: *mut NSError| {
            // SAFETY: NSWorkspace supplies a valid optional object for the duration of the block.
            let result = match unsafe { Retained::retain(running) } {
                Some(client) if error.is_null() => {
                    let path = client.bundleURL().and_then(|url| url.to_file_path());
                    if path.as_ref() == Some(&bundle) {
                        Ok(Launch {
                            client,
                            clipboard_generation,
                        })
                    } else {
                        Err(Error::TargetChanged)
                    }
                }
                _ => Err(Error::TargetRejected),
            };
            let _ = sender.send(result);
        },
    );
    NSWorkspace::sharedWorkspace().openApplicationAtURL_configuration_completionHandler(
        &url,
        &config,
        Some(&callback),
    );
}

// Teams can decline NSRunningApplication activation even when it is
// running. Ask Launch Services to reopen the same verified app after the
// copy, so an immediate paste can never pick up the previous clipboard.
// No file URL, account or conversation is passed to the application.
fn activate_teams(bundle: &NSURL) {
    let config = NSWorkspaceOpenConfiguration::configuration();
    config.setActivates(true);
    config.setAllowsRunningApplicationSubstitution(false);
    config.setAddsToRecentItems(false);
    config.setPromptsUserIfNeeded(false);
    NSWorkspace::sharedWorkspace()
        .openApplicationAtURL_configuration_completionHandler(bundle, &config, None);
}

fn open_feishu_search(bundle: &NSURL) {
    let Some(url) = NSURL::URLWithString(&NSString::from_str(FEISHU_SEARCH)) else {
        return;
    };
    let config = NSWorkspaceOpenConfiguration::configuration();
    config.setAllowsRunningApplicationSubstitution(false);
    config.setAddsToRecentItems(false);
    config.setPromptsUserIfNeeded(false);
    NSWorkspace::sharedWorkspace().openURLs_withApplicationAtURL_configuration_completionHandler(
        &NSArray::from_slice(&[&*url]),
        bundle,
        &config,
        None,
    );
}

impl FileShare {
    fn publish(self, launch: Launch, deadline: Instant, locale: &str) -> Result<(), Error> {
        if Instant::now() >= deadline {
            return Err(Error::TargetProbeTimeout);
        }
        if FILES.with(|files| files.borrow().len() >= MAX_LEASES) {
            return Err(Error::ShareBusy);
        }
        if launch.client.isTerminated() {
            return Err(Error::TargetRejected);
        }
        let bundle = launch.client.bundleURL().ok_or(Error::TargetChanged)?;
        let board = NSPasteboard::generalPasteboard();
        let generation = copy_file(&board, launch.clipboard_generation, &self.path)?;
        if self.target == Target::Teams {
            activate_teams(&bundle);
        } else {
            if !launch
                .client
                .activateWithOptions(NSApplicationActivationOptions::empty())
            {
                clear_if_owned(&board, generation);
                return Err(Error::TargetRejected);
            }
            // Feishu search is optional. The user can still select a chat manually.
            open_feishu_search(&bundle);
        }
        FILES.with(|files| files.borrow_mut().insert(generation, self.directory));
        hint::show(locale, self.target);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(LEASE).await;
            let _ = self.app.run_on_main_thread(move || {
                if FILES
                    .with(|files| files.borrow_mut().remove(&generation))
                    .is_some()
                {
                    clear_if_owned(&NSPasteboard::generalPasteboard(), generation);
                }
            });
        });
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use objc2_app_kit::{NSPasteboardTypeFileURL, NSPasteboardTypeString};

    #[test]
    fn search_opens_the_unfiltered_panel_without_a_recipient_or_payload() {
        let link = url::Url::parse(FEISHU_SEARCH).unwrap();
        assert_eq!(link.scheme(), "feishu");
        assert_eq!(link.host_str(), Some("applink.feishu.cn"));
        assert_eq!(link.path(), "/client/search/open");
        assert_eq!(link.query(), None);
        assert_eq!(link.fragment(), None);
    }

    #[test]
    fn only_a_single_verified_desktop_release_is_supported() {
        for (target, app) in [(Target::Feishu, FEISHU), (Target::Teams, TEAMS)] {
            let mut install = Installation::new(
                Route::Desktop,
                "/Client.app".into(),
                app.evidence_version.into(),
                b"fixture",
                app.capabilities,
            );
            let check = |installs, expected| {
                let adapter::Probe::Installed(row) = candidate(target, Probe::Installed(installs))
                else {
                    panic!("expected an installed client");
                };
                assert_eq!(row.target.target_id, target.id());
                assert_eq!(row.target.actions[0].support, expected);
            };
            let unavailable = contracts::ActionAvailability::Unavailable {
                reason: Error::TargetUnverified,
            };
            check(vec![install.clone()], FILE_ONLY);
            check(vec![install.clone(), install.clone()], unavailable.clone());
            install.capabilities = MESSAGE_UNVERIFIED;
            check(vec![install], unavailable);
            assert!(matches!(
                candidate(target, Probe::NotInstalled),
                adapter::Probe::NotInstalled
            ));
        }
    }

    #[test]
    fn pasteboard_contains_only_a_file_and_respects_new_copies() {
        autoreleasepool(|_| {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("飞书 测试 #1.md");
            std::fs::write(&path, b"saved").unwrap();
            let board = NSPasteboard::pasteboardWithUniqueName();
            let first = copy_file(&board, board.changeCount(), &path).unwrap();
            let url = board
                .stringForType(unsafe { NSPasteboardTypeFileURL })
                .unwrap();
            assert_eq!(
                NSURL::URLWithString(&url).unwrap().to_file_path().as_ref(),
                Some(&path)
            );
            assert!(board
                .stringForType(unsafe { NSPasteboardTypeString })
                .is_none());

            board.clearContents();
            let text = NSString::from_str("new clipboard");
            assert!(board.setString_forType(&text, unsafe { NSPasteboardTypeString }));
            assert_eq!(copy_file(&board, first, &path), Err(Error::TargetRejected));
            clear_if_owned(&board, first);
            assert_eq!(
                board
                    .stringForType(unsafe { NSPasteboardTypeString })
                    .unwrap(),
                text
            );
            let last = copy_file(&board, board.changeCount(), &path).unwrap();
            clear_if_owned(&board, last);
            assert!(board
                .stringForType(unsafe { NSPasteboardTypeFileURL })
                .is_none());
            // SAFETY: This private test pasteboard is never used again.
            unsafe {
                let _: () = msg_send![&*board, releaseGlobally];
            }
        });
    }

    #[test]
    #[ignore = "requires a supported signed Teams installation on macOS"]
    fn installed_teams_offers_only_a_file_handoff() {
        let found = probe(Target::Teams, Instant::now() + Duration::from_secs(2));
        let install = supported(&found).unwrap();
        assert_eq!(install.version, TEAMS.evidence_version);
        let expected = InstallationIdentity(install.identity);
        let adapter::Probe::Installed(row) = candidate(Target::Teams, found) else {
            panic!("expected the Teams installation");
        };
        assert_eq!(row.identity, expected);
        assert_eq!(row.target.target_id, TargetId::Teams);
        assert_eq!(row.target.actions.len(), 1);
        assert_eq!(row.target.actions[0].support, FILE_ONLY);
    }

    #[test]
    #[ignore = "requires a supported signed Feishu installation on macOS"]
    fn installed_feishu_matches_the_verified_release() {
        let found = probe(Target::Feishu, Instant::now() + Duration::from_secs(2));
        let install = supported(&found).unwrap();
        assert_eq!(install.version, FEISHU.evidence_version);
    }
}
