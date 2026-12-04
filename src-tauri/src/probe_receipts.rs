//! Process/window-session operation journal. Store it in the same native state
//! and lifecycle gate as registration/baseline mutation. No IO in commit closures.
//! A reserved entry guarantees terminal capacity before any ownership mutation.
use crate::contracts03::*;
use serde::{de::DeserializeOwned, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant},
};

pub const CAPACITY: usize = 512;
const TERMINAL_TTL: Duration = Duration::from_secs(300);
type Result<T> = std::result::Result<T, ReceiptError>;
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReceiptError(pub &'static str);
#[derive(Clone, Copy, PartialEq, Eq)]
enum Family {
    Probe,
    Transfer,
}
enum Outcome {
    Probe(ProbeOperationResult),
    Transfer(TransferBaselineResult),
}
enum State {
    Pending {
        nonce: uuid::Uuid,
    },
    Terminal {
        outcome: Box<Outcome>,
        expires: Instant,
    },
}
struct Entry {
    document_id: Hash,
    payload: Value,
    family: Family,
    state: State,
}
/// Native-only one-use reservation; never serialize or send this ticket to JS.
pub struct ReceiptTicket {
    operation_id: Id,
    nonce: uuid::Uuid,
}
pub enum ProbeBegin {
    Reserved(ReceiptTicket),
    Result(Box<ProbeOperationResult>),
}
pub enum TransferBegin {
    Reserved(ReceiptTicket),
    Result(TransferBaselineResult),
}
enum Begin {
    Reserved(ReceiptTicket),
    Result(Box<Outcome>),
}

pub struct ProbeReceiptStore {
    entries: HashMap<String, Entry>,
    now: Arc<dyn Fn() -> Instant + Send + Sync>,
}
impl Default for ProbeReceiptStore {
    fn default() -> Self {
        Self::new()
    }
}
impl ProbeReceiptStore {
    pub fn new() -> Self {
        Self {
            entries: HashMap::new(),
            now: Arc::new(Instant::now),
        }
    }
    #[cfg(test)]
    pub(crate) fn with_clock(now: impl Fn() -> Instant + Send + Sync + 'static) -> Self {
        Self {
            entries: HashMap::new(),
            now: Arc::new(now),
        }
    }
    pub fn cleanup(&mut self) {
        let now = (self.now)();
        // Pending results are uncertain until their owner completes/cancels them.
        // Never evict them by time and accidentally permit a second mutation.
        self.entries.retain(
            |_, entry| !matches!(&entry.state, State::Terminal { expires, .. } if *expires <= now),
        );
    }
    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.entries.len()
    }
    #[cfg(test)]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
    pub fn begin_adopt(&mut self, request: &AdoptProbeRequest) -> Result<ProbeBegin> {
        validate(request, Contract::Adopt(request.clone()).validate())?;
        self.begin_probe(
            &request.operation_id,
            &request.expected.document_id,
            "adopt",
            request,
        )
    }
    pub fn begin_release(&mut self, request: &ReleaseProbeRequest) -> Result<ProbeBegin> {
        validate(request, true)?;
        self.begin_probe(
            &request.operation_id,
            &request.document_id,
            "release",
            request,
        )
    }
    pub fn begin_transfer(&mut self, request: &TransferBaselineRequest) -> Result<TransferBegin> {
        validate(request, true)?;
        match self.begin(
            &request.operation_id,
            &request.document_id,
            Family::Transfer,
            payload("transfer", request)?,
        )? {
            Begin::Reserved(ticket) => Ok(TransferBegin::Reserved(ticket)),
            Begin::Result(result) => match *result {
                Outcome::Transfer(result) => Ok(TransferBegin::Result(result)),
                _ => Err(ReceiptError("OPERATION_REUSED")),
            },
        }
    }
    fn begin_probe(
        &mut self,
        id: &Id,
        document: &Hash,
        kind: &str,
        request: &impl Serialize,
    ) -> Result<ProbeBegin> {
        match self.begin(id, document, Family::Probe, payload(kind, request)?)? {
            Begin::Reserved(ticket) => Ok(ProbeBegin::Reserved(ticket)),
            Begin::Result(result) => match *result {
                Outcome::Probe(result) => Ok(ProbeBegin::Result(Box::new(result))),
                _ => Err(ReceiptError("OPERATION_REUSED")),
            },
        }
    }
    fn begin(&mut self, id: &Id, document: &Hash, family: Family, payload: Value) -> Result<Begin> {
        self.cleanup();
        if let Some(entry) = self.entries.get(&id.0) {
            if entry.payload != payload || entry.family != family {
                return Err(ReceiptError("OPERATION_REUSED"));
            }
            return Ok(Begin::Result(Box::new(match &entry.state {
                State::Pending { .. } => pending(id.clone(), entry.document_id.clone(), family),
                State::Terminal { outcome, .. } => clone_outcome(outcome),
            })));
        }
        if self.entries.len() >= CAPACITY {
            return Err(ReceiptError("OPERATION_LIMIT"));
        }
        let nonce = uuid::Uuid::new_v4();
        self.entries.insert(
            id.0.clone(),
            Entry {
                document_id: document.clone(),
                payload,
                family,
                state: State::Pending { nonce },
            },
        );
        Ok(Begin::Reserved(ReceiptTicket {
            operation_id: id.clone(),
            nonce,
        }))
    }
    pub fn query_probe(&mut self, query: &OperationQuery) -> Result<ProbeOperationResult> {
        validate(query, true)?;
        self.cleanup();
        match self.query(query, Family::Probe)? {
            Some(Outcome::Probe(result)) => Ok(result),
            None => Ok(ProbeOperationResult::Unknown {
                operation_id: query.operation_id.clone(),
                document_id: query.document_id.clone(),
            }),
            _ => Err(ReceiptError("OPERATION_FORBIDDEN")),
        }
    }
    pub fn query_transfer(&mut self, query: &OperationQuery) -> Result<TransferBaselineResult> {
        validate(query, true)?;
        self.cleanup();
        match self.query(query, Family::Transfer)? {
            Some(Outcome::Transfer(result)) => Ok(result),
            None => Ok(TransferBaselineResult::Unknown {
                operation_id: query.operation_id.clone(),
                document_id: query.document_id.clone(),
            }),
            _ => Err(ReceiptError("OPERATION_FORBIDDEN")),
        }
    }
    fn query(&self, query: &OperationQuery, family: Family) -> Result<Option<Outcome>> {
        let Some(entry) = self.entries.get(&query.operation_id.0) else {
            return Ok(None);
        };
        if entry.document_id != query.document_id || entry.family != family {
            return Err(ReceiptError("OPERATION_FORBIDDEN"));
        }
        Ok(Some(match &entry.state {
            State::Pending { .. } => pending(
                query.operation_id.clone(),
                entry.document_id.clone(),
                family,
            ),
            State::Terminal { outcome, .. } => clone_outcome(outcome),
        }))
    }
    /// Prepare/validate the exact terminal result before invoking the short atomic
    /// owner mutation. The producer holds the per-document gate around this call.
    /// apply must either commit all registration/baseline changes or change none.
    pub fn commit_adopt(
        &mut self,
        ticket: &ReceiptTicket,
        result: AdoptProbeResult,
        apply: impl FnOnce() -> std::result::Result<(), Box<ContractError>>,
    ) -> Result<ProbeOperationResult> {
        validate(&result, Contract::Adopted(result.clone()).validate())?;
        let request: AdoptProbeRequest = self.ticket_request(ticket, "adopt", Family::Probe)?;
        if request.expected != result.previous
            || request.probe_token != result.probe_token
            || request.disk_revision != result.disk_revision
            || request.transfer_baseline.as_ref().map(|x| &x.base_version)
                != result.transferred_baseline.as_ref()
        {
            return Err(ReceiptError("IPC_PAYLOAD_INVALID"));
        }
        let outcome = ProbeOperationResult::Adopted {
            operation_id: ticket.operation_id.clone(),
            document_id: request.expected.document_id,
            result,
        };
        self.finish_probe(ticket, outcome, apply)
    }
    pub fn commit_release(
        &mut self,
        ticket: &ReceiptTicket,
        apply: impl FnOnce() -> std::result::Result<(), Box<ContractError>>,
    ) -> Result<ProbeOperationResult> {
        let request: ReleaseProbeRequest = self.ticket_request(ticket, "release", Family::Probe)?;
        let outcome = ProbeOperationResult::Released {
            operation_id: ticket.operation_id.clone(),
            document_id: request.document_id,
            probe_token: request.probe_token,
        };
        self.finish_probe(ticket, outcome, apply)
    }
    pub fn commit_transfer(
        &mut self,
        ticket: &ReceiptTicket,
        apply: impl FnOnce() -> std::result::Result<(), Box<ContractError>>,
    ) -> Result<TransferBaselineResult> {
        let request: TransferBaselineRequest =
            self.ticket_request(ticket, "transfer", Family::Transfer)?;
        let outcome = TransferBaselineResult::Transferred {
            operation_id: ticket.operation_id.clone(),
            document_id: request.document_id.clone(),
            registration_id: request.registration_id,
            previous_registration_id: request.previous_registration_id,
            base_version: request.base_version,
        };
        match self.finish(ticket, Outcome::Transfer(outcome), apply)? {
            Outcome::Transfer(result) => Ok(result),
            _ => unreachable!(),
        }
    }
    pub fn fail_probe(
        &mut self,
        ticket: &ReceiptTicket,
        error: ContractError,
    ) -> Result<ProbeOperationResult> {
        self.finish_probe_failure(ticket, error)
    }
    pub fn fail_transfer(
        &mut self,
        ticket: &ReceiptTicket,
        error: ContractError,
    ) -> Result<TransferBaselineResult> {
        let request: TransferBaselineRequest =
            self.ticket_request(ticket, "transfer", Family::Transfer)?;
        validate(&error, Contract::Error(error.clone()).validate())?;
        let result = TransferBaselineResult::Failed {
            operation_id: ticket.operation_id.clone(),
            document_id: request.document_id,
            error,
        };
        let outcome = Outcome::Transfer(result.clone());
        self.set_terminal(ticket, outcome)?;
        Ok(result)
    }
    fn finish_probe_failure(
        &mut self,
        ticket: &ReceiptTicket,
        error: ContractError,
    ) -> Result<ProbeOperationResult> {
        validate(&error, Contract::Error(error.clone()).validate())?;
        let entry = self.ticket_entry(ticket)?;
        if entry.family != Family::Probe {
            return Err(ReceiptError("OPERATION_REUSED"));
        }
        let result = ProbeOperationResult::Failed {
            operation_id: ticket.operation_id.clone(),
            document_id: entry.document_id.clone(),
            error,
        };
        self.set_terminal(ticket, Outcome::Probe(result.clone()))?;
        Ok(result)
    }
    fn ticket_entry(&self, ticket: &ReceiptTicket) -> Result<&Entry> {
        let entry = self
            .entries
            .get(&ticket.operation_id.0)
            .ok_or(ReceiptError("OPERATION_FORBIDDEN"))?;
        if !matches!(entry.state, State::Pending { nonce } if nonce == ticket.nonce) {
            return Err(ReceiptError("OPERATION_REUSED"));
        }
        Ok(entry)
    }
    fn ticket_request<T: DeserializeOwned>(
        &self,
        ticket: &ReceiptTicket,
        kind: &str,
        family: Family,
    ) -> Result<T> {
        let entry = self.ticket_entry(ticket)?;
        if entry.family != family || entry.payload.get("kind") != Some(&Value::String(kind.into()))
        {
            return Err(ReceiptError("OPERATION_REUSED"));
        }
        serde_json::from_value(entry.payload["request"].clone())
            .map_err(|_| ReceiptError("IPC_PAYLOAD_INVALID"))
    }
    fn finish_probe(
        &mut self,
        ticket: &ReceiptTicket,
        result: ProbeOperationResult,
        apply: impl FnOnce() -> std::result::Result<(), Box<ContractError>>,
    ) -> Result<ProbeOperationResult> {
        match self.finish(ticket, Outcome::Probe(result), apply)? {
            Outcome::Probe(result) => Ok(result),
            _ => unreachable!(),
        }
    }
    fn finish(
        &mut self,
        ticket: &ReceiptTicket,
        success: Outcome,
        apply: impl FnOnce() -> std::result::Result<(), Box<ContractError>>,
    ) -> Result<Outcome> {
        let entry = self.ticket_entry(ticket)?;
        let document = entry.document_id.clone();
        let family = entry.family;
        // All DTO allocation/validation is before the irreversible closure.
        let returned = clone_outcome(&success);
        match apply() {
            Ok(()) => {
                self.set_terminal(ticket, success)?;
                Ok(returned)
            }
            Err(error) => {
                let error = *error;
                // apply failed atomically, so publishing this failure is safe.
                let safe = if validate(&error, Contract::Error(error.clone()).validate()).is_ok() {
                    error
                } else {
                    ContractError {
                        code: "NATIVE_FAILED".into(),
                        scope: Scope::Document,
                        message_key: "error.native_failed".into(),
                        retryable: true,
                        operation_id: ticket.operation_id.0.clone(),
                        detail: None,
                    }
                };
                let outcome = match family {
                    Family::Probe => Outcome::Probe(ProbeOperationResult::Failed {
                        operation_id: ticket.operation_id.clone(),
                        document_id: document,
                        error: safe,
                    }),
                    Family::Transfer => Outcome::Transfer(TransferBaselineResult::Failed {
                        operation_id: ticket.operation_id.clone(),
                        document_id: document,
                        error: safe,
                    }),
                };
                let returned = clone_outcome(&outcome);
                self.set_terminal(ticket, outcome)?;
                Ok(returned)
            }
        }
    }
    fn set_terminal(&mut self, ticket: &ReceiptTicket, outcome: Outcome) -> Result<()> {
        self.ticket_entry(ticket)?;
        let expires = (self.now)() + TERMINAL_TTL;
        self.entries
            .get_mut(&ticket.operation_id.0)
            .ok_or(ReceiptError("OPERATION_FORBIDDEN"))?
            .state = State::Terminal {
            outcome: Box::new(outcome),
            expires,
        };
        Ok(())
    }
}
fn validate<T: Serialize + DeserializeOwned>(value: &T, semantic: bool) -> Result<()> {
    if !semantic
        || serde_json::from_value::<T>(
            serde_json::to_value(value).map_err(|_| ReceiptError("IPC_PAYLOAD_INVALID"))?,
        )
        .is_err()
    {
        return Err(ReceiptError("IPC_PAYLOAD_INVALID"));
    }
    Ok(())
}
fn payload(kind: &str, value: &impl Serialize) -> Result<Value> {
    let request = serde_json::to_value(value).map_err(|_| ReceiptError("IPC_PAYLOAD_INVALID"))?;
    Ok(serde_json::json!({ "kind": kind, "request": request }))
}
fn pending(operation_id: Id, document_id: Hash, family: Family) -> Outcome {
    match family {
        Family::Probe => Outcome::Probe(ProbeOperationResult::Pending {
            operation_id,
            document_id,
        }),
        Family::Transfer => Outcome::Transfer(TransferBaselineResult::Pending {
            operation_id,
            document_id,
        }),
    }
}
fn clone_outcome(value: &Outcome) -> Outcome {
    match value {
        Outcome::Probe(result) => Outcome::Probe(result.clone()),
        Outcome::Transfer(result) => Outcome::Transfer(result.clone()),
    }
}
