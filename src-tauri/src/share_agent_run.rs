use crate::share::{
    agent_prompt::{PromptError, MAX_PROMPT_BYTES},
    agent_task::AgentTask,
    contracts::ShareFailure,
};
use serde_json::Value;
use std::{
    io::{self, Read, Write},
    os::fd::AsRawFd,
    path::Path,
    process::{Command, Stdio},
    sync::{Arc, Condvar, Mutex},
    thread,
    time::{Duration, Instant},
};

pub(crate) const VERIFIED_CODEX_VERSION: &str = "0.172.0";
pub(crate) const VERIFIED_CLAUDE_VERSION: &str = "2.1.337";
const MAX_EVENT_BYTES: usize = 64 * 1024;
const MAX_REPLY_BYTES: usize = 8 * 1024;
const PROCESS_POLL_INTERVAL: Duration = Duration::from_millis(25);

fn task_command(executable: &Path, cwd: &Path) -> Command {
    let mut command = Command::new(executable);
    command
        .current_dir(cwd)
        .env_remove("PWD")
        .env_remove("OLDPWD")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    command
}

pub(crate) fn codex_command(executable: &Path, cwd: &Path) -> Command {
    let mut command = task_command(executable, cwd);
    command
        .args(["exec", "--json", "--skip-git-repo-check", "-C"])
        .arg(cwd)
        .args([
            "--sandbox",
            "workspace-write",
            "-c",
            "sandbox_workspace_write.writable_roots=[]",
            "-c",
            "sandbox_workspace_write.exclude_tmpdir_env_var=true",
            "-c",
            "sandbox_workspace_write.exclude_slash_tmp=true",
            "-",
        ]);
    command
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum RunStatus {
    Starting,
    Started,
    NotStarted,
    Rejected,
    Accepted,
    Finished,
    Failed,
    FailedBeforeAcceptance,
    Unknown,
}

#[derive(Clone)]
pub(crate) struct RunReceipt {
    pub(crate) status: RunStatus,
    pub(crate) updated: Instant,
    pub(crate) running: bool,
    pub(crate) reply: Option<Arc<str>>,
    pub(crate) codex_thread_id: Option<uuid::Uuid>,
    pub(crate) result: Option<Arc<str>>,
    pub(crate) result_failure: Option<ShareFailure>,
}

#[derive(Default)]
pub(crate) enum RunProtocol {
    #[default]
    Codex,
    Claude {
        session_id: String,
    },
    Pi {
        request_id: String,
    },
}

pub(crate) fn claude_command(executable: &Path, cwd: &Path, session_id: &str) -> Command {
    let mut command = task_command(executable, cwd);
    command.args([
        "--print",
        "--verbose",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--include-partial-messages",
        "--session-id",
        session_id,
        "--setting-sources",
        "user",
        "--no-session-persistence",
    ]);
    command
}

pub(crate) fn claude_input(prompt: &[u8]) -> Result<Vec<u8>, PromptError> {
    let text = std::str::from_utf8(prompt).map_err(|_| PromptError::InvalidPath)?;
    encode_frame(serde_json::json!({
        "type": "user",
        "message": {"role": "user", "content": [{"type": "text", "text": text}]},
        "parent_tool_use_id": null
    }))
}

pub(crate) fn pi_command(executable: &Path, cwd: &Path) -> Command {
    let mut command = task_command(executable, cwd);
    command.args([
        "--mode",
        "rpc",
        "--no-session",
        "--no-approve",
        "--no-context-files",
    ]);
    command
}

pub(crate) fn pi_input(prompt: &[u8], request_id: &str) -> Result<Vec<u8>, PromptError> {
    let message = std::str::from_utf8(prompt).map_err(|_| PromptError::InvalidPath)?;
    encode_frame(serde_json::json!({
        "id": request_id,
        "type": "prompt",
        "message": message,
    }))
}

fn encode_frame(frame: Value) -> Result<Vec<u8>, PromptError> {
    let mut input = serde_json::to_vec(&frame).expect("serializing JSON to memory cannot fail");
    input.push(b'\n');
    if input.len() > MAX_PROMPT_BYTES as usize {
        return Err(PromptError::TooLarge);
    }
    Ok(input)
}

pub(crate) struct AgentRun {
    receipt: Mutex<RunReceipt>,
    changed: Condvar,
}

impl AgentRun {
    pub(crate) fn start(
        mut command: Command,
        prompt: Vec<u8>,
        deadline: Instant,
        protocol: RunProtocol,
        task: Option<Arc<AgentTask>>,
    ) -> io::Result<Arc<Self>> {
        let run = Arc::new(Self {
            receipt: Mutex::new(RunReceipt {
                status: RunStatus::Starting,
                updated: Instant::now(),
                running: true,
                reply: None,
                codex_thread_id: None,
                result: None,
                result_failure: None,
            }),
            changed: Condvar::new(),
        });
        let worker = run.clone();
        thread::Builder::new()
            .name("quickfile-agent-run".into())
            .spawn(move || {
                if Instant::now() >= deadline {
                    worker.set(RunStatus::NotStarted, false);
                    return;
                }
                let Ok(mut child) = command.spawn() else {
                    worker.set(RunStatus::NotStarted, false);
                    return;
                };
                worker.set(RunStatus::Started, true);
                let rpc = matches!(protocol, RunProtocol::Pi { .. });
                let mut events = EventReader {
                    protocol,
                    ..EventReader::default()
                };

                // The monitor owns and reaps the direct child. A deadline for
                // the initial receipt does not interrupt an admitted run.
                let mut stdin = child.stdin.take().filter(nonblocking);
                let mut stdout = child.stdout.take().filter(nonblocking);
                let mut unwritten = prompt.as_slice();
                loop {
                    if let Some(pipe) = stdin.as_mut().filter(|_| !unwritten.is_empty()) {
                        match pipe.write(unwritten) {
                            Ok(bytes) => unwritten = &unwritten[bytes..],
                            Err(error) if retryable(&error) => (),
                            Err(_) => stdin = None,
                        }
                    }
                    if let Some(pipe) = &mut stdout {
                        if !events.drain(pipe, &worker) {
                            stdout = None;
                        }
                    }
                    // Pi treats EOF as shutdown. Keep its input open until the
                    // correlated prompt settles or stdout closes unexpectedly.
                    if (!rpc && unwritten.is_empty()) || events.turn_terminal || stdout.is_none() {
                        stdin = None;
                    }
                    if !matches!(child.try_wait(), Ok(None)) {
                        // Read bytes written between the previous drain and exit.
                        if let Some(pipe) = &mut stdout {
                            events.drain(pipe, &worker);
                        }
                        let _ = child.wait();
                        break;
                    }
                    thread::sleep(PROCESS_POLL_INTERVAL);
                }
                let mut status = worker.receipt().status;
                if let Some(task) = task.as_ref().filter(|_| status == RunStatus::Finished) {
                    let result = task.read_result();
                    let mut receipt = worker.receipt.lock().unwrap();
                    match result {
                        Ok(result) => receipt.result = result.map(Arc::from),
                        Err(failure) => {
                            receipt.result_failure = Some(failure);
                            status = RunStatus::Failed;
                        }
                    }
                }
                drop(task);
                worker.set(
                    match status {
                        RunStatus::Finished
                        | RunStatus::Failed
                        | RunStatus::FailedBeforeAcceptance
                        | RunStatus::Rejected => status,
                        _ => RunStatus::Unknown,
                    },
                    false,
                );
            })?;
        Ok(run)
    }

    fn set(&self, status: RunStatus, running: bool) {
        let mut receipt = self.receipt.lock().unwrap();
        receipt.status = status;
        receipt.running = running;
        receipt.updated = Instant::now();
        self.changed.notify_all();
    }

    pub(crate) fn receipt(&self) -> RunReceipt {
        self.receipt.lock().unwrap().clone()
    }

    fn take_result(&self) -> Option<Arc<str>> {
        self.receipt.lock().unwrap().result.take()
    }

    pub(crate) fn wait_for_acceptance(&self, deadline: Instant) -> RunStatus {
        let receipt = self.receipt.lock().unwrap();
        self.changed
            .wait_timeout_while(
                receipt,
                deadline.saturating_duration_since(Instant::now()),
                |r| matches!(r.status, RunStatus::Starting | RunStatus::Started),
            )
            .unwrap()
            .0
            .status
    }
}

fn nonblocking(pipe: &impl AsRawFd) -> bool {
    let fd = pipe.as_raw_fd();
    // Both descriptors belong to this worker. Keep pipe I/O from blocking
    // process reaping, including if a descendant retains a descriptor.
    unsafe {
        let flags = libc::fcntl(fd, libc::F_GETFL);
        flags != -1 && libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) != -1
    }
}

