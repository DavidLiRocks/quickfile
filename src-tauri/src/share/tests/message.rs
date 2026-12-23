//! Exercises the Message path through the same ShareService used by IPC.
use super::*;

const MAIN: &str = "main";
const FILE_BYTES: &[u8] = b"saved";
const MESSAGE: &str = "先核对附件\n再确认";
const SELECTION: &str = "选区原文\n    保留缩进\n";
const ATTACHMENT_TTL: Duration = Duration::from_secs(30);

#[derive(Clone)]
struct TestAdapter {
    receiver: Arc<Mutex<TestReceiver>>,
    lose_open_receipt: bool,
}

#[derive(Default)]
struct TestReceiver {
    replaced: bool,
    current: Option<Draft>,
    last_attachment: Weak<MessageAttachment>,
    dispatches: usize,
    deliveries: Vec<Delivery>,
    accepted_operation: Option<String>,
}

struct Delivery {
    file: Vec<u8>,
    message: String,
    selection: Option<String>,
}

struct Draft {
    operation: String,
    attachment: Arc<MessageAttachment>,
    message: String,
    selection: Option<String>,
    recipient_selected: bool,
    expires: Instant,
}

impl TestReceiver {
    fn identity(&self) -> InstallationIdentity {
        InstallationIdentity([u8::from(self.replaced); 32])
    }

    fn select_test_recipient(&mut self) {
        self.current.as_mut().unwrap().recipient_selected = true;
    }

    fn confirm_send(&mut self) -> bool {
        let Some(draft) = self.current.take_if(|draft| draft.recipient_selected) else {
            return false;
        };
        let file = draft
            .attachment
            .read_range(0, draft.attachment.byte_length())
            .unwrap();
        self.deliveries.push(Delivery {
            file,
            message: draft.message,
            selection: draft.selection,
        });
        self.accepted_operation = Some(draft.operation);
        true
    }

    fn expire_attachment(&mut self, now: Instant) {
        self.current.take_if(|draft| now >= draft.expires);
    }
}

impl ShareAdapter for TestAdapter {
    fn target_id(&self) -> TargetId {
        TargetId::Slack
    }

    fn probe(&self, _: Instant) -> Probe {
        Probe::Installed(Candidate {
            identity: self.receiver.lock().unwrap().identity(),
            target: ShareTarget {
                target_id: self.target_id(),
                actions: vec![ActionCapability {
                    action: ShareAction::MessageCompose,
                    support: ActionAvailability::Available {
                        limits: ShareLimits::default(),
                        receipt: ReceiptKind::Send,
                        queryable: true,
                    },
                }],
                project_draft: false,
            },
        })
    }

    fn encode(
        &self,
        candidate: &Candidate,
        input: ShareInput<'_>,
    ) -> Result<Box<dyn EncodedShare>> {
        let ShareResource::Message(attachment) = input.resource else {
            return Err(ShareErrorCode::ActionUnavailable.into());
        };
        Ok(Box::new(Encoded {
            adapter: self.clone(),
            identity: candidate.identity,
            operation: input.operation_id.into(),
            attachment: attachment.clone(),
            message: input.message.into(),
            selection: input.selection.map(str::to_owned),
        }))
    }

    fn poll(&self, identity: InstallationIdentity, operation: &str, _: Instant) -> PolledStatus {
        let receiver = self.receiver.lock().unwrap();
        if receiver.identity() == identity
            && receiver.accepted_operation.as_deref() == Some(operation)
        {
            PolledStatus::Sent
        } else {
            PolledStatus::Pending
        }
    }
}

struct Encoded {
    adapter: TestAdapter,
    identity: InstallationIdentity,
    operation: String,
    attachment: Arc<MessageAttachment>,
    message: String,
    selection: Option<String>,
}

impl EncodedShare for Encoded {
    fn encoded_bytes(&self) -> usize {
        self.message.len() + self.selection.as_ref().map_or(0, String::len)
    }

