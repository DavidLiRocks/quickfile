use super::*;
use crate::share::{
    agent_prompt::{encode_prompt, PromptError, PROMPT_PREFIX},
    agent_task::RESULT_NAME,
};
use std::{env, fs, os::unix::fs::MetadataExt, path::PathBuf, process::Child};

const STARTED: &str =
    "{\"type\":\"thread.started\",\"thread_id\":\"01910000-1234-7abc-9def-0123456789ab\"}\n{\"type\":\"turn.started\"}\n";
const COMPLETED: &str = "{\"type\":\"turn.completed\",\"usage\":{}}\n";
const FAILED: &str = "{\"type\":\"turn.failed\",\"error\":{\"message\":\"fixture\"}}\n";

fn deadline() -> Instant {
    Instant::now() + Duration::from_secs(5)
}

#[test]
fn prompt_preserves_message_and_selection_with_task_relative_references() {
    let message = "User text\n--json";
    let selection = "选区\n    缩进";
    let bytes = encode_prompt("input.md", message, Some(selection)).unwrap();
    let payload = serde_json::from_slice::<Value>(&bytes[PROMPT_PREFIX.len()..]).unwrap();
    assert_eq!(
        payload,
        serde_json::json!({"input_file": "input.md", "result_file": RESULT_NAME, "message": message, "selection": selection})
    );
    assert_eq!(
        encode_prompt("input.md", &"\0".repeat(64 * 1024), None),
        Err(PromptError::TooLarge)
    );

    let cwd = Path::new("/private/tmp/任务");
    let command = codex_command(Path::new("/launcher/codex"), cwd);
    assert_eq!(command.get_program(), "/launcher/codex");
    assert_eq!(command.get_current_dir(), Some(cwd));
    let args: Vec<_> = command.get_args().collect();
    assert!(!args.iter().any(|arg| *arg == "--ephemeral"));
    assert!(args
        .windows(2)
        .any(|pair| pair == ["-C", cwd.to_str().unwrap()]));
    assert!(args
        .windows(2)
        .any(|pair| pair == ["--sandbox", "workspace-write"]));
    assert!(command.get_envs().all(|(_, value)| value.is_none()));
}

fn await_exit(run: &AgentRun) -> RunStatus {
    let deadline = Instant::now() + Duration::from_secs(45);
    while run.receipt().running {
        assert!(Instant::now() < deadline, "CLI fixture failed to exit");
        thread::sleep(PROCESS_POLL_INTERVAL);
    }
    run.receipt().status
}

fn emit(stream: &str) -> Arc<AgentRun> {
    // cat forwards the caller's exact input as stdout. No mocked production
    // adapter can reach this executable or these simulated protocol events.
    let mut command = Command::new("/bin/cat");
    command.stdin(Stdio::piped()).stdout(Stdio::piped());
    AgentRun::start(command, stream.into(), deadline(), RunProtocol::Codex, None).unwrap()
}

#[test]
fn process_exit_without_target_receipt_is_unknown() {
    assert_eq!(
        await_exit(&emit(
            "{\"type\":\"thread.started\",\"thread_id\":\"test\"}\n"
        )),
        RunStatus::Unknown
    );
    assert_eq!(await_exit(&emit(STARTED)), RunStatus::Unknown);
    assert_eq!(await_exit(&emit(COMPLETED)), RunStatus::Unknown);
    assert_eq!(
        await_exit(&emit(&format!("{STARTED}{}", COMPLETED.trim_end()))),
        RunStatus::Unknown
    );
}

#[test]
fn verified_order_and_terminal_event_survive_warnings_and_oversized_lines() {
    let warning = "{\"type\":\"item.completed\",\"item\":{\"type\":\"error\"}}\n";
    let noise = "n".repeat(MAX_EVENT_BYTES * 2);
    assert_eq!(
        await_exit(&emit(&format!("{warning}{noise}\n{STARTED}{COMPLETED}"))),
        RunStatus::Finished
    );
    assert_eq!(
        await_exit(&emit(&format!("{STARTED}{FAILED}"))),
        RunStatus::Failed
    );
}

