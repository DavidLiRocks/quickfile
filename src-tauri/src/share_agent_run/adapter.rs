use super::{codex_command, CodexRun, RunStatus, VERIFIED_CODEX_VERSION};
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

type Runs = Arc<Mutex<HashMap<String, (InstallationIdentity, Arc<CodexRun>)>>>;
const RECEIPT_RETENTION: Duration = Duration::from_secs(15 * 60);
const MAX_RUNS: usize = 32;

struct CodexAdapter {
    discovery: Arc<dyn ShareAdapter>,
    runs: Runs,
}

pub(crate) fn codex(discovery: Arc<dyn ShareAdapter>) -> Arc<dyn ShareAdapter> {
    Arc::new(CodexAdapter {
        discovery,
        runs: Runs::default(),
    })
}

fn installed(deadline: Instant) -> Option<Installation> {
    let Discovery::Installed(installations) = share_discovery::probe(Target::Codex, deadline)
    else {
        return None;
    };
    let mut supported = installations.into_iter().filter(|install| {
        install.route == Route::Cli
            && install.version == VERIFIED_CODEX_VERSION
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

impl ShareAdapter for CodexAdapter {
    fn target_id(&self) -> TargetId {
        TargetId::Codex
    }

    fn probe(&self, deadline: Instant) -> Probe {
        let Some(install) = installed(deadline) else {
            return self.discovery.probe(deadline);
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
            identity: InstallationIdentity(install.identity),
            target: ShareTarget {
                target_id: TargetId::Codex,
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
        let prompt =
            encode_prompt(path, input.message, input.selection).map_err(|error| match error {
                PromptError::InvalidPath => ShareErrorCode::FileForbidden.into(),
                PromptError::TooLarge => {
                    ShareFailure::too_large(PayloadField::Encoded, MAX_PROMPT_BYTES)
                }
            })?;
        let parent = path
            .parent()
            .ok_or(ShareErrorCode::FileForbidden)?
            .to_path_buf();
        Ok(Box::new(CodexSubmission {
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
        match run.receipt().status {
            RunStatus::Accepted => PolledStatus::Accepted,
            RunStatus::Finished => PolledStatus::Finished,
            RunStatus::Failed => {
                PolledStatus::ExecutionFailed(ShareErrorCode::TargetExecutionFailed.into())
            }
            RunStatus::NotStarted => PolledStatus::Rejected(ShareErrorCode::TargetRejected.into()),
            RunStatus::Starting | RunStatus::Started | RunStatus::Unknown => PolledStatus::Pending,
        }
    }
}

struct CodexSubmission {
    identity: InstallationIdentity,
    operation_id: String,
    parent: PathBuf,
    prompt: Vec<u8>,
    runs: Runs,
}

impl EncodedShare for CodexSubmission {
    fn encoded_bytes(&self) -> usize {
        self.prompt.len()
    }

    fn dispatch(self: Box<Self>, deadline: Instant) -> DispatchResult {
        let Some(install) =
            installed(deadline).filter(|install| install.identity == self.identity.0)
        else {
            return DispatchResult::Rejected(ShareErrorCode::TargetChanged.into());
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
            let Ok(run) = CodexRun::start(
                codex_command(&install.path, &self.parent),
                self.prompt,
                deadline,
            ) else {
                return DispatchResult::Rejected(ShareErrorCode::TargetRejected.into());
            };
            runs.insert(self.operation_id, (self.identity, run.clone()));
            run
        };
        match run.wait_for_acceptance(deadline) {
            RunStatus::Accepted | RunStatus::Finished | RunStatus::Failed => {
                DispatchResult::Accepted
            }
            RunStatus::NotStarted => {
                DispatchResult::Rejected(ShareErrorCode::TargetRejected.into())
            }
            RunStatus::Starting | RunStatus::Started | RunStatus::Unknown => {
                DispatchResult::Unknown
            }
        }
    }
}