    fn dispatch(self: Box<Self>, deadline: Instant) -> DispatchResult {
        let mut receiver = self.adapter.receiver.lock().unwrap();
        let now = Instant::now();
        if receiver.identity() != self.identity {
            return DispatchResult::Rejected(ShareErrorCode::TargetChanged.into());
        }
        if now >= deadline || receiver.current.is_some() {
            return DispatchResult::Rejected(ShareErrorCode::TargetRejected.into());
        }
        receiver.dispatches += 1;
        receiver.last_attachment = Arc::downgrade(&self.attachment);
        receiver.current = Some(Draft {
            operation: self.operation,
            attachment: self.attachment,
            message: self.message,
            selection: self.selection,
            recipient_selected: false,
            expires: now + ATTACHMENT_TTL,
        });
        if self.adapter.lose_open_receipt {
            DispatchResult::Unknown
        } else {
            DispatchResult::HandedOff
        }
    }
}

struct MessageFixture {
    file: Fixture,
    service: Arc<ShareService>,
    receiver: Arc<Mutex<TestReceiver>>,
}

impl MessageFixture {
    fn new(lose_open_receipt: bool) -> Self {
        let receiver = Arc::new(Mutex::new(TestReceiver::default()));
        let adapter = TestAdapter {
            receiver: receiver.clone(),
            lose_open_receipt,
        };
        Self {
            file: Fixture::new(),
            service: Arc::new(ShareService::new(vec![Arc::new(adapter)], enabled_preferences())),
            receiver,
        }
    }

    fn compose(&self, selection: Option<&str>) -> SubmitShareRequest {
        let plan = self.file.prepare(&self.service, TargetId::Slack);
        let mut request = submit_request(&plan, ShareAction::MessageCompose);
        request.message = MESSAGE.into();
        request.selection = selection.map(str::to_owned);
        request
    }

    fn submit(&self, request: &SubmitShareRequest) -> ShareStatus {
        self.service
            .submit(MAIN, &self.file.broker, request.clone())
            .unwrap()
            .status
    }

    fn status(&self, request: &SubmitShareRequest) -> ShareStatus {
        query(&self.service, request)
    }
}

#[test]
fn message_delivers_saved_attachment_after_recipient_selection_and_confirmation() {
    for selection in [None, Some(SELECTION)] {
        let fixture = MessageFixture::new(true);
        let request = fixture.compose(selection);
        assert_eq!(fixture.submit(&request), ShareStatus::Unknown);
        assert_eq!(fixture.status(&request), ShareStatus::Unknown);

        // The receiver reads after dispatch and after the source file changes.
        fs::write(&fixture.file.path, b"Changed after dispatch\n").unwrap();
        {
            let mut receiver = fixture.receiver.lock().unwrap();
            let draft = receiver.current.as_mut().unwrap();
            assert_eq!(
                draft.attachment.file_name,
                fixture.file.path.file_name().unwrap()
            );
            assert_eq!(draft.message, MESSAGE);
            assert_eq!(draft.selection.as_deref(), selection);
            draft.message.push_str("\n收件人确认前可编辑");
            assert!(!receiver.confirm_send());
            receiver.select_test_recipient();
            assert!(receiver.deliveries.is_empty());
        }
        assert_eq!(fixture.submit(&request), ShareStatus::Unknown);
        {
            let mut receiver = fixture.receiver.lock().unwrap();
            assert!(receiver.confirm_send());
            assert_eq!(receiver.dispatches, 1);
            assert_eq!(receiver.deliveries.len(), 1);
            assert_eq!(receiver.deliveries[0].file, FILE_BYTES);
            assert_eq!(
                receiver.deliveries[0].message,
                format!("{MESSAGE}\n收件人确认前可编辑")
            );
            assert_eq!(receiver.deliveries[0].selection.as_deref(), selection);
            assert!(receiver.last_attachment.upgrade().is_none());
        }
        assert_eq!(fixture.status(&request), ShareStatus::Sent);
    }
}

