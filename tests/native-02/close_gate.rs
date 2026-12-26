//! Exercise the same gate methods used by the native IPC handler and OS events.
use super::{
    launch_after_exit, CloseGate, CommittedUpdate, Finish, UpdateExit, CANCELLED_CLOSE_LIMIT,
};
use crate::updater::{
    relay::{ExitStage, FinderRelay},
    InstallIntent,
};
use std::sync::atomic::Ordering;
use std::{path::PathBuf, sync::mpsc};
use uuid::Uuid;

#[test]
fn startup_quit_before_listen_reaches_the_same_gate_once() {
    use crate::broker::{bulk_open::BulkOpenRuntime, Broker};
    use crate::session::SessionStore;
    use tauri::{Listener, Manager};

    let app = tauri::test::mock_app();
    let directory = tempfile::tempdir().unwrap();
    let broker = Broker::with_salt(vec![42; 32]);
    app.manage(BulkOpenRuntime::new(std::sync::Arc::new(broker.clone())).unwrap());
    app.manage(broker);
    app.manage(SessionStore::new(directory.path().to_owned()));
    app.manage(CloseGate::default());
    let gate = app.state::<CloseGate>();
    let id = gate.request(None).unwrap();
    super::request_close(app.handle());

    let (tx, rx) = mpsc::channel();
    app.listen_any("quickfile:close-requested", move |event| {
        tx.send(serde_json::from_str::<String>(event.payload()).unwrap())
            .unwrap();
    });
    assert!(rx.try_recv().is_err());
    tauri::async_runtime::block_on(crate::restore_session(app.handle().clone())).unwrap();
    assert_eq!(rx.try_recv().unwrap(), id);
    super::replay_startup_close(app.handle());
    assert!(rx.try_recv().is_err());
    assert!(!gate.allowed.load(Ordering::SeqCst));

    gate.finish(&id, false, false, false).unwrap();
    super::request_close(app.handle());
    let next = rx.try_recv().unwrap();
    assert_ne!(id, next);
    assert!(matches!(
        gate.finish(&id, true, false, false),
        Err("TOKEN_EXPIRED")
    ));
    assert!(!gate.allowed.load(Ordering::SeqCst));
    assert!(matches!(
        gate.finish(&next, true, false, false),
        Ok(Finish::Exit)
    ));
}

#[test]
fn startup_check_never_opens_or_revives_a_gate() {
    let gate = CloseGate::default();
    assert_eq!(gate.startup_request(), None);
    assert!(gate.requests.lock().unwrap().pending.is_none());
    gate.request(None).unwrap();
    assert_eq!(gate.startup_request(), None);

    for exit in [false, true] {
        let gate = CloseGate::default();
        let id = gate.request(None).unwrap();
        gate.finish(&id, exit, false, false).unwrap();
        assert_eq!(gate.startup_request(), None);
        assert_eq!(gate.allowed.load(Ordering::SeqCst), exit);
    }
}

#[test]
fn startup_replay_preserves_automatic_intent_and_skips_installations_and_restarts() {
    let update = intent("candidate", "download");
    let gate = CloseGate::default();
    let id = gate.request(Some(update.clone())).unwrap();
    assert_eq!(gate.startup_request().as_ref(), Some(&id));
    assert!(
        matches!(gate.finish(&id, true, true, false), Ok(Finish::Install(bound, _, _)) if bound == update)
    );

    let gate = CloseGate::default();
    let id = gate.request(Some(update.clone())).unwrap();
    assert!(matches!(
        gate.finish(&id, true, true, false),
        Ok(Finish::Install(..))
    ));
    assert_eq!(gate.startup_request(), None);

    let gate = CloseGate::default();
    gate.restart("candidate", "download", Uuid::new_v4(), Some(update))
        .unwrap();
    assert_eq!(gate.startup_request(), None);
}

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
    assert!(!gate.finder_event(|_| unreachable!("swap has not begun")));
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
        target: PathBuf::from("/synthetic/QuickFile.app"),
        restart: false,
    });
    assert!(gate.is_verified_exit_queued());
    assert!(gate.finder_event(|_| Err("UPDATE_FINDER_HANDOFF")));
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
        target: target.clone(),
        restart: true,
    });
    assert!(gate.finder_event(|_| Ok(())));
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
    let finished = gate.drain_verified_exit().unwrap();
    assert_eq!(finished.target, target);
    assert!(finished.restart);
}

