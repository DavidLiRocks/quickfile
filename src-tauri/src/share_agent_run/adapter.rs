use super::{
    claude_command, claude_input, codex_command, pi_command, pi_input, AgentRun, RunProtocol,
    RunStatus, VERIFIED_CLAUDE_VERSION, VERIFIED_CODEX_VERSION,
};
use crate::share::{
    adapter::*,
    agent_prompt::{encode_prompt, PromptError, MAX_PROMPT_BYTES},
    contracts::*,
};
use crate::share_discovery::{
    self, Capabilities, Capability, Installation, Probe as Discovery, Route, Target,
};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

type Runs = Arc<Mutex<HashMap<String, (InstallationIdentity, Arc<AgentRun>)>>>;
const RECEIPT_RETENTION: Duration = Duration::from_secs(15 * 60);
const MAX_RUNS: usize = 32;

#[derive(Clone, Copy)]
pub(crate) enum Agent {
    Codex,
    Claude,
    Pi,
}

impl Agent {
    fn target(self) -> Target {
        match self {
            Self::Codex => Target::Codex,
            Self::Claude => Target::ClaudeCode,
            Self::Pi => Target::Pi,
        }
    }

    fn version(self) -> &'static str {
        match self {
            Self::Codex => VERIFIED_CODEX_VERSION,
            Self::Claude => VERIFIED_CLAUDE_VERSION,
            Self::Pi => share_discovery::pi::VERSION,
        }
    }
}

struct RunAdapter {
    agent: Agent,
    runs: Runs,
}

pub(crate) fn agent_run(agent: Agent) -> Arc<dyn ShareAdapter> {
    Arc::new(RunAdapter {
        agent,
        runs: Runs::default(),
    })
}

fn supported_installation(agent: Agent, discovery: &Discovery) -> Option<&Installation> {
    let Discovery::Installed(installations) = discovery else {
        return None;
    };
    let mut supported = installations.iter().filter(|install| {
        install.route == Route::Cli
            && install.version == agent.version()
            && matches!(
                install.capabilities,
                Capabilities::Agent {
                    run: Capability::RunProtocolProbed,
                    ..
                }
            )
    });
    let install = supported.next()?;
    supported.next().is_none().then_some(install)
}

impl ShareAdapter for RunAdapter {
    fn target_id(&self) -> TargetId {
        match self.agent {
            Agent::Codex => TargetId::Codex,
            Agent::Claude => TargetId::ClaudeCode,
            Agent::Pi => TargetId::Pi,
        }
    }

