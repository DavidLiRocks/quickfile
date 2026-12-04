use crate::{broker::Broker, fd_budget::*};
use std::{fs, path::PathBuf};
#[test]
fn child_soft_256() {
    if std::env::var_os("QF_M03_2_FD_CHILD").is_none() {
        return;
    }
    let mut initial = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    assert_eq!(
        unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut initial) },
        0
    );
    let low = libc::rlimit {
        rlim_cur: 256,
        rlim_max: initial.rlim_max,
    };
    assert_eq!(unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &low) }, 0);
    let budget = initialize_process_fd_budget().unwrap();
    assert_eq!(budget.previous_soft, 256);
    assert!(budget.actual_soft >= MINIMUM_SOFT);
    assert_eq!(budget.hard, initial.rlim_max);
    let again = initialize_process_fd_budget().unwrap();
    assert_eq!(again.previous_soft, budget.actual_soft);
    assert_eq!(again.actual_soft, budget.actual_soft);
    let root = PathBuf::from(std::env::var_os("QF_M03_2_FS_ROOT").unwrap())
        .join(format!("fd-budget-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&root).unwrap();
    let broker = Broker::default();
    let mut accepted = Vec::new();
    for index in 0..1000 {
        let dir = root.join(index.to_string());
        fs::create_dir(&dir).unwrap();
        let path = dir.join("file.md");
        fs::write(&path, b"fixture").unwrap();
        accepted.push(broker.register_document(&path).unwrap());
    }
    assert_eq!(accepted.len(), 1000);
    for doc in accepted {
        broker.release_owned(&doc.id, Some(&doc.registration_id));
    }
    fs::remove_dir_all(root).unwrap();
    assert_eq!(
        crate::error::io_code(
            &std::io::Error::from_raw_os_error(libc::EMFILE),
            "FILE_NOT_FOUND"
        ),
        "FILE_HANDLE_LIMIT"
    );
    println!("FD_BUDGET previous={} actual={} hard={} realDifferentDirectoryRegistrations=1000 released=1000", budget.previous_soft,budget.actual_soft,budget.hard);
}
#[test]
fn only_a_dedicated_child_changes_soft_limit_and_parent_hard_stays_identical() {
    let read = || {
        let mut limit = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        assert_eq!(
            unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) },
            0
        );
        limit
    };
    let before = read();
    let output = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "m03_fd_budget_tests::child_soft_256",
            "--nocapture",
        ])
        .env("QF_M03_2_FD_CHILD", "1")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    let after = read();
    assert_eq!(before.rlim_cur, after.rlim_cur);
    assert_eq!(before.rlim_max, after.rlim_max);
    println!("{}", String::from_utf8_lossy(&output.stdout));
}

#[test]
fn child_unreachable_minimum() {
    if std::env::var_os("QF_M03_2_FD_LOW_HARD_CHILD").is_none() {
        return;
    }
    // Lowering hard is irreversible for this unprivileged process, so this
    // branch only runs in a dedicated child and never constructs a Broker.
    let low = libc::rlimit {
        rlim_cur: 256,
        rlim_max: 256,
    };
    assert_eq!(unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &low) }, 0);
    assert_eq!(
        initialize_process_fd_budget().unwrap_err(),
        "FD_BUDGET_UNAVAILABLE"
    );
    let mut after = low;
    assert_eq!(
        unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut after) },
        0
    );
    assert_eq!(after.rlim_cur, 256);
    assert_eq!(after.rlim_max, 256);
    println!(
        "FD_BUDGET_UNAVAILABLE previousSoft=256 actualSoft={} hard={} brokerCreated=false",
        after.rlim_cur, after.rlim_max
    );
}

#[test]
fn unreachable_minimum_is_an_explicit_error_without_changing_parent_limits() {
    let mut before = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    assert_eq!(
        unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut before) },
        0
    );
    let output = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "m03_fd_budget_tests::child_unreachable_minimum",
            "--nocapture",
        ])
        .env("QF_M03_2_FD_LOW_HARD_CHILD", "1")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    let mut after = before;
    assert_eq!(
        unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut after) },
        0
    );
    assert_eq!(before.rlim_cur, after.rlim_cur);
    assert_eq!(before.rlim_max, after.rlim_max);
    println!("{}", String::from_utf8_lossy(&output.stdout));
}
