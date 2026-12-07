//! Exercise the same gate methods used by the native IPC handler and OS events.
use super::{CloseGate, CANCELLED_CLOSE_LIMIT};
use std::sync::atomic::Ordering;

#[test]
fn lost_cancel_ack_can_be_retried_without_reopening_or_allowing_exit() {
    let gate = CloseGate::default();
    let request_id = gate.request().unwrap();
    assert_eq!(gate.request().unwrap(), request_id);
    gate.finish(&request_id, false).unwrap(); // Native applied; caller loses ACK.
    for _ in 0..4 {
        assert_eq!(gate.finish(&request_id, false), Ok(()));
    }
    let requests = gate.requests.lock().unwrap();
    assert!(requests.pending.is_none());
    assert_eq!(requests.cancelled.len(), 1);
    assert!(!gate.allowed.load(Ordering::SeqCst));
}

#[test]
fn a_delayed_true_cannot_exit_after_that_request_was_cancelled() {
    let gate = CloseGate::default();
    let request_id = gate.request().unwrap();
    gate.finish(&request_id, false).unwrap();
    assert_eq!(gate.finish(&request_id, true), Err("TOKEN_EXPIRED"));
    assert!(!gate.allowed.load(Ordering::SeqCst));
    assert_eq!(gate.finish(&request_id, false), Ok(()));
}

#[test]
fn old_cancel_replay_never_consumes_or_authorizes_a_new_pending_close() {
    let gate = CloseGate::default();
    let old = gate.request().unwrap();
    gate.finish(&old, false).unwrap();
    let current = gate.request().unwrap();
    assert_ne!(old, current);
    assert_eq!(gate.finish(&old, false), Ok(()));
    assert_eq!(gate.finish(&old, true), Err("TOKEN_EXPIRED"));
    assert_eq!(gate.request().unwrap(), current);
    assert!(!gate.allowed.load(Ordering::SeqCst));
    gate.finish(&current, true).unwrap();
    assert!(gate.allowed.load(Ordering::SeqCst));
}

#[test]
fn forged_ids_are_rejected_even_when_there_are_known_cancellations() {
    let gate = CloseGate::default();
    for exit in [false, true] {
        assert_eq!(gate.finish("forged", exit), Err("TOKEN_EXPIRED"));
    }
    let old = gate.request().unwrap();
    gate.finish(&old, false).unwrap();
    let current = gate.request().unwrap();
    for exit in [false, true] {
        assert_eq!(gate.finish("forged", exit), Err("TOKEN_EXPIRED"));
        assert_eq!(gate.request().unwrap(), current);
        assert!(!gate.allowed.load(Ordering::SeqCst));
    }
}

#[test]
fn cancellation_cache_is_bounded_and_eviction_does_not_grant_success() {
    let gate = CloseGate::default();
    let oldest = gate.request().unwrap();
    gate.finish(&oldest, false).unwrap();
    let mut latest = String::new();
    for _ in 0..CANCELLED_CLOSE_LIMIT {
        latest = gate.request().unwrap();
        gate.finish(&latest, false).unwrap();
    }
    assert_eq!(
        gate.requests.lock().unwrap().cancelled.len(),
        CANCELLED_CLOSE_LIMIT
    );
    let current = gate.request().unwrap();
    assert_eq!(gate.finish(&oldest, false), Err("TOKEN_EXPIRED"));
    assert_eq!(gate.finish(&oldest, true), Err("TOKEN_EXPIRED"));
    assert_eq!(gate.finish(&latest, false), Ok(()));
    assert_eq!(gate.finish(&latest, true), Err("TOKEN_EXPIRED"));
    assert_eq!(gate.request().unwrap(), current);
    assert!(!gate.allowed.load(Ordering::SeqCst));
}

#[test]
fn simultaneous_cancel_retries_share_one_record_and_preserve_the_next_request() {
    let gate = CloseGate::default();
    let old = gate.request().unwrap();
    std::thread::scope(|scope| {
        let first = scope.spawn(|| gate.finish(&old, false));
        let second = scope.spawn(|| gate.finish(&old, false));
        assert_eq!(first.join().unwrap(), Ok(()));
        assert_eq!(second.join().unwrap(), Ok(()));
    });
    assert_eq!(gate.requests.lock().unwrap().cancelled.len(), 1);
    let current = std::thread::scope(|scope| {
        let request = scope.spawn(|| gate.request().unwrap());
        let retry = scope.spawn(|| gate.finish(&old, false));
        assert_eq!(retry.join().unwrap(), Ok(()));
        request.join().unwrap()
    });
    assert_eq!(gate.request().unwrap(), current);
    assert!(!gate.allowed.load(Ordering::SeqCst));
}

#[test]
fn finder_input_and_cancellation_revoke_swap_permission() {
    let gate = CloseGate::default();
    let id = gate.request_with(Some("candidate".into()), true).unwrap();
    gate.requests.lock().unwrap().open_generation += 1;
    assert_eq!(gate.permit_swap(&id), Err("UPDATE_FINDER_PENDING"));
    assert!(gate.finish(&id, false).is_ok());
    assert_eq!(gate.permit_swap(&id), Err("UPDATE_CANCELLED"));
}

#[test]
fn a_swap_owns_the_request_until_install_recovery_or_exit() {
    let gate = CloseGate::default();
    let id = gate.request_with(Some("candidate".into()), true).unwrap();
    assert_eq!(gate.request_with(Some("different".into()), true), Err("UPDATE_BUSY"));
    gate.permit_swap(&id).unwrap();
    assert_eq!(gate.finish(&id, false), Err("UPDATE_IN_PROGRESS"));
    assert_eq!(gate.finish_install(&id, Err("UPDATE_SWAP_FAILED")), Err("UPDATE_SWAP_FAILED"));
    assert_eq!(gate.finish(&id, false), Ok(()));
    assert!(!gate.allowed.load(Ordering::SeqCst));

    let next = gate.request_with(Some("candidate".into()), true).unwrap();
    gate.permit_swap(&next).unwrap();
    gate.finish_install(&next, Ok(())).unwrap();
    assert!(gate.restart.load(Ordering::SeqCst));
    assert_eq!(gate.finish(&next, true), Ok(()));
    assert_eq!(gate.finish(&id, true), Err("TOKEN_EXPIRED"));
}
