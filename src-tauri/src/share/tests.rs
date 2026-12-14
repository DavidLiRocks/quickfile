use super::*;

mod message;
use crate::broker::{
    save::{SaveBeginRequest, SaveResult},
    RegisteredDto,
};
use serde_json::{json, Value};
use std::{
    fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicUsize, Ordering},
        mpsc, Weak,
    },
};

fn id() -> Id {
    Id(Uuid::new_v4().to_string())
}

struct Fixture {
    root: PathBuf,
    path: PathBuf,
    broker: Broker,
    doc: RegisteredDto,
}

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("quickfile-share-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let path = root.join("分享 测试.md");
        fs::write(&path, b"saved").unwrap();
        let broker = Broker::default();
        let doc = broker.register_document(&path).unwrap();
        Self {
            root,
            path,
            broker,
            doc,
        }
    }

    fn prepare(&self, service: &ShareService, target_id: TargetId) -> SharePlan {
        service
            .prepare(
                "main",
                &self.broker,
                PrepareShareRequest {
                    target_id,
                    document_id: crate::contracts03::Hash(self.doc.id.clone()),
                    registration_id: Id(self.doc.registration_id.clone()),
                },
            )
            .unwrap()
    }

    fn save_in_quickfile(&self, bytes: &[u8]) {
        let read = self
            .broker
            .begin_text_read(&self.doc.id, &self.doc.registration_id, 1)
            .unwrap();
        self.broker
            .retain_text_baseline(&self.doc.id, &self.doc.registration_id, &read.base_version)
            .unwrap();
        let SaveResult::Pending { save_token, .. } = self
            .broker
            .begin_document_save(SaveBeginRequest {
                document_id: self.doc.id.clone(),
                registration_id: self.doc.registration_id.clone(),
                save_operation_id: id().0,
                buffer_revision: 2,
                base_version: read.base_version,
                byte_length: bytes.len() as u64,
                sha256: format!("{:x}", Sha256::digest(bytes)),
                overwrite_conflict_token: None,
            })
            .unwrap()
        else {
            panic!("missing save token")
        };
        self.broker
            .write_document_save_chunk(&save_token, 0, bytes)
            .unwrap();
        assert!(matches!(
            self.broker.commit_document_save(&save_token).unwrap(),
            SaveResult::Committed { .. }
        ));
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

type Encode = dyn Fn(ShareInput<'_>) -> Result<Box<dyn EncodedShare>> + Send + Sync;
type Poll = dyn Fn(InstallationIdentity, &str) -> PolledStatus + Send + Sync;

struct FakeAdapter {
    target: TargetId,
    probe: Box<dyn Fn() -> Probe + Send + Sync>,
    encode: Box<Encode>,
    poll: Box<Poll>,
}

impl FakeAdapter {
    fn new(
        target: TargetId,
        encode: impl Fn(ShareInput<'_>) -> Result<Box<dyn EncodedShare>> + Send + Sync + 'static,
    ) -> Self {
        Self {
            target,
            probe: Box::new(move || candidate(target, 1)),
            encode: Box::new(encode),
            poll: Box::new(|_, _| PolledStatus::Pending),
        }
    }
}

impl ShareAdapter for FakeAdapter {
    fn target_id(&self) -> TargetId {
        self.target
    }
    fn probe(&self, _: Instant) -> Probe {
        (self.probe)()
    }
    fn encode(&self, _: &Candidate, input: ShareInput<'_>) -> Result<Box<dyn EncodedShare>> {
        (self.encode)(input)
    }
    fn poll(&self, identity: InstallationIdentity, id: &str, _: Instant) -> PolledStatus {
        (self.poll)(identity, id)
    }
}

fn candidate(target: TargetId, identity: u8) -> Probe {
    Probe::Installed(Candidate {
        identity: InstallationIdentity([identity; 32]),
        target: ShareTarget {
            target_id: target,
            project_draft: false,
            actions: target
                .actions()
                .iter()
                .map(|&action| ActionCapability {
                    action,
                    support: ActionAvailability::Available {
                        limits: ShareLimits {
                            encoded_bytes: Some(100),
                            ..ShareLimits::default()
                        },
                        receipt: match action {
                            ShareAction::MessageCompose => ReceiptKind::Send,
                            ShareAction::AgentDraft => ReceiptKind::Handoff,
                            ShareAction::AgentRun => ReceiptKind::Task,
                        },
                        queryable: true,
                    },
                })
                .collect(),
        },
    })
}

struct Encoded {
    bytes: usize,
    run: Box<dyn FnOnce() -> DispatchResult + Send>,
}

impl EncodedShare for Encoded {
    fn encoded_bytes(&self) -> usize {
        self.bytes
    }
    fn dispatch(self: Box<Self>, _: Instant) -> DispatchResult {
        (self.run)()
    }
}

fn encoded(
    bytes: usize,
    run: impl FnOnce() -> DispatchResult + Send + 'static,
) -> Box<dyn EncodedShare> {
    Box::new(Encoded {
        bytes,
        run: Box::new(run),
    })
}

struct Preferences(Mutex<Option<EffectiveSharePreference>>);

fn enabled_preferences() -> Arc<Preferences> {
    Arc::new(Preferences(Mutex::new(Some(EffectiveSharePreference {
        enabled: true,
        revision: 7,
        execute_immediately: true,
    }))))
}

impl SharePreference for Preferences {
    fn with_effective(&self, check: &mut dyn FnMut(Option<EffectiveSharePreference>)) {
        let state = self.0.lock().unwrap();
        check(*state);
    }
}

fn submit_request(plan: &SharePlan, action: ShareAction) -> SubmitShareRequest {
    SubmitShareRequest {
        plan_id: plan.plan_id.clone(),
        operation_id: id(),
        action,
        message: String::new(),
        selection: None,
        preference_revision: (action == ShareAction::AgentRun).then_some(7),
        source_base_version: None,
    }
}

fn query(service: &Arc<ShareService>, request: &SubmitShareRequest) -> ShareStatus {
    service
        .status(
            "main",
            ShareStatusRequest {
                operation_id: request.operation_id.clone(),
            },
        )
        .unwrap()
        .status
}

#[test]
fn completed_agent_runs_release_capacity_without_a_status_query() {
    struct Receipt(Mutex<Option<Instant>>);
    impl AgentRunReceipt for Receipt {
        fn completion(&self) -> Option<(AgentRunCompletion, Instant)> {
            self.0
                .lock()
                .unwrap()
                .map(|at| (AgentRunCompletion::Finished { reply: None, result: None, codex_thread_id: None }, at))
        }
    }

    let fixture = Fixture::new();
    let ended = Arc::new(Receipt(Mutex::new(None)));
    let unresolved = Arc::new(Receipt(Mutex::new(None)));
    let dispatches = Arc::new(AtomicUsize::new(0));
    let adapter = FakeAdapter::new(TargetId::Codex, {
        let (ended, unresolved, dispatches) =
            (ended.clone(), unresolved.clone(), dispatches.clone());
        move |input| {
            let accepted = input.message.is_empty();
            let receipt = if accepted {
                ended.clone()
            } else {
                unresolved.clone()
            };
            let dispatches = dispatches.clone();
            Ok(encoded(1, move || {
                dispatches.fetch_add(1, Ordering::Relaxed);
                DispatchResult::AgentRun { accepted, receipt }
            }))
        }
    });
    let service = Arc::new(ShareService::new(
        vec![Arc::new(adapter)],
        enabled_preferences(),
    ));
    let plan = fixture.prepare(&service, TargetId::Codex);
    let mut pending = submit_request(&plan, ShareAction::AgentRun);
    pending.message = "unresolved".into();
    let submit = |request| service.submit("main", &fixture.broker, request);
    assert_eq!(
        submit(pending.clone()).unwrap().status,
        ShareStatus::Unknown
    );
    let fresh_request = || {
        submit_request(
            &fixture.prepare(&service, TargetId::Codex),
            ShareAction::AgentRun,
        )
    };
    let completed = fresh_request();
    assert_eq!(
        submit(completed.clone()).unwrap().status,
        ShareStatus::Accepted
    );
    for _ in 2..MAX_RECEIPTS {
        assert_eq!(
            submit(fresh_request()).unwrap().status,
            ShareStatus::Accepted
        );
    }
    let next = fresh_request();
    assert_eq!(
        submit(next.clone()).unwrap_err().code,
        ShareErrorCode::ShareBusy
    );

    let expired = Instant::now() - RECEIPT_TTL - Duration::from_secs(1);
    service
        .lock()
        .unwrap()
        .records
        .get_mut(&pending.operation_id.0)
        .unwrap()
        .updated = expired;
    *ended.0.lock().unwrap() = Some(expired);

    // Only the runner knows these tasks completed. Admission must reclaim
    // them by completion time, even if nobody opened a status query.
    assert_eq!(submit(pending).unwrap().status, ShareStatus::Unknown);
    assert_eq!(
        submit(completed).unwrap_err().code,
        ShareErrorCode::PlanExpired
    );
    *ended.0.lock().unwrap() = None;
    assert_eq!(submit(next.clone()).unwrap().status, ShareStatus::Accepted);
    *ended.0.lock().unwrap() = Some(Instant::now());
    assert_eq!(query(&service, &next), ShareStatus::Finished { reply: None, codex_thread_id: None });
    assert_eq!(submit(next).unwrap().status, ShareStatus::Finished { reply: None, codex_thread_id: None });
    assert_eq!(dispatches.load(Ordering::Relaxed), MAX_RECEIPTS + 1);
}

#[test]
fn discovery_keeps_installed_results_when_other_probes_fail_or_time_out() {
    let (release, wait) = mpsc::channel();
    let wait = Mutex::new(wait);
    let mut slow = FakeAdapter::new(TargetId::Feishu, |_| unreachable!());
    slow.probe = Box::new(move || {
        wait.lock()
            .unwrap()
            .recv_timeout(Duration::from_secs(3))
            .unwrap();
        candidate(TargetId::Feishu, 1)
    });
    let mut absent = FakeAdapter::new(TargetId::Pi, |_| unreachable!());
    absent.probe = Box::new(|| Probe::NotInstalled);
    let mut restricted = FakeAdapter::new(TargetId::Teams, |_| unreachable!());
    restricted.probe = Box::new(|| {
        let Probe::Installed(mut c) = candidate(TargetId::Teams, 1) else {
            unreachable!()
        };
        c.target.actions[0].support = ActionAvailability::Unavailable {
            reason: ShareErrorCode::TargetLoginRequired,
        };
        Probe::Installed(c)
    });
    let mut failed = FakeAdapter::new(TargetId::Workbuddy, |_| unreachable!());
    failed.probe = Box::new(|| Probe::Failed(ShareErrorCode::TargetProbeFailed));
    let mut service = ShareService::new(
        vec![
            Arc::new(slow),
            Arc::new(absent),
            Arc::new(restricted),
            Arc::new(failed),
        ],
        enabled_preferences(),
    );
    service.probe_timeout = Duration::from_millis(100);
    let scan_id = id();
    let reply = service.discover(DiscoverShareRequest {
        scan_id: scan_id.clone(),
    });
    release.send(()).unwrap();
    assert_eq!(reply.scan_id, scan_id);
    assert_eq!(reply.targets.len(), 1);
    assert_eq!(reply.targets[0].target_id, TargetId::Teams);
    assert_eq!(
        reply
            .failures
            .iter()
            .map(|entry| (entry.target_id, entry.reason))
            .collect::<Vec<_>>(),
        vec![
            (TargetId::Feishu, ShareErrorCode::TargetProbeTimeout),
            (TargetId::Workbuddy, ShareErrorCode::TargetProbeFailed),
        ]
    );
}

#[test]
fn message_receives_the_saved_version_as_a_read_only_snapshot_and_cleans_it_up() {
    let f = Fixture::new();
    let attachment = Arc::new(Mutex::new(None::<Weak<MessageAttachment>>));
    let seen = attachment.clone();
    let path = f.path.clone();
    let adapter = FakeAdapter::new(TargetId::Slack, move |input| {
        let ShareResource::Message(file) = input.resource else {
            panic!("attachment required")
        };
        assert_eq!(file.file_name, "分享 测试.md");
        assert_eq!(input.message, "");
        assert_eq!(input.selection, Some("  中\r\n\t文"));
        *seen.lock().unwrap() = Some(Arc::downgrade(file));
        let file = file.clone();
        let path = path.clone();
        Ok(encoded(20, move || {
            fs::write(path, b"after handoff admission").unwrap();
            assert_eq!(
                file.read_range(0, file.byte_length()).unwrap(),
                b"new saved"
            );
            DispatchResult::Sent
        }))
    });
    let service = Arc::new(ShareService::new(vec![Arc::new(adapter)], enabled_preferences()));
    let plan = f.prepare(&service, TargetId::Slack);
    assert!(attachment.lock().unwrap().is_none());
    f.save_in_quickfile(b"new saved");
    let mut request = submit_request(&plan, ShareAction::MessageCompose);
    request.selection = Some("  中\r\n\t文".into());
    assert_eq!(
        service.submit("main", &f.broker, request).unwrap().status,
        ShareStatus::Sent
    );
    assert!(attachment
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .upgrade()
        .is_none());
}

#[test]
fn agents_receive_saved_copies_and_draft_result_is_read_by_token() {
    let f = Fixture::new();
    let path = f.path.clone();
    let adapter = FakeAdapter::new(TargetId::Codex, move |input| {
        let ShareResource::Agent(task) = input.resource else {
            panic!("task required")
        };
        assert!(!task.cwd().starts_with(path.parent().unwrap()));
        assert_eq!(fs::read(task.cwd().join(task.attachment_name())).unwrap(), b"new saved");
        assert_eq!(input.message, "  line\n\tmore");
        assert_eq!(input.selection, Some("  选区"));
        let task = task.clone();
        let action = input.action;
        Ok(encoded(15, move || {
            if action == ShareAction::AgentDraft {
                DispatchResult::AgentDraft(task)
            } else {
                DispatchResult::Accepted
            }
        }))
    });
    let preferences = enabled_preferences();
    let service = Arc::new(ShareService::new(vec![Arc::new(adapter)], preferences));
    for (action, expected) in [
        (ShareAction::AgentDraft, ShareStatus::HandedOff),
        (ShareAction::AgentRun, ShareStatus::Accepted),
    ] {
        let mut request = submit_request(&f.prepare(&service, TargetId::Codex), action);
        f.save_in_quickfile(b"new saved");
        request.message = "  line\n\tmore".into();
        request.selection = Some("  选区".into());
        let receipt = service.submit("main", &f.broker, request.clone()).unwrap();
        assert_eq!(receipt.status, expected);
        if let Some(token) = receipt.result_token {
            assert_eq!(action, ShareAction::AgentDraft);
            assert_ne!(token, request.operation_id);
            assert_eq!(service.read_agent_result("main", &token).unwrap_err().code, ShareErrorCode::FileMissing);
            assert_eq!(service.read_agent_result("other", &token).unwrap_err().code, ShareErrorCode::OperationForbidden);
            let cwd = {
                let mut state = service.lock().unwrap();
                let record = state.records.get_mut(&request.operation_id.0).unwrap();
                record.updated = Instant::now() - RECEIPT_TTL - Duration::from_secs(1);
                let (_, AgentResult::Draft(task)) = record.agent_result.as_ref().unwrap()
                    else { panic!("draft task required") };
                task.cwd().to_path_buf()
            };
            assert_eq!(service.submit("main", &f.broker, request.clone()).unwrap().result_token, Some(token.clone()));
            fs::write(cwd.join(agent_task::RESULT_NAME), "完成").unwrap();
            assert_eq!(service.read_agent_result("main", &token).unwrap(), "完成");
            assert!(!cwd.exists());
            assert_eq!(service.read_agent_result("main", &token).unwrap(), "完成");
        } else {
            assert_eq!(action, ShareAction::AgentRun);
        }
    }
    assert_eq!(fs::read(&f.path).unwrap(), b"new saved");
}

#[test]
fn ending_a_draft_releases_the_task_directory_and_keeps_the_receipt() {
    let f = Fixture::new();
    let adapter = FakeAdapter::new(TargetId::Codex, |input| {
        let ShareResource::Agent(task) = input.resource else {
            panic!("task required");
        };
        let task = task.clone();
        Ok(encoded(15, move || DispatchResult::AgentDraft(task)))
    });
    let service = Arc::new(ShareService::new(vec![Arc::new(adapter)], enabled_preferences()));
    let request = submit_request(&f.prepare(&service, TargetId::Codex), ShareAction::AgentDraft);
    let token = service.submit("main", &f.broker, request.clone()).unwrap().result_token.unwrap();
    let cwd = {
        let state = service.lock().unwrap();
        let (_, AgentResult::Draft(task)) = state.records[&request.operation_id.0].agent_result.as_ref().unwrap()
            else { panic!("draft task required") };
        task.cwd().to_path_buf()
    };
    assert_eq!(service.release_agent_result("other", &token).unwrap_err().code, ShareErrorCode::OperationForbidden);
    assert!(cwd.exists());
    service.release_agent_result("main", &token).unwrap();
    assert!(!cwd.exists());
    assert_eq!(service.read_agent_result("main", &token).unwrap_err().code, ShareErrorCode::OperationNotFound);
    let receipt = service.submit("main", &f.broker, request).unwrap();
    assert_eq!(receipt.status, ShareStatus::HandedOff);
    assert!(receipt.result_token.is_none());
}

#[test]
fn report_rejections_keep_the_request_replayable_and_require_a_new_plan() {
    let f = Fixture::new();
    let version = Arc::new(AtomicUsize::new(1));
    let identity = version.clone();
    let mut adapter = FakeAdapter::new(TargetId::Codex, |_| {
        Ok(encoded(101, || panic!("encoded limit rejected")))
    });
    adapter.probe =
        Box::new(move || candidate(TargetId::Codex, identity.load(Ordering::SeqCst) as u8));
    let service = Arc::new(ShareService::new(vec![Arc::new(adapter)], enabled_preferences()));

    let plan = f.prepare(&service, TargetId::Codex);
    version.store(2, Ordering::SeqCst);
    let request = submit_request(&plan, ShareAction::AgentDraft);
    let changed = ShareStatus::Rejected {
        failure: ShareErrorCode::TargetChanged.into(),
    };
    assert_eq!(
        service
            .submit("main", &f.broker, request.clone())
            .unwrap()
            .status,
        changed
    );
    assert_eq!(
        service.submit("main", &f.broker, request).unwrap().status,
        changed
    );
    assert_eq!(
        service
            .submit(
                "main",
                &f.broker,
                submit_request(&plan, ShareAction::AgentDraft)
            )
            .unwrap_err()
            .code,
        ShareErrorCode::PlanUsed
    );

    let request = submit_request(
        &f.prepare(&service, TargetId::Codex),
        ShareAction::AgentDraft,
    );
    assert_eq!(
        service.submit("main", &f.broker, request).unwrap().status,
        ShareStatus::Rejected {
            failure: ShareFailure::too_large(PayloadField::Encoded, 100),
        }
    );
}

#[test]
fn agent_submission_checks_the_retained_baseline_against_the_staged_snapshot() {
    let f = Fixture::new();
    let adapter = FakeAdapter::new(TargetId::Codex, |_| {
        Ok(encoded(1, || DispatchResult::HandedOff))
    });
    let service = Arc::new(ShareService::new(vec![Arc::new(adapter)], enabled_preferences()));
    let lease = f.broker.begin_text_read(&f.doc.id, &f.doc.registration_id, 1).unwrap();
    f.broker.retain_text_baseline(&f.doc.id, &f.doc.registration_id, &lease.base_version).unwrap();
    let baseline = Id(lease.base_version);

    let draft = |baseline: Id| {
        let mut request = submit_request(&f.prepare(&service, TargetId::Codex), ShareAction::AgentDraft);
        request.source_base_version = Some(baseline);
        service.submit("main", &f.broker, request).unwrap().status
    };
    assert_eq!(draft(baseline.clone()), ShareStatus::HandedOff);
    fs::write(&f.path, b"Changed").unwrap();
    assert_eq!(draft(baseline), ShareStatus::Rejected { failure: ShareErrorCode::FileChanged.into() });
    assert_eq!(draft(id()), ShareStatus::Rejected { failure: ShareErrorCode::FileChanged.into() });
}

#[test]
fn disabling_share_blocks_existing_plans_for_all_actions() {
    for (target, action) in [
        (TargetId::Slack, ShareAction::MessageCompose),
        (TargetId::Codex, ShareAction::AgentDraft),
        (TargetId::Codex, ShareAction::AgentRun),
    ] {
        let f = Fixture::new();
        let preferences = enabled_preferences();
        let adapter = FakeAdapter::new(target, |_| {
            Ok(encoded(1, || panic!("disabled sharing must never dispatch")))
        });
        let service = Arc::new(ShareService::new(vec![Arc::new(adapter)], preferences.clone()));
        let request = submit_request(&f.prepare(&service, target), action);
        preferences.0.lock().unwrap().as_mut().unwrap().enabled = false;
        assert_eq!(
            service.submit("main", &f.broker, request).unwrap().status,
            ShareStatus::Rejected { failure: ShareErrorCode::PreferenceChanged.into() }
        );
    }
}

#[test]
fn validates_effective_revision_at_dispatch_reservation() {
    let f = Fixture::new();
    let preferences = enabled_preferences();
    let during_encode = preferences.clone();
    let adapter = FakeAdapter::new(TargetId::Codex, move |_| {
        *during_encode.0.lock().unwrap() = Some(EffectiveSharePreference {
            enabled: true,
            revision: 8,
            execute_immediately: false,
        });
        Ok(encoded(1, || {
            panic!("a stale revision must never dispatch")
        }))
    });
    let service = Arc::new(ShareService::new(
        vec![Arc::new(adapter)],
        preferences,
    ));
    let request = submit_request(&f.prepare(&service, TargetId::Codex), ShareAction::AgentRun);
    assert_eq!(
        service.submit("main", &f.broker, request).unwrap().status,
        ShareStatus::Rejected {
            failure: ShareErrorCode::PreferenceChanged.into(),
        }
    );
}

#[test]
fn concurrent_requests_cannot_reuse_a_plan_or_redispatch_after_timeout() {
    let f = Fixture::new();
    let (entered, ready) = mpsc::channel();
    let (resume, proceed) = mpsc::channel();
    let proceed = Arc::new(Mutex::new(proceed));
    let dispatches = Arc::new(AtomicUsize::new(0));
    let counter = dispatches.clone();
    let adapter = FakeAdapter::new(TargetId::Codex, move |_| {
        let (entered, proceed, counter) = (entered.clone(), proceed.clone(), counter.clone());
        Ok(encoded(1, move || {
            counter.fetch_add(1, Ordering::SeqCst);
            entered.send(()).unwrap();
            proceed
                .lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(5))
                .unwrap();
            DispatchResult::HandedOff
        }))
    });
    let mut service = ShareService::new(vec![Arc::new(adapter)], enabled_preferences());
    service.dispatch_timeout = Duration::from_millis(500);
    let service = Arc::new(service);
    let plan = f.prepare(&service, TargetId::Codex);
    let request = submit_request(&plan, ShareAction::AgentDraft);

    std::thread::scope(|scope| {
        let first = scope.spawn(|| {
            service
                .submit("main", &f.broker, request.clone())
                .unwrap()
                .status
        });
        ready.recv_timeout(Duration::from_secs(3)).unwrap();
        assert!(matches!(
            service
                .submit("main", &f.broker, request.clone())
                .unwrap()
                .status,
            ShareStatus::Dispatching | ShareStatus::Unknown
        ));
        let mut conflicting = request.clone();
        conflicting.message = "changed".into();
        assert_eq!(
            service
                .submit("main", &f.broker, conflicting)
                .unwrap_err()
                .code,
            ShareErrorCode::OperationReused
        );
        assert_eq!(
            service
                .submit(
                    "main",
                    &f.broker,
                    submit_request(&plan, ShareAction::AgentDraft)
                )
                .unwrap_err()
                .code,
            ShareErrorCode::PlanUsed
        );
        assert_eq!(
            service
                .submit("other", &f.broker, request.clone())
                .unwrap_err()
                .code,
            ShareErrorCode::OperationForbidden
        );
        assert_eq!(first.join().unwrap(), ShareStatus::Unknown);
        assert_eq!(query(&service, &request), ShareStatus::Unknown);
        resume.send(()).unwrap();
    });
    let deadline = Instant::now() + Duration::from_secs(3);
    while query(&service, &request) == ShareStatus::Unknown {
        assert!(Instant::now() < deadline, "late dispatch receipt missing");
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(query(&service, &request), ShareStatus::HandedOff);
    assert_eq!(dispatches.load(Ordering::SeqCst), 1);
}

#[test]
fn unknown_submissions_are_resolved_only_by_read_only_poll() {
    let f = Fixture::new();
    let mut adapter = FakeAdapter::new(TargetId::Slack, |_| {
        Ok(encoded(0, || DispatchResult::Unknown))
    });
    let expected_id = Arc::new(Mutex::new(String::new()));
    let poll_id = expected_id.clone();
    adapter.poll = Box::new(move |identity, id| {
        assert_eq!(identity, InstallationIdentity([1; 32]));
        assert_eq!(id, *poll_id.lock().unwrap());
        PolledStatus::Sent
    });
    let service = Arc::new(ShareService::new(vec![Arc::new(adapter)], enabled_preferences()));
    let request = submit_request(
        &f.prepare(&service, TargetId::Slack),
        ShareAction::MessageCompose,
    );
    expected_id
        .lock()
        .unwrap()
        .clone_from(&request.operation_id.0);
    assert_eq!(
        service
            .submit("main", &f.broker, request.clone())
            .unwrap()
            .status,
        ShareStatus::Unknown
    );
    assert_eq!(
        service
            .submit("main", &f.broker, request.clone())
            .unwrap()
            .status,
        ShareStatus::Unknown
    );
    assert_eq!(query(&service, &request), ShareStatus::Sent);
}

#[test]
fn agent_terminal_receipt_resolves_unknown_even_if_the_acceptance_round_trip_was_lost() {
    let f = Fixture::new();
    let mut adapter = FakeAdapter::new(TargetId::Codex, |_| {
        Ok(encoded(0, || DispatchResult::Unknown))
    });
    adapter.poll = Box::new(|_, _| PolledStatus::Finished(None));
    let preferences = enabled_preferences();
    let service = Arc::new(ShareService::new(
        vec![Arc::new(adapter)],
        preferences,
    ));
    let request = submit_request(&f.prepare(&service, TargetId::Codex), ShareAction::AgentRun);
    assert_eq!(
        service
            .submit("main", &f.broker, request.clone())
            .unwrap()
            .status,
        ShareStatus::Unknown
    );
    assert_eq!(query(&service, &request), ShareStatus::Finished { reply: None, codex_thread_id: None });
}

#[test]
fn agent_without_final_receipt_becomes_unknown_without_replaying_the_operation() {
    let f = Fixture::new();
    let dispatches = Arc::new(AtomicUsize::new(0));
    let observed = dispatches.clone();
    let mut adapter = FakeAdapter::new(TargetId::Codex, move |_| {
        let observed = observed.clone();
        Ok(encoded(0, move || {
            observed.fetch_add(1, Ordering::SeqCst);
            DispatchResult::Accepted
        }))
    });
    let polls = AtomicUsize::new(0);
    adapter.poll = Box::new(move |_, _| {
        if polls.fetch_add(1, Ordering::SeqCst) == 0 {
            PolledStatus::Pending
        } else {
            PolledStatus::OutcomeUnknown
        }
    });
    let preferences = enabled_preferences();
    let service = Arc::new(ShareService::new(vec![Arc::new(adapter)], preferences));
    let request = submit_request(&f.prepare(&service, TargetId::Codex), ShareAction::AgentRun);
    let submit = || service.submit("main", &f.broker, request.clone()).unwrap();
    assert_eq!(submit().status, ShareStatus::Accepted);
    assert_eq!(query(&service, &request), ShareStatus::Accepted);
    assert_eq!(query(&service, &request), ShareStatus::Unknown);
    let replay = submit();
    assert_eq!(replay.operation_id, request.operation_id);
    assert_eq!(replay.status, ShareStatus::Unknown);
    assert_eq!(dispatches.load(Ordering::SeqCst), 1);
}

#[test]
fn revoked_registration_expired_plan_and_unrecognized_replacement_are_rejected() {
    let mut f = Fixture::new();
    let service = Arc::new(ShareService::new(
        vec![Arc::new(FakeAdapter::new(TargetId::Codex, |_| {
            panic!("file rejected")
        }))],
        enabled_preferences(),
    ));
    let revoked = f.prepare(&service, TargetId::Codex);
    let expired = f.prepare(&service, TargetId::Codex);
    service
        .lock()
        .unwrap()
        .plans
        .get_mut(&expired.plan_id.0)
        .unwrap()
        .expires = Instant::now();
    assert_eq!(
        service
            .submit(
                "main",
                &f.broker,
                submit_request(&expired, ShareAction::AgentDraft)
            )
            .unwrap_err()
            .code,
        ShareErrorCode::PlanExpired
    );

    f.broker
        .release_owned(&f.doc.id, Some(&f.doc.registration_id));
    f.doc = f.broker.register_document(&f.path).unwrap();
    assert_eq!(
        service
            .submit(
                "main",
                &f.broker,
                submit_request(&revoked, ShareAction::AgentDraft)
            )
            .unwrap()
            .status,
        ShareStatus::Rejected {
            failure: ShareErrorCode::RegistrationExpired.into(),
        }
    );

    let replaced = f.prepare(&service, TargetId::Codex);
    let next = f.root.join("replacement.md");
    fs::write(&next, b"different inode").unwrap();
    crate::native_fs::replace_private_file(&next, &f.path).unwrap();
    assert_eq!(
        service
            .submit(
                "main",
                &f.broker,
                submit_request(&replaced, ShareAction::AgentDraft)
            )
            .unwrap()
            .status,
        ShareStatus::Rejected {
            failure: ShareErrorCode::FileReplaced.into(),
        }
    );
}

#[test]
fn wire_contract_matches_the_shared_fixture() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/v05/share-handoff.json"
    ))
    .unwrap();
    for case in fixture["requests"].as_array().unwrap() {
        let value = case["value"].clone();
        let valid = match case["kind"].as_str().unwrap() {
            "discover" => serde_json::from_value::<DiscoverShareRequest>(value).is_ok(),
            "prepare" => serde_json::from_value::<PrepareShareRequest>(value).is_ok(),
            "submit" => serde_json::from_value::<SubmitShareRequest>(value)
                .is_ok_and(|request| ShareLimits::default().check_text(&request).is_ok()),
            "status" => serde_json::from_value::<ShareStatusRequest>(value).is_ok(),
            _ => unreachable!(),
        };
        assert_eq!(Some(valid), case["valid"].as_bool(), "{case}");
    }
    let mut submit: SubmitShareRequest =
        serde_json::from_value(fixture["requests"][4]["value"].clone()).unwrap();
    for case in fixture["text"].as_array().unwrap() {
        let value = case["unit"]
            .as_str()
            .unwrap()
            .repeat(case["repeat"].as_u64().unwrap() as usize);
        let field: PayloadField = serde_json::from_value(case["field"].clone()).unwrap();
        submit.message = String::new();
        submit.selection = None;
        match field {
            PayloadField::Message => submit.message = value,
            PayloadField::Selection => submit.selection = Some(value),
            PayloadField::Encoded => unreachable!(),
        }
        let expected = if case["valid"] == json!(true) {
            Ok(())
        } else {
            Err(ShareFailure::too_large(field, TEXT_LIMIT))
        };
        assert_eq!(ShareLimits::default().check_text(&submit), expected);
    }
    let discovery: ShareDiscovery = serde_json::from_value(fixture["discovery"].clone()).unwrap();
    assert!(valid_candidate(TargetId::Codex, &discovery.targets[0]));
    assert_eq!(
        serde_json::to_value(discovery).unwrap(),
        fixture["discovery"]
    );
    let plan: SharePlan = serde_json::from_value(fixture["plan"].clone()).unwrap();
    assert_eq!(serde_json::to_value(plan).unwrap(), fixture["plan"]);
    for value in fixture["receipts"].as_array().unwrap() {
        let mut fields = value.as_object().unwrap().clone();
        let schema_version =
            serde_json::from_value(fields.remove("schemaVersion").unwrap()).unwrap();
        let operation_id = serde_json::from_value(fields.remove("operationId").unwrap()).unwrap();
        let result_token = fields.remove("resultToken").map(|value| serde_json::from_value(value).unwrap());
        let status = serde_json::from_value(Value::Object(fields)).unwrap();
        assert_eq!(
            &serde_json::to_value(ShareReceipt {
                schema_version,
                operation_id,
                result_token,
                status
            })
            .unwrap(),
            value
        );
    }
}

