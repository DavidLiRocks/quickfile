use crate::{
    share::{
        adapter::*,
        agent_prompt::{encode_prompt, PromptError, MAX_PROMPT_BYTES},
        agent_task::AgentTask,
        contracts::*,
    },
    share_agent_run::adapter::{agent_run, Agent},
    share_discovery::{
        self,
        pi::{routes, DraftRoute},
    },
};
use objc2::{
    class, msg_send,
    rc::{autoreleasepool, Retained},
    runtime::AnyObject,
};
use objc2_foundation::NSString;
use std::{
    fs::{OpenOptions, Permissions},
    io::{self, Read, Write},
    net::Shutdown,
    os::{
        fd::AsRawFd,
        unix::{
            fs::{OpenOptionsExt, PermissionsExt},
            net::{UnixListener, UnixStream},
        },
    },
    path::{Path, PathBuf},
    sync::{mpsc, Arc},
    thread,
    time::{Duration, Instant},
};

const EXTENSION: &str = include_str!("share_pi_draft.mjs");
const SOCKET_POLL_INTERVAL: Duration = Duration::from_millis(10);

struct PiAdapter {
    app: tauri::AppHandle,
    run: Arc<dyn ShareAdapter>,
}

pub(crate) fn adapter(app: tauri::AppHandle) -> Arc<dyn ShareAdapter> {
    Arc::new(PiAdapter {
        app,
        run: agent_run(Agent::Pi),
    })
}

impl ShareAdapter for PiAdapter {
    fn target_id(&self) -> TargetId {
        TargetId::Pi
    }

    fn probe(&self, deadline: Instant) -> Probe {
        let routes = match autoreleasepool(|_| routes(deadline)) {
            Ok(Some(routes)) => routes,
            Ok(None) => return Probe::NotInstalled,
            Err(reason) => {
                return share_discovery::unavailable_candidate(
                    TargetId::Pi,
                    share_discovery::Probe::Failed(reason),
                )
            }
        };
        Probe::Installed(Candidate {
            identity: InstallationIdentity(routes.identity()),
            target: ShareTarget {
                target_id: TargetId::Pi,
                project_draft: false,
                actions: vec![
                    ActionCapability {
                        action: ShareAction::AgentDraft,
                        support: if routes.draft.is_some() {
                            ActionAvailability::Available {
                                limits: ShareLimits {
                                    encoded_bytes: Some(MAX_PROMPT_BYTES),
                                    ..ShareLimits::default()
                                },
                                receipt: ReceiptKind::Handoff,
                                queryable: false,
                            }
                        } else {
                            ActionAvailability::Unavailable {
                                reason: ShareErrorCode::TargetUnverified,
                            }
                        },
                    },
                    ActionCapability {
                        action: ShareAction::AgentRun,
                        support: ActionAvailability::Available {
                            limits: ShareLimits {
                                encoded_bytes: Some(MAX_PROMPT_BYTES),
                                ..ShareLimits::default()
                            },
                            receipt: ReceiptKind::Task,
                            queryable: true,
                        },
                    },
                ],
            },
        })
    }

    fn encode(
        &self,
        candidate: &Candidate,
        input: ShareInput<'_>,
    ) -> Result<Box<dyn EncodedShare>, ShareFailure> {
        if input.action == ShareAction::AgentRun {
            return self.run.encode(candidate, input);
        }
        let ShareResource::Agent(task) = input.resource else {
            return Err(ShareErrorCode::ActionUnavailable.into());
        };
        if input.action != ShareAction::AgentDraft {
            return Err(ShareErrorCode::ActionUnavailable.into());
        }
        let prompt = encode_prompt(task.attachment_name(), input.message, input.selection)
            .map_err(|error| match error {
                PromptError::InvalidPath => ShareErrorCode::FileForbidden.into(),
                PromptError::TooLarge => {
                    ShareFailure::too_large(PayloadField::Encoded, MAX_PROMPT_BYTES)
                }
            })?;
        Ok(Box::new(PiDraft {
            app: self.app.clone(),
            identity: candidate.identity,
            task: task.clone(),
            prompt,
        }))
    }

    fn poll(
        &self,
        identity: InstallationIdentity,
        operation_id: &str,
        deadline: Instant,
    ) -> PolledStatus {
        self.run.poll(identity, operation_id, deadline)
    }
}

struct PiDraft {
    app: tauri::AppHandle,
    identity: InstallationIdentity,
    task: Arc<AgentTask>,
    prompt: Vec<u8>,
}

impl EncodedShare for PiDraft {
    fn encoded_bytes(&self) -> usize {
        self.prompt.len()
    }

