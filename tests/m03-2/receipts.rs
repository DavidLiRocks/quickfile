//! Production journal tests. The release test owns real immutable FS backing;
//! mutation closures test the journal gate, not an implemented Broker adopt CAS.
use crate::{contracts03::*, immutable_snapshot::*, probe_receipts::*};
use cap_std::{ambient_authority, fs::Dir};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
fn id() -> Id {
    Id(uuid::Uuid::new_v4().to_string())
}
fn document() -> Hash {
    Hash("a".repeat(64))
}
fn release() -> ReleaseProbeRequest {
    ReleaseProbeRequest {
        operation_id: id(),
        document_id: document(),
        probe_token: id(),
    }
}
fn query(request: &ReleaseProbeRequest) -> OperationQuery {
    OperationQuery {
        operation_id: request.operation_id.clone(),
        document_id: request.document_id.clone(),
    }
}
fn error(operation: &Id) -> ContractError {
    ContractError {
        code: "CANCELLED".into(),
        scope: Scope::Document,
        message_key: "error.cancelled".into(),
        retryable: true,
        operation_id: operation.0.clone(),
        detail: None,
    }
}
fn probe_ticket(begin: ProbeBegin) -> ReceiptTicket {
    match begin {
        ProbeBegin::Reserved(ticket) => ticket,
        _ => panic!("new reservation expected"),
    }
}
fn transfer_ticket(begin: TransferBegin) -> ReceiptTicket {
    match begin {
        TransferBegin::Reserved(ticket) => ticket,
        _ => panic!("new reservation expected"),
    }
}
fn value(value: &impl serde::Serialize) -> serde_json::Value {
    serde_json::to_value(value).unwrap()
}
fn adopt() -> (AdoptProbeRequest, AdoptProbeResult) {
    let expected = WatchHandle {
        document_id: document(),
        registration_id: id(),
        activation_epoch: Counter(7),
        watch_id: id(),
    };
    let request = AdoptProbeRequest {
        operation_id: id(),
        expected: expected.clone(),
        probe_token: id(),
        disk_revision: id(),
        observed_sequence: Counter(4),
        transfer_baseline: Some(BaselineTransfer {
            base_version: id(),
            previous_registration_id: expected.registration_id.clone(),
        }),
    };
    let result = AdoptProbeResult {
        previous: expected.clone(),
        binding: WatchHandle {
            registration_id: id(),
            watch_id: id(),
            ..expected
        },
        probe_token: request.probe_token.clone(),
        disk_revision: request.disk_revision.clone(),
        lease: ProbeLease {
            kind: LeaseKind::Text,
            read_token: id(),
            base_version: Some(id()),
            generation: Counter(8),
            byte_length: Counter(0),
            writable: None,
        },
        transferred_baseline: request
            .transfer_baseline
            .as_ref()
            .map(|x| x.base_version.clone()),
    };
    (request, result)
}