#[test]
fn attachment_budget_failure_is_retryable_and_does_not_dispatch() {
    let f = Fixture::new();
    let one = f.broker.begin(&f.doc.id, 1).unwrap();
    let two = f.broker.begin(&f.doc.id, 2).unwrap();
    let dispatches = Arc::new(AtomicUsize::new(0));
    let count = dispatches.clone();
    let adapter = FakeAdapter::new(TargetId::Slack, move |_| {
        let count = count.clone();
        Ok(encoded(1, move || {
            count.fetch_add(1, Ordering::SeqCst);
            DispatchResult::HandedOff
        }))
    });
    let service = Arc::new(ShareService::new(vec![Arc::new(adapter)], enabled_preferences()));
    let request = submit_request(
        &f.prepare(&service, TargetId::Slack),
        ShareAction::MessageCompose,
    );
    assert_eq!(
        service.submit("main", &f.broker, request).unwrap().status,
        ShareStatus::Rejected {
            failure: ShareErrorCode::ShareBusy.into(),
        }
    );
    assert_eq!(dispatches.load(Ordering::SeqCst), 0);

    f.broker.end(&one.read_token);
    let request = submit_request(
        &f.prepare(&service, TargetId::Slack),
        ShareAction::MessageCompose,
    );
    assert_eq!(
        service.submit("main", &f.broker, request).unwrap().status,
        ShareStatus::HandedOff
    );
    assert_eq!(dispatches.load(Ordering::SeqCst), 1);
    f.broker.end(&two.read_token);
}

