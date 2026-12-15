//! WeChat's macOS share extension takes one saved file. Opening it says nothing
//! about the user's final choice of recipient, cancellation or delivery.
use super::*;
use crate::share::{
    adapter::{
        Candidate, DispatchResult, EncodedShare, InstallationIdentity, ShareAdapter, ShareInput,
        ShareResource,
    },
    contracts::{
        ActionAvailability, ReceiptKind, ShareAction, ShareErrorCode as Error, ShareFailure,
        ShareLimits, TargetId,
    },
};
use objc2::{define_class, runtime::ProtocolObject, DefinedClass, MainThreadOnly};
use objc2_app_kit::{
    NSSharingContentScope, NSSharingService, NSSharingServiceDelegate, NSWindow, NSWorkspace,
};
use objc2_foundation::{MainThreadMarker, NSArray, NSError, NSObject, NSObjectProtocol, NSURL};
use std::{cell::RefCell, ptr::NonNull, sync::mpsc, time::Duration};
use tauri::{AppHandle, Manager};
use tempfile::TempDir;

const EXTENSION: &str = "com.tencent.xinWeChat.WeChatMacShare";
const LEASE: Duration = Duration::from_secs(15 * 60);
pub(crate) const FILE_ONLY: ActionAvailability = ActionAvailability::Available {
    limits: ShareLimits {
        message_bytes: 0,
        selection_bytes: 0,
        encoded_bytes: None,
    },
    receipt: ReceiptKind::Handoff,
    queryable: false,
};

pub(crate) fn adapter(app: AppHandle) -> Arc<dyn ShareAdapter> {
    Arc::new(WeChat(app))
}

// The Extensions preference pane maps to Login Items & Extensions on newer
// macOS versions. Only the user can switch on the sharing extension there.
pub(crate) fn open_settings() -> Result<(), ShareFailure> {
    autoreleasepool(|_| {
        let url = NSURL::URLWithString(&NSString::from_str(
            "x-apple.systempreferences:com.apple.ExtensionsPreferences?ExtensionItems",
        ))
        .ok_or(Error::TargetRejected)?;
        NSWorkspace::sharedWorkspace()
            .openURL(&url)
            .then_some(())
            .ok_or_else(|| Error::TargetRejected.into())
    })
}

struct WeChat(AppHandle);

fn identity(installs: &[Installation], deadline: Instant) -> Result<InstallationIdentity, Reason> {
    let [install] = installs else {
        return Err(Reason::IdentityUnverified);
    };
    if install.capabilities != WECHAT.capabilities {
        return Err(Reason::IdentityUnverified);
    }
    let extension = install.path.join("Contents/PlugIns/WeChatMacShare.appex");
    if existing_path(extension.clone())?.as_ref() != Some(&extension) {
        return Err(Reason::IdentityUnverified);
    }
    let info = signing_info(&extension, &requirement(EXTENSION, WECHAT.team), deadline)?;
    let mut digest = Sha256::new();
    digest.update(install.identity);
    digest.update(code_digest(&info)?);
    Ok(InstallationIdentity(digest.finalize().into()))
}

fn service(_: MainThreadMarker) -> Option<Retained<NSSharingService>> {
    NSSharingService::sharingServiceNamed(&NSString::from_str(EXTENSION))
}

pub(crate) fn service_available() -> bool {
    MainThreadMarker::new().and_then(service).is_some()
}

impl ShareAdapter for WeChat {
    fn target_id(&self) -> TargetId {
        TargetId::Wechat
    }

