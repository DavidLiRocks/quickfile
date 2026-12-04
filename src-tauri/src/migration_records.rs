use super::{fsio::Stamp, Issue, Result, TARGETS};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum Origin {
    Migration,
    Existing,
    Fresh,
    NewSession,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum Phase {
    Validated,
    Staged,
    Publishing,
    Committed,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct FileRecord {
    pub name: String,
    pub sha256: String,
    pub bytes: usize,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Journal {
    pub schema_version: u8,
    pub transaction_id: String,
    pub origin: Origin,
    pub source_digest: String,
    pub sources: Vec<FileRecord>,
    pub targets: Vec<FileRecord>,
    pub phase: Phase,
    pub published: usize,
    pub migration_at: f64,
    pub fresh_salt: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Initialization {
    pub schema_version: u8,
    pub transaction_id: String,
    pub source: Origin,
    pub files: Vec<FileRecord>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ArchiveEntry {
    pub name: String,
    pub stamp: Stamp,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum RecoveryPurpose {
    NewSession,
    RetryMigration,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct FreshChoice {
    pub schema_version: u8,
    pub purpose: RecoveryPurpose,
    pub transaction_id: String,
    pub archived: bool,
    pub files: Vec<ArchiveEntry>,
}

pub(super) fn sha(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(bytes))
}
pub(super) fn encode<T: Serialize>(value: &T) -> Result<Vec<u8>> {
    serde_json::to_vec(value).map_err(|_| Issue::new("MIGRATION_CORRUPT", "serialize", true))
}
pub(super) fn hash(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}
fn uuid(value: &str) -> bool {
    uuid::Uuid::parse_str(value)
        .is_ok_and(|id| id.get_version_num() == 4 && id.to_string() == value)
}
fn records_valid(files: &[FileRecord]) -> bool {
    files.len() == 3
        && files
            .iter()
            .zip(TARGETS)
            .all(|(f, name)| f.name == name && hash(&f.sha256) && f.bytes <= super::SESSION_LIMIT)
        && files[0].bytes == 32
        && files[2].bytes <= super::SETTINGS_LIMIT
}
pub(super) fn decode_journal(bytes: &[u8]) -> Result<Journal> {
    let value: Journal = decode(bytes)?;
    if !uuid(&value.transaction_id)
        || !hash(&value.source_digest)
        || !records_valid(&value.targets)
        || value.published > 3
        || !value.migration_at.is_finite()
        || value.migration_at < 0.0
        || value.sources.len() > 3
        || value.sources.iter().any(|f| {
            ![
                "identity-salt-v1",
                "session-v1.json",
                "session-v2.json",
                "settings-v1.json",
            ]
            .contains(&f.name.as_str())
                || !hash(&f.sha256)
                || f.bytes > super::SESSION_LIMIT
        })
    {
        return Err(Issue::new("MIGRATION_CORRUPT", "journal-validate", true));
    }
    let unique: std::collections::HashSet<_> = value.sources.iter().map(|f| &f.name).collect();
    if (matches!(value.phase, Phase::Validated | Phase::Staged) && value.published != 0)
        || (value.phase == Phase::Committed && value.published != 3)
        || unique.len() != value.sources.len()
        || sha(&encode(&value.sources)?) != value.source_digest
        || (matches!(value.origin, Origin::Fresh | Origin::NewSession)
            && (value.fresh_salt.as_deref().is_none_or(|s| !hash(s)) || !value.sources.is_empty()))
        || (matches!(value.origin, Origin::Migration | Origin::Existing)
            && (value.fresh_salt.is_some()
                || !value.sources.iter().any(|f| f.name == "identity-salt-v1")
                || !value
                    .sources
                    .iter()
                    .any(|f| f.name == "session-v1.json" || f.name == "session-v2.json")))
    {
        return Err(Issue::new("MIGRATION_CORRUPT", "journal-validate", true));
    }
    Ok(value)
}
pub(super) fn decode_initialization(bytes: &[u8]) -> Result<Initialization> {
    let value: Initialization = decode(bytes)?;
    if !uuid(&value.transaction_id) || !records_valid(&value.files) {
        return Err(Issue::new(
            "MIGRATION_CORRUPT",
            "initialization-validate",
            true,
        ));
    }
    Ok(value)
}
pub(super) fn decode_choice(bytes: &[u8]) -> Result<FreshChoice> {
    let value: FreshChoice = decode(bytes)?;
    let names: std::collections::HashSet<_> = value.files.iter().map(|f| &f.name).collect();
    if !uuid(&value.transaction_id)
        || value.files.len() > super::RECOVERY_FILES.len()
        || names.len() != value.files.len()
        || value
            .files
            .iter()
            .any(|f| !super::RECOVERY_FILES.contains(&f.name.as_str()))
    {
        return Err(Issue::new("MIGRATION_CORRUPT", "choice-validate", false));
    }
    Ok(value)
}
fn decode<T: serde::de::DeserializeOwned>(bytes: &[u8]) -> Result<T> {
    let value: Value = serde_json::from_slice(bytes)
        .map_err(|_| Issue::new("MIGRATION_CORRUPT", "control-json", true))?;
    if value.get("schemaVersion").and_then(Value::as_u64) != Some(1) {
        return Err(Issue::new("MIGRATION_VERSION", "control-version", true));
    }
    serde_json::from_value(value)
        .map_err(|_| Issue::new("MIGRATION_CORRUPT", "control-shape", true))
}
fn decimal(value: &str, max: u64) -> bool {
    !value.is_empty()
        && value.bytes().all(|c| c.is_ascii_digit())
        && value.parse::<u64>().is_ok_and(|v| v <= max)
}
fn fingerprint(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 7
        && value
            .bytes()
            .all(|c| c.is_ascii_digit() || c.is_ascii_lowercase())
        && u32::from_str_radix(value, 36).is_ok()
}
fn markdown_block(value: &str) -> Option<String> {
    let suffix = value.strip_prefix("ff-md-")?;
    let parts: Vec<_> = suffix.split('-').collect();
    if ![3, 5].contains(&parts.len())
        || ![
            "heading",
            "paragraph",
            "list",
            "table",
            "code",
            "diagram",
            "html",
            "image",
            "other",
        ]
        .contains(&parts[0])
        || !fingerprint(parts[1])
        || !decimal(parts[2], 50_000)
        || (parts.len() == 5 && (parts[3] != "part" || !decimal(parts[4], 50_000)))
    {
        return None;
    }
    Some(format!("qf-md-{suffix}"))
}
fn markdown_anchor(value: &str) -> Option<String> {
    if let Some(suffix) = value.strip_prefix("ff-md-gap:") {
        let parts: Vec<_> = suffix.split(':').collect();
        if parts.len() != 2 || parts.iter().all(|p| p.is_empty()) {
            return None;
        }
        let mut edges = Vec::new();
        for part in parts {
            edges.push(if part.is_empty() {
                String::new()
            } else {
                markdown_block(part)?
            });
        }
        return Some(format!("qf-md-gap:{}:{}", edges[0], edges[1]));
    }
    markdown_block(value)
}
fn html_anchor(value: &str) -> Option<String> {
    let suffix = value.strip_prefix("ff-")?;
    let parts: Vec<_> = suffix.split('-').collect();
    if parts.len() != 3
        || !decimal(parts[2], 100_000)
        || parts[2] == "0"
        || !(parts[0] == "a" && fingerprint(parts[1])
            || parts[0] == "b" && decimal(parts[1], 100_000) && parts[1] != "0")
    {
        return None;
    }
    Some(format!("qf-{suffix}"))
}
// Only the two already-validated, application-generated anchor fields. Paths,
// labels, user headings, code, URLs and every other JSON string are unchanged.
pub(super) fn convert_anchors(bytes: &[u8]) -> Result<Vec<u8>> {
    let mut value: Value = serde_json::from_slice(bytes)
        .map_err(|_| Issue::new("SESSION_CORRUPT", "anchors", true))?;
    for doc in value["documents"]
        .as_array_mut()
        .ok_or_else(|| Issue::new("SESSION_CORRUPT", "anchors", true))?
    {
        let kind = doc["kind"].as_str().unwrap_or("");
        let field = match kind {
            "markdown" => "preview",
            "html" => "anchor",
            _ => continue,
        };
        let old = doc["viewState"][field]["id"].as_str();
        if let Some(replacement) = old.and_then(if kind == "markdown" {
            markdown_anchor
        } else {
            html_anchor
        }) {
            doc["viewState"][field]["id"] = Value::String(replacement);
        }
    }
    encode(&value)
}
pub(super) fn default_settings() -> Result<Vec<u8>> {
    use crate::contracts03::{AppSettingsV1, Counter, Locale, SplitPreference, Theme};
    encode(&AppSettingsV1 {
        schema_version: 1,
        revision: Counter(0),
        theme: Theme::Auto,
        locale: Locale::Auto,
        split: SplitPreference::Minimum {},
    })
}