#[test]
fn message_draft_cancellation_and_unconsumed_expiry_release_the_attachment() {
    let fixture = MessageFixture::new(false);
    let request = fixture.compose(Some(SELECTION));
    {
        let receiver = fixture.receiver.lock().unwrap();
        assert!(receiver.current.is_none());
        assert_eq!(receiver.dispatches, 0);
    }
    // Closing QuickFile's draft means there is no submit for that plan.
    drop(request);

    let cancelled = fixture.compose(Some(SELECTION));
    assert_eq!(fixture.submit(&cancelled), ShareStatus::HandedOff);
    {
        let mut receiver = fixture.receiver.lock().unwrap();
        receiver.select_test_recipient();
        drop(receiver.current.take());
        assert!(receiver.deliveries.is_empty());
        assert!(receiver.last_attachment.upgrade().is_none());
    }
    assert_eq!(fixture.status(&cancelled), ShareStatus::HandedOff);
    assert_eq!(fixture.submit(&cancelled), ShareStatus::HandedOff);

    let expired = fixture.compose(None);
    assert_eq!(fixture.submit(&expired), ShareStatus::HandedOff);
    let mut receiver = fixture.receiver.lock().unwrap();
    let expires = receiver.current.as_ref().unwrap().expires;
    receiver.expire_attachment(expires - Duration::from_millis(1));
    assert!(receiver.last_attachment.upgrade().is_some());
    receiver.expire_attachment(expires);
    assert!(receiver.last_attachment.upgrade().is_none());
    assert!(receiver.deliveries.is_empty());
    assert_eq!(receiver.dispatches, 2);
}

#[test]
fn message_never_dispatches_to_an_installation_that_changed_after_prepare() {
    let fixture = MessageFixture::new(false);
    let request = fixture.compose(Some(SELECTION));
    fixture.receiver.lock().unwrap().replaced = true;
    assert_eq!(
        fixture.submit(&request),
        ShareStatus::Rejected {
            failure: ShareErrorCode::TargetChanged.into(),
        }
    );
    let receiver = fixture.receiver.lock().unwrap();
    assert!(receiver.current.is_none());
    assert_eq!(receiver.dispatches, 0);
}

#[test]
fn message_reports_snapshot_budget_and_can_retry_when_capacity_returns() {
    let fixture = MessageFixture::new(false);
    let id = &fixture.file.doc.id;
    let first = fixture.file.broker.begin(id, 1).unwrap();
    let second = fixture.file.broker.begin(id, 2).unwrap();
    assert_eq!(
        fixture.submit(&fixture.compose(None)),
        ShareStatus::Rejected {
            failure: ShareErrorCode::ShareBusy.into(),
        }
    );
    assert_eq!(fixture.receiver.lock().unwrap().dispatches, 0);

    fixture.file.broker.end(&first.read_token);
    assert_eq!(
        fixture.submit(&fixture.compose(None)),
        ShareStatus::HandedOff
    );
    assert_eq!(fixture.receiver.lock().unwrap().dispatches, 1);
    fixture.file.broker.end(&second.read_token);
}

#[cfg(target_os = "macos")]
#[test]
fn file_only_targets_preserve_only_the_saved_file() {
    check_file_only_share(TargetId::Wechat);
    check_file_only_share(TargetId::Feishu);
    check_file_only_share(TargetId::Teams);
}

#[test]
fn feishu_waits_for_the_card_and_never_redispatches_or_claims_delivery() {
    for (outcome, expected) in [
        (AttachmentOutcome::Confirmed, ShareStatus::HandedOff),
        (AttachmentOutcome::Unconfirmed, ShareStatus::Unknown),
    ] {
        let fixture = Fixture::new();
        let (sender, receiver) = mpsc::channel();
        let adapter = FakeAdapter::new(TargetId::Feishu, move |_| {
            let sender = sender.clone();
            Ok(encoded(0, move || {
                let receipt = AttachmentReceipt::default();
                sender.send(receipt.clone()).unwrap();
                DispatchResult::AwaitingAttachment(receipt)
            }))
        });
        let service = Arc::new(ShareService::new(
            vec![Arc::new(adapter)],
            enabled_preferences(),
        ));
        let request = submit_request(
            &fixture.prepare(&service, TargetId::Feishu),
            ShareAction::MessageCompose,
        );
        let submit = || service.submit(MAIN, &fixture.broker, request.clone()).unwrap().status;
        assert_eq!(submit(), ShareStatus::AwaitingAttachment);
        assert_eq!(query(&service, &request), ShareStatus::AwaitingAttachment);
        let receipt = receiver.recv_timeout(Duration::from_secs(1)).unwrap();
        receipt.set(outcome).unwrap();
        assert!(receipt.set(AttachmentOutcome::Unconfirmed).is_err());
        assert_eq!(query(&service, &request), expected);
        assert_eq!(submit(), expected);
        assert!(receiver.try_recv().is_err());
    }
}

