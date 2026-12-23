use crate::contracts03::{Hash, Id, MAX_SAFE_INTEGER};
use serde::{Deserialize, Deserializer, Serialize};

pub const SCHEMA_VERSION: u8 = 1;
pub const TEXT_LIMIT: u32 = 64 * 1024;

#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TargetId {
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

impl TargetId {
    pub fn actions(self) -> &'static [ShareAction] {
        use ShareAction::*;
        match self {
            Self::Feishu | Self::Wechat | Self::Dingtalk | Self::Teams | Self::Slack => {
                &[MessageCompose]
            }
            Self::ClaudeCode | Self::Codex | Self::Workbuddy | Self::Pi => &[AgentDraft, AgentRun],
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ShareAction {
    MessageCompose,
    AgentDraft,
    AgentRun,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ShareErrorCode {
    IpcPayloadInvalid,
    OperationForbidden,
    OperationReused,
    OperationNotFound,
    PlanExpired,
    PlanUsed,
    ShareBusy,
    TargetNotInstalled,
    TargetChanged,
    TargetUnverified,
    WechatSharingUnavailable,
    TargetUnsupported,
    TargetLoginRequired,
    TargetPolicyRestricted,
    TargetProbeFailed,
    TargetProbeTimeout,
    TargetRejected,
    TargetExecutionFailed,
    ActionUnavailable,
    PreferenceChanged,
    PreferenceUnavailable,
    PayloadTooLarge,
    DocumentNotRegistered,
    RegistrationExpired,
    FileMissing,
    FileForbidden,
    FileReplaced,
    FileChanged,
    FileTooLarge,
    AttachmentUnavailable,
    Internal,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PayloadField {
    Message,
    Selection,
    Encoded,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ShareFailure {
    pub code: ShareErrorCode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub field: Option<PayloadField>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limit_bytes: Option<u32>,
}

impl From<ShareErrorCode> for ShareFailure {
    fn from(code: ShareErrorCode) -> Self {
        Self {
            code,
            field: None,
            limit_bytes: None,
        }
    }
}

impl ShareFailure {
    pub fn too_large(field: PayloadField, limit_bytes: u32) -> Self {
        Self {
            code: ShareErrorCode::PayloadTooLarge,
            field: Some(field),
            limit_bytes: Some(limit_bytes),
        }
    }

    pub fn file(code: &str) -> Self {
        use ShareErrorCode::*;
        match code {
            "DOCUMENT_NOT_REGISTERED" => DocumentNotRegistered,
            "REGISTRATION_EXPIRED" => RegistrationExpired,
            "FILE_NOT_FOUND" | "FILE_MISSING" => FileMissing,
            "FILE_REPLACED" => FileReplaced,
            "FILE_CHANGED" => FileChanged,
            "FILE_TOO_LARGE" => FileTooLarge,
            "PROBE_LIMIT" => ShareBusy,
            "SNAPSHOT_STORAGE" => AttachmentUnavailable,
            "INTERNAL" => Internal,
            _ => FileForbidden,
        }
        .into()
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DiscoverShareRequest {
    pub scan_id: Id,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PrepareShareRequest {
    pub target_id: TargetId,
    pub document_id: Hash,
    pub registration_id: Id,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SubmitShareRequest {
    pub plan_id: Id,
    pub operation_id: Id,
    pub action: ShareAction,
    pub message: String,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub selection: Option<String>,
    #[serde(
        default,
        deserialize_with = "present_revision",
        skip_serializing_if = "Option::is_none"
    )]
    pub preference_revision: Option<u64>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub source_base_version: Option<Id>,
}

fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

fn present_revision<'de, D: Deserializer<'de>>(d: D) -> Result<Option<u64>, D::Error> {
    let revision = u64::deserialize(d)?;
    if revision > MAX_SAFE_INTEGER {
        return Err(serde::de::Error::custom("unsafe revision"));
    }
    Ok(Some(revision))
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ShareStatusRequest {
    pub operation_id: Id,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ShareLimits {
    pub message_bytes: u32,
    pub selection_bytes: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub encoded_bytes: Option<u32>,
}

impl Default for ShareLimits {
    fn default() -> Self {
        Self {
            message_bytes: TEXT_LIMIT,
            selection_bytes: TEXT_LIMIT,
            encoded_bytes: None,
        }
    }
}

impl ShareLimits {
    pub fn check_text(self, value: &SubmitShareRequest) -> Result<(), ShareFailure> {
        for (field, length, limit) in [
            (
                PayloadField::Message,
                value.message.len(),
                self.message_bytes,
            ),
            (
                PayloadField::Selection,
                value.selection.as_ref().map_or(0, String::len),
                self.selection_bytes,
            ),
        ] {
            if length > limit as usize {
                return Err(ShareFailure::too_large(field, limit));
            }
        }
        if (value.action == ShareAction::AgentRun) != value.preference_revision.is_some() {
            return Err(ShareErrorCode::IpcPayloadInvalid.into());
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ReceiptKind {
    Handoff,
    Send,
    Task,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(tag = "availability", rename_all = "camelCase", deny_unknown_fields)]
pub enum ActionAvailability {
    Available {
        limits: ShareLimits,
        receipt: ReceiptKind,
        queryable: bool,
    },
    Unavailable {
        reason: ShareErrorCode,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ActionCapability {
    pub action: ShareAction,
    pub support: ActionAvailability,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ShareTarget {
    pub target_id: TargetId,
    pub actions: Vec<ActionCapability>,
    pub project_draft: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ShareDiscoveryFailure {
    pub target_id: TargetId,
    pub reason: ShareErrorCode,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ShareDiscovery {
    pub schema_version: u8,
    pub scan_id: Id,
    pub targets: Vec<ShareTarget>,
    pub failures: Vec<ShareDiscoveryFailure>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SharePlan {
    pub schema_version: u8,
    pub plan_id: Id,
    pub expires_in_ms: u32,
    pub target: ShareTarget,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_file_results: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(tag = "status", rename_all = "camelCase", deny_unknown_fields)]
pub enum ShareStatus {
    Preparing,
    Dispatching,
    AwaitingAttachment,
    Rejected { failure: ShareFailure },
    HandedOff,
    Accepted,
    Sent,
    Unknown,
    Finished {
        #[serde(skip_serializing_if = "Option::is_none")]
        reply: Option<String>,
        #[serde(rename = "codexThreadId", skip_serializing_if = "Option::is_none")]
        codex_thread_id: Option<uuid::Uuid>,
    },
    ExecutionFailed { failure: ShareFailure },
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareReceipt {
    pub schema_version: u8,
    pub operation_id: Id,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result_token: Option<Id>,
    #[serde(flatten)]
    pub status: ShareStatus,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ShareAgentResultRequest {
    pub result_token: Id,
}
