//! Read-only installation probes for the Share service. The service supplies the
//! worker deadline and converts these records to its public capability contract.

#[cfg(target_os = "macos")]
mod macos;
#[cfg(test)]
mod tests;
#[cfg(windows)]
mod windows;

use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, path::PathBuf, time::Instant};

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
    AttachmentAndTextUnavailable,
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
    let platform = windows::Windows;
    collect(&platform, target, deadline)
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