fn retryable(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
    )
}

fn bounded_reply(text: &str) -> Option<Arc<str>> {
    let text = text.trim();
    (!text.is_empty()).then(|| Arc::from(&text[..text.floor_char_boundary(MAX_REPLY_BYTES)]))
}

#[derive(Default)]
struct EventReader {
    protocol: RunProtocol,
    line: Vec<u8>,
    oversized: bool,
    thread_started: bool,
    turn_started: bool,
    turn_terminal: bool,
    codex_reply: Option<Arc<str>>,
    pi_result: Option<RunStatus>,
    pi_reply: Option<Arc<str>>,
    pi_prompt_queued: bool,
}

impl EventReader {
    fn drain(&mut self, pipe: &mut impl Read, run: &AgentRun) -> bool {
        let mut buf = [0; 8192];
        for _ in 0..32 {
            match pipe.read(&mut buf) {
                Ok(0) => return false,
                Ok(bytes) => self.ingest(&buf[..bytes], run),
                Err(error) if retryable(&error) => return true,
                Err(_) => return false,
            }
        }
        true
    }

    fn ingest(&mut self, bytes: &[u8], run: &AgentRun) {
        for segment in bytes.split_inclusive(|byte| *byte == b'\n') {
            if self.line.len() + segment.len() > MAX_EVENT_BYTES {
                self.oversized = true;
                self.line.clear();
            }
            if !self.oversized {
                self.line.extend_from_slice(segment);
            }
            if segment.last() == Some(&b'\n') {
                if !self.oversized && !self.turn_terminal {
                    self.event(run);
                }
                self.line.clear();
                self.oversized = false;
            }
        }
    }

