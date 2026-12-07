//! Exercise the same gate methods used by the native IPC handler and OS events.
use super::{CloseGate, Finish, UpdateExit, CANCELLED_CLOSE_LIMIT};
use crate::updater::InstallIntent;
use std::sync::atomic::Ordering;
use std::{path::PathBuf, sync::mpsc};
use uuid::Uuid;

#[test]
fn lost_cancel_ack_can_be_retried_without_reopening_or_allowing_exit() {
    let gate = CloseGate::default();
    let request_id = gate.request(None).unwrap();
    assert_eq!(gate.request(None).unwrap(), request_id);
    gate.finish(&request_id, false, false, false).unwrap(); // Native applied; caller loses ACK.
    for _ in 0..4 {
        assert!(matches!(
            gate.finish(&request_id, false, false, false),
            Ok(Finish::Done)
        ));
    }
    let requests = gate.requests.lock().unwrap();
    assert!(requests.pending.is_none());
    assert_eq!(requests.cancelled.len(), 1);
    assert!(!gate.allowed.load(Ordering::SeqCst));
}

#[test]
fn a_delayed_true_cannot_exit_after_that_request_was_cancelled() {
    let gate = CloseGate::default();
    let request_id = gate.request(None).unwrap();
    gate.finish(&request_id, false, false, false).unwrap();
    assert!(matches!(
        gate.finish(&request_id, true, false, false),
        Err("TOKEN_EXPIRED")
    ));
    assert!(!gate.allowed.load(Ordering::SeqCst));
    assert!(matches!(
        gate.finish(&request_id, false, false, false),
        Ok(Finish::Done)
    ));
}

#[test]
fn old_cancel_replay_never_consumes_or_authorizes_a_new_pending_close() {
    let gate = CloseGate::default();
    let old = gate.request(None).unwrap();
    gate.finish(&old, false, false, false).unwrap();
    let current = gate.request(None).unwrap();
    assert_ne!(old, current);
    assert!(matches!(
        gate.finish(&old, false, false, false),
        Ok(Finish::Done)
    ));
    assert!(matches!(
        gate.finish(&old, true, false, false),
        Err("TOKEN_EXPIRED")
    ));
    assert_eq!(gate.request(None).unwrap(), current);
    assert!(!gate.allowed.load(Ordering::SeqCst));
    gate.finish(&current, true, false, false).unwrap();
    assert!(gate.allowed.load(Ordering::SeqCst));
}

#[test]
fn forged_ids_are_rejected_even_when_there_are_known_cancellations() {
    let gate = CloseGate::default();
    for exit in [false, true] {
        assert!(matches!(
            gate.finish("forged", exit, false, false),
            Err("TOKEN_EXPIRED")
        ));
    }
    let old = gate.request(None).unwrap();
    gate.finish(&old, false, false, false).unwrap();
    let current = gate.request(None).unwrap();
    for exit in [false, true] {
        assert!(matches!(
            gate.finish("forged", exit, false, false),
            Err("TOKEN_EXPIRED")
        ));
        assert_eq!(gate.request(None).unwrap(), current);
        assert!(!gate.allowed.load(Ordering::SeqCst));
    }
}

#[test]
fn cancellation_cache_is_bounded_and_eviction_does_not_grant_success() {
    let gate = CloseGate::default();
    let oldest = gate.request(None).unwrap();
    gate.finish(&oldest, false, false, false).unwrap();
    let mut latest = String::new();
    for _ in 0..CANCELLED_CLOSE_LIMIT {
        latest = gate.request(None).unwrap();
        gate.finish(&latest, false, false, false).unwrap();
    }
    assert_eq!(
        gate.requests.lock().unwrap().cancelled.len(),
        CANCELLED_CLOSE_LIMIT
    );
    let current = gate.request(None).unwrap();
    assert!(matches!(
        gate.finish(&oldest, false, false, false),
        Err("TOKEN_EXPIRED")
    ));
    assert!(matches!(
        gate.finish(&oldest, true, false, false),
        Err("TOKEN_EXPIRED")
    ));
    assert!(matches!(
        gate.finish(&latest, false, false, false),
        Ok(Finish::Done)
    ));
    assert!(matches!(
        gate.finish(&latest, true, false, false),
        Err("TOKEN_EXPIRED")
    ));
    assert_eq!(gate.request(None).unwrap(), current);
    assert!(!gate.allowed.load(Ordering::SeqCst));
}

#[test]
fn simultaneous_cancel_retries_share_one_record_and_preserve_the_next_request() {
    let gate = CloseGate::default();
    let old = gate.request(None).unwrap();
    std::thread::scope(|scope| {
        let first = scope.spawn(|| gate.finish(&old, false, false, false));
        let second = scope.spawn(|| gate.finish(&old, false, false, false));
        assert!(matches!(first.join().unwrap(), Ok(Finish::Done)));
        assert!(matches!(second.join().unwrap(), Ok(Finish::Done)));
    });
    assert_eq!(gate.requests.lock().unwrap().cancelled.len(), 1);
    let current = std::thread::scope(|scope| {
        let request = scope.spawn(|| gate.request(None).unwrap());
        let retry = scope.spawn(|| gate.finish(&old, false, false, false));
        assert!(matches!(retry.join().unwrap(), Ok(Finish::Done)));
        request.join().unwrap()
    });
    assert_eq!(gate.request(None).unwrap(), current);
    assert!(!gate.allowed.load(Ordering::SeqCst));
}