    fn dispatch(self: Box<Self>, deadline: Instant) -> DispatchResult {
        let routes = autoreleasepool(|_| routes(deadline));
        let Ok(Some(route)) = routes.map(|routes| routes.and_then(|routes| routes.draft)) else {
            return DispatchResult::Rejected(ShareErrorCode::TargetChanged.into());
        };
        if route.identity != self.identity.0 {
            return DispatchResult::Rejected(ShareErrorCode::TargetChanged.into());
        }
        let Ok(stage) = DraftStage::new() else {
            return DispatchResult::Rejected(ShareErrorCode::TargetRejected.into());
        };
        let route = Arc::new(route);
        let terminal_route = route.clone();
        let Ok(args) = stage.arguments(&route.executable, self.task.cwd()) else {
            return DispatchResult::Rejected(ShareErrorCode::TargetRejected.into());
        };
        let (complete, completion) = mpsc::channel();
        if self
            .app
            .run_on_main_thread(move || {
                autoreleasepool(|_| open_terminal(terminal_route, args, deadline, complete));
            })
            .is_err()
        {
            return DispatchResult::Rejected(ShareErrorCode::TargetRejected.into());
        }
        match completion.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok(Ok(())) => {
                if stage
                    .deliver(&self.prompt, deadline, |stream| {
                        peer_executable(stream)
                            .is_some_and(|executable| route.accepts_peer(&executable))
                    })
                    .is_ok()
                {
                    DispatchResult::AgentDraft(self.task)
                } else {
                    DispatchResult::Unknown
                }
            }
            Ok(Err(error)) => DispatchResult::Rejected(error.into()),
            Err(_) => DispatchResult::Unknown,
        }
    }
}

struct DraftStage {
    directory: tempfile::TempDir,
    listener: UnixListener,
}

impl DraftStage {
    fn new() -> io::Result<Self> {
        let directory = tempfile::Builder::new()
            .prefix("qfp-")
            .permissions(Permissions::from_mode(0o700))
            .tempdir()?;
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(directory.path().join("draft.mjs"))?
            .write_all(EXTENSION.as_bytes())?;
        let listener = UnixListener::bind(directory.path().join("draft.sock"))?;
        listener.set_nonblocking(true)?;
        Ok(Self {
            directory,
            listener,
        })
    }

    fn arguments(&self, executable: &Path, cwd: &Path) -> io::Result<Vec<String>> {
        let extension = self.directory.path().join("draft.mjs");
        let socket = self.directory.path().join("draft.sock");
        let arguments = [
            "--config-default-files=false",
            "--shell-integration=none",
            "--quit-after-last-window-closed=true",
            "-e",
            "/usr/bin/env",
            "-u",
            "PWD",
            "-u",
            "OLDPWD",
            "-C",
            path_arg(cwd)?,
            path_arg(executable)?,
            "--offline",
            "--no-approve",
            "--no-context-files",
            "--no-skills",
            "--no-prompt-templates",
            "--no-extensions",
            "--no-mcp",
            "--extension",
            path_arg(&extension)?,
            "--quickfile-draft",
            path_arg(&socket)?,
            "--quickfile-draft-cwd",
            path_arg(cwd)?,
        ];
        Ok(arguments.into_iter().map(str::to_owned).collect())
    }

    fn deliver(
        &self,
        prompt: &[u8],
        deadline: Instant,
        authorized: impl Fn(&UnixStream) -> bool,
    ) -> io::Result<()> {
        loop {
            remaining(deadline)?;
            match self.listener.accept() {
                Ok((mut stream, _)) => {
                    if !authorized(&stream) {
                        continue;
                    }
                    stream.set_nonblocking(false)?;
                    stream.set_write_timeout(Some(remaining(deadline)?))?;
                    stream.write_all(&(prompt.len() as u32).to_be_bytes())?;
                    stream.set_write_timeout(Some(remaining(deadline)?))?;
                    stream.write_all(prompt)?;
                    stream.shutdown(Shutdown::Write)?;
                    stream.set_read_timeout(Some(remaining(deadline)?))?;
                    let mut receipt = [0; 1];
                    stream.read_exact(&mut receipt)?;
                    return if receipt == [1] {
                        Ok(())
                    } else {
                        Err(io::ErrorKind::InvalidData.into())
                    };
                }
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                    thread::sleep(remaining(deadline)?.min(SOCKET_POLL_INTERVAL));
                }
                Err(error) => return Err(error),
            }
        }
    }
}

