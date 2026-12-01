#[cfg(test)]
mod independent_review {
    use super::*;
    use std::sync::{Arc, Barrier};

    #[test]
    fn lost_false_ack_replay_and_unexecuted_old_true_are_fenced() {
        let gate = CloseGate::default();
        let old = gate.request().unwrap();
        let _lost_ack = gate.finish(&old, false);
        for _ in 0..20 { assert_eq!(gate.finish(&old, false), Ok(())); }
        let next = gate.request().unwrap();
        assert_ne!(next, old);
        assert_eq!(gate.finish(&old, true), Err("TOKEN_EXPIRED"));
        assert_eq!(gate.finish(&old, false), Ok(()));
        assert_eq!(gate.request().unwrap(), next);
        assert!(!gate.allowed.load(Ordering::SeqCst));
        gate.finish(&next, false).unwrap();
        assert_eq!(gate.finish(&next, true), Err("TOKEN_EXPIRED"));
    }

    #[test]
    fn actual_finish_mutex_linearizes_thousand_cancel_true_races() {
        for _ in 0..1000 {
            let gate = Arc::new(CloseGate::default());
            let id = gate.request().unwrap();
            let barrier = Arc::new(Barrier::new(3));
            let (a, b) = std::thread::scope(|scope| {
                let left = scope.spawn(|| { barrier.wait(); gate.finish(&id, false) });
                let right = scope.spawn(|| { barrier.wait(); gate.finish(&id, true) });
                barrier.wait(); (left.join().unwrap(), right.join().unwrap())
            });
            let allowed = gate.allowed.load(Ordering::SeqCst);
            if a.is_ok() {
                assert_eq!(b, Err("TOKEN_EXPIRED"));
                assert!(!allowed);
                assert_eq!(gate.finish(&id, true), Err("TOKEN_EXPIRED"));
            } else {
                assert_eq!(a, Err("TOKEN_EXPIRED")); assert_eq!(b, Ok(())); assert!(allowed);
            }
            assert!(gate.requests.lock().unwrap().pending.is_none());
        }
    }

    #[test]
    fn simultaneous_cancel_retry_cannot_consume_the_next_close_request() {
        for _ in 0..100 {
            let gate = CloseGate::default(); let old = gate.request().unwrap();
            gate.finish(&old, false).unwrap();
            let next = std::thread::scope(|scope| {
                let request = scope.spawn(|| gate.request().unwrap());
                let replay = scope.spawn(|| { for _ in 0..16 { gate.finish(&old, false).unwrap(); } });
                let next = request.join().unwrap(); replay.join().unwrap(); next
            });
            assert_ne!(old, next); assert_eq!(gate.request().unwrap(), next);
            assert_eq!(gate.finish(&old, true), Err("TOKEN_EXPIRED"));
            assert!(!gate.allowed.load(Ordering::SeqCst));
        }
    }

    #[test]
    fn cache_eviction_and_forged_ids_never_authorize_or_cancel_current_request() {
        let gate = CloseGate::default(); let oldest = gate.request().unwrap();
        gate.finish(&oldest, false).unwrap();
        for _ in 0..CANCELLED_CLOSE_LIMIT + 10 { let id = gate.request().unwrap(); gate.finish(&id, false).unwrap(); }
        let current = gate.request().unwrap();
        for bad in [&oldest, "forged"] {
            assert_eq!(gate.finish(bad, false), Err("TOKEN_EXPIRED"));
            assert_eq!(gate.finish(bad, true), Err("TOKEN_EXPIRED"));
            assert_eq!(gate.request().unwrap(), current);
        }
        assert_eq!(gate.requests.lock().unwrap().cancelled.len(), CANCELLED_CLOSE_LIMIT);
        assert!(!gate.allowed.load(Ordering::SeqCst));
    }
}
