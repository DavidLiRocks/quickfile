//! Additive main-only lifecycle port. Does not change the M0 batch DTOs.
use crate::contracts03::{Counter, Id};
use serde::{Deserialize, Serialize};
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RetireOpenBatch {
    pub batch_id: Id,
    pub operation_id: Id,
    pub published_through: i64,
    pub committed_revision: Counter,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RetireReply {
    pub batch_id: Id,
    pub operation_id: Id,
    pub retired: bool,
}
