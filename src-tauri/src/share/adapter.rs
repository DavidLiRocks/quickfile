// Adapter implementations are added as each target passes #79.
#![allow(dead_code)]

use super::{agent_task::AgentTask, contracts::*};
use crate::immutable_snapshot::{ImmutableSnapshot, SnapshotError};
use std::{ffi::OsString, sync::Arc, time::Instant};

/// Native-only fingerprint of the resolved installation and handoff route.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct InstallationIdentity(pub [u8; 32]);

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Candidate {
    pub identity: InstallationIdentity,
    pub target: ShareTarget,
}

pub(crate) enum Probe {
    Installed(Candidate),
    NotInstalled,
    Failed(ShareErrorCode),
}

pub(crate) struct MessageAttachment {
    pub file_name: OsString,
    snapshot: ImmutableSnapshot,
}

impl MessageAttachment {
    pub(crate) fn new(file_name: OsString, snapshot: ImmutableSnapshot) -> Self {
        Self {
            file_name,
            snapshot,
        }
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn stage_file(
        &self,
    ) -> Result<(tempfile::TempDir, std::path::PathBuf), ShareFailure> {
        use std::os::unix::fs::PermissionsExt;
        let name = std::path::Path::new(&self.file_name);
        if name.file_name() != Some(self.file_name.as_os_str()) {
            return Err(ShareErrorCode::AttachmentUnavailable.into());
        }
        let directory = tempfile::Builder::new()
            .prefix("quickfile-share-")
            .permissions(std::fs::Permissions::from_mode(0o700))
            .tempdir()
            .map_err(|_| ShareErrorCode::AttachmentUnavailable)?;
        let path = directory.path().join(name);
        copy_snapshot(&self.snapshot, &path)?;
        Ok((directory, path))
    }

    pub fn byte_length(&self) -> u64 {
        self.snapshot.byte_length()
    }

    pub fn read_range(&self, offset: u64, length: u64) -> Result<Vec<u8>, SnapshotError> {
        self.snapshot.read_range(offset, length)
    }
}

pub(super) fn copy_snapshot(
    snapshot: &ImmutableSnapshot,
    path: &std::path::Path,
) -> Result<(), ShareFailure> {
    use crate::native_fs;
    use std::io::Write;
    let mut destination = native_fs::private_options()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|_| ShareErrorCode::AttachmentUnavailable)?;
    let mut offset = 0;
    while offset < snapshot.byte_length() {
        let length = (snapshot.byte_length() - offset).min(crate::immutable_snapshot::CHUNK as u64);
        let bytes = snapshot
            .read_range(offset, length)
            .map_err(|e| ShareFailure::file(e.0))?;
        destination
            .write_all(&bytes)
            .map_err(|_| ShareErrorCode::AttachmentUnavailable)?;
        offset += length;
    }
    Ok(())
}

pub(crate) enum ShareResource {
    Message(Arc<MessageAttachment>),
    Agent(Arc<AgentTask>),
}

pub(crate) struct ShareInput<'a> {
    pub operation_id: &'a str,
    pub action: ShareAction,
    pub message: &'a str,
    pub selection: Option<&'a str>,
    pub resource: &'a ShareResource,
}

#[cfg(target_os = "macos")]
pub(crate) const FILE_ONLY: ActionAvailability = ActionAvailability::Available {
    limits: ShareLimits {
        message_bytes: 0,
        selection_bytes: 0,
        encoded_bytes: None,
    },
    receipt: ReceiptKind::Handoff,
    queryable: false,
};

#[cfg(target_os = "macos")]
impl ShareInput<'_> {
    pub(crate) fn stage_file_only(
        &self,
    ) -> Result<(tempfile::TempDir, std::path::PathBuf), ShareFailure> {
        let ShareResource::Message(attachment) = self.resource else {
            return Err(ShareErrorCode::ActionUnavailable.into());
        };
        if self.action != ShareAction::MessageCompose
            || !self.message.is_empty()
            || self.selection.is_some()
        {
            return Err(ShareErrorCode::IpcPayloadInvalid.into());
        }
        attachment.stage_file()
    }
}

/// Encoded, target-owned input. Only dispatch may open a target or submit data.
pub(crate) trait EncodedShare: Send {
    fn encoded_bytes(&self) -> usize;
    fn dispatch(self: Box<Self>, deadline: Instant) -> DispatchResult;
}

// Only the native card can resolve this local, single-use receipt. It
// carries no file, conversation or account information.
pub(crate) type AttachmentReceipt = Arc<std::sync::OnceLock<AttachmentOutcome>>;

#[derive(Debug)]
pub(crate) enum AttachmentOutcome {
    Confirmed,
    Unconfirmed,
}

pub(crate) enum DispatchResult {
    AwaitingAttachment(AttachmentReceipt),
    Rejected(ShareFailure),
    HandedOff,
    AgentDraft(Arc<AgentTask>),
    Accepted,
    AgentRun {
        accepted: bool,
        receipt: Arc<dyn AgentRunReceipt>,
    },
    Sent,
    Unknown,
}

pub(crate) enum AgentRunCompletion {
    Finished {
        reply: Option<String>,
        result: Option<Arc<str>>,
        codex_thread_id: Option<uuid::Uuid>,
    },
    Failed(ShareFailure),
    Rejected(ShareFailure),
}

/// An in-process receipt for the exact admitted run. The service claims its
/// terminal completion once. This never waits on the target.
pub(crate) trait AgentRunReceipt: Send + Sync {
    fn completion(&self) -> Option<(AgentRunCompletion, Instant)>;
}

pub(crate) enum PolledStatus {
    Pending,
    OutcomeUnknown,
    Rejected(ShareFailure),
    HandedOff,
    Accepted,
    Sent,
    Finished(Option<String>),
    ExecutionFailed(ShareFailure),
}

/// Compiled-in ports. Probe and encode use no vendor side effects; dispatch
/// must use the same verified installation and recheck it at the OS boundary.
/// A deadline after a possible handoff yields Unknown. Poll is read-only and
/// must query the exact installation/operation even if the app changed later.
pub(crate) trait ShareAdapter: Send + Sync {
    fn target_id(&self) -> TargetId;
    fn probe(&self, deadline: Instant) -> Probe;
    fn encode(
        &self,
        candidate: &Candidate,
        input: ShareInput<'_>,
    ) -> Result<Box<dyn EncodedShare>, ShareFailure>;

    fn poll(
        &self,
        _identity: InstallationIdentity,
        _operation_id: &str,
        _deadline: Instant,
    ) -> PolledStatus {
        PolledStatus::Pending
    }
}

/// Invoke the callback while holding the effective settings read/commit guard.
/// Exactly one callback is required, including when effective state is unknown.
pub(crate) trait SharePreference: Send + Sync {
    fn with_effective(&self, check: &mut dyn FnMut(Option<EffectiveSharePreference>));
}

#[derive(Clone, Copy)]
pub(crate) struct EffectiveSharePreference {
    pub enabled: bool,
    pub revision: u64,
    pub execute_immediately: bool,
}

pub(crate) struct SettingsSharePreference(pub tauri::AppHandle);

impl SharePreference for SettingsSharePreference {
    fn with_effective(&self, check: &mut dyn FnMut(Option<EffectiveSharePreference>)) {
        use tauri::Manager;

        let store = self.0.state::<crate::settings::SettingsStore>();
        if store.with_share_preferences(|value| {
            check(Some(EffectiveSharePreference {
                enabled: value.enabled,
                revision: value.revision,
                execute_immediately: value.execute_immediately,
            }));
            Ok(())
        }).is_err() {
            check(None);
        }
    }
}