#[test]
fn message_preserves_disk_bytes_without_applying_reader_decoding() {
    let f = Fixture::new();
    let bytes = [0xff, 0xfe, b'Q', 0, b'F', 0];
    fs::write(&f.path, bytes).unwrap();
    let adapter = FakeAdapter::new(TargetId::Slack, move |input| {
        let ShareResource::Message(attachment) = input.resource else {
            unreachable!()
        };
        let attachment = attachment.clone();
        Ok(encoded(1, move || {
            assert_eq!(
                attachment.read_range(0, attachment.byte_length()).unwrap(),
                bytes
            );
            DispatchResult::HandedOff
        }))
    });
    let service = Arc::new(ShareService::new(vec![Arc::new(adapter)], enabled_preferences()));
    let request = submit_request(
        &f.prepare(&service, TargetId::Slack),
        ShareAction::MessageCompose,
    );
    assert_eq!(
        service.submit("main", &f.broker, request).unwrap().status,
        ShareStatus::HandedOff
    );
}

#[test]
fn changed_file_during_encoding_is_rejected_before_dispatch() {
    let f = Fixture::new();
    let path = f.path.clone();
    let adapter = FakeAdapter::new(TargetId::Codex, move |_| {
        fs::write(&path, b"modified during encoding").unwrap();
        Ok(encoded(1, || panic!("file changed before handoff")))
    });
    let service = Arc::new(ShareService::new(vec![Arc::new(adapter)], enabled_preferences()));
    let request = submit_request(
        &f.prepare(&service, TargetId::Codex),
        ShareAction::AgentDraft,
    );
    assert_eq!(
        service.submit("main", &f.broker, request).unwrap().status,
        ShareStatus::Rejected {
            failure: ShareErrorCode::FileChanged.into(),
        }
    );
}