#[cfg(target_os = "macos")]
fn check_file_only_share(target_id: TargetId) {
    use std::os::unix::fs::PermissionsExt;
    let fixture = Fixture::new();
    let (send, receive) = mpsc::channel();
    let mut adapter = FakeAdapter::new(target_id, move |input| {
        assert!(input.message.is_empty() && input.selection.is_none());
        let staged = input.stage_file_only()?;
        let send = send.clone();
        Ok(encoded(0, move || {
            send.send(staged).unwrap();
            DispatchResult::HandedOff
        }))
    });
    adapter.probe = Box::new(move || {
        let Probe::Installed(mut target) = candidate(target_id, 1) else {
            unreachable!()
        };
        target.target.actions[0].support = crate::share::adapter::FILE_ONLY;
        Probe::Installed(target)
    });
    let service = Arc::new(ShareService::new(
        vec![Arc::new(adapter)],
        enabled_preferences(),
    ));
    let prepare = || {
        submit_request(
            &fixture.prepare(&service, target_id),
            ShareAction::MessageCompose,
        )
    };
    for field in [PayloadField::Message, PayloadField::Selection] {
        let mut request = prepare();
        match field {
            PayloadField::Message => request.message = "正文".into(),
            PayloadField::Selection => request.selection = Some("选区".into()),
            _ => unreachable!(),
        }
        assert_eq!(
            service.submit(MAIN, &fixture.broker, request).unwrap_err(),
            ShareFailure::too_large(field, 0)
        );
    }
    let request = prepare();
    assert_eq!(
        service
            .submit(MAIN, &fixture.broker, request.clone())
            .unwrap()
            .status,
        ShareStatus::HandedOff
    );
    assert_eq!(
        service
            .submit(MAIN, &fixture.broker, request)
            .unwrap()
            .status,
        ShareStatus::HandedOff
    );
    let (lease, path) = receive.recv_timeout(Duration::from_secs(1)).unwrap();
    assert!(receive.try_recv().is_err());
    assert_ne!(path, fixture.path);
    assert_eq!(path.file_name(), fixture.path.file_name());
    assert_eq!(
        fs::metadata(lease.path()).unwrap().permissions().mode() & 0o777,
        0o700
    );
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );
    fs::write(&fixture.path, "new contents").unwrap();
    assert_eq!(fs::read(&path).unwrap(), FILE_BYTES);
    drop(lease);
    assert!(!path.exists());
    assert_eq!(fs::read(&fixture.path).unwrap(), b"new contents");
}

#[cfg(target_os = "macos")]
#[test]
fn wechat_reports_extension_disabled_between_preparation_and_dispatch() {
    let file = Fixture::new();
    let enabled = Arc::new(std::sync::atomic::AtomicBool::new(true));
    let probe = enabled.clone();
    let mut adapter = FakeAdapter::new(TargetId::Wechat, |_| panic!("must not stage a file"));
    adapter.probe = Box::new(move || {
        let Probe::Installed(mut target) = candidate(TargetId::Wechat, 1) else {
            unreachable!()
        };
        target.target.actions[0].support = if probe.load(std::sync::atomic::Ordering::SeqCst) {
            crate::share::adapter::FILE_ONLY
        } else {
            ActionAvailability::Unavailable {
                reason: ShareErrorCode::WechatSharingUnavailable,
            }
        };
        Probe::Installed(target)
    });
    let service = Arc::new(ShareService::new(
        vec![Arc::new(adapter)],
        enabled_preferences(),
    ));
    let plan = file.prepare(&service, TargetId::Wechat);
    enabled.store(false, std::sync::atomic::Ordering::SeqCst);
    let request = submit_request(&plan, ShareAction::MessageCompose);
    assert_eq!(
        service.submit(MAIN, &file.broker, request).unwrap().status,
        ShareStatus::Rejected {
            failure: ShareErrorCode::WechatSharingUnavailable.into(),
        }
    );
}
