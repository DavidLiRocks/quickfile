use super::*;
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BulkFingerprint {
    pub size: Counter,
    pub modified_ms: f64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BulkDocument {
    pub id: Hash,
    pub registration_id: Id,
    pub file_ref: Id,
    pub display_name: String,
    pub display_path: String,
    pub kind: String,
    #[serde(deserialize_with = "required_option")]
    pub language: Option<String>,
    pub fingerprint: BulkFingerprint,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BulkSuccess {
    pub input_index: Counter,
    pub document: BulkDocument,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BulkFailure {
    pub input_index: Counter,
    pub error: ContractError,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BulkSegment {
    pub batch_id: Id,
    pub segment_index: Counter,
    pub global_input_offset: Counter,
    pub input_count: Counter,
    pub total_inputs: Counter,
    pub successes: Vec<BulkSuccess>,
    pub failures: Vec<BulkFailure>,
    pub done: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BulkAck {
    pub batch_id: Id,
    pub operation_id: Id,
    pub segment_index: Counter,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CancelBatch {
    pub batch_id: Id,
    pub operation_id: Id,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BatchTiming {
    pub clock_id: String,
    pub started_ns: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BulkProgress {
    pub batch_id: Id,
    pub sequence: Counter,
    pub total_inputs: Counter,
    pub accepted_count: Counter,
    pub failed_count: Counter,
    pub next_segment_index: Counter,
    pub status: String,
    pub origin: String,
    pub timing: BatchTiming,
}
impl BulkSegment {
    pub fn validate(&self) -> bool {
        let offset = self.global_input_offset.0;
        let total = self.total_inputs.0;
        let count = self.input_count.0;
        if total == 0
            || total > 10000
            || offset >= total
            || offset != self.segment_index.0 * 256
            || count != (total - offset).min(256)
            || self.done != (offset + count == total)
            || self.successes.len() + self.failures.len() != count as usize
        {
            return false;
        }
        let mut seen = std::collections::HashSet::new();
        if !self
            .successes
            .iter()
            .map(|x| x.input_index.0)
            .chain(self.failures.iter().map(|x| x.input_index.0))
            .all(|i| i < count && seen.insert(i))
        {
            return false;
        }
        self.failures.iter().all(|x| error_valid(&x.error))
            && self.successes.iter().all(|x| {
                let d = &x.document;
                let language = if d.kind == "code" {
                    d.language.as_deref().is_some_and(|l| {
                        [
                            "json",
                            "xml",
                            "javascript",
                            "jsx",
                            "typescript",
                            "tsx",
                            "css",
                            "python",
                            "go",
                        ]
                        .contains(&l)
                    })
                } else {
                    ["markdown", "html", "pdf", "text"].contains(&d.kind.as_str())
                        && d.language.is_none()
                };
                language
                    && !d.display_name.is_empty()
                    && d.display_name.encode_utf16().count() <= 1024
                    && !d.display_path.is_empty()
                    && d.display_path.encode_utf16().count() <= 8192
                    && d.fingerprint.modified_ms.is_finite()
                    && d.fingerprint.modified_ms >= 0.
            })
    }
}
impl BulkProgress {
    pub fn validate(&self) -> bool {
        self.total_inputs.0 <= 10000
            && self.accepted_count.0 + self.failed_count.0 <= self.total_inputs.0
            && self.next_segment_index.0 <= self.total_inputs.0.div_ceil(256)
            && ["active", "completed", "cancelled"].contains(&self.status.as_str())
            && (self.status != "completed"
                || self.accepted_count.0 + self.failed_count.0 == self.total_inputs.0)
            && ["picker", "finder", "explorer", "drop", "session", "link"].contains(&self.origin.as_str())
            && text_valid(&self.timing.clock_id)
            && !self.timing.started_ns.is_empty()
            && self.timing.started_ns.len() <= 24
            && self.timing.started_ns.bytes().all(|c| c.is_ascii_digit())
    }
}
