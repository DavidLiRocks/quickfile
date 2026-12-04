use super::*;
struct Fake {
    registered: i32,
    setter: i32,
    timeout: bool,
    owner: String,
    path: PathBuf,
    resolved: Option<String>,
    calls: Vec<String>,
}
impl Default for Fake {
    fn default() -> Self {
        Self {
            registered: 0,
            setter: 0,
            timeout: false,
            owner: IDENTIFIER.into(),
            path: PathBuf::from("/Applications/QuickFile.app"),
            resolved: None,
            calls: vec![],
        }
    }
}
impl Associations for Fake {
    fn register(&mut self) -> i32 {
        self.calls.push("register".into());
        self.registered
    }
    fn set_default_application(&mut self, content: &str) -> DefaultApplicationRequest {
        self.calls.push(content.into());
        DefaultApplicationRequest {
            content_type: content.into(),
            requested: true,
            callback_received: !self.timeout,
            timed_out: self.timeout,
            pending_after_timeout: self.timeout,
            error_domain: (self.setter != 0).then(|| "NSOSStatusErrorDomain".into()),
            error_code: (self.setter != 0).then_some(self.setter as i64),
            error: if self.timeout {
                Some("SYSTEM_DEFAULT_APPLICATION_CALLBACK_TIMEOUT".into())
            } else if self.setter != 0 {
                Some("SYSTEM_DEFAULT_APPLICATION_REQUEST_FAILED".into())
            } else {
                None
            },
        }
    }
    fn resolved_type(&self, extension: &str) -> Option<String> {
        self.resolved
            .clone()
            .or_else(|| Some(if extension == "pdf" { PDF } else { MARKDOWN }.into()))
    }
    fn handler(&self, _: &str, _: u32) -> Option<String> {
        Some(self.owner.clone())
    }
    fn application_path(&self, _: &str, _: u32) -> Option<PathBuf> {
        Some(self.path.clone())
    }
}
#[test]
fn refuses_an_action_bridge() {
    let flag = OsString::from(SETUP_ARGUMENT);
    assert!(cli_requested(std::slice::from_ref(&flag)));
    assert!(valid_cli(std::slice::from_ref(&flag)));
    assert!(!valid_cli(&[flag, OsString::from("document.md")]));
    assert!(!cli_requested(&[OsString::from("file.md")]));
}
#[test]
fn info_renaming_cannot_admit_an_isolated_config() {
    let app = Path::new("/Applications/QuickFile.app");
    let exe = app.join("Contents/MacOS/quickfile");
    assert!(eligible(
        IDENTIFIER,
        IDENTIFIER,
        &exe,
        app,
        Path::new("/Users/test")
    ));
    assert!(!eligible(
        "dev.quickfile.isolated",
        IDENTIFIER,
        &exe,
        app,
        Path::new("/Users/test")
    ));
    assert!(!eligible(
        IDENTIFIER,
        IDENTIFIER,
        &exe,
        Path::new("/tmp/QuickFile.app"),
        Path::new("/Users/test")
    ));
}
#[test]
fn never_calls_setters_when_registration_fails() {
    let mut fake = Fake {
        registered: -10814,
        ..Default::default()
    };
    let result = configure(&mut fake, Path::new("/Applications/QuickFile.app"));
    assert!(!result.complete);
    assert_eq!(fake.calls, ["register"]);
    assert!(result.readback.is_empty());
}
#[test]
fn setter_success_is_not_readback_success() {
    let mut fake = Fake {
        owner: "com.apple.Preview".into(),
        ..Default::default()
    };
    let result = configure(&mut fake, Path::new("/Applications/QuickFile.app"));
    assert!(!result.complete);
    assert!(result.setter_status.iter().all(|x| x.1 == 0));
    assert!(result
        .requests
        .iter()
        .all(|request| request.callback_received && request.completed()));
    assert_eq!(result.readback.len(), 3);
}
#[test]
fn another_same_id_copy_is_not_the_installed_app() {
    let mut fake = Fake {
        path: PathBuf::from("/Downloads/QuickFile.app"),
        ..Default::default()
    };
    let result = configure(&mut fake, Path::new("/Applications/QuickFile.app"));
    assert!(!result.complete);
    assert!(result
        .readback
        .iter()
        .all(|row| row.all.as_deref() == Some(IDENTIFIER) && !row.verified));
}
#[test]
fn failed_setter_cannot_be_reported_as_completed_installation() {
    let mut fake = Fake {
        setter: -50,
        ..Default::default()
    };
    let result = configure(&mut fake, Path::new("/Applications/QuickFile.app"));
    assert!(!result.complete);
    assert!(result.readback.iter().all(|row| row.verified));
    assert!(result
        .requests
        .iter()
        .all(|request| request.callback_received && request.error_code == Some(-50)));
}
#[test]
fn missing_callback_is_pending_failure_even_when_readback_matches() {
    let mut fake = Fake {
        timeout: true,
        ..Default::default()
    };
    let result = configure(&mut fake, Path::new("/Applications/QuickFile.app"));
    assert!(!result.complete);
    assert!(result.readback.iter().all(|row| row.verified));
    assert!(result.requests.iter().all(|request| request.timed_out
        && request.pending_after_timeout
        && !request.callback_received));
    assert_eq!(fake.calls, ["register", MARKDOWN, PDF]); // Each type once, never a legacy retry.
}
#[test]
fn callback_wait_preserves_error_without_retry() {
    let (sender, receiver) = std::sync::mpsc::channel();
    sender
        .send(DefaultCallback {
            error_domain: Some("NSCocoaErrorDomain".into()),
            error_code: Some(3072),
            error: Some("cancelled".into()),
        })
        .unwrap();
    let callback = wait_for_callback(
        &receiver,
        std::time::Instant::now() + std::time::Duration::from_secs(1),
        |_| panic!("already delivered"),
    )
    .unwrap();
    assert_eq!(callback.error_code, Some(3072));
    assert_eq!(callback.error_domain.as_deref(), Some("NSCocoaErrorDomain"));
}
#[test]
fn callback_wait_has_an_absolute_deadline() {
    let (_sender, receiver) = std::sync::mpsc::channel();
    assert!(
        wait_for_callback(&receiver, std::time::Instant::now(), |_| panic!(
            "deadline already exhausted"
        ))
        .is_none()
    );
}
#[test]
fn callback_pump_can_deliver_without_app_window_or_document_ingress() {
    let (sender, receiver) = std::sync::mpsc::channel();
    let mut pumps = 0;
    let callback = wait_for_callback(
        &receiver,
        std::time::Instant::now() + std::time::Duration::from_secs(1),
        |_| {
            pumps += 1;
            sender
                .send(DefaultCallback {
                    error_domain: None,
                    error_code: None,
                    error: None,
                })
                .unwrap();
        },
    )
    .unwrap();
    assert_eq!(pumps, 1);
    assert!(callback.error.is_none());
}
#[test]
fn timeout_winner_prevents_issue_after_controlled_preparation_pause() {
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        mpsc, Arc,
    };
    use std::time::{Duration, Instant};
    let permit = Arc::new(DefaultIssuePermit::new());
    let count = Arc::new(AtomicUsize::new(0));
    let (prepared, prepared_rx) = mpsc::channel();
    let (resume, resume_rx) = mpsc::channel();
    let task_permit = permit.clone();
    let task_count = count.clone();
    let task = std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(2);
        prepared.send(()).unwrap(); // ObjC preparation passed its first check.
        resume_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        task_permit.issue(deadline, || {
            task_count.fetch_add(1, Ordering::SeqCst);
        })
    });
    prepared_rx.recv_timeout(Duration::from_secs(1)).unwrap();
    assert!(!permit.close()); // Timeout wins before final issue, requested=false.
    resume.send(()).unwrap();
    assert!(!task.join().unwrap());
    assert_eq!(count.load(Ordering::SeqCst), 0);
    assert!(!permit.close());
}
#[test]
fn issue_winner_finishes_invocation_before_timeout_reports_pending() {
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        mpsc, Arc,
    };
    use std::time::{Duration, Instant};
    let permit = Arc::new(DefaultIssuePermit::new());
    let count = Arc::new(AtomicUsize::new(0));
    let (invoked, invoked_rx) = mpsc::channel();
    let (return_api, return_api_rx) = mpsc::channel();
    let task_permit = permit.clone();
    let task_count = count.clone();
    let task = std::thread::spawn(move || {
        task_permit.issue(Instant::now() + Duration::from_secs(2), || {
            task_count.fetch_add(1, Ordering::SeqCst);
            invoked.send(()).unwrap(); // Public invocation entered, still holding permit.
            return_api_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        })
    });
    invoked_rx.recv_timeout(Duration::from_secs(1)).unwrap();
    assert!(permit.0.try_lock().is_err());
    let (closing, closing_rx) = mpsc::channel();
    let (closed, closed_rx) = mpsc::channel();
    let timeout_permit = permit.clone();
    let timeout = std::thread::spawn(move || {
        closing.send(()).unwrap();
        closed.send(timeout_permit.close()).unwrap();
    });
    closing_rx.recv_timeout(Duration::from_secs(1)).unwrap();
    assert!(matches!(
        closed_rx.try_recv(),
        Err(mpsc::TryRecvError::Empty)
    ));
    return_api.send(()).unwrap();
    assert!(task.join().unwrap());
    assert!(closed_rx.recv_timeout(Duration::from_secs(1)).unwrap()); // requested=true: pending is accurate.
    timeout.join().unwrap();
    assert_eq!(count.load(Ordering::SeqCst), 1);
    assert!(
        !permit.issue(Instant::now() + Duration::from_secs(1), || panic!(
            "closed permit issued twice"
        ))
    );
}
#[test]
fn never_sets_a_broad_type_fallback() {
    let mut fake = Fake {
        resolved: Some("public.plain-text".into()),
        ..Default::default()
    };
    let result = configure(&mut fake, Path::new("/Applications/QuickFile.app"));
    assert!(!result.complete);
    assert!(!fake.calls.iter().any(|x| x == "public.plain-text"));
}
#[test]
fn checks_both_markdown_extensions_and_pdf() {
    let mut fake = Fake::default();
    let result = configure(&mut fake, Path::new("/Applications/QuickFile.app"));
    assert!(result.complete);
    assert_eq!(
        result
            .readback
            .iter()
            .map(|x| x.extension.as_str())
            .collect::<Vec<_>>(),
        ["md", "markdown", "pdf"]
    );
    assert_eq!(fake.calls, ["register", MARKDOWN, PDF]);
}
