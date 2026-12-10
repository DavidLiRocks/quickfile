use crate::share::agent_prompt::{encode_prompt, PromptError, PROMPT_PREFIX};
use super::*;
use std::{env, fs, os::unix::fs::MetadataExt, path::PathBuf, process::Child};

const STARTED: &str =
    "{\"type\":\"thread.started\",\"thread_id\":\"test\"}\n{\"type\":\"turn.started\"}\n";
const COMPLETED: &str = "{\"type\":\"turn.completed\",\"usage\":{}}\n";
const FAILED: &str = "{\"type\":\"turn.failed\",\"error\":{\"message\":\"fixture\"}}\n";

fn deadline() -> Instant {
    Instant::now() + Duration::from_secs(5)
}

#[test]
fn prompt_preserves_original_path_and_separate_context_fields() {
    let path = "/private/tmp/原 件/\"share $().md";
    let message = "User text\n--json";
    let selection = "选区\n    缩进";
    let bytes = encode_prompt(Path::new(path), message, Some(selection)).unwrap();
    let payload = serde_json::from_slice::<Value>(&bytes[PROMPT_PREFIX.len()..]).unwrap();
    assert_eq!(
        payload,
        serde_json::json!({"source_path": path, "message": message, "selection": selection})
    );
    assert_eq!(
        encode_prompt(Path::new("relative.md"), "", None),
        Err(PromptError::InvalidPath)
    );
    assert_eq!(
        encode_prompt(Path::new(path), &"\0".repeat(64 * 1024), None),
        Err(PromptError::TooLarge)
    );

    let command = codex_command(
        Path::new("/launcher/codex"),
        Path::new("/private/tmp/原 件"),
    );
    assert_eq!(command.get_program(), "/launcher/codex");
    assert!(command.get_args().eq([
        "exec",
        "--json",
        "--skip-git-repo-check",
        "-C",
        "/private/tmp/原 件",
        "-"
    ]));
    assert_eq!(command.get_envs().count(), 0);
}

fn await_exit(run: &CodexRun) -> RunStatus {
    let deadline = Instant::now() + Duration::from_secs(45);
    while run.receipt().running {
        assert!(Instant::now() < deadline, "CLI fixture failed to exit");
        thread::sleep(PROCESS_POLL_INTERVAL);
    }
    run.receipt().status
}

fn emit(stream: &str) -> Arc<CodexRun> {
    // cat forwards the caller's exact input as stdout. No mocked production
    // adapter can reach this executable or these simulated protocol events.
    let mut command = Command::new("/bin/cat");
    command.stdin(Stdio::piped()).stdout(Stdio::piped());
    CodexRun::start(command, stream.into(), deadline()).unwrap()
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
fn expired_admission_and_failed_spawn_do_not_start_any_process() {
    let expired = CodexRun::start(Command::new("/bin/cat"), vec![], Instant::now()).unwrap();
    assert_eq!(await_exit(&expired), RunStatus::NotStarted);
    let missing = CodexRun::start(
        Command::new("/quickfile-test-no-executable"),
        vec![],
        deadline(),
    )
    .unwrap();
    assert_eq!(await_exit(&missing), RunStatus::NotStarted);
}

struct FixtureServer(Child);

impl Drop for FixtureServer {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

// The fixture starts an installed CLI and a loopback provider. CI can run the
// receipt and encoding tests without requiring a third-party installation.
#[test]
#[ignore = "requires the installed Codex CLI 0.172.0 (see T050-09 reproduction)"]
fn real_codex_writes_original_file_and_reports_receipts() {
    let executable =
        PathBuf::from(env::var_os("QF_TEST_CODEX_BIN").expect("set QF_TEST_CODEX_BIN"));
    assert!(executable.is_absolute());
    let version = Command::new(&executable).arg("--version").output().unwrap();
    assert!(version.status.success());
    assert_eq!(
        String::from_utf8(version.stdout).unwrap().trim(),
        format!("codex-cli {VERIFIED_CODEX_VERSION}")
    );
    let root = tempfile::tempdir().unwrap();
    let root = root.path().canonicalize().unwrap();
    for (name, mode, expect_replacement) in [
        ("ordinary.txt", "ordinary", false),
        ("replacement.txt", "atomic", true),
        ("中 文 $(literal).txt", "atomic", true),
        ("unauthorized.txt", "unauthorized", false),
    ] {
        let workspace = root.join(format!("source {mode}"));
        let home = root.join("codex configuration");
        fs::create_dir_all(&workspace).unwrap();
        fs::create_dir_all(&home).unwrap();
        let source = workspace.join(name);
        fs::write(&source, "合成 v1\n").unwrap();
        let inode = fs::metadata(&source).unwrap().ino();
        let selection = "合成\n    选区";
        let prompt =
            encode_prompt(&source, "Save the synthetic file as v2.", Some(selection)).unwrap();
        let expected = root.join("expected-prompt");
        fs::write(&expected, &prompt).unwrap();
        let fixture =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/m05-share/codex-fixture.py");
        let marker = root.join("provider-port");
        if marker.exists() {
            fs::remove_file(&marker).unwrap();
        }
        let mut server = FixtureServer(
            Command::new("/usr/bin/python3")
                .arg(fixture)
                .args([&source, &expected, &marker])
                .arg(mode)
                .stdin(Stdio::null())
                .spawn()
                .unwrap(),
        );
        let deadline = deadline();
        let port = loop {
            if let Ok(value) = fs::read_to_string(&marker) {
                if let Ok(port) = value.parse::<u16>() {
                    break port;
                }
            }
            assert!(server.0.try_wait().unwrap().is_none() && Instant::now() < deadline);
            thread::sleep(PROCESS_POLL_INTERVAL);
        };
        fs::write(
            home.join("config.toml"),
            format!(
                r#"
model = "gpt-5.4"
model_provider = "probe"
sandbox_mode = "workspace-write"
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
        let mut command = codex_command(&executable, &workspace);
        command
            .env_clear()
            .env("HOME", &root)
            .env("CODEX_HOME", &home)
            .env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
            .env("QF_TEST_CODEX_LOCAL_KEY", "local-only");
        let run = CodexRun::start(command, prompt, deadline).unwrap();
        let expected_status = if mode == "unauthorized" {
            RunStatus::Failed
        } else {
            RunStatus::Finished
        };
        assert!(
            matches!(run.wait_for_acceptance(deadline), RunStatus::Accepted)
                || run.receipt().status == expected_status
        );
        assert_eq!(await_exit(&run), expected_status);
        assert_eq!(
            fs::read_to_string(&source).unwrap(),
            if mode == "unauthorized" {
                "合成 v1\n"
            } else {
                "合成 v2\n"
            }
        );
        assert_eq!(
            fs::metadata(&source).unwrap().ino() != inode,
            expect_replacement
        );
    }
}