    fn probe(&self, deadline: Instant) -> adapter::Probe {
        let found = probe(Target::Wechat, deadline);
        let Probe::Installed(ref installs) = found else {
            return unavailable_candidate(TargetId::Wechat, found);
        };
        let verified = autoreleasepool(|_| identity(installs, deadline));
        let adapter::Probe::Installed(mut candidate) =
            unavailable_candidate(TargetId::Wechat, found)
        else {
            unreachable!()
        };
        match verified {
            Err(Reason::IdentityUnverified) => return adapter::Probe::Installed(candidate),
            Err(reason) => return unavailable_candidate(TargetId::Wechat, Probe::Failed(reason)),
            Ok(id) => candidate.identity = id,
        }
        let (sender, receiver) = mpsc::channel();
        if self
            .0
            .run_on_main_thread(move || {
                if Instant::now() < deadline {
                    let _ = sender.send(service_available());
                }
            })
            .is_err()
        {
            return adapter::Probe::Failed(Error::TargetProbeFailed);
        }
        candidate.target.actions[0].support =
            match receiver.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                Ok(true) => FILE_ONLY,
                Ok(false) => ActionAvailability::Unavailable {
                    reason: Error::WechatSharingUnavailable,
                },
                Err(_) => return adapter::Probe::Failed(Error::TargetProbeTimeout),
            };
        adapter::Probe::Installed(candidate)
    }

    fn encode(
        &self,
        candidate: &Candidate,
        input: ShareInput<'_>,
    ) -> Result<Box<dyn EncodedShare>, ShareFailure> {
        let ShareResource::Message(attachment) = input.resource else {
            return Err(Error::ActionUnavailable.into());
        };
        if input.action != ShareAction::MessageCompose
            || !input.message.is_empty()
            || input.selection.is_some()
        {
            return Err(Error::IpcPayloadInvalid.into());
        }
        let (directory, path) = attachment.stage_file()?;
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
        let verified = match probe(Target::Wechat, deadline) {
            Probe::Installed(installs) => autoreleasepool(|_| identity(&installs, deadline)),
            _ => Err(Reason::IdentityUnverified),
        };
        if verified != Ok(self.identity) {
            return DispatchResult::Rejected(Error::TargetChanged.into());
        }
        let (sender, receiver) = mpsc::channel();
        let app = self.app.clone();
        if app
            .run_on_main_thread(move || {
                if let Err(code) = self.open(deadline, &sender) {
                    let _ = sender.send(DispatchResult::Rejected(code.into()));
                }
            })
            .is_err()
        {
            return DispatchResult::Rejected(Error::TargetRejected.into());
        }
        receiver
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .unwrap_or(DispatchResult::Unknown)
    }
}

// AppKit keeps its delegate weakly. Hold one share on the main thread until
// completion, cancellation, app exit, or a bounded timeout for missing callbacks.
thread_local! {
    static ACTIVE: RefCell<Option<Lease>> = const { RefCell::new(None) };
}

// AppKit can retain a service or delegate after the sheet closes. Keep
// the private file out of that object graph so its lifetime stays bounded.
struct Lease {
    _directory: TempDir,
    service: Retained<NSSharingService>,
    delegate: Retained<WeChatDelegate>,
}

impl Drop for Lease {
    fn drop(&mut self) {
        self.service.setDelegate(None);
    }
}

struct Session {
    id: uuid::Uuid,
    window: Retained<NSWindow>,
    sender: mpsc::Sender<DispatchResult>,
}

pub(crate) fn clear() {
    drop(ACTIVE.with(RefCell::take));
}

fn finish(id: uuid::Uuid) {
    if ACTIVE.with(|slot| {
        slot.borrow()
            .as_ref()
            .is_some_and(|active| active.delegate.ivars().id == id)
    }) {
        clear();
    }
}

define_class!(
    // SAFETY: NSObject has no subclass requirements. Only the AppKit main
    // thread owns this delegate and all method signatures match the protocol.
    #[unsafe(super = NSObject)]
    #[thread_kind = MainThreadOnly]
    #[ivars = Session]
    struct WeChatDelegate;
    unsafe impl NSObjectProtocol for WeChatDelegate {}
    unsafe impl NSSharingServiceDelegate for WeChatDelegate {
        #[unsafe(method_id(sharingService:sourceWindowForShareItems:sharingContentScope:))]
        fn source_window(
            &self,
            _: &NSSharingService,
            _: &NSArray,
            _: NonNull<NSSharingContentScope>,
        ) -> Option<Retained<NSWindow>> {
            Some(self.ivars().window.clone())
        }

        #[unsafe(method(sharingService:willShareItems:))]
        fn will_share(&self, _: &NSSharingService, _: &NSArray) {
            let _ = self.ivars().sender.send(DispatchResult::HandedOff);
        }

        #[unsafe(method(sharingService:didShareItems:))]
        fn completed(&self, _: &NSSharingService, _: &NSArray) {
            let _ = self.ivars().sender.send(DispatchResult::HandedOff);
            finish(self.ivars().id);
        }

        #[unsafe(method(sharingService:didFailToShareItems:error:))]
        fn failed(&self, _: &NSSharingService, _: &NSArray, _: &NSError) {
            let _ = self
                .ivars()
                .sender
                .send(DispatchResult::Rejected(Error::TargetRejected.into()));
            finish(self.ivars().id);
        }
    }
);