#[test]
fn a_finder_event_after_exit_acceptance_survives_a_failed_disk_handoff() {
    let gate = CloseGate::default();
    let id = gate.request(Some(intent("candidate", "download"))).unwrap();
    gate.commit_swap(&id, &mut || Ok(())).unwrap();
    let (response, decision) = mpsc::sync_channel(1);
    let (worker, drained) = mpsc::channel();
    gate.requests.lock().unwrap().exit = Some(UpdateExit {
        decision: Some(response),
        attempt_armed: false,
        drained,
        target: PathBuf::from("/synthetic/QuickFile.app"),
        restart: false,
    });
    assert!(gate.arm_exit_attempt());
    assert_eq!(gate.decide_exit_attempt(), Some(Ok(())));
    assert_eq!(decision.recv().unwrap(), Ok(()));

    let temporary = tempfile::tempdir().unwrap();
    let relay = FinderRelay::new(temporary.path());
    std::fs::write(temporary.path().join("update-finder-v1"), b"unavailable").unwrap();
    std::fs::write(
        temporary.path().join("update-finder-fallback-v1"),
        b"unavailable",
    )
    .unwrap();
    let paths = vec![PathBuf::from("/synthetic/late.md")];
    assert!(gate.finder_event(|stage| {
        assert!(stage == ExitStage::Committed);
        relay.persist_or_hold(Uuid::new_v4(), &paths, stage)
    }));
    worker.send(()).unwrap();
    assert!(!gate.drain_verified_exit().unwrap().restart);
    assert_eq!(relay.finish_exit(), [paths]);
}

fn fake_open(directory: &std::path::Path) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let open = directory.join("open");
    std::fs::write(
        &open,
        r#"#!/bin/bash
log="${2%/*}/calls"
if [[ $1 == -n ]]; then
    printf 'launch\n' >> "$log"
else
    shift 3
    printf 'attempt: %s\n' "$#" >> "$log"
    for file in "$@"; do
        [[ ${file##*/} != "rejected.md" ]] || exit 1
    done
    printf 'file: %s\n' "${@##*/}" >> "$log"
fi
"#,
    )
    .unwrap();
    std::fs::set_permissions(&open, std::fs::Permissions::from_mode(0o700)).unwrap();
    open
}

#[test]
fn mixed_late_files_wait_for_exit_and_split_only_the_failed_group() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let missing = root.join("missing.md");
    let rejected = root.join("rejected.md");
    let good = root.join("-still exists.md");
    for file in [&rejected, &good] {
        std::fs::write(file, "").unwrap();
    }
    let update = CommittedUpdate {
        target: root.join("QuickFile.app"),
        restart: true,
    };
    let (mut child, pipe) = launch_after_exit(
        &update,
        vec![vec![missing, rejected, good.clone(), good]],
        &fake_open(root),
    )
    .unwrap();
    assert!(!root.join("calls").exists());
    drop(pipe);
    assert!(child.wait().unwrap().success());
    assert_eq!(
        std::fs::read_to_string(root.join("calls")).unwrap(),
        "launch\nattempt: 2\nattempt: 1\nattempt: 1\nfile: -still exists.md\n"
    );
}

#[test]
fn a_restart_with_only_missing_late_files_still_launches_once() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let log = root.join("calls");
    let open = fake_open(root);
    for restart in [false, true] {
        let update = CommittedUpdate {
            target: root.join("QuickFile.app"),
            restart,
        };
        let (mut child, pipe) =
            launch_after_exit(&update, vec![vec![root.join("missing.md")]], &open).unwrap();
        drop(pipe);
        assert!(child.wait().unwrap().success());
        assert_eq!(
            std::fs::read_to_string(&log).ok().as_deref(),
            restart.then_some("launch\n")
        );
    }
}