fn peer_executable(stream: &UnixStream) -> Option<PathBuf> {
    use std::{ffi::CStr, mem::size_of};
    let mut pid = 0;
    let mut length = size_of::<libc::pid_t>() as libc::socklen_t;
    let status = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_LOCAL,
            libc::LOCAL_PEERPID,
            (&mut pid as *mut libc::pid_t).cast(),
            &mut length,
        )
    };
    if status != 0 || pid <= 0 || length as usize != size_of::<libc::pid_t>() {
        return None;
    }
    let mut buffer = [0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    let status =
        unsafe { libc::proc_pidpath(pid, buffer.as_mut_ptr().cast(), buffer.len() as u32) };
    if status <= 0 {
        return None;
    }
    let path = CStr::from_bytes_until_nul(&buffer).ok()?.to_str().ok()?;
    PathBuf::from(path).canonicalize().ok()
}

fn remaining(deadline: Instant) -> io::Result<Duration> {
    deadline
        .checked_duration_since(Instant::now())
        .filter(|duration| !duration.is_zero())
        .ok_or_else(|| io::ErrorKind::TimedOut.into())
}

fn path_arg(path: &Path) -> io::Result<&str> {
    path.to_str()
        .ok_or_else(|| io::ErrorKind::InvalidData.into())
}

type Object = Retained<AnyObject>;

fn open_terminal(
    route: Arc<DraftRoute>,
    args: Vec<String>,
    deadline: Instant,
    complete: mpsc::Sender<Result<(), ShareErrorCode>>,
) {
    if Instant::now() >= deadline || !route.is_current() {
        let _ = complete.send(Err(ShareErrorCode::TargetChanged));
        return;
    }
    let Ok(path) = path_arg(&route.terminal) else {
        let _ = complete.send(Err(ShareErrorCode::TargetUnverified));
        return;
    };
    let path = NSString::from_str(path);
    let url: Object = unsafe { msg_send![class!(NSURL), fileURLWithPath: &*path] };
    let workspace: Object = unsafe { msg_send![class!(NSWorkspace), sharedWorkspace] };
    let config: Object = unsafe { msg_send![class!(NSWorkspaceOpenConfiguration), configuration] };
    let args: Vec<_> = args.iter().map(|arg| NSString::from_str(arg)).collect();
    let args = objc2_foundation::NSArray::from_retained_slice(&args);
    let callback = block2::RcBlock::new(move |running: *mut AnyObject, error: *mut AnyObject| {
        let result = if let Some(app) = unsafe { running.as_ref() } {
            if running_bundle(app).as_ref() == Some(&route.terminal) && route.is_current() {
                Ok(())
            } else {
                Err(ShareErrorCode::TargetChanged)
            }
        } else {
            Err(if error.is_null() {
                ShareErrorCode::TargetProbeFailed
            } else {
                ShareErrorCode::TargetRejected
            })
        };
        let _ = complete.send(result);
    });
    unsafe {
        let _: () = msg_send![&*config, setArguments: &*args];
        let _: () = msg_send![&*config, setAllowsRunningApplicationSubstitution: false];
        let _: () = msg_send![&*config, setCreatesNewApplicationInstance: true];
        let _: () = msg_send![
            &*workspace,
            openApplicationAtURL: &*url,
            configuration: &*config,
            completionHandler: &*callback
        ];
    }
}