fn intent(candidate: &str, download: &str) -> InstallIntent {
    InstallIntent {
        candidate_id: candidate.into(),
        download_id: download.into(),
        automatic_generation: Some(42),
    }
}

#[test]
fn finder_input_and_cancellation_revoke_swap_permission() {
    let gate = CloseGate::default();
    let id = gate.request(Some(intent("candidate", "download"))).unwrap();
    assert!(!gate.finder_event(|| unreachable!("swap has not begun")));
    assert_eq!(
        gate.commit_swap(&id, &mut || unreachable!()),
        Err("UPDATE_FINDER_PENDING")
    );
    assert!(gate.finish(&id, false, false, false).is_ok());
    assert_eq!(
        gate.commit_swap(&id, &mut || unreachable!()),
        Err("UPDATE_CANCELLED")
    );
}

#[test]
fn restart_receipt_is_bound_to_the_original_download_and_operation() {
    let gate = CloseGate::default();
    let operation = Uuid::new_v4();
    let old = intent("candidate", "old");
    let new = intent("candidate", "new");
    assert_eq!(
        gate.restart("candidate", "old", operation, Some(new.clone())),
        Err("UPDATE_CANDIDATE_EXPIRED")
    );
    let (id, _) = gate
        .restart("candidate", "old", operation, Some(old.clone()))
        .unwrap();
    assert!(
        matches!(gate.finish(&id, true, true, false), Ok(Finish::Install(bound, _, _)) if bound == old)
    );
    assert!(matches!(
        gate.finish(&id, true, true, false),
        Ok(Finish::Wait(_))
    ));
    gate.fail_install(&id, "UPDATE_CANDIDATE_EXPIRED");
    assert!(matches!(
        gate.finish(&id, true, true, false),
        Err("UPDATE_CANDIDATE_EXPIRED")
    ));
    assert_eq!(
        gate.restart("candidate", "old", operation, Some(new.clone())),
        Ok((id, false))
    );
    assert_eq!(
        gate.restart("candidate", "new", operation, Some(new)),
        Err("OPERATION_REUSED")
    );
}

#[test]
fn a_failed_late_finder_write_vetoes_the_queued_exit() {
    let gate = CloseGate::default();
    let id = gate.request(Some(intent("candidate", "download"))).unwrap();
    gate.commit_swap(&id, &mut || Ok(())).unwrap();
    assert!(matches!(
        gate.finish(&id, false, false, false),
        Err("UPDATE_IN_PROGRESS")
    ));
    let (response, decision) = mpsc::sync_channel(1);
    let (_, drained) = mpsc::channel();
    gate.requests.lock().unwrap().exit = Some(UpdateExit {
        decision: Some(response),
        attempt_armed: false,
        drained,
        restart_path: None,
    });
    assert!(gate.is_verified_exit_queued());
    assert!(gate.finder_event(|| Err("UPDATE_FINDER_HANDOFF")));
    assert!(gate.arm_exit_attempt());
    assert_eq!(
        gate.decide_exit_attempt(),
        Some(Err("UPDATE_FINDER_HANDOFF"))
    );
    assert_eq!(decision.recv().unwrap(), Err("UPDATE_FINDER_HANDOFF"));
    assert!(!gate.allowed.load(Ordering::SeqCst));
    gate.fail_install(&id, "UPDATE_FINDER_HANDOFF");
    assert!(matches!(
        gate.finish(&id, false, false, false),
        Ok(Finish::Done)
    ));
}

#[test]
fn a_completed_restart_retry_never_dispatches_ordinary_exit() {
    let gate = CloseGate::default();
    let update = intent("candidate", "download");
    let (id, _) = gate
        .restart("candidate", "download", Uuid::new_v4(), Some(update))
        .unwrap();
    let installing = gate.finish(&id, true, true, false).unwrap();
    assert!(matches!(installing, Finish::Install(..)));
    gate.commit_swap(&id, &mut || Ok(())).unwrap();
    let (response, decision) = mpsc::sync_channel(1);
    let (worker, drained) = mpsc::channel();
    let target = PathBuf::from("/synthetic/QuickFile.app");
    gate.requests.lock().unwrap().exit = Some(UpdateExit {
        decision: Some(response),
        attempt_armed: false,
        drained,
        restart_path: Some(target.clone()),
    });
    assert!(gate.finder_event(|| Ok(())));
    assert_eq!(gate.decide_exit_attempt(), None);
    assert!(gate.arm_exit_attempt());
    assert_eq!(gate.decide_exit_attempt(), Some(Ok(())));
    assert_eq!(decision.recv().unwrap(), Ok(()));
    assert_eq!(gate.decide_exit_attempt(), None);
    assert!(matches!(
        gate.finish(&id, true, false, true),
        Ok(Finish::Done)
    ));
    assert!(matches!(
        gate.finish(&id, true, true, false),
        Ok(Finish::Done)
    ));
    worker.send(()).unwrap();
    assert_eq!(gate.drain_verified_exit(), Some(target));
}