    fn event(&mut self, run: &AgentRun) {
        let Ok(event) = serde_json::from_slice::<Value>(&self.line) else {
            return;
        };
        match &self.protocol {
            RunProtocol::Claude { session_id } => {
                if event["session_id"].as_str() == Some(session_id.as_str()) {
                    self.claude_event(&event, run);
                }
                return;
            }
            RunProtocol::Pi { request_id } => {
                let matches_prompt = event["command"] == "prompt"
                    && event["id"].as_str() == Some(request_id.as_str());
                self.pi_event(&event, matches_prompt, run);
                return;
            }
            RunProtocol::Codex => (),
        }
        match event.get("type").and_then(Value::as_str) {
            Some("thread.started") if !self.thread_started => {
                if let Some(id) = event["thread_id"].as_str().filter(|id| !id.is_empty()) {
                    self.thread_started = true;
                    run.receipt.lock().unwrap().codex_thread_id = uuid::Uuid::parse_str(id).ok();
                }
            }
            Some("turn.started") if self.thread_started && !self.turn_started => {
                self.turn_started = true;
                run.set(RunStatus::Accepted, true);
            }
            Some("item.completed")
                if self.turn_started && event["item"]["type"] == "agent_message" =>
            {
                self.codex_reply = event["item"]["text"].as_str().and_then(bounded_reply);
            }
            Some("turn.completed") if self.turn_started && event["usage"].is_object() => {
                self.turn_terminal = true;
                run.receipt.lock().unwrap().reply = self.codex_reply.take();
                run.set(RunStatus::Finished, true);
            }
            Some("turn.failed") if self.turn_started && event["error"]["message"].is_string() => {
                self.turn_terminal = true;
                run.set(RunStatus::Failed, true);
            }
            _ => (),
        }
    }
    fn claude_event(&mut self, event: &Value, run: &AgentRun) {
        let event_type = event["type"].as_str();
        let subtype = event["subtype"].as_str();
        if event_type == Some("system") && subtype == Some("init") {
            self.thread_started = true;
        }
        if !self.thread_started {
            return;
        }
        if !self.turn_started
            && event_type == Some("stream_event")
            && event["event"]["type"] == "message_start"
            && event.get("parent_tool_use_id").is_some_and(Value::is_null)
            && event["event"]["message"]["role"] == "assistant"
        {
            self.turn_started = true;
            run.set(RunStatus::Accepted, true);
        }
        if event_type != Some("result") || event["is_error"].as_bool().is_none() {
            return;
        }
        let Some(subtype) = subtype else {
            return;
        };
        let status = match subtype {
            result
                if event["is_error"] == true
                    && (result == "success" || result.starts_with("error_")) =>
            {
                if self.turn_started {
                    RunStatus::Failed
                } else {
                    RunStatus::FailedBeforeAcceptance
                }
            }
            "success" if self.turn_started => match event["permission_denials"].as_array() {
                Some(denials) if denials.is_empty() => RunStatus::Finished,
                Some(_) => RunStatus::Failed,
                None => return,
            },
            _ => return,
        };
        self.turn_terminal = true;
        if status == RunStatus::Finished {
            run.receipt.lock().unwrap().reply = event["result"].as_str().and_then(bounded_reply);
        }
        run.set(status, true);
    }
    fn pi_event(&mut self, event: &Value, matches_prompt: bool, run: &AgentRun) {
        let kind = event["type"].as_str();
        if !self.turn_started {
            if kind == Some("response") && matches_prompt {
                match (
                    event["success"].as_bool(),
                    event["data"]["disposition"].as_str(),
                ) {
                    (Some(true), Some("started")) => {
                        self.turn_started = true;
                        run.set(RunStatus::Accepted, true);
                    }
                    (Some(false), _) if event["error"].is_string() => {
                        self.turn_terminal = true;
                        run.set(RunStatus::Rejected, true);
                    }
                    (Some(true), Some("queued")) => {
                        self.pi_prompt_queued = true;
                    }
                    (Some(true), Some("handled")) => {
                        self.turn_terminal = true;
                        run.set(RunStatus::Unknown, true);
                    }
                    _ => (),
                }
            }
            if self.pi_prompt_queued
                && kind == Some("agent_settled")
                && event["aborted"].is_boolean()
            {
                self.turn_terminal = true;
                run.set(RunStatus::Unknown, true);
            }
            return;
        }
        match kind {
            Some("agent_start") => {
                self.thread_started = true;
                self.pi_result = None;
                self.pi_reply = None;
            }
            Some("message_start")
                if self.thread_started && event["message"]["role"] == "assistant" =>
            {
                self.pi_result = None;
                self.pi_reply = None;
            }
            Some("message_end")
                if self.thread_started && event["message"]["role"] == "assistant" =>
            {
                self.pi_result = match event["message"]["stopReason"].as_str() {
                    Some("stop") => Some(RunStatus::Finished),
                    Some("error" | "aborted" | "length") => Some(RunStatus::Failed),
                    _ => None,
                };
                self.pi_reply = event["message"]["content"].as_array().and_then(|parts| {
                    let text = parts
                        .iter()
                        .filter(|part| part["type"] == "text")
                        .filter_map(|part| part["text"].as_str())
                        .collect::<Vec<_>>()
                        .join("\n");
                    bounded_reply(&text)
                });
            }
            Some("agent_settled") if self.thread_started => {
                let status = match event["aborted"].as_bool() {
                    Some(true) => RunStatus::Failed,
                    Some(false) => self.pi_result.unwrap_or(RunStatus::Unknown),
                    None => return,
                };
                self.turn_terminal = true;
                if status == RunStatus::Finished {
                    run.receipt.lock().unwrap().reply = self.pi_reply.take();
                }
                run.set(status, true);
            }
            _ => (),
        }
    }
}

pub(crate) mod adapter;
#[cfg(test)]
pub(crate) mod tests;
