//! Feishu consumes a local file URL when the user pastes in a chat. Launching
//! the client and preparing the pasteboard cannot establish delivery.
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
use tauri::AppHandle;
use tempfile::TempDir;

const LEASE: Duration = Duration::from_secs(15 * 60);
const MAX_LEASES: usize = 16;

pub(crate) fn adapter(app: AppHandle) -> Arc<dyn ShareAdapter> {
    Arc::new(Feishu(app))
}

struct Feishu(AppHandle);

fn supported(found: &Probe) -> Option<&Installation> {
    let Probe::Installed(installs) = found else {
        return None;
    };
    let [install] = installs.as_slice() else {
        return None;
    };
    (install.route == Route::Desktop && install.capabilities == FEISHU.capabilities)
        .then_some(install)
}

impl ShareAdapter for Feishu {
    fn target_id(&self) -> TargetId {
        TargetId::Feishu
    }

    fn probe(&self, deadline: Instant) -> adapter::Probe {
        let found = probe(Target::Feishu, deadline);
        let identity = supported(&found).map(|install| InstallationIdentity(install.identity));
        let mut result = unavailable_candidate(TargetId::Feishu, found);
        if let (Some(identity), adapter::Probe::Installed(candidate)) = (identity, &mut result) {
            candidate.identity = identity;
            candidate.target.actions[0].support = FILE_ONLY;
        }
        result
    }

    fn encode(
        &self,
        candidate: &Candidate,
        input: ShareInput<'_>,
    ) -> Result<Box<dyn EncodedShare>, ShareFailure> {
        let (directory, path) = input.stage_file_only()?;
        Ok(Box::new(FileShare {
            app: self.0.clone(),
            identity: candidate.identity,
            directory,
            path,
        }))
    }
}

struct FileShare {
    app: AppHandle,
    identity: InstallationIdentity,
    directory: TempDir,
    path: PathBuf,
}

impl EncodedShare for FileShare {
    fn encoded_bytes(&self) -> usize {
        0
    }

    fn dispatch(self: Box<Self>, deadline: Instant) -> DispatchResult {
        let found = probe(Target::Feishu, deadline);
        let Some(install) = supported(&found).filter(|i| i.identity == self.identity.0) else {
            return DispatchResult::Rejected(Error::TargetChanged.into());
        };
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
                let _ = sender.send(self.publish(launch, deadline));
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

// A new copy must not delete a file that Feishu may still be uploading.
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
    // The user can press ⌘V as soon as Feishu comes forward. Keep it in the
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

impl FileShare {
    fn publish(self, launch: Launch, deadline: Instant) -> Result<(), Error> {
        if Instant::now() >= deadline {
            return Err(Error::TargetProbeTimeout);
        }
        if FILES.with(|files| files.borrow().len() >= MAX_LEASES) {
            return Err(Error::ShareBusy);
        }
        if launch.client.isTerminated() {
            return Err(Error::TargetRejected);
        }
        let board = NSPasteboard::generalPasteboard();
        let generation = copy_file(&board, launch.clipboard_generation, &self.path)?;
        if !launch
            .client
            .activateWithOptions(NSApplicationActivationOptions::empty())
        {
            clear_if_owned(&board, generation);
            return Err(Error::TargetRejected);
        }
        FILES.with(|files| files.borrow_mut().insert(generation, self.directory));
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
    fn only_a_single_verified_feishu_release_is_supported() {
        let mut install = Installation::new(
            Route::Desktop,
            "/Feishu.app".into(),
            FEISHU.evidence_version.into(),
            b"fixture",
            FEISHU.capabilities,
        );
        assert!(supported(&Probe::Installed(vec![install.clone()])).is_some());
        assert!(supported(&Probe::Installed(vec![install.clone(), install.clone()])).is_none());
        install.capabilities = MESSAGE_UNVERIFIED;
        assert!(supported(&Probe::Installed(vec![install])).is_none());
        assert!(supported(&Probe::NotInstalled).is_none());
    }

    #[test]
    fn feishu_pasteboard_contains_only_a_file_and_respects_new_copies() {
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
    #[ignore = "requires a supported signed Feishu installation on macOS"]
    fn installed_feishu_matches_the_verified_release() {
        let found = probe(Target::Feishu, Instant::now() + Duration::from_secs(2));
        let install = supported(&found).unwrap();
        assert_eq!(install.version, FEISHU.evidence_version);
    }
}