#[test]
fn lost_release_ack_queries_exact_result_without_reallocating_real_backing() {
    let root = PathBuf::from(std::env::var_os("QF_M03_2_FS_ROOT").unwrap())
        .join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir(&root).unwrap();
    let root = root.canonicalize().unwrap();
    std::fs::write(root.join("source.pdf"), b"immutable bytes").unwrap();
    let source = AuthorizedSnapshotSource::from_authorized_parent(
        Dir::open_ambient_dir(&root, ambient_authority()).unwrap(),
        root.clone(),
        "source.pdf".into(),
        SnapshotKind::Pdf,
    )
    .unwrap();
    let storage = ImmutableSnapshotStorage::create_in(
        Dir::open_ambient_dir(&root, ambient_authority()).unwrap(),
        MAX_BACKING_BYTES,
        MAX_BACKINGS,
    )
    .unwrap();
    let mut held = Some(storage.capture(&source, &false.into()).unwrap());
    assert_eq!(
        held.as_ref().unwrap().read_range(0, 9).unwrap(),
        b"immutable"
    );
    let mut journal = ProbeReceiptStore::new();
    let request = release();
    let ticket = probe_ticket(journal.begin_release(&request).unwrap());
    let lost = journal
        .commit_release(&ticket, || {
            held.take();
            Ok(())
        })
        .unwrap();
    assert_eq!(storage.usage().unwrap(), (0, 0));
    let repeat = match journal.begin_release(&request).unwrap() {
        ProbeBegin::Result(result) => result,
        _ => panic!("must return terminal receipt"),
    };
    assert_eq!(value(&repeat), value(&lost));
    assert_eq!(
        value(&journal.query_probe(&query(&request)).unwrap()),
        value(&lost)
    );
    assert_eq!(storage.usage().unwrap(), (0, 0));
    drop(storage);
    drop(source);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn adopt_commits_once_returns_precise_old_baseline_and_survives_new_registration() {
    let mut journal = ProbeReceiptStore::new();
    let (request, result) = adopt();
    let ticket = probe_ticket(journal.begin_adopt(&request).unwrap());
    assert!(matches!(
        journal
            .query_probe(&OperationQuery {
                operation_id: request.operation_id.clone(),
                document_id: document()
            })
            .unwrap(),
        ProbeOperationResult::Pending { .. }
    ));
    let mut owner = request.expected.registration_id.clone();
    let mut calls = 0;
    let lost = journal
        .commit_adopt(&ticket, result.clone(), || {
            owner = result.binding.registration_id.clone();
            calls += 1;
            Ok(())
        })
        .unwrap();
    assert_eq!(owner, result.binding.registration_id);
    assert_eq!(calls, 1);
    let repeated = match journal.begin_adopt(&request).unwrap() {
        ProbeBegin::Result(result) => result,
        _ => panic!("must recover terminal"),
    };
    assert_eq!(value(&lost), value(&repeated));
    assert_eq!(calls, 1);
    assert!(journal
        .commit_adopt(&ticket, result, || panic!("must not commit again"))
        .is_err());
}

#[test]
fn transfer_replay_is_checked_before_old_owner_validation() {
    let mut journal = ProbeReceiptStore::new();
    let request = TransferBaselineRequest {
        operation_id: id(),
        document_id: document(),
        registration_id: id(),
        previous_registration_id: id(),
        base_version: id(),
    };
    let ticket = transfer_ticket(journal.begin_transfer(&request).unwrap());
    let mut owner = request.previous_registration_id.clone();
    let lost = journal
        .commit_transfer(&ticket, || {
            assert_eq!(owner, request.previous_registration_id);
            owner = request.registration_id.clone();
            Ok(())
        })
        .unwrap();
    let repeated = match journal.begin_transfer(&request).unwrap() {
        TransferBegin::Result(result) => result,
        _ => panic!("old-owner validation would be wrong here"),
    };
    assert_eq!(owner, request.registration_id);
    assert_eq!(value(&repeated), value(&lost));
    assert_eq!(
        value(
            &journal
                .query_transfer(&OperationQuery {
                    operation_id: request.operation_id,
                    document_id: request.document_id
                })
                .unwrap()
        ),
        value(&lost)
    );
}

#[test]
fn receipt_ttl_is_absolute_query_and_replay_do_not_extend_it() {
    let start = Instant::now();
    let elapsed = Arc::new(AtomicU64::new(0));
    let now = elapsed.clone();
    let mut journal = ProbeReceiptStore::with_clock(move || {
        start + Duration::from_secs(now.load(Ordering::SeqCst))
    });
    let request = release();
    let ticket = probe_ticket(journal.begin_release(&request).unwrap());
    let result = journal.commit_release(&ticket, || Ok(())).unwrap();
    elapsed.store(299, Ordering::SeqCst);
    assert_eq!(
        value(&journal.query_probe(&query(&request)).unwrap()),
        value(&result)
    );
    assert!(matches!(
        journal.begin_release(&request).unwrap(),
        ProbeBegin::Result(_)
    ));
    elapsed.store(300, Ordering::SeqCst);
    assert!(matches!(
        journal.query_probe(&query(&request)).unwrap(),
        ProbeOperationResult::Unknown { .. }
    ));
    assert!(journal.is_empty());
}

#[test]
fn pending_is_not_evicted_as_unknown_and_capacity_never_drops_a_committed_result() {
    let start = Instant::now();
    let elapsed = Arc::new(AtomicU64::new(0));
    let now = elapsed.clone();
    let mut journal = ProbeReceiptStore::with_clock(move || {
        start + Duration::from_secs(now.load(Ordering::SeqCst))
    });
    let pending = release();
    let ticket = probe_ticket(journal.begin_release(&pending).unwrap());
    elapsed.store(7200, Ordering::SeqCst);
    assert!(matches!(
        journal.query_probe(&query(&pending)).unwrap(),
        ProbeOperationResult::Pending { .. }
    ));
    let first = release();
    let first_ticket = probe_ticket(journal.begin_release(&first).unwrap());
    let committed = journal.commit_release(&first_ticket, || Ok(())).unwrap();
    for _ in 2..CAPACITY {
        let r = release();
        let t = probe_ticket(journal.begin_release(&r).unwrap());
        journal.commit_release(&t, || Ok(())).unwrap();
    }
    assert_eq!(journal.len(), CAPACITY);
    assert!(matches!(
        journal.begin_release(&release()),
        Err(ReceiptError("OPERATION_LIMIT"))
    ));
    assert_eq!(
        value(&journal.query_probe(&query(&first)).unwrap()),
        value(&committed)
    );
    journal
        .fail_probe(&ticket, error(&pending.operation_id))
        .unwrap();
}

#[test]
fn operation_family_payload_and_document_mismatches_are_rejected() {
    let mut journal = ProbeReceiptStore::new();
    let request = release();
    let ticket = probe_ticket(journal.begin_release(&request).unwrap());
    journal.commit_release(&ticket, || Ok(())).unwrap();
    let mut changed = request.clone();
    changed.probe_token = id();
    assert!(matches!(
        journal.begin_release(&changed),
        Err(ReceiptError("OPERATION_REUSED"))
    ));
    let transfer = TransferBaselineRequest {
        operation_id: request.operation_id.clone(),
        document_id: document(),
        registration_id: id(),
        previous_registration_id: id(),
        base_version: id(),
    };
    assert!(matches!(
        journal.begin_transfer(&transfer),
        Err(ReceiptError("OPERATION_REUSED"))
    ));
    let mut wrong = query(&request);
    wrong.document_id = Hash("b".repeat(64));
    assert!(matches!(
        journal.query_probe(&wrong),
        Err(ReceiptError("OPERATION_FORBIDDEN"))
    ));
    assert!(matches!(
        journal.query_transfer(&query(&request)),
        Err(ReceiptError("OPERATION_FORBIDDEN"))
    ));
}

#[test]
fn malformed_terminal_is_rejected_before_mutation_and_producer_can_cancel_ticket() {
    let mut journal = ProbeReceiptStore::new();
    let (request, mut result) = adopt();
    let ticket = probe_ticket(journal.begin_adopt(&request).unwrap());
    result.transferred_baseline = Some(id());
    let mut called = false;
    assert!(journal
        .commit_adopt(&ticket, result, || {
            called = true;
            Ok(())
        })
        .is_err());
    assert!(!called);
    let failed = journal
        .fail_probe(&ticket, error(&request.operation_id))
        .unwrap();
    assert!(matches!(failed, ProbeOperationResult::Failed { .. }));
    assert!(matches!(
        journal.begin_adopt(&request).unwrap(),
        ProbeBegin::Result(result) if matches!(*result, ProbeOperationResult::Failed { .. })
    ));
}
