//! Read-only installation probes for the Share service. The service supplies the
//! worker deadline and converts these records to its public capability contract.

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub(crate) use macos::{file_handoff, pi, wechat};
#[cfg(test)]
mod tests;
#[cfg(windows)]
mod windows;

use crate::share::{adapter, contracts};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, path::PathBuf, sync::Arc, time::Instant};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Target {
    Feishu,
    Wechat,
    Dingtalk,
    Teams,
    Slack,
    ClaudeCode,
    Codex,
    Workbuddy,
    Pi,
}

impl Target {
    fn id(self) -> contracts::TargetId {
        use contracts::TargetId;
        match self {
            Self::Feishu => TargetId::Feishu,
            Self::Wechat => TargetId::Wechat,
            Self::Dingtalk => TargetId::Dingtalk,
            Self::Teams => TargetId::Teams,
            Self::Slack => TargetId::Slack,
            Self::ClaudeCode => TargetId::ClaudeCode,
            Self::Codex => TargetId::Codex,
            Self::Workbuddy => TargetId::Workbuddy,
            Self::Pi => TargetId::Pi,
        }
    }

    pub(crate) const ALL: [Self; 9] = [
        Self::Feishu,
        Self::Wechat,
        Self::Dingtalk,
        Self::Teams,
        Self::Slack,
        Self::ClaudeCode,
        Self::Codex,
        Self::Workbuddy,
        Self::Pi,
    ];
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(crate) enum Route {
    Desktop,
    Cli,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Reason {
    IdentityUnverified,
    ProbeFailed,
    ProbeTimeout,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Capability {
    Unverified,
    #[cfg(target_os = "macos")]
    FileSharing,
    ProjectLocationProbed,
    RunProtocolProbed,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Capabilities {
    Message {
        compose: Capability,
    },
    Agent {
        draft: Capability,
        project: Capability,
        run: Capability,
    },
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Installation {
    pub(crate) route: Route,
    pub(crate) path: PathBuf,
    pub(crate) version: String,
    // Used only by the native service to bind a plan to the installation.
    pub(crate) identity: [u8; 32],
    pub(crate) capabilities: Capabilities,
}

impl Installation {
    fn new(
        route: Route,
        path: PathBuf,
        version: String,
        platform_identity: &[u8],
        capabilities: Capabilities,
    ) -> Self {
        let mut digest = Sha256::new();
        for field in [
            path.as_os_str().as_encoded_bytes(),
            version.as_bytes(),
            platform_identity,
        ] {
            digest.update((field.len() as u64).to_le_bytes());
            digest.update(field);
        }
        Self {
            route,
            path,
            version,
            identity: digest.finalize().into(),
            capabilities,
        }
    }
}

#[derive(Debug, Eq, PartialEq)]
pub(crate) enum Probe {
    Installed(Vec<Installation>),
    NotInstalled,
    Failed(Reason),
}

// Keeping this port synchronous lets the Share service bound concurrency across
// discover, prepare and submit with the same workers.
trait Platform {
    fn candidates(&self, target: Target, deadline: Instant) -> Result<Observations, Reason>;
}

type Observations = Vec<Result<Option<Installation>, Reason>>;

fn collect(platform: &impl Platform, target: Target, deadline: Instant) -> Probe {
    if Instant::now() >= deadline {
        return Probe::Failed(Reason::ProbeTimeout);
    }
    let observations = platform.candidates(target, deadline);
    if Instant::now() >= deadline {
        return Probe::Failed(Reason::ProbeTimeout);
    }

    let observations = match observations {
        Ok(observations) => observations,
        Err(reason) => return Probe::Failed(reason),
    };
    let mut installations = BTreeMap::new();
    let mut failure = None;
    for observation in observations {
        match observation {
            Ok(Some(installation)) => {
                installations.insert((installation.route, installation.identity), installation);
            }
            Ok(None) => (),
            Err(reason) => {
                failure.get_or_insert(reason);
            }
        }
    }
    if installations.is_empty() {
        return failure.map_or(Probe::NotInstalled, Probe::Failed);
    }
    Probe::Installed(installations.into_values().collect())
}

#[cfg(any(target_os = "macos", windows))]
pub(crate) fn probe(target: Target, deadline: Instant) -> Probe {
    #[cfg(target_os = "macos")]
    let platform = macos::Mac;
    #[cfg(windows)]
    let platform = windows::Windows::new();
    collect(&platform, target, deadline)
}

#[cfg(target_os = "macos")]
pub(crate) fn target_icon(id: contracts::TargetId) -> Option<String> {
    macos::target_icon(id)
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn target_icon(_: contracts::TargetId) -> Option<String> {
    None
}

struct DiscoveryOnly(Target, contracts::TargetId);

impl adapter::ShareAdapter for DiscoveryOnly {
    fn target_id(&self) -> contracts::TargetId {
        self.1
    }

    fn probe(&self, deadline: Instant) -> adapter::Probe {
        unavailable_candidate(self.1, probe(self.0, deadline))
    }

    fn encode(
        &self,
        _: &adapter::Candidate,
        _: adapter::ShareInput<'_>,
    ) -> Result<Box<dyn adapter::EncodedShare>, contracts::ShareFailure> {
        Err(contracts::ShareErrorCode::TargetUnverified.into())
    }
}

pub(crate) fn unavailable_candidate(id: contracts::TargetId, result: Probe) -> adapter::Probe {
    use contracts::{ActionAvailability, ActionCapability, ShareErrorCode, ShareTarget};
    match result {
        Probe::NotInstalled => adapter::Probe::NotInstalled,
        Probe::Failed(reason) => adapter::Probe::Failed(match reason {
            Reason::IdentityUnverified => ShareErrorCode::TargetUnverified,
            Reason::ProbeFailed => ShareErrorCode::TargetProbeFailed,
            Reason::ProbeTimeout => ShareErrorCode::TargetProbeTimeout,
        }),
        Probe::Installed(installs) => {
            let mut digest = Sha256::new();
            for install in installs {
                digest.update(install.identity);
            }
            let actions = id
                .actions()
                .iter()
                .map(|&action| ActionCapability {
                    action,
                    support: ActionAvailability::Unavailable {
                        reason: ShareErrorCode::TargetUnverified,
                    },
                })
                .collect();
            adapter::Probe::Installed(adapter::Candidate {
                identity: adapter::InstallationIdentity(digest.finalize().into()),
                target: ShareTarget {
                    target_id: id,
                    actions,
                    project_draft: false,
                },
            })
        }
    }
}

pub(crate) fn adapters(_app: &tauri::AppHandle) -> Vec<Arc<dyn adapter::ShareAdapter>> {
    Target::ALL
        .into_iter()
        .map(|target| {
            #[cfg(target_os = "macos")]
            {
                use crate::share_agent_run::adapter::{agent_run, Agent};
                match target {
                    Target::Feishu | Target::Teams => {
                        return file_handoff::adapter(_app.clone(), target)
                    }
                    Target::Wechat => return wechat::adapter(_app.clone()),
                    Target::Codex => return agent_run(Agent::Codex),
                    Target::ClaudeCode => return agent_run(Agent::Claude),
                    _ => (),
                }
            }
            let discovery: Arc<dyn adapter::ShareAdapter> =
                Arc::new(DiscoveryOnly(target, target.id()));
            #[cfg(target_os = "macos")]
            if target == Target::Pi {
                return crate::share_pi_draft::adapter(_app.clone());
            }
            discovery
        })
        .collect()
}

const AGENT_UNVERIFIED: Capabilities = Capabilities::Agent {
    draft: Capability::Unverified,
    project: Capability::Unverified,
    run: Capability::Unverified,
};

fn check_deadline(deadline: Instant) -> Result<(), Reason> {
    if Instant::now() >= deadline {
        Err(Reason::ProbeTimeout)
    } else {
        Ok(())
    }
}

#[cfg(target_os = "macos")]
fn existing_path(path: PathBuf) -> Result<Option<PathBuf>, Reason> {
    match path.canonicalize() {
        Ok(path) => Ok(Some(path)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(Reason::ProbeFailed),
    }
}