    fn probe(&self, deadline: Instant) -> Probe {
        let identity = if matches!(self.agent, Agent::Pi) {
            match objc2::rc::autoreleasepool(|_| share_discovery::pi::routes(deadline)) {
                Ok(Some(routes)) => routes.identity(),
                Ok(None) => return Probe::NotInstalled,
                Err(reason) => {
                    return share_discovery::unavailable_candidate(
                        self.target_id(),
                        Discovery::Failed(reason),
                    )
                }
            }
        } else {
            let discovery = share_discovery::probe(self.agent.target(), deadline);
            let Some(install) = supported_installation(self.agent, &discovery) else {
                return share_discovery::unavailable_candidate(self.target_id(), discovery);
            };
            install.identity
        };
        let actions = vec![
            ActionCapability {
                action: ShareAction::AgentDraft,
                support: ActionAvailability::Unavailable {
                    reason: ShareErrorCode::TargetUnverified,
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
        ];
        Probe::Installed(Candidate {
            identity: InstallationIdentity(identity),
            target: ShareTarget {
                target_id: self.target_id(),
                actions,
                project_draft: false,
            },
        })
    }

    fn encode(
        &self,
        candidate: &Candidate,
        input: ShareInput<'_>,
    ) -> Result<Box<dyn EncodedShare>, ShareFailure> {
        let ShareResource::Agent(path) = input.resource else {
            return Err(ShareErrorCode::ActionUnavailable.into());
        };
        if input.action != ShareAction::AgentRun {
            return Err(ShareErrorCode::ActionUnavailable.into());
        }
        let prompt = encode_prompt(path, input.message, input.selection)
            .and_then(|prompt| match self.agent {
                Agent::Claude => claude_input(&prompt),
                Agent::Codex => Ok(prompt),
                Agent::Pi => pi_input(&prompt, input.operation_id),
            })
            .map_err(|error| match error {
                PromptError::InvalidPath => ShareErrorCode::FileForbidden.into(),
                PromptError::TooLarge => {
                    ShareFailure::too_large(PayloadField::Encoded, MAX_PROMPT_BYTES)
                }
            })?;
        let parent = path
            .parent()
            .ok_or(ShareErrorCode::FileForbidden)?
            .to_path_buf();
        Ok(Box::new(AgentSubmission {
            agent: self.agent,
            identity: candidate.identity,
            operation_id: input.operation_id.into(),
            parent,
            prompt,
            runs: self.runs.clone(),
        }))
    }

    fn poll(&self, identity: InstallationIdentity, operation_id: &str, _: Instant) -> PolledStatus {
        let Ok(runs) = self.runs.lock() else {
            return PolledStatus::Pending;
        };
        let Some((owner, run)) = runs.get(operation_id) else {
            return PolledStatus::Pending;
        };
        if *owner != identity {
            return PolledStatus::Pending;
        }
        let receipt = run.receipt();
        match receipt.status {
            RunStatus::Accepted => PolledStatus::Accepted,
            RunStatus::Finished => PolledStatus::Finished(receipt.reply.as_deref().map(str::to_owned)),
            RunStatus::Failed | RunStatus::FailedBeforeAcceptance => {
                PolledStatus::ExecutionFailed(ShareErrorCode::TargetExecutionFailed.into())
            }
            RunStatus::NotStarted | RunStatus::Rejected => {
                PolledStatus::Rejected(ShareErrorCode::TargetRejected.into())
            }
            RunStatus::Unknown => PolledStatus::OutcomeUnknown,
            RunStatus::Starting | RunStatus::Started => PolledStatus::Pending,
        }
    }
}

struct AgentSubmission {
    agent: Agent,
    identity: InstallationIdentity,
    operation_id: String,
    parent: PathBuf,
    prompt: Vec<u8>,
    runs: Runs,
}

impl AgentRunReceipt for AgentRun {
    fn completion(&self) -> Option<(AgentRunCompletion, Instant)> {
        let receipt = self.receipt();
        if receipt.running {
            return None;
        }
        let completion = match receipt.status {
            RunStatus::Finished => AgentRunCompletion::Finished(receipt.reply.as_deref().map(str::to_owned)),
            RunStatus::Failed | RunStatus::FailedBeforeAcceptance => {
                AgentRunCompletion::Failed(ShareErrorCode::TargetExecutionFailed.into())
            }
            RunStatus::NotStarted | RunStatus::Rejected => {
                AgentRunCompletion::Rejected(ShareErrorCode::TargetRejected.into())
            }
            _ => return None,
        };
        Some((completion, receipt.updated))
    }
}

impl EncodedShare for AgentSubmission {
    fn encoded_bytes(&self) -> usize {
        self.prompt.len()
    }

    fn dispatch(self: Box<Self>, deadline: Instant) -> DispatchResult {
        let executable = if matches!(self.agent, Agent::Pi) {
            let routes = objc2::rc::autoreleasepool(|_| share_discovery::pi::routes(deadline));
            let Ok(Some(routes)) = routes else {
                return DispatchResult::Rejected(ShareErrorCode::TargetChanged.into());
            };
            if routes.identity() != self.identity.0 || !routes.is_current() {
                return DispatchResult::Rejected(ShareErrorCode::TargetChanged.into());
            }
            routes.installation.path
        } else {
            let discovery = share_discovery::probe(self.agent.target(), deadline);
            let Some(install) = supported_installation(self.agent, &discovery)
                .filter(|install| install.identity == self.identity.0)
            else {
                return DispatchResult::Rejected(ShareErrorCode::TargetChanged.into());
            };
            install.path.clone()
        };
        let run = {
            let Ok(mut runs) = self.runs.lock() else {
                return DispatchResult::Rejected(ShareErrorCode::Internal.into());
            };
            runs.retain(|_, (_, run)| {
                let receipt = run.receipt();
                receipt.running || receipt.updated.elapsed() < RECEIPT_RETENTION
            });
            if runs.len() >= MAX_RUNS {
                return DispatchResult::Rejected(ShareErrorCode::ShareBusy.into());
            }
            if runs.contains_key(&self.operation_id) {
                return DispatchResult::Unknown;
            }
            let (command, protocol) = match self.agent {
                Agent::Claude => {
                    let session_id = uuid::Uuid::new_v4().to_string();
                    (
                        claude_command(&executable, &self.parent, &session_id),
                        RunProtocol::Claude { session_id },
                    )
                }
                Agent::Codex => (codex_command(&executable, &self.parent), RunProtocol::Codex),
                Agent::Pi => (
                    pi_command(&executable, &self.parent),
                    RunProtocol::Pi {
                        request_id: self.operation_id.clone(),
                    },
                ),
            };
            let Ok(run) = AgentRun::start(command, self.prompt, deadline, protocol) else {
                return DispatchResult::Rejected(ShareErrorCode::TargetRejected.into());
            };
            runs.insert(self.operation_id, (self.identity, run.clone()));
            run
        };
        match run.wait_for_acceptance(deadline) {
            RunStatus::NotStarted | RunStatus::Rejected => {
                DispatchResult::Rejected(ShareErrorCode::TargetRejected.into())
            }
            status => DispatchResult::AgentRun {
                accepted: matches!(
                    status,
                    RunStatus::Accepted | RunStatus::Finished | RunStatus::Failed
                ),
                receipt: run,
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};

    #[test]
    fn poll_reports_lost_terminal_receipt_after_real_child_exit() {
        let temp = tempfile::tempdir().unwrap();
        let marker = temp.path().join("stop");
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut command = Command::new("/bin/sh");
        command
            .args([
                "-c",
                r#"cat; for i in 1 2 3 4 5; do [ -e "$1" ] && exit; sleep 1; done"#,
                "fixture",
            ])
            .arg(&marker)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        let payload = br#"{"type":"thread.started","thread_id":"test"}
{"type":"turn.started"}
"#;
        let run = AgentRun::start(command, payload.to_vec(), deadline, RunProtocol::Codex).unwrap();
        let adapter = RunAdapter {
            agent: Agent::Codex,
            runs: Runs::default(),
        };
        let identity = InstallationIdentity([1; 32]);
        adapter
            .runs
            .lock()
            .unwrap()
            .insert("op".into(), (identity, run.clone()));
        let accepted = run.wait_for_acceptance(deadline);
        let while_running = adapter.poll(identity, "op", deadline);
        // Release the controlled child before checking either assertion.
        std::fs::write(marker, b"exit").unwrap();
        while run.receipt().running {
            assert!(Instant::now() < deadline, "fixture did not exit");
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(accepted, RunStatus::Accepted);
        assert!(matches!(while_running, PolledStatus::Accepted));
        assert!(matches!(
            adapter.poll(identity, "op", deadline),
            PolledStatus::OutcomeUnknown
        ));
        assert!(matches!(
            adapter.poll(InstallationIdentity([2; 32]), "op", deadline),
            PolledStatus::Pending
        ));
    }
}