#[test]
fn successful_deliveries_keep_their_batch_boundaries() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let group = |prefix: &str, count| {
        (0..count)
            .map(|index| {
                let file = root.join(format!("{prefix}-{index}.md"));
                std::fs::write(&file, "").unwrap();
                file
            })
            .collect()
    };
    let update = CommittedUpdate {
        target: root.join("QuickFile.app"),
        restart: false,
    };
    let (mut child, pipe) = launch_after_exit(
        &update,
        vec![group("first", 12), group("second", 2)],
        &fake_open(root),
    )
    .unwrap();
    drop(pipe);
    assert!(child.wait().unwrap().success());
    let log = std::fs::read_to_string(root.join("calls")).unwrap();
    assert_eq!(
        log.lines()
            .filter(|line| line.starts_with("attempt"))
            .collect::<Vec<_>>(),
        ["attempt: 12", "attempt: 2"]
    );
    assert_eq!(
        log.lines().filter(|line| line.starts_with("file:")).count(),
        14
    );
}

#[test]
fn arguments_are_chunked_by_bytes_without_repeating_successful_chunks() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let prefix = "文".repeat(70);
    let paths = (0..300)
        .map(|index| {
            let file = root.join(format!("{prefix}-{index}.md"));
            std::fs::write(&file, "").unwrap();
            file
        })
        .collect();
    let update = CommittedUpdate {
        target: root.join("QuickFile.app"),
        restart: false,
    };
    let (mut child, pipe) = launch_after_exit(&update, vec![paths], &fake_open(root)).unwrap();
    drop(pipe);
    assert!(child.wait().unwrap().success());
    let log = std::fs::read_to_string(root.join("calls")).unwrap();
    assert_eq!(
        log.lines()
            .filter(|line| line.starts_with("attempt"))
            .count(),
        2
    );
    let delivered: std::collections::HashSet<_> = log
        .lines()
        .filter(|line| line.starts_with("file:"))
        .collect();
    assert_eq!(delivered.len(), 300);
    assert_eq!(
        log.lines().filter(|line| line.starts_with("file:")).count(),
        delivered.len()
    );
}

#[test]
fn revoked_automatic_plain_quit_is_completed_once() {
    let gate = CloseGate::default();
    let id = gate.request(Some(intent("candidate", "download"))).unwrap();
    assert!(matches!(
        gate.finish(&id, true, true, false),
        Ok(Finish::Install(..))
    ));
    assert!(!gate.complete_revoked_auto_quit(&id, || true));
    assert!(gate.complete_revoked_auto_quit(&id, || false));
    assert!(gate.allowed.load(Ordering::SeqCst));
    assert!(matches!(
        gate.finish(&id, true, false, false),
        Ok(Finish::Done)
    ));
    assert!(!gate.complete_revoked_auto_quit(&id, || false));
}

#[test]
fn revoked_automatic_never_completes_explicit_restart() {
    let gate = CloseGate::default();
    let (id, _) = gate
        .restart(
            "candidate",
            "download",
            Uuid::new_v4(),
            Some(intent("candidate", "download")),
        )
        .unwrap();
    assert!(matches!(
        gate.finish(&id, true, true, false),
        Ok(Finish::Install(..))
    ));
    assert!(!gate.complete_revoked_auto_quit(&id, || false));
    assert!(!gate.allowed.load(Ordering::SeqCst));
}

#[test]
fn revoked_automatic_requires_the_original_finder_generation() {
    let gate = CloseGate::default();
    let id = gate.request(Some(intent("candidate", "download"))).unwrap();
    assert!(matches!(
        gate.finish(&id, true, true, false),
        Ok(Finish::Install(..))
    ));
    assert!(!gate.finder_event(|_| Ok(())));
    assert!(!gate.complete_revoked_auto_quit(&id, || false));
    assert!(!gate.allowed.load(Ordering::SeqCst));
}