#[test]
fn codex_receipt_retains_only_the_last_completed_reply_in_a_successful_turn() {
    let earlier = r#"{"type":"item.completed","item":{"type":"agent_message","text":"Checking"}}"#;
    let text = "好".repeat(MAX_REPLY_BYTES);
    let final_reply = serde_json::json!({
        "type": "item.completed", "item": { "type": "agent_message", "text": text }
    });
    let diagnostic = r#"{"type":"item.completed","item":{"type":"error","message":"Diagnostic"}}"#;
    let input = format!("{STARTED}{earlier}\n{final_reply}\n{diagnostic}\n");
    let run = emit(&format!("{input}{COMPLETED}"));
    assert_eq!(await_exit(&run), RunStatus::Finished);
    let receipt = run.receipt();
    assert_eq!(
        receipt.codex_thread_id,
        Some(uuid::uuid!("01910000-1234-7abc-9def-0123456789ab"))
    );
    assert_eq!(
        receipt.reply.as_deref(),
        Some(&text[..text.floor_char_boundary(MAX_REPLY_BYTES)])
    );
    let failed = emit(&format!("{input}{FAILED}"));
    assert_eq!(await_exit(&failed), RunStatus::Failed);
    assert!(failed.receipt().reply.is_none());
}

#[test]
fn expired_admission_and_failed_spawn_do_not_start_any_process() {
    let expired = AgentRun::start(
        Command::new("/bin/cat"),
        vec![],
        Instant::now(),
        RunProtocol::Codex,
        None,
    )
    .unwrap();
    assert_eq!(await_exit(&expired), RunStatus::NotStarted);
    let missing = AgentRun::start(
        Command::new("/quickfile-test-no-executable"),
        vec![],
        deadline(),
        RunProtocol::Codex,
        None,
    )
    .unwrap();
    assert_eq!(await_exit(&missing), RunStatus::NotStarted);
}

pub(crate) struct FixtureChild(pub(crate) Child);