impl FileShare {
    fn open(self, deadline: Instant, sender: &mpsc::Sender<DispatchResult>) -> Result<(), Error> {
        let mtm = MainThreadMarker::new().ok_or(Error::TargetRejected)?;
        if ACTIVE.with(|slot| slot.borrow().is_some()) {
            return Err(Error::ShareBusy);
        }
        let service = service(mtm).ok_or(Error::WechatSharingUnavailable)?;
        let url = NSURL::from_file_path(&self.path).ok_or(Error::AttachmentUnavailable)?;
        let items = NSArray::<AnyObject>::from_slice(&[&url]);
        // SAFETY: The only item is a file NSURL, a supported NSPasteboardWriting type.
        if !unsafe { service.canPerformWithItems(Some(&items)) } {
            return Err(Error::TargetUnsupported);
        }
        service.setRecipients(None);
        let main = self
            .app
            .get_webview_window("main")
            .ok_or(Error::TargetRejected)?;
        let ptr = main.ns_window().map_err(|_| Error::TargetRejected)?;
        // SAFETY: Tauri owns this NSWindow on the main thread. Retain it for the delegate.
        let window =
            unsafe { Retained::retain(ptr.cast::<NSWindow>()) }.ok_or(Error::TargetRejected)?;
        if Instant::now() >= deadline {
            return Err(Error::TargetProbeTimeout);
        }
        let id = uuid::Uuid::new_v4();
        let this = WeChatDelegate::alloc(mtm).set_ivars(Session {
            id,
            window,
            sender: sender.clone(),
        });
        // SAFETY: Initialize the allocated NSObject subclass exactly once.
        let delegate: Retained<WeChatDelegate> = unsafe { msg_send![super(this), init] };
        service.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        ACTIVE.with(|slot| {
            slot.replace(Some(Lease {
                _directory: self.directory,
                service: service.clone(),
                delegate,
            }))
        });
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(LEASE).await;
            let _ = self.app.run_on_main_thread(move || finish(id));
        });
        // SAFETY: The same validated file URL array is used for both calls.
        unsafe { service.performWithItems(&items) };
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wechat_requires_one_supported_installation_with_a_verified_extension() {
        let deadline = Instant::now() + Duration::from_secs(1);
        let mut install = Installation::new(
            Route::Desktop,
            PathBuf::from("/missing-wechat-test.app"),
            "4.2.1".into(),
            b"fixture",
            WECHAT.capabilities,
        );
        assert_eq!(identity(&[], deadline), Err(Reason::IdentityUnverified));
        assert_eq!(
            identity(&[install.clone(), install.clone()], deadline),
            Err(Reason::IdentityUnverified)
        );
        assert_eq!(
            identity(std::slice::from_ref(&install), deadline),
            Err(Reason::IdentityUnverified)
        );
        install.capabilities = MESSAGE_UNVERIFIED;
        assert_eq!(
            identity(&[install], deadline),
            Err(Reason::IdentityUnverified)
        );
    }

    #[test]
    #[ignore = "requires a supported signed WeChat installation on macOS"]
    fn installed_wechat_and_share_extension_match() {
        let deadline = Instant::now() + Duration::from_secs(2);
        let Probe::Installed(installs) = probe(Target::Wechat, deadline) else {
            panic!("expected WeChat")
        };
        let first = autoreleasepool(|_| identity(&installs, deadline)).unwrap();
        let Probe::Installed(again) = probe(Target::Wechat, deadline) else {
            panic!("expected WeChat")
        };
        assert_eq!(autoreleasepool(|_| identity(&again, deadline)), Ok(first));
    }
}