#[cfg(unix)]
#[test]
fn redirected_directory_and_replaced_leaf_with_symlink_are_rejected() {
    use std::os::unix::fs::symlink;
    let f = Fixture::new();
    let service = Arc::new(ShareService::new(
        vec![Arc::new(FakeAdapter::new(TargetId::Codex, |_| {
            panic!("unexpected encoding")
        }))],
        enabled_preferences(),
    ));
    let leaf = f.prepare(&service, TargetId::Codex);
    let parent = f.prepare(&service, TargetId::Codex);
    let held = f.root.join("held.md");
    fs::rename(&f.path, &held).unwrap();
    symlink(&held, &f.path).unwrap();
    let request = submit_request(&leaf, ShareAction::AgentDraft);
    assert!(matches!(
        service.submit("main", &f.broker, request).unwrap().status,
        ShareStatus::Rejected { .. }
    ));
    fs::remove_file(&f.path).unwrap();
    fs::rename(&held, &f.path).unwrap();

    let moved = f.root.with_extension("moved");
    fs::rename(&f.root, &moved).unwrap();
    symlink(&moved, &f.root).unwrap();
    let request = submit_request(&parent, ShareAction::AgentDraft);
    let status = service.submit("main", &f.broker, request).unwrap().status;
    fs::remove_file(&f.root).unwrap();
    fs::rename(&moved, &f.root).unwrap();
    assert_eq!(
        status,
        ShareStatus::Rejected {
            failure: ShareErrorCode::FileReplaced.into()
        }
    );
}