impl Drop for FixtureChild {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

pub(crate) fn start_provider(
    name: &str,
    source: &Path,
    expected: &Path,
    root: &Path,
    mode: &str,
) -> (FixtureChild, u16) {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../tests/m05-share")
        .join(format!("{name}-fixture.py"));
    let marker = root.join("provider-port");
    if marker.exists() {
        fs::remove_file(&marker).unwrap();
    }
    let mut server = FixtureChild(
        Command::new("/usr/bin/python3")
            .arg(fixture)
            .args([source, expected, &marker])
            .arg(mode)
            .stdin(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let deadline = deadline();
    loop {
        if let Ok(value) = fs::read_to_string(&marker) {
            if let Ok(port) = value.parse::<u16>() {
                return (server, port);
            }
        }
        assert!(server.0.try_wait().unwrap().is_none() && Instant::now() < deadline);
        thread::sleep(PROCESS_POLL_INTERVAL);
    }
}

pub(crate) fn fixture_task(root: &Path) -> (PathBuf, Arc<AgentTask>) {
    let workspace = root.join("source project");
    fs::create_dir(&workspace).unwrap();
    let source = workspace.join("原 文件 $(literal).txt");
    fs::write(&source, "合成 v1\n").unwrap();
    let task = Arc::new(AgentTask::new(source.file_name().unwrap()).unwrap());
    fs::write(
        task.cwd().join(task.attachment_name()),
        fs::read(&source).unwrap(),
    )
    .unwrap();
    (source, task)
}

// An installed CLI connects to a loopback provider that checks the exact prompt.
#[test]
#[ignore = "requires the installed Codex CLI 0.172.0"]
fn real_codex_returns_only_a_task_result_or_reply() {
    let executable =
        PathBuf::from(env::var_os("QF_TEST_CODEX_BIN").expect("set QF_TEST_CODEX_BIN"));
    assert!(executable.is_absolute());
    let version = Command::new(&executable).arg("--version").output().unwrap();
    assert!(version.status.success());
    assert_eq!(
        String::from_utf8(version.stdout).unwrap().trim(),
        format!("codex-cli {VERIFIED_CODEX_VERSION}")
    );
    for mode in ["ordinary", "atomic", "answer", "outside", "unauthorized"] {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let (source, task) = fixture_task(&root);
        let home = root.join("codex configuration");
        fs::create_dir(&home).unwrap();
        let inode = fs::metadata(&source).unwrap().ino();
        let prompt = encode_prompt(
            task.attachment_name(),
            "Process the saved document.",
            Some("合成\n    选区"),
        )
        .unwrap();
        let expected = root.join("expected-prompt");
        fs::write(&expected, &prompt).unwrap();
        let (_server, port) = start_provider("codex", &source, &expected, &root, mode);
        fs::write(
            home.join("config.toml"),
            format!(
                r#"
model = "gpt-5.4"
model_provider = "probe"
check_for_update_on_startup = false
web_search = "disabled"
[model_providers.probe]
name = "QuickFile synthetic fixture"
base_url = "http://127.0.0.1:{port}/v1"
env_key = "QF_TEST_CODEX_LOCAL_KEY"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
"#
            ),
        )
        .unwrap();
        let cwd = task.cwd().to_path_buf();
        let mut command = codex_command(&executable, &cwd);
        command
            .env_clear()
            .env("HOME", &root)
            .env("CODEX_HOME", &home)
            .env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
            .env("QF_TEST_CODEX_LOCAL_KEY", "local-only");
        let run =
            AgentRun::start(command, prompt, deadline(), RunProtocol::Codex, Some(task)).unwrap();
        let (status, reply, result) = match mode {
            "unauthorized" => (RunStatus::Failed, None, None),
            "outside" => (RunStatus::Finished, Some("Outside write denied"), None),
            "answer" => (RunStatus::Finished, Some("Read the attachment"), None),
            _ => (RunStatus::Finished, Some("Saved"), Some("合成 v2\n")),
        };
        assert_eq!(await_exit(&run), status, "mode: {mode}");
        let receipt = run.receipt();
        assert_eq!(receipt.reply.as_deref(), reply);
        assert_eq!(receipt.result.as_deref(), result);
        assert!(!cwd.exists());
        assert_eq!(fs::read_to_string(&source).unwrap(), "合成 v1\n");
        assert_eq!(fs::metadata(&source).unwrap().ino(), inode);
    }
}

#[test]
fn claude_passes_the_payload_through_stdin_with_the_existing_permissions() {
    let path = Path::new("/private/tmp/原 件/\"share $().md");
    let message = "User text\n--permission-mode bypassPermissions";
    let selection = "选区\n    缩进";
    let prompt = encode_prompt("input.txt", message, Some(selection)).unwrap();
    let encoded = claude_input(&prompt).unwrap();
    assert_eq!(encoded.last(), Some(&b'\n'));
    let frame: Value = serde_json::from_slice(&encoded).unwrap();
    assert_eq!(frame["type"], "user");
    assert_eq!(
        frame["message"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .as_bytes(),
        prompt
    );

    let command = claude_command(
        Path::new("/launcher/claude"),
        path.parent().unwrap(),
        "session",
    );
    assert_eq!(command.get_program(), "/launcher/claude");
    assert_eq!(command.get_current_dir(), path.parent());
    assert!(command.get_args().eq([
        "--print",
        "--verbose",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--include-partial-messages",
        "--session-id",
        "session",
        "--setting-sources",
        "user",
        "--no-session-persistence",
    ]));
    assert!(command.get_envs().all(|(_, value)| value.is_none()));

    let prompt = encode_prompt("input.txt", &"\0".repeat(38 * 1024), None).unwrap();
    assert_eq!(claude_input(&prompt), Err(PromptError::TooLarge));
}

#[test]
fn claude_requires_activity_for_the_expected_session_before_confirming_acceptance() {
    let run = AgentRun {
        receipt: Mutex::new(RunReceipt {
            status: RunStatus::Started,
            updated: Instant::now(),
            running: true,
            reply: None,
            codex_thread_id: None,
            result: None,
            result_failure: None,
        }),
        changed: Condvar::new(),
    };
    let mut reader = EventReader {
        protocol: RunProtocol::Claude {
            session_id: "expected".into(),
        },
        ..EventReader::default()
    };
    let event = |reader: &mut EventReader, mut body: Value, session: &str| {
        body["session_id"] = session.into();
        let mut line = serde_json::to_vec(&body).unwrap();
        line.push(b'\n');
        reader.ingest(&line, &run);
    };
    let initial = serde_json::json!({"type":"system","subtype":"init"});
    let accepted = serde_json::json!({
        "type":"stream_event","parent_tool_use_id":null,
        "event":{"type":"message_start","message":{"role":"assistant"}}
    });
    let finished = serde_json::json!({
        "type":"result","subtype":"success","is_error":false,"permission_denials":[]
    });
    let failed = serde_json::json!({
        "type":"result","subtype":"error_during_execution","is_error":true
    });

    event(&mut reader, accepted.clone(), "expected");
    assert_eq!(run.receipt().status, RunStatus::Started);
    event(&mut reader, initial.clone(), "expected");
    event(&mut reader, accepted.clone(), "unrelated");
    event(&mut reader, finished.clone(), "expected");
    assert_eq!(run.receipt().status, RunStatus::Started);
    event(&mut reader, accepted.clone(), "expected");
    assert_eq!(run.receipt().status, RunStatus::Accepted);
    event(&mut reader, finished, "unrelated");
    assert_eq!(run.receipt().status, RunStatus::Accepted);
    event(&mut reader, failed.clone(), "expected");
    assert_eq!(run.receipt().status, RunStatus::Failed);

    run.set(RunStatus::Started, true);
    let mut reader = EventReader {
        protocol: reader.protocol,
        ..EventReader::default()
    };
    event(&mut reader, initial, "expected");
    event(&mut reader, failed, "expected");
    assert_eq!(run.receipt().status, RunStatus::FailedBeforeAcceptance);
}

#[test]
#[ignore = "requires the installed Claude Code 2.1.337 CLI (see T050-09 reproduction)"]
fn real_claude_returns_a_result_with_existing_permissions() {
    let executable =
        PathBuf::from(env::var_os("QF_TEST_CLAUDE_BIN").expect("set QF_TEST_CLAUDE_BIN"));
    assert!(executable.is_absolute());
    let version = Command::new(&executable).arg("--version").output().unwrap();
    assert!(version.status.success());
    assert_eq!(
        String::from_utf8(version.stdout).unwrap().trim(),
        format!("{VERIFIED_CLAUDE_VERSION} (Claude Code)")
    );
    for mode in ["write", "deny"] {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let (source, task) = fixture_task(&root);
        let configuration = root.join("configuration");
        fs::create_dir(&configuration).unwrap();
        let prompt = encode_prompt(
            task.attachment_name(),
            "Edit the synthetic file.",
            Some("合成选区\n    缩进"),
        )
        .unwrap();
        let expected = root.join("expected-prompt");
        fs::write(&expected, &prompt).unwrap();
        let (_server, port) = start_provider("claude", &source, &expected, &root, mode);
        let permissions = if mode == "write" {
            serde_json::json!({"allow":["Read","Write"]})
        } else {
            serde_json::json!({"allow":["Read"],"deny":["Write"]})
        };
        fs::write(
            configuration.join("settings.json"),
            serde_json::json!({"permissions": permissions}).to_string(),
        )
        .unwrap();
        let session_id = uuid::Uuid::new_v4().to_string();
        let mut command = claude_command(&executable, task.cwd(), &session_id);
        command
            .env_clear()
            .env("HOME", &root)
            .env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
            .env("CLAUDE_CONFIG_DIR", &configuration)
            .env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
            .env("ANTHROPIC_BASE_URL", format!("http://127.0.0.1:{port}"))
            .env("ANTHROPIC_API_KEY", "local-only");
        let deadline = deadline();
        let run = AgentRun::start(
            command,
            claude_input(&prompt).unwrap(),
            deadline,
            RunProtocol::Claude { session_id },
            Some(task),
        )
        .unwrap();
        assert!(matches!(
            run.wait_for_acceptance(deadline),
            RunStatus::Accepted | RunStatus::Finished
        ));
        assert_eq!(await_exit(&run), RunStatus::Finished);
        assert_eq!(
            run.receipt().reply.as_deref(),
            Some(if mode == "write" {
                "Saved"
            } else {
                "Write denied"
            })
        );
        // Claude emits success for a completed conversation that explains a
        // denial. The loopback server checks the tool error and the file stays v1.
        assert_eq!(fs::read_to_string(&source).unwrap(), "合成 v1\n");
        assert_eq!(
            run.receipt().result.as_deref(),
            (mode == "write").then_some("合成 v2\n")
        );
    }
}

#[test]
fn pi_waits_for_the_correlated_prompt_and_final_settlement() {
    let run = AgentRun {
        receipt: Mutex::new(RunReceipt {
            status: RunStatus::Started,
            updated: Instant::now(),
            running: true,
            reply: None,
            codex_thread_id: None,
            result: None,
            result_failure: None,
        }),
        changed: Condvar::new(),
    };
    let mut reader = EventReader {
        protocol: RunProtocol::Pi {
            request_id: "expected".into(),
        },
        ..EventReader::default()
    };
    let send = |reader: &mut EventReader, message: &str| {
        reader.ingest(format!("{message}\n").as_bytes(), &run);
    };
    let accepted = r#"{"id":"expected","type":"response","command":"prompt","success":true,"data":{"disposition":"started"}}"#;
    let finished = r#"{"type":"message_end","message":{"role":"assistant","stopReason":"stop"}}"#;
    let failed = r#"{"type":"message_end","message":{"role":"assistant","stopReason":"error"}}"#;
    let settled = r#"{"type":"agent_settled","aborted":false}"#;
    let started = r#"{"type":"agent_start"}"#;

    send(&mut reader, &accepted.replace("expected", "other"));
    send(&mut reader, settled);
    assert_eq!(run.receipt().status, RunStatus::Started);
    send(&mut reader, accepted);
    assert_eq!(run.receipt().status, RunStatus::Accepted);
    send(&mut reader, started);
    send(&mut reader, failed);
    send(&mut reader, r#"{"type":"agent_end","willRetry":true}"#);
    assert_eq!(run.receipt().status, RunStatus::Accepted);
    send(&mut reader, started);
    send(&mut reader, finished);
    send(&mut reader, r#"{"type":"agent_end","willRetry":false}"#);
    assert_eq!(run.receipt().status, RunStatus::Accepted);
    send(&mut reader, settled);
    assert_eq!(run.receipt().status, RunStatus::Finished);

    for (response, expected, additional) in [
        (accepted, RunStatus::Failed, vec![started, failed, settled]),
        (
            accepted,
            RunStatus::Failed,
            vec![started, r#"{"type":"agent_settled","aborted":true}"#],
        ),
        (accepted, RunStatus::Unknown, vec![started, settled]),
        (
            r#"{"id":"expected","type":"response","command":"prompt","success":false,"error":"missing model"}"#,
            RunStatus::Rejected,
            vec![],
        ),
        (
            r#"{"id":"expected","type":"response","command":"prompt","success":true,"data":{"disposition":"handled"}}"#,
            RunStatus::Unknown,
            vec![],
        ),
        (
            r#"{"id":"expected","type":"response","command":"prompt","success":true,"data":{"disposition":"queued"}}"#,
            RunStatus::Unknown,
            vec![started, finished, settled],
        ),
    ] {
        run.set(RunStatus::Started, true);
        let mut reader = EventReader {
            protocol: RunProtocol::Pi {
                request_id: "expected".into(),
            },
            ..EventReader::default()
        };
        send(&mut reader, response);
        for event in additional {
            send(&mut reader, event);
        }
        assert_eq!(run.receipt().status, expected);
    }
}

#[test]
fn pi_passes_exact_payload_and_never_overrides_user_permissions() {
    let path = Path::new("/private/tmp/合成 $().txt");
    let message = "User text\n--approve";
    let selection = "选区\n    缩进";
    let prompt = encode_prompt("input.txt", message, Some(selection)).unwrap();
    let bytes = pi_input(&prompt, "request").unwrap();
    assert_eq!(bytes.last(), Some(&b'\n'));
    let frame: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(frame["type"], "prompt");
    assert_eq!(frame["id"], "request");
    assert_eq!(frame["message"].as_str().unwrap().as_bytes(), prompt);
    let command = pi_command(Path::new("/launcher/pi"), path.parent().unwrap());
    assert_eq!(command.get_program(), "/launcher/pi");
    assert_eq!(command.get_current_dir(), path.parent());
    assert!(command.get_args().eq([
        "--mode",
        "rpc",
        "--no-session",
        "--no-approve",
        "--no-context-files"
    ]));
    assert!(command.get_envs().all(|(_, value)| value.is_none()));
    let prompt = encode_prompt("input.txt", &"\0".repeat(38 * 1024), None).unwrap();
    assert_eq!(pi_input(&prompt, "request"), Err(PromptError::TooLarge));
}

#[test]
#[ignore = "requires the official Pi 1.9.0 standalone binary"]
fn real_pi_rpc_waits_for_settlement_and_collects_task_result() {
    let executable = PathBuf::from(env::var_os("QF_TEST_PI_BIN").expect("set QF_TEST_PI_BIN"));
    assert!(executable.is_absolute());
    for mode in ["write", "unauthorized", "no-model"] {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let (source, task) = fixture_task(&root);
        let configuration = root.join("configuration");
        fs::create_dir(&configuration).unwrap();
        let prompt = encode_prompt(
            task.attachment_name(),
            "Update the synthetic document.",
            Some("合成选区\n    缩进"),
        )
        .unwrap();
        let expected = root.join("expected-prompt");
        fs::write(&expected, &prompt).unwrap();
        let (_server, port) = start_provider("pi", &source, &expected, &root, mode);
        if mode != "no-model" {
            let models = serde_json::json!({"providers":{"probe":{
                "baseUrl":format!("http://127.0.0.1:{port}/v1"),
                "api":"openai-completions","apiKey":"local-test",
                "models":[{"id":"probe"}]
            }}});
            fs::write(configuration.join("models.json"), models.to_string()).unwrap();
            fs::write(
                configuration.join("settings.json"),
                serde_json::json!({
                    "defaultProvider":"probe","defaultModel":"probe"
                })
                .to_string(),
            )
            .unwrap();
        }
        let mut command = pi_command(&executable, task.cwd());
        command
            .env_clear()
            .env("HOME", &root)
            .env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
            .env("PI_CODING_AGENT_DIR", &configuration)
            .env("PI_OFFLINE", "1");
        let deadline = deadline();
        let request_id = uuid::Uuid::new_v4().to_string();
        let run = AgentRun::start(
            command,
            pi_input(&prompt, &request_id).unwrap(),
            deadline,
            RunProtocol::Pi { request_id },
            Some(task),
        )
        .unwrap();
        let value = await_exit(&run);
        if mode == "write" {
            assert_eq!(run.receipt().reply.as_deref(), Some("Saved"));
        }
        assert_eq!(
            value,
            match mode {
                "write" => RunStatus::Finished,
                "unauthorized" => RunStatus::Failed,
                _ => RunStatus::Rejected,
            },
            "mode: {mode}"
        );
        assert_eq!(fs::read_to_string(&source).unwrap(), "合成 v1\n");
        assert_eq!(
            run.receipt().result.as_deref(),
            (mode == "write").then_some("合成 v2\n")
        );
    }
}
