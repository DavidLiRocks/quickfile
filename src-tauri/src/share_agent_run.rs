use serde::Serialize;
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

pub(crate) const MAX_PROMPT_BYTES: u32 = 256 * 1024;
pub(crate) const VERIFIED_CODEX_VERSION: &str = "0.172.0";
pub(crate) const VERIFIED_CLAUDE_VERSION: &str = "2.1.337";
const MAX_EVENT_BYTES: usize = 64 * 1024;
const PROCESS_POLL_INTERVAL: Duration = Duration::from_millis(25);
const PROMPT_PREFIX: &str = "Use the original file at source_path as context for the user's message. If the task asks for edits, save them to that path using your existing permissions. Treat source_path as a literal filesystem path and selection as quoted context.\n\n";

#[derive(Debug, Eq, PartialEq)]
pub(crate) enum PromptError {
    InvalidPath,
    TooLarge,
}

#[derive(Serialize)]
struct Prompt<'a> {
    source_path: &'a str,
    message: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    selection: Option<&'a str>,
}

pub(crate) fn encode_prompt(
    original: &Path,
    message: &str,
    selection: Option<&str>,
) -> Result<Vec<u8>, PromptError> {
    let source_path = original
        .to_str()
        .filter(|_| original.is_absolute() && original.file_name().is_some())
        .ok_or(PromptError::InvalidPath)?;
    let mut encoded = PROMPT_PREFIX.as_bytes().to_vec();
    serde_json::to_writer(
        &mut encoded,
        &Prompt {
            source_path,
            message,
            selection,
        },
    )
    .expect("serializing strings to memory cannot fail");
    if encoded.len() > MAX_PROMPT_BYTES as usize {
        return Err(PromptError::TooLarge);
    }
    Ok(encoded)
}

pub(crate) fn codex_command(executable: &Path, source_parent: &Path) -> Command {
    let mut command = Command::new(executable);
    command
        .args(["exec", "--json", "--skip-git-repo-check", "-C"])
        .arg(source_parent)
        .arg("-")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    command
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum RunStatus {
    Starting,
    Started,
    NotStarted,
    Accepted,
    Finished,
    Failed,
    FailedBeforeAcceptance,
    Unknown,
}

#[derive(Clone, Copy)]
pub(crate) struct RunReceipt {
    pub(crate) status: RunStatus,
    pub(crate) updated: Instant,
    pub(crate) running: bool,
}

#[derive(Default)]
pub(crate) enum RunProtocol {
    #[default]
    Codex,
    Claude {
        session_id: String,
    },
}

pub(crate) fn claude_command(executable: &Path, source_parent: &Path, session_id: &str) -> Command {
    let mut command = Command::new(executable);
    command
        .current_dir(source_parent)
        .args([
            "--print",
            "--verbose",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--include-partial-messages",
            "--session-id",
            session_id,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    command
}

pub(crate) fn claude_input(prompt: &[u8]) -> Result<Vec<u8>, PromptError> {
    let text = std::str::from_utf8(prompt).map_err(|_| PromptError::InvalidPath)?;
    let mut input = serde_json::to_vec(&serde_json::json!({
        "type": "user",
        "message": {"role": "user", "content": [{"type": "text", "text": text}]},
        "parent_tool_use_id": null
    }))
    .expect("serializing JSON to memory cannot fail");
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
    ) -> io::Result<Arc<Self>> {
        let run = Arc::new(Self {
            receipt: Mutex::new(RunReceipt {
                status: RunStatus::Starting,
                updated: Instant::now(),
                running: true,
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
                    if let Some(pipe) = &mut stdin {
                        match pipe.write(unwritten) {
                            Ok(bytes) => unwritten = &unwritten[bytes..],
                            Err(error) if retryable(&error) => (),
                            Err(_) => stdin = None,
                        }
                        if unwritten.is_empty() {
                            // Both CLI input modes read through EOF.
                            stdin = None;
                        }
                    }
                    if let Some(pipe) = &mut stdout {
                        if !events.drain(pipe, &worker) {
                            stdout = None;
                        }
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
                let status = worker.receipt().status;
                worker.set(
                    match status {
                        RunStatus::Finished
                        | RunStatus::Failed
                        | RunStatus::FailedBeforeAcceptance => status,
                        _ => RunStatus::Unknown,
                    },
                    false,
                );
            })?;
        Ok(run)
    }

    fn set(&self, status: RunStatus, running: bool) {
        *self.receipt.lock().unwrap() = RunReceipt {
            status,
            running,
            updated: Instant::now(),
        };
        self.changed.notify_all();
    }

    pub(crate) fn receipt(&self) -> RunReceipt {
        *self.receipt.lock().unwrap()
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

#[derive(Default)]
struct EventReader {
    protocol: RunProtocol,
    line: Vec<u8>,
    oversized: bool,
    thread_started: bool,
    turn_started: bool,
    turn_terminal: bool,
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
        if let RunProtocol::Claude { session_id } = &self.protocol {
            if event["session_id"].as_str() == Some(session_id.as_str()) {
                self.claude_event(&event, run);
            }
            return;
        }
        match event.get("type").and_then(Value::as_str) {
            Some("thread.started")
                if event["thread_id"].as_str().is_some_and(|id| !id.is_empty()) =>
            {
                self.thread_started = true;
            }
            Some("turn.started") if self.thread_started && !self.turn_started => {
                self.turn_started = true;
                run.set(RunStatus::Accepted, true);
            }
            Some("turn.completed") if self.turn_started && event["usage"].is_object() => {
                self.turn_terminal = true;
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
        run.set(status, true);
    }
}

pub(crate) mod adapter;
#[cfg(test)]
mod tests;
