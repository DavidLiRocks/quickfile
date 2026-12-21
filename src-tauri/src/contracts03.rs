//! 0.3 wire boundary only. Intentionally not registered as Tauri commands in M03-0.
use serde::{de::Error, Deserialize, Deserializer, Serialize};

#[path = "contracts03_bulk.rs"]
pub mod bulk;
pub const COMMANDS: [&str; 15] = [
    "read_app_settings",
    "write_app_settings",
    "set_active_watch",
    "get_active_watch_state",
    "probe_active_document",
    "adopt_document_probe",
    "release_document_probe",
    "get_document_probe_result",
    "transfer_text_baseline",
    "get_text_baseline_transfer_result",
    "get_open_batch_segment",
    "ack_open_batch_segment",
    "cancel_open_batch",
    "get_open_batch_state",
    "get_text_baseline_owner",
];
pub const MAX_TEXT: u64 = 5 * 1024 * 1024;
pub const MAX_HTML_EDIT: u64 = 50 * 1024 * 1024;
pub const MAX_HTML: u64 = 200 * 1024 * 1024;
pub const MAX_PDF: u64 = 100 * 1024 * 1024;
pub const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
// Explicit nullable fields must be present; absent and null have different wire meanings.
fn required_option<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    Option::<T>::deserialize(d)
}
fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<T>, D::Error> {
    Ok(Some(T::deserialize(d)?))
}
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Id(pub String);
impl<'de> Deserialize<'de> for Id {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let v = String::deserialize(d)?;
        let b = v.as_bytes();
        if b.len() != 36
            || b.iter().enumerate().any(|(i, c)| {
                if [8, 13, 18, 23].contains(&i) {
                    *c != b'-'
                } else {
                    !c.is_ascii_digit() && !(b'a'..=b'f').contains(c)
                }
            })
            || b[14] != b'4'
            || !b"89ab".contains(&b[19])
        {
            return Err(D::Error::custom("UUID v4 required"));
        }
        Ok(Self(v))
    }
}
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Hash(pub String);
impl<'de> Deserialize<'de> for Hash {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let v = String::deserialize(d)?;
        if v.len() != 64
            || !v
                .bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
        {
            return Err(D::Error::custom("SHA256 required"));
        }
        Ok(Self(v))
    }
}
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Counter(pub u64);
impl<'de> Deserialize<'de> for Counter {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let v = u64::deserialize(d)?;
        if v > MAX_SAFE_INTEGER {
            return Err(D::Error::custom("JS safe integer required"));
        }
        Ok(Self(v))
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum Theme {
    #[serde(rename = "auto")]
    Auto,
    #[serde(rename = "light")]
    Light,
    #[serde(rename = "dark")]
    Dark,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum Locale {
    #[serde(rename = "auto")]
    Auto,
    #[serde(rename = "en")]
    En,
    #[serde(rename = "zh-Hans")]
    ZhHans,
    #[serde(rename = "zh-Hant")]
    ZhHant,
    #[serde(rename = "ja")]
    Ja,
    #[serde(rename = "ko")]
    Ko,
    #[serde(rename = "de")]
    De,
    #[serde(rename = "fr")]
    Fr,
    #[serde(rename = "es")]
    Es,
    #[serde(rename = "pt-BR")]
    PtBr,
    #[serde(rename = "it")]
    It,
    #[serde(rename = "ru")]
    Ru,
    #[serde(rename = "ar")]
    Ar,
    #[serde(rename = "hi")]
    Hi,
    #[serde(rename = "id")]
    Id,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase", deny_unknown_fields)]
pub enum SplitPreference {
    Minimum {},
    Ratio {
        #[serde(rename = "sourceRatio")]
        source_ratio: f64,
    },
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SettingsValue {
    pub schema_version: u8,
    pub theme: Theme,
    pub locale: Locale,
    pub split: SplitPreference,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AppSettingsV1 {
    pub schema_version: u8,
    pub revision: Counter,
    pub theme: Theme,
    pub locale: Locale,
    pub split: SplitPreference,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WriteSettingsRequest {
    pub operation_id: Id,
    pub expected_revision: Counter,
    pub value: SettingsValue,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ActiveBinding {
    pub document_id: Hash,
    pub registration_id: Id,
    pub activation_epoch: Counter,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WatchHandle {
    pub document_id: Hash,
    pub registration_id: Id,
    pub activation_epoch: Counter,
    pub watch_id: Id,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetActiveWatchRequest {
    pub operation_id: Id,
    pub activation_epoch: Counter,
    #[serde(deserialize_with = "required_option")]
    pub expected: Option<WatchHandle>,
    #[serde(deserialize_with = "required_option")]
    pub binding: Option<ActiveBinding>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WatchState {
    Watching,
    Unavailable,
    Stopped,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Hint {
    Changed,
    Missing,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WatchSnapshot {
    pub binding: WatchHandle,
    pub sequence: Counter,
    pub state: WatchState,
    #[serde(deserialize_with = "required_option")]
    pub latest_hint: Option<Hint>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WatchControlState {
    pub activation_epoch: Counter,
    #[serde(deserialize_with = "required_option")]
    pub snapshot: Option<WatchSnapshot>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SetWatchStatus {
    Applied,
    Stale,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetWatchResult {
    pub operation_id: Id,
    pub status: SetWatchStatus,
    pub control: WatchControlState,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FileChangeHint {
    pub binding: WatchHandle,
    pub sequence: Counter,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProbeRequest {
    pub handle: WatchHandle,
    #[serde(deserialize_with = "required_option")]
    pub displayed_disk_revision: Option<Id>,
    pub force_candidate: bool,
    pub request_id: Id,
    pub generation: Counter,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LeaseKind {
    Text,
    Pdf,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProbeLease {
    pub kind: LeaseKind,
    pub read_token: Id,
    #[serde(deserialize_with = "required_option")]
    pub base_version: Option<Id>,
    pub generation: Counter,
    pub byte_length: Counter,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    pub writable: Option<bool>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Scope {
    Document,
    Resource,
    Diagram,
    Session,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ErrorDetail {
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub limit: Option<Counter>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub actual: Option<Counter>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub resource_label: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub resource_reason: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub resource_base: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ContractError {
    pub code: String,
    pub scope: Scope,
    pub message_key: String,
    pub retryable: bool,
    pub operation_id: String,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub detail: Option<ErrorDetail>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SettingsReadResult {
    pub value: AppSettingsV1,
    pub writable: bool,
    pub diagnostics: Vec<ContractError>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase", deny_unknown_fields)]
pub enum ProbeResult {
    Unchanged {
        stamp: WatchHandle,
        #[serde(rename = "diskRevision")]
        disk_revision: Id,
        #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
        writable: Option<bool>,
    },
    Candidate {
        stamp: WatchHandle,
        #[serde(rename = "probeToken")]
        probe_token: Id,
        #[serde(rename = "diskRevision")]
        disk_revision: Id,
        #[serde(rename = "identityChanged")]
        identity_changed: bool,
        #[serde(rename = "contentSha256")]
        content_sha256: Hash,
        #[serde(rename = "expiresInMs")]
        expires_in_ms: Counter,
        lease: ProbeLease,
    },
    Unavailable {
        stamp: WatchHandle,
        error: ContractError,
    },
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BaselineTransfer {
    pub base_version: Id,
    pub previous_registration_id: Id,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AdoptProbeRequest {
    pub operation_id: Id,
    pub expected: WatchHandle,
    pub probe_token: Id,
    pub disk_revision: Id,
    pub observed_sequence: Counter,
    #[serde(deserialize_with = "required_option")]
    pub transfer_baseline: Option<BaselineTransfer>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AdoptProbeResult {
    pub previous: WatchHandle,
    pub binding: WatchHandle,
    pub probe_token: Id,
    pub disk_revision: Id,
    pub lease: ProbeLease,
    #[serde(deserialize_with = "required_option")]
    pub transferred_baseline: Option<Id>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReleaseProbeRequest {
    pub operation_id: Id,
    pub document_id: Hash,
    pub probe_token: Id,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BaselineOwnerQuery {
    pub document_id: Hash,
    pub base_version: Id,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BaselineOwnerState {
    pub document_id: Hash,
    pub base_version: Id,
    #[serde(deserialize_with = "required_option")]
    pub owner_registration_id: Option<Id>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OperationQuery {
    pub operation_id: Id,
    pub document_id: Hash,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase", deny_unknown_fields)]
pub enum ProbeOperationResult {
    Unknown {
        #[serde(rename = "operationId")]
        operation_id: Id,
        #[serde(rename = "documentId")]
        document_id: Hash,
    },
    Pending {
        #[serde(rename = "operationId")]
        operation_id: Id,
        #[serde(rename = "documentId")]
        document_id: Hash,
    },
    Adopted {
        #[serde(rename = "operationId")]
        operation_id: Id,
        #[serde(rename = "documentId")]
        document_id: Hash,
        result: AdoptProbeResult,
    },
    Released {
        #[serde(rename = "operationId")]
        operation_id: Id,
        #[serde(rename = "documentId")]
        document_id: Hash,
        #[serde(rename = "probeToken")]
        probe_token: Id,
    },
    Failed {
        #[serde(rename = "operationId")]
        operation_id: Id,
        #[serde(rename = "documentId")]
        document_id: Hash,
        error: ContractError,
    },
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TransferBaselineRequest {
    pub operation_id: Id,
    pub document_id: Hash,
    pub registration_id: Id,
    pub previous_registration_id: Id,
    pub base_version: Id,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase", deny_unknown_fields)]
pub enum TransferBaselineResult {
    Unknown {
        #[serde(rename = "operationId")]
        operation_id: Id,
        #[serde(rename = "documentId")]
        document_id: Hash,
    },
    Pending {
        #[serde(rename = "operationId")]
        operation_id: Id,
        #[serde(rename = "documentId")]
        document_id: Hash,
    },
    Transferred {
        #[serde(rename = "operationId")]
        operation_id: Id,
        #[serde(rename = "documentId")]
        document_id: Hash,
        #[serde(rename = "registrationId")]
        registration_id: Id,
        #[serde(rename = "previousRegistrationId")]
        previous_registration_id: Id,
        #[serde(rename = "baseVersion")]
        base_version: Id,
    },
    Failed {
        #[serde(rename = "operationId")]
        operation_id: Id,
        #[serde(rename = "documentId")]
        document_id: Hash,
        error: ContractError,
    },
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BufferVersion {
    pub document_id: Hash,
    pub revision: Counter,
    pub base_version: Id,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReloadGuard {
    pub binding: WatchHandle,
    pub request_id: Id,
    pub observed_sequence: Counter,
    #[serde(deserialize_with = "required_option")]
    pub expected_buffer: Option<BufferVersion>,
    pub captured_disk_revision: Id,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReplacementGrant {
    pub document_id: Hash,
    pub registration_id: Id,
    pub conflict_token: Id,
    pub base_version: Id,
    pub disk_revision: Id,
    pub single_use: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MigrationPhase {
    Validated,
    Staged,
    Publishing,
    Committed,
    NeedsChoice,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Initialization {
    Absent,
    Existing,
    Migration,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MigrationBoundary {
    pub schema_version: u8,
    pub transaction_id: Id,
    pub session_schema_version: u8,
    pub phase: MigrationPhase,
    pub source_digest: Hash,
    pub initialization: Initialization,
    pub settings: AppSettingsV1,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    content = "value",
    rename_all = "camelCase",
    deny_unknown_fields
)]
pub enum Contract {
    BulkSegment(bulk::BulkSegment),
    BulkAck(bulk::BulkAck),
    CancelBatch(bulk::CancelBatch),
    BulkProgress(bulk::BulkProgress),
    Settings(AppSettingsV1),
    WriteSettings(WriteSettingsRequest),
    SettingsRead(SettingsReadResult),
    Binding(ActiveBinding),
    Watch(WatchSnapshot),
    WatchControl(WatchControlState),
    SetWatchResult(SetWatchResult),
    Hint(FileChangeHint),
    SetWatch(SetActiveWatchRequest),
    ProbeRequest(ProbeRequest),
    Probe(ProbeResult),
    Adopt(AdoptProbeRequest),
    Adopted(AdoptProbeResult),
    Release(ReleaseProbeRequest),
    ReloadGuard(ReloadGuard),
    ReplacementGrant(ReplacementGrant),
    Migration(MigrationBoundary),
    Error(ContractError),
    BaselineOwnerQuery(BaselineOwnerQuery),
    BaselineOwner(BaselineOwnerState),
    OperationQuery(OperationQuery),
    ProbeOperation(ProbeOperationResult),
    TransferBaseline(TransferBaselineRequest),
    BaselineOperation(TransferBaselineResult),
}
fn split_valid(v: &SplitPreference) -> bool {
    match v {
        SplitPreference::Minimum {} => true,
        SplitPreference::Ratio { source_ratio } => {
            source_ratio.is_finite() && *source_ratio > 0. && *source_ratio < 1.
        }
    }
}
fn settings_valid(v: &AppSettingsV1) -> bool {
    v.schema_version == 1 && split_valid(&v.split)
}
fn lease_valid(v: &ProbeLease) -> bool {
    match v.kind {
        LeaseKind::Text => {
            let limit = match v.writable {
                Some(false) => MAX_HTML,
                Some(true) => MAX_HTML_EDIT,
                None => MAX_TEXT,
            };
            v.base_version.is_some() && v.byte_length.0 <= limit
        }
        LeaseKind::Pdf => v.base_version.is_none() && v.writable.is_none() && v.byte_length.0 <= MAX_PDF,
    }
}
fn text_valid(v: &str) -> bool {
    !v.is_empty() && v.encode_utf16().count() <= 512
}
fn error_valid(v: &ContractError) -> bool {
    [&v.code, &v.message_key, &v.operation_id]
        .iter()
        .all(|s| text_valid(s))
        && v.detail.as_ref().is_none_or(|d| {
            [&d.resource_label, &d.resource_reason, &d.resource_base]
                .iter()
                .all(|s| s.as_ref().is_none_or(|s| text_valid(s)))
        })
}
impl Contract {
    pub fn validate(&self) -> bool {
        match self {
            Self::BulkSegment(v) => v.validate(),
            Self::BulkAck(v) => v.segment_index.0 < 40,
            Self::BulkProgress(v) => v.validate(),
            Self::SetWatch(v) => v
                .binding
                .as_ref()
                .is_none_or(|b| b.activation_epoch == v.activation_epoch && v.expected.is_none()),
            Self::Settings(v) => settings_valid(v),
            Self::WriteSettings(v) => v.value.schema_version == 1 && split_valid(&v.value.split),
            Self::SettingsRead(v) => {
                settings_valid(&v.value)
                    && v.diagnostics.len() <= 32
                    && v.diagnostics.iter().all(error_valid)
            }
            Self::Probe(ProbeResult::Candidate {
                lease,
                expires_in_ms,
                ..
            }) => lease_valid(lease) && expires_in_ms.0 <= 30_000,
            Self::Probe(ProbeResult::Unavailable { error, .. }) => error_valid(error),
            Self::Adopt(v) => v
                .transfer_baseline
                .as_ref()
                .is_none_or(|b| b.previous_registration_id == v.expected.registration_id),
            Self::Adopted(v) => {
                lease_valid(&v.lease)
                    && v.previous.document_id == v.binding.document_id
                    && v.previous.activation_epoch == v.binding.activation_epoch
            }
            Self::ReloadGuard(v) => v
                .expected_buffer
                .as_ref()
                .is_none_or(|b| b.document_id == v.binding.document_id),
            Self::ReplacementGrant(v) => v.single_use,
            Self::Migration(v) => {
                v.schema_version == 1
                    && v.session_schema_version == 2
                    && settings_valid(&v.settings)
            }
            Self::Error(v) => error_valid(v),
            Self::ProbeOperation(ProbeOperationResult::Adopted {
                result,
                document_id,
                ..
            }) => {
                Self::Adopted(result.clone()).validate()
                    && *document_id == result.binding.document_id
            }
            Self::ProbeOperation(ProbeOperationResult::Failed { error, .. })
            | Self::BaselineOperation(TransferBaselineResult::Failed { error, .. }) => {
                error_valid(error)
            }
            _ => true,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn wire_equal(a: &serde_json::Value, b: &serde_json::Value) -> bool {
        use serde_json::Value;
        match (a, b) {
            (Value::Number(a), Value::Number(b)) => a.as_f64() == b.as_f64(),
            (Value::Array(a), Value::Array(b)) => {
                a.len() == b.len() && a.iter().zip(b).all(|(a, b)| wire_equal(a, b))
            }
            (Value::Object(a), Value::Object(b)) => {
                a.len() == b.len()
                    && a.iter()
                        .all(|(k, v)| b.get(k).is_some_and(|x| wire_equal(v, x)))
            }
            _ => a == b,
        }
    }
    #[test]
    fn shared_fixtures_and_rust_serialization_agree() {
        let rows: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../../tests/m03-0/fixtures/contracts.json"))
                .unwrap();
        let mut accepted = 0;
        for row in &rows {
            let payload = serde_json::json!({"kind": row["kind"], "value": row["value"]});
            let decoded = serde_json::from_value::<Contract>(payload);
            let valid = decoded.as_ref().is_ok_and(Contract::validate);
            assert_eq!(
                valid,
                row["valid"].as_bool().unwrap(),
                "{}: {:?}",
                row["id"],
                decoded
            );
            if valid {
                accepted += 1;
                let encoded = serde_json::to_value(decoded.unwrap()).unwrap();
                assert!(
                    wire_equal(&encoded["value"], &row["value"]),
                    "JSON numeric/value round trip {}",
                    row["id"]
                );
            }
        }
        assert!(accepted >= 20);
        println!(
            "{} shared cases, {} accepted round trips",
            rows.len(),
            accepted
        );
    }
}
