//! Feishu and Teams share a nonactivating drag card. Feishu also makes
//! the same staged file available for pasting when the clipboard is unchanged.
mod auto_paste;
mod card;

use super::*;
use crate::share::{
    adapter::{
        AttachmentOutcome, AttachmentReceipt, Candidate, DispatchResult, EncodedShare,
        InstallationIdentity, ShareAdapter, ShareInput, FILE_ONLY,
    },
    contracts::{ShareErrorCode as Error, ShareFailure, TargetId},
};
use objc2::runtime::ProtocolObject;
use objc2_app_kit::{
    NSApplicationActivationOptions, NSPasteboard, NSPasteboardContentsOptions,
    NSRunningApplication, NSWorkspace, NSWorkspaceOpenConfiguration,
};
use objc2_foundation::{NSArray, NSError, NSURL};
use std::{cell::RefCell, collections::BTreeSet, rc::Rc, sync::mpsc, time::Duration};
use tauri::{AppHandle, Manager};
use tempfile::TempDir;
use uuid::Uuid;

// This fixed AppLink opens the global search panel on the verified desktop
// release. Neither the file name nor the selected text belongs in the URL.
const FEISHU_SEARCH: &str = "feishu://applink.feishu.cn/client/search/open";
const LEASE: Duration = Duration::from_secs(15 * 60);
const MAX_LEASES: usize = 16;

pub(crate) fn adapter(app: AppHandle, target: Target) -> Arc<dyn ShareAdapter> {
    Arc::new(FileAdapter { app, target })
}

struct FileAdapter {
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

impl ShareAdapter for FileAdapter {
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
        let target = self.target;
        let (sender, receiver) = mpsc::channel();
        if self
            .app
            .run_on_main_thread(move || launch(target, bundle, deadline, sender))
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
            Ok(Ok(outcome)) => outcome,
            Ok(Err(code)) => DispatchResult::Rejected(code.into()),
            Err(_) => DispatchResult::Unknown,
        }
    }
}

// Keep each handed-off copy alive independently while the client imports it.
#[derive(Clone, Copy, PartialEq, Eq, Ord, PartialOrd)]
enum Lease {
    Clipboard(isize),
    Drop(Uuid),
}

thread_local! {
    static FILES: RefCell<BTreeMap<Lease, Rc<TempDir>>> = const { RefCell::new(BTreeMap::new()) };
}

// An accepted Feishu drop and its clipboard entry can outlive each other.
// Count the shared directory once against the staging limit.
fn retained_files(files: &BTreeMap<Lease, Rc<TempDir>>) -> usize {
    files
        .values()
        .map(|dir| dir.path())
        .collect::<BTreeSet<_>>()
        .len()
}

fn clear_if_owned(board: &NSPasteboard, generation: isize) {
    if board.changeCount() == generation {
        board.clearContents();
    }
}

fn release(key: Lease) {
    if FILES
        .with(|files| files.borrow_mut().remove(&key))
        .is_some()
    {
        if let Lease::Clipboard(generation) = key {
            clear_if_owned(&NSPasteboard::generalPasteboard(), generation);
        }
    }
}

fn keep_alive(app: AppHandle, key: Lease, directory: Rc<TempDir>) {
    FILES.with(|files| {
        let mut files = files.borrow_mut();
        if matches!(key, Lease::Clipboard(_)) {
            // Recopying the same card renews its lease. A pending drop still
            // has its own lifetime and older cards may still be importing.
            files.retain(|lease, dir| {
                !matches!(lease, Lease::Clipboard(_)) || !Rc::ptr_eq(dir, &directory)
            });
        }
        files.insert(key, directory);
    });
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(LEASE).await;
        let _ = app.run_on_main_thread(move || release(key));
    });
}

pub(crate) fn clear() {
    card::close();
    let files = FILES.with(RefCell::take);
    if let Some(generation) = files.keys().rev().find_map(|key| match key {
        Lease::Clipboard(generation) => Some(*generation),
        Lease::Drop(_) => None,
    }) {
        clear_if_owned(&NSPasteboard::generalPasteboard(), generation);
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
    clipboard_generation: Option<isize>,
}

fn launch(
    target: Target,
    bundle: PathBuf,
    deadline: Instant,
    sender: mpsc::Sender<Result<Launch, Error>>,
) {
    let Some(url) = NSURL::from_file_path(&bundle) else {
        let _ = sender.send(Err(Error::TargetChanged));
        return;
    };
    if Instant::now() >= deadline {
        let _ = sender.send(Err(Error::TargetProbeTimeout));
        return;
    }
    // Feishu must not come forward until its file is ready to paste. Teams
    // can activate directly because the user starts a separate drag gesture.
    let clipboard_generation =
        (target == Target::Feishu).then(|| NSPasteboard::generalPasteboard().changeCount());
    let config = NSWorkspaceOpenConfiguration::configuration();
    config.setActivates(target == Target::Teams);
    config.setPromptsUserIfNeeded(false);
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
    fn publish(
        self,
        launch: Launch,
        deadline: Instant,
        locale: &str,
    ) -> Result<DispatchResult, Error> {
        if Instant::now() >= deadline {
            return Err(Error::TargetProbeTimeout);
        }
        if card::is_dragging() || FILES.with(|files| retained_files(&files.borrow()) >= MAX_LEASES)
        {
            return Err(Error::ShareBusy);
        }
        if launch.client.isTerminated() {
            return Err(Error::TargetRejected);
        }
        let directory = Rc::new(self.directory);
        let card = card::prepare(self.target, self.app, directory, &self.path, locale)?;
        let result = card.receipt();
        if self.target == Target::Feishu {
            let bundle = launch.client.bundleURL().ok_or(Error::TargetChanged)?;
            let board = NSPasteboard::generalPasteboard();
            // If the user copied something during launch or the pasteboard
            // refuses the write, dragging still works with the original file.
            let copied = launch
                .clipboard_generation
                .and_then(|expected| copy_file(&board, expected, &self.path).ok());
            if !launch
                .client
                .activateWithOptions(NSApplicationActivationOptions::empty())
            {
                if let Some(generation) = copied {
                    clear_if_owned(&board, generation);
                }
                return Err(Error::TargetRejected);
            }
            if let Some(generation) = copied {
                card.copied(generation);
                if card.assist(launch.client) {
                    card::show(card);
                    return Ok(result);
                }
            }
            open_feishu_search(&bundle);
        }
        card::show(card);
        Ok(result)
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
    fn clipboard_and_drop_share_one_copy_until_both_have_expired() {
        let mut files = BTreeMap::new();
        let id = Uuid::new_v4();
        let directory = Rc::new(tempfile::tempdir().unwrap());
        let path = directory.path().join("飞书 测试.md");
        std::fs::write(&path, b"saved").unwrap();
        files.insert(Lease::Clipboard(1), directory.clone());
        files.insert(Lease::Drop(id), directory);
        assert_eq!(retained_files(&files), 1);
        files.remove(&Lease::Clipboard(1));
        assert_eq!(std::fs::read(&path).unwrap(), b"saved");
        files.remove(&Lease::Drop(id));
        assert!(!path.exists());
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