fn running_bundle(app: &AnyObject) -> Option<PathBuf> {
    let url: Option<Object> = unsafe { msg_send![app, bundleURL] };
    let url = url?;
    let path: Option<Retained<NSString>> = unsafe { msg_send![&*url, path] };
    PathBuf::from(path?.to_string()).canonicalize().ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::{fs::PermissionsExt, net::UnixStream};

    #[test]
    fn launch_uses_the_task_cwd_without_a_source_project_profile() {
        let stage = DraftStage::new().unwrap();
        let cwd = Path::new("/private/tmp/QuickFile task");
        let launch = stage.arguments(Path::new("/verified/pi"), cwd).unwrap();
        let cwd = cwd.to_str().unwrap();
        assert!(launch
            .windows(3)
            .any(|pair| pair == ["-C", cwd, "/verified/pi"]));
        assert!(launch
            .windows(2)
            .any(|pair| pair == ["--quickfile-draft-cwd", cwd]));
        assert!(launch.iter().any(|arg| arg == "--no-approve"));
        assert!(!launch.iter().any(|arg| arg == "--agent-dir"));
    }

    #[test]
    #[ignore = "requires the official Pi 1.9.0 standalone binary"]
    fn real_pi_draft_collects_result_after_interactive_confirmation() {
        use crate::share_agent_run::tests::{fixture_task, start_provider, FixtureChild};
        use std::{
            fs::{self, File},
            os::fd::FromRawFd,
            process::Command,
        };

        let executable = PathBuf::from(std::env::var_os("QF_TEST_PI_BIN").unwrap());
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let (source, task) = fixture_task(&root);
        let prompt = encode_prompt(
            task.attachment_name(),
            "Process the saved document.",
            Some("合成选区\n    缩进"),
        )
        .unwrap();
        let expected = root.join("expected-prompt");
        fs::write(&expected, &prompt).unwrap();
        let (_provider, port) = start_provider("pi", &source, &expected, &root, "draft");
        let config = root.join("config");
        fs::create_dir(&config).unwrap();
        fs::write(
            config.join("models.json"),
            serde_json::json!({"providers":{"probe":{
                "baseUrl":format!("http://127.0.0.1:{port}/v1"),
                "api":"openai-completions","apiKey":"local-test",
                "models":[{"id":"probe"}]
            }}})
            .to_string(),
        )
        .unwrap();
        fs::write(
            config.join("settings.json"),
            r#"{"defaultProvider":"probe","defaultModel":"probe"}"#,
        )
        .unwrap();

        let stage = DraftStage::new().unwrap();
        let args = stage.arguments(&executable, task.cwd()).unwrap();
        let command = args.iter().position(|arg| arg == "-e").unwrap() + 1;
        let mut master = -1;
        let mut slave = -1;
        let mut size = libc::winsize {
            ws_row: 24,
            ws_col: 100,
            ws_xpixel: 0,
            ws_ypixel: 0,
        };
        assert_eq!(
            unsafe {
                libc::openpty(
                    &mut master,
                    &mut slave,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    &mut size,
                )
            },
            0
        );
        let master = unsafe { File::from_raw_fd(master) };
        let slave = unsafe { File::from_raw_fd(slave) };
        assert_eq!(
            unsafe { libc::fcntl(master.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC) },
            0
        );
        assert_eq!(
            unsafe { libc::fcntl(slave.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC) },
            0
        );
        let mut input = master.try_clone().unwrap();
        let mut child = FixtureChild(
            Command::new(&args[command])
                .args(&args[command + 1..])
                .env_clear()
                .env("HOME", &root)
                .env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
                .env("TERM", "xterm-256color")
                .env("PI_CODING_AGENT_DIR", &config)
                .stdin(slave.try_clone().unwrap())
                .stdout(slave.try_clone().unwrap())
                .stderr(slave)
                .spawn()
                .unwrap(),
        );
        let terminal = thread::spawn(move || io::copy(&mut &master, &mut io::sink()));
        stage
            .deliver(
                &prompt,
                Instant::now() + Duration::from_secs(10),
                |stream| peer_executable(stream).as_deref() == Some(executable.as_path()),
            )
            .unwrap();
        drop(stage);
        assert_eq!(task.read_result().unwrap(), None);
        assert!(!root.join("provider-requested").exists());
        input.write_all(b"\r").unwrap();
        let deadline = Instant::now() + Duration::from_secs(15);
        let result = loop {
            if let Some(result) = task.read_result().unwrap() {
                break result;
            }
            assert!(Instant::now() < deadline && child.0.try_wait().unwrap().is_none());
            thread::sleep(Duration::from_millis(25));
        };
        assert_eq!(result, "合成 v2\n");
        assert_eq!(fs::read_to_string(&source).unwrap(), "合成 v1\n");
        drop(child);
        drop(input);
        let _ = terminal.join().unwrap();
    }

    #[test]
    fn draft_remains_in_memory_and_completion_requires_the_editor_receipt() {
        let stage = DraftStage::new().unwrap();
        let directory = stage.directory.path().to_path_buf();
        assert_eq!(
            directory.metadata().unwrap().permissions().mode() & 0o777,
            0o700
        );
        let prompt = b"synthetic draft\n    selection";
        let mut consumer = UnixStream::connect(directory.join("draft.sock")).unwrap();
        assert_eq!(
            peer_executable(&consumer),
            std::env::current_exe()
                .ok()
                .and_then(|path| path.canonicalize().ok())
        );
        let worker = thread::spawn(move || {
            let result = stage.deliver(prompt, Instant::now() + Duration::from_secs(2), |_| true);
            result.unwrap();
        });
        let mut received = Vec::new();
        consumer.read_to_end(&mut received).unwrap();
        assert_eq!(&received[..4], &(prompt.len() as u32).to_be_bytes());
        assert_eq!(&received[4..], prompt);
        assert_eq!(
            std::fs::read(directory.join("draft.mjs")).unwrap(),
            EXTENSION.as_bytes()
        );
        assert!(!worker.is_finished());
        consumer.write_all(&[1]).unwrap();
        worker.join().unwrap();
        assert!(!directory.exists());
    }

    #[test]
    fn timed_out_draft_releases_the_socket_and_extension() {
        let stage = DraftStage::new().unwrap();
        let directory = stage.directory.path().to_path_buf();
        let deadline = Instant::now() + SOCKET_POLL_INTERVAL;
        let error = stage
            .deliver(b"synthetic draft", deadline, |_| true)
            .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::TimedOut);
        drop(stage);
        assert!(!directory.exists());
    }
}
