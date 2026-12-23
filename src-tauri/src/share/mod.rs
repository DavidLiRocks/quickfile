#[cfg(target_os = "macos")]
pub(crate) mod agent_prompt;
pub(crate) mod adapter;
pub(crate) mod agent_task;
pub(crate) mod commands;
pub(crate) mod contracts;
mod workers;

use crate::{broker::Broker, contracts03::Id};
use adapter::*;
use agent_task::AgentTask;
use contracts::*;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    panic::{catch_unwind, AssertUnwindSafe},
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};
use uuid::Uuid;
use workers::{Job, Workers};

const PLAN_TTL: Duration = Duration::from_secs(120);
const RECEIPT_TTL: Duration = Duration::from_secs(15 * 60);
const MAX_PLANS: usize = 64;
const MAX_RECEIPTS: usize = 256;
const PROBE_WORKERS: usize = 4;
const PROBE_TIMEOUT: Duration = Duration::from_secs(1);
const DISPATCH_TIMEOUT: Duration = Duration::from_secs(10);
const STATUS_TIMEOUT: Duration = Duration::from_secs(2);

type Result<T> = std::result::Result<T, ShareFailure>;

pub(crate) struct ShareService {
    adapters: Vec<Arc<dyn ShareAdapter>>,
    probes: Workers,
    handoffs: Workers,
    preferences: Arc<dyn SharePreference>,
    state: Mutex<State>,
    dispatch_timeout: Duration,
    probe_timeout: Duration,
}

struct Plan {
    owner: String,
    request: PrepareShareRequest,
    candidate: Candidate,
    expires: Instant,
}

#[derive(Clone, Copy)]
struct ReceiptRoute {
    target: TargetId,
    identity: InstallationIdentity,
    action: ShareAction,
    kind: ReceiptKind,
    queryable: bool,
}

struct Record {
    owner: String,
    digest: [u8; 32],
    plan_id: Id,
    status: ShareStatus,
    attachment: Option<AttachmentReceipt>,
    route: ReceiptRoute,
    agent_run: Option<Arc<dyn AgentRunReceipt>>,
    agent_result: Option<(Id, AgentResult)>,
    dispatch_in_flight: bool,
    query_in_flight: bool,
    updated: Instant,
}

enum AgentResult {
    Draft(Arc<AgentTask>),
    Output { text: Arc<str>, unread: bool },
}

#[derive(Default)]
struct State {
    plans: HashMap<String, Plan>,
    records: HashMap<String, Record>,
}

impl Record {
    fn receipt(&self, id: &Id) -> ShareReceipt {
        ShareReceipt {
            schema_version: SCHEMA_VERSION,
            operation_id: id.clone(),
            result_token: self.agent_result.as_ref().map(|(id, _)| id.clone()),
            status: match self.attachment.as_ref().and_then(|r| r.get()) {
                Some(AttachmentOutcome::Confirmed) => ShareStatus::HandedOff,
                Some(AttachmentOutcome::Unconfirmed) => ShareStatus::Unknown,
                None => self.status.clone(),
            },
        }
    }

    fn active(&self) -> bool {
        use ShareStatus::*;
        self.dispatch_in_flight
            || self.query_in_flight
            || self.agent_run.is_some()
            || self.has_unread_result()
            || matches!(self.status, Preparing | Dispatching | Accepted | Unknown)
    }

    fn has_unread_result(&self) -> bool {
        self.agent_result.as_ref().is_some_and(|(_, result)| {
            matches!(
                result,
                AgentResult::Draft(_) | AgentResult::Output { unread: true, .. }
            )
        })
    }

    fn refresh_agent_run(&mut self) {
        let Some((completion, completed_at)) =
            self.agent_run.as_ref().and_then(|run| run.completion())
        else {
            return;
        };
        self.status = match completion {
            AgentRunCompletion::Finished { reply, result, codex_thread_id } => {
                if let Some(text) = result {
                    self.set_agent_result(AgentResult::Output { text, unread: true });
                }
                ShareStatus::Finished { reply, codex_thread_id }
            }
            AgentRunCompletion::Failed(failure) => ShareStatus::ExecutionFailed { failure },
            AgentRunCompletion::Rejected(failure) => ShareStatus::Rejected { failure },
        };
        self.updated = completed_at;
        self.agent_run = None;
    }

    fn set_agent_result(&mut self, result: AgentResult) {
        self.agent_result = Some((Id(Uuid::new_v4().to_string()), result));
    }

    fn update(&mut self, status: ShareStatus) {
        self.status = status;
        self.updated = Instant::now();
    }

    fn check_owner(&self, owner: &str) -> Result<()> {
        if self.owner != owner {
            return Err(ShareErrorCode::OperationForbidden.into());
        }
        Ok(())
    }
}

impl ShareService {
    pub(crate) fn new(
        adapters: Vec<Arc<dyn ShareAdapter>>,
        preferences: Arc<dyn SharePreference>,
    ) -> Self {
        Self {
            adapters,
            probes: Workers::new(PROBE_WORKERS),
            handoffs: Workers::new(4),
            preferences,
            state: Mutex::new(State::default()),
            dispatch_timeout: DISPATCH_TIMEOUT,
            probe_timeout: PROBE_TIMEOUT,
        }
    }

    fn lock(&self) -> Result<MutexGuard<'_, State>> {
        self.state
            .lock()
            .map_err(|_| ShareErrorCode::Internal.into())
    }

    fn adapter(&self, id: TargetId) -> Result<Arc<dyn ShareAdapter>> {
        self.adapters
            .iter()
            .find(|adapter| adapter.target_id() == id)
            .cloned()
            .ok_or_else(|| ShareErrorCode::TargetUnverified.into())
    }

    fn start_probe(
        &self,
        adapter: Arc<dyn ShareAdapter>,
    ) -> std::result::Result<Job<Probe>, ShareErrorCode> {
        self.probes
            .start(self.probe_timeout, move |deadline| adapter.probe(deadline))
    }

    fn inspect(target: TargetId, probe: Probe) -> Result<Candidate> {
        match probe {
            Probe::Installed(candidate) if valid_candidate(target, &candidate.target) => {
                Ok(candidate)
            }
            Probe::Installed(_) => Err(ShareErrorCode::TargetProbeFailed.into()),
            Probe::NotInstalled => Err(ShareErrorCode::TargetNotInstalled.into()),
            Probe::Failed(code) => Err(code.into()),
        }
    }

    pub(crate) fn discover(&self, request: DiscoverShareRequest) -> ShareDiscovery {
        let mut reply = ShareDiscovery {
            schema_version: SCHEMA_VERSION,
            scan_id: request.scan_id,
            targets: Vec::new(),
            failures: Vec::new(),
        };
        for chunk in self.adapters.chunks(PROBE_WORKERS) {
            let running: Vec<_> = chunk
                .iter()
                .map(|adapter| (adapter.target_id(), self.start_probe(adapter.clone())))
                .collect();
            for (target_id, probe) in running {
                match probe
                    .and_then(Job::wait)
                    .map_err(ShareFailure::from)
                    .and_then(|probe| Self::inspect(target_id, probe))
                {
                    Ok(candidate) => reply.targets.push(candidate.target),
                    Err(ShareFailure {
                        code: ShareErrorCode::TargetNotInstalled,
                        ..
                    }) => (),
                    Err(failure) => reply.failures.push(ShareDiscoveryFailure {
                        target_id,
                        reason: failure.code,
                    }),
                }
            }
        }
        reply
    }

    pub(crate) fn prepare(
        &self,
        owner: &str,
        broker: &Broker,
        request: PrepareShareRequest,
    ) -> Result<SharePlan> {
        self.with_enabled_share(None, || Ok(()))?;
        broker.check_share_file(&request.document_id.0, &request.registration_id.0)?;
        let candidate = Self::inspect(
            request.target_id,
            self.start_probe(self.adapter(request.target_id)?)?.wait()?,
        )?;
        let plan_id = Id(Uuid::new_v4().to_string());
        let mut state = self.lock()?;
        let now = Instant::now();
        state.plans.retain(|_, plan| plan.expires > now);
        if state.plans.len() >= MAX_PLANS {
            return Err(ShareErrorCode::ShareBusy.into());
        }
        let reply = SharePlan {
            schema_version: SCHEMA_VERSION,
            plan_id: plan_id.clone(),
            expires_in_ms: PLAN_TTL.as_millis() as u32,
            target: candidate.target.clone(),
            agent_file_results: request.target_id.actions().contains(&ShareAction::AgentRun).then_some(true),
        };
        state.plans.insert(
            plan_id.0,
            Plan {
                owner: owner.into(),
                request,
                candidate,
                expires: now + PLAN_TTL,
            },
        );
        Ok(reply)
    }

    fn claim(&self, owner: &str, request: &SubmitShareRequest) -> Result<Claim> {
        ShareLimits::default().check_text(request)?;
        let digest =
            Sha256::digest(serde_json::to_vec(request).map_err(|_| ShareErrorCode::Internal)?)
                .into();
        let mut state = self.lock()?;
        let now = Instant::now();
        state.records.retain(|_, record| {
            record.refresh_agent_run();
            record.active() || now.saturating_duration_since(record.updated) < RECEIPT_TTL
        });
        if let Some(record) = state.records.get(&request.operation_id.0) {
            record.check_owner(owner)?;
            return if record.digest == digest {
                Ok(Claim::Receipt(record.receipt(&request.operation_id)))
            } else {
                Err(ShareErrorCode::OperationReused.into())
            };
        }
        let Some(plan) = state.plans.get(&request.plan_id.0) else {
            if state
                .records
                .values()
                .any(|record| record.owner == owner && record.plan_id == request.plan_id)
            {
                return Err(ShareErrorCode::PlanUsed.into());
            }
            return Err(ShareErrorCode::PlanExpired.into());
        };
        if plan.owner != owner {
            return Err(ShareErrorCode::OperationForbidden.into());
        }
        if plan.expires <= now {
            state.plans.remove(&request.plan_id.0);
            return Err(ShareErrorCode::PlanExpired.into());
        }
        let (limits, kind, queryable) = action_support(&plan.candidate.target, request.action)?;
        limits.check_text(request)?;
        if state.records.len() >= MAX_RECEIPTS {
            return Err(ShareErrorCode::ShareBusy.into());
        }
        let plan = state
            .plans
            .remove(&request.plan_id.0)
            .ok_or(ShareErrorCode::PlanExpired)?;
        let route = ReceiptRoute {
            target: plan.request.target_id,
            identity: plan.candidate.identity,
            action: request.action,
            kind,
            queryable,
        };
        state.records.insert(
            request.operation_id.0.clone(),
            Record {
                owner: owner.into(),
                digest,
                plan_id: request.plan_id.clone(),
                route,
                agent_run: None,
                agent_result: None,
                status: ShareStatus::Preparing,
                attachment: None,
                dispatch_in_flight: false,
                query_in_flight: false,
                updated: now,
            },
        );
        Ok(Claim::Plan { plan, limits })
    }

    pub(crate) fn submit(
        self: &Arc<Self>,
        owner: &str,
        broker: &Broker,
        request: SubmitShareRequest,
    ) -> Result<ShareReceipt> {
        let (plan, limits) = match self.claim(owner, &request)? {
            Claim::Receipt(receipt) => return Ok(receipt),
            Claim::Plan { plan, limits } => (plan, limits),
        };
        let id = request.operation_id.clone();
        let prepared = catch_unwind(AssertUnwindSafe(|| {
            self.encode(broker, &request, plan, limits)
        }))
        .unwrap_or_else(|_| Err(ShareErrorCode::Internal.into()));
        match prepared {
            Ok((encoded, resource)) => self.dispatch(&id, encoded, resource)?,
            Err(failure) => self.finish_dispatch(&id, DispatchResult::Rejected(failure))?,
        }
        self.current(&id)
    }

    fn encode(
        &self,
        broker: &Broker,
        request: &SubmitShareRequest,
        plan: Plan,
        limits: ShareLimits,
    ) -> Result<(Box<dyn EncodedShare>, ShareResource)> {
        let adapter = self.adapter(plan.request.target_id)?;
        let probe = self.start_probe(adapter.clone())?.wait()?;
        let candidate = Self::inspect(plan.request.target_id, probe)?;
        if candidate != plan.candidate {
            if candidate.identity == plan.candidate.identity
                && plan.request.target_id == TargetId::Wechat
            {
                // Preserve the actionable reason when sharing was disabled after preflight.
                action_support(&candidate.target, request.action)?;
            }
            return Err(ShareErrorCode::TargetChanged.into());
        }
        broker.prepare_share_file(
            &plan.request.document_id.0,
            &plan.request.registration_id.0,
            request.action,
            request.source_base_version.as_ref().map(|version| version.0.as_str()),
            |resource| {
                let encoded = adapter.encode(
                    &candidate,
                    ShareInput {
                        operation_id: &request.operation_id.0,
                        action: request.action,
                        message: &request.message,
                        selection: request.selection.as_deref(),
                        resource: &resource,
                    },
                )?;
                if let Some(limit) = limits.encoded_bytes {
                    if encoded.encoded_bytes() > limit as usize {
                        return Err(ShareFailure::too_large(PayloadField::Encoded, limit));
                    }
                }
                Ok((encoded, resource))
            },
            || self.admit(request),
        )
    }

    fn admit(&self, request: &SubmitShareRequest) -> Result<()> {
        let reserve = || {
            let mut state = self.lock()?;
            let record = state
                .records
                .get_mut(&request.operation_id.0)
                .ok_or(ShareErrorCode::Internal)?;
            record.dispatch_in_flight = true;
            record.update(ShareStatus::Dispatching);
            Ok(())
        };
        self.with_enabled_share(request.preference_revision, reserve)
    }

    // Check every handoff under the same lock as Settings writes. Background
    // execution additionally requires the revision the user confirmed.
    fn with_enabled_share(&self, revision: Option<u64>, reserve: impl Fn() -> Result<()>) -> Result<()> {
        let mut result = Err(ShareErrorCode::PreferenceUnavailable.into());
        self.preferences.with_effective(&mut |effective| {
            if let Some(effective) = effective {
                let allow_run = revision.is_none_or(|expected| {
                    effective.execute_immediately && effective.revision == expected
                });
                result = if effective.enabled && allow_run {
                    reserve()
                } else {
                    Err(ShareErrorCode::PreferenceChanged.into())
                };
            }
        });
        result
    }

    fn dispatch(
        self: &Arc<Self>,
        id: &Id,
        encoded: Box<dyn EncodedShare>,
        resource: ShareResource,
    ) -> Result<()> {
        let service = self.clone();
        let worker_id = id.clone();
        match self.handoffs.start(self.dispatch_timeout, move |deadline| {
            let outcome = catch_unwind(AssertUnwindSafe(|| encoded.dispatch(deadline)))
                .unwrap_or(DispatchResult::Unknown);
            drop(resource);
            service.finish_dispatch(&worker_id, outcome)
        }) {
            Ok(job) => match job.wait() {
                Ok(result) => result,
                Err(_) => {
                    let mut state = self.lock()?;
                    let record = state
                        .records
                        .get_mut(&id.0)
                        .ok_or(ShareErrorCode::Internal)?;
                    if record.status == ShareStatus::Dispatching {
                        record.update(ShareStatus::Unknown);
                    }
                    Ok(())
                }
            },
            Err(code) => self.finish_dispatch(id, DispatchResult::Rejected(code.into())),
        }
    }

    fn finish_dispatch(&self, id: &Id, outcome: DispatchResult) -> Result<()> {
        let mut state = self.lock()?;
        let record = state
            .records
            .get_mut(&id.0)
            .ok_or(ShareErrorCode::Internal)?;
        use ShareStatus::*;
        let status = match outcome {
            DispatchResult::Rejected(failure) => Rejected { failure },
            DispatchResult::AwaitingAttachment(receipt)
                if record.route.target == TargetId::Feishu
                    && record.route.action == ShareAction::MessageCompose =>
            {
                record.attachment = Some(receipt);
                AwaitingAttachment
            }
            DispatchResult::HandedOff if record.route.action != ShareAction::AgentRun => HandedOff,
            DispatchResult::AgentDraft(task) if record.route.action == ShareAction::AgentDraft => {
                record.set_agent_result(AgentResult::Draft(task));
                HandedOff
            }
            DispatchResult::Sent if record.route.kind == ReceiptKind::Send => Sent,
            DispatchResult::Accepted if record.route.action == ShareAction::AgentRun => Accepted,
            DispatchResult::AgentRun { accepted, receipt }
                if record.route.action == ShareAction::AgentRun =>
            {
                record.agent_run = Some(receipt);
                if accepted {
                    Accepted
                } else {
                    Unknown
                }
            }
            _ => Unknown,
        };
        record.dispatch_in_flight = false;
        record.update(status);
        Ok(())
    }

    fn current(&self, id: &Id) -> Result<ShareReceipt> {
        self.lock()?
            .records
            .get_mut(&id.0)
            .map(|record| {
                record.refresh_agent_run();
                record.receipt(id)
            })
            .ok_or_else(|| ShareErrorCode::OperationNotFound.into())
    }

    pub(crate) fn read_agent_result(&self, owner: &str, token: &Id) -> Result<String> {
        let task = {
            let mut state = self.lock()?;
            let record = Self::result_record(&mut state, owner, token)?;
            match &mut record.agent_result.as_mut().unwrap().1 {
                AgentResult::Output { text, unread } => {
                    if *unread {
                        *unread = false;
                        record.updated = Instant::now();
                    }
                    return Ok(text.to_string());
                }
                AgentResult::Draft(task) => task.clone(),
            }
        };
        let text = task.read_result()?.ok_or(ShareErrorCode::FileMissing)?;
        let mut state = self.lock()?;
        let record = Self::result_record(&mut state, owner, token)?;
        let (_, result) = record.agent_result.as_mut().unwrap();
        if let AgentResult::Output { text, .. } = result {
            return Ok(text.to_string());
        }
        *result = AgentResult::Output {
            text: Arc::from(text.as_str()),
            unread: false,
        };
        record.updated = Instant::now();
        Ok(text)
    }

    pub(crate) fn release_agent_result(&self, owner: &str, token: &Id) -> Result<()> {
        let result = {
            let mut state = self.lock()?;
            let record = Self::result_record(&mut state, owner, token)?;
            record.updated = Instant::now();
            record.agent_result.take()
        };
        drop(result);
        Ok(())
    }

    fn result_record<'a>(state: &'a mut State, owner: &str, token: &Id) -> Result<&'a mut Record> {
        let record = state.records.values_mut().find(|record| {
            record.agent_result.as_ref().is_some_and(|(id, _)| id == token)
        }).ok_or(ShareErrorCode::OperationNotFound)?;
        record.check_owner(owner)?;
        if !record.has_unread_result() && record.updated.elapsed() >= RECEIPT_TTL {
            record.agent_result = None;
            return Err(ShareErrorCode::OperationNotFound.into());
        }
        Ok(record)
    }

    pub(crate) fn start_result_cleanup(self: &Arc<Self>) {
        let service = Arc::downgrade(self);
        let _ = std::thread::Builder::new().name("quickfile-share-results".into()).spawn(move || {
            loop {
                std::thread::sleep(Duration::from_secs(60));
                let Some(service) = service.upgrade() else { break };
                let Ok(mut state) = service.lock() else { break };
                for record in state.records.values_mut() {
                    record.refresh_agent_run();
                    if !record.has_unread_result() && record.updated.elapsed() >= RECEIPT_TTL {
                        record.agent_result = None;
                    }
                }
            }
        });
    }

    pub(crate) fn clear_agent_results(&self) {
        if let Ok(mut state) = self.lock() {
            for record in state.records.values_mut() {
                record.agent_result = None;
            }
        }
    }

    pub(crate) fn status(
        self: &Arc<Self>,
        owner: &str,
        request: ShareStatusRequest,
    ) -> Result<ShareReceipt> {
        let id = request.operation_id;
        let route = {
            let mut state = self.lock()?;
            let record = state
                .records
                .get_mut(&id.0)
                .ok_or(ShareErrorCode::OperationNotFound)?;
            record.check_owner(owner)?;
            record.refresh_agent_run();
            if !record.active() && record.updated.elapsed() >= RECEIPT_TTL {
                state.records.remove(&id.0);
                return Err(ShareErrorCode::OperationNotFound.into());
            }
            if !matches!(record.status, ShareStatus::Unknown | ShareStatus::Accepted)
                || !record.route.queryable
                || record.dispatch_in_flight
                || record.query_in_flight
            {
                return Ok(record.receipt(&id));
            }
            record.query_in_flight = true;
            record.route
        };
        let service = self.clone();
        let worker_id = id.clone();
        let job = self.adapter(route.target).and_then(|adapter| {
            self.handoffs
                .start(STATUS_TIMEOUT, move |deadline| {
                    let result = catch_unwind(AssertUnwindSafe(|| {
                        adapter.poll(route.identity, &worker_id.0, deadline)
                    }))
                    .unwrap_or(PolledStatus::Pending);
                    service.finish_query(&worker_id, result)
                })
                .map_err(ShareFailure::from)
        });
        match job {
            Ok(job) => {
                if let Ok(result) = job.wait() {
                    result?;
                }
            }
            Err(_) => self.finish_query(&id, PolledStatus::Pending)?,
        }
        self.current(&id)
    }

    fn finish_query(&self, id: &Id, result: PolledStatus) -> Result<()> {
        let mut state = self.lock()?;
        let record = state
            .records
            .get_mut(&id.0)
            .ok_or(ShareErrorCode::Internal)?;
        record.query_in_flight = false;
        use ShareStatus::*;
        let status = match (&record.status, result) {
            (Unknown, PolledStatus::Rejected(failure)) => Rejected { failure },
            (Unknown, PolledStatus::HandedOff) if record.route.action != ShareAction::AgentRun => {
                HandedOff
            }
            (Unknown, PolledStatus::Sent) if record.route.kind == ReceiptKind::Send => Sent,
            (Accepted, PolledStatus::OutcomeUnknown) if record.route.action == ShareAction::AgentRun => {
                Unknown
            }
            (Unknown, PolledStatus::Accepted) if record.route.action == ShareAction::AgentRun => {
                Accepted
            }
            (Accepted | Unknown, PolledStatus::Finished(reply)) if record.route.action == ShareAction::AgentRun => Finished { reply, codex_thread_id: None },
            (Accepted | Unknown, PolledStatus::ExecutionFailed(failure)) if record.route.action == ShareAction::AgentRun => ExecutionFailed { failure },
            _ => return Ok(()),
        };
        record.update(status);
        Ok(())
    }
}

enum Claim {
    Receipt(ShareReceipt),
    Plan { plan: Plan, limits: ShareLimits },
}

#[cfg(test)]
mod tests;

fn valid_candidate(id: TargetId, target: &ShareTarget) -> bool {
    target.target_id == id
        && target.actions.len() == id.actions().len()
        && (!target.project_draft || id.actions().contains(&ShareAction::AgentDraft))
        && target
            .actions
            .iter()
            .zip(id.actions())
            .all(|(capability, action)| {
                if capability.action != *action {
                    return false;
                }
                let ActionAvailability::Available {
                    limits, receipt, ..
                } = capability.support
                else {
                    return true;
                };
                limits.message_bytes <= TEXT_LIMIT
                    && limits.selection_bytes <= TEXT_LIMIT
                    && limits.encoded_bytes != Some(0)
                    && match action {
                        ShareAction::MessageCompose => {
                            matches!(receipt, ReceiptKind::Handoff | ReceiptKind::Send)
                        }
                        ShareAction::AgentDraft => receipt == ReceiptKind::Handoff,
                        ShareAction::AgentRun => receipt == ReceiptKind::Task,
                    }
            })
}

fn action_support(
    target: &ShareTarget,
    action: ShareAction,
) -> Result<(ShareLimits, ReceiptKind, bool)> {
    match target
        .actions
        .iter()
        .find(|capability| capability.action == action)
        .map(|capability| &capability.support)
    {
        Some(ActionAvailability::Available {
            limits,
            receipt,
            queryable,
        }) => Ok((*limits, *receipt, *queryable)),
        Some(ActionAvailability::Unavailable { reason }) => Err((*reason).into()),
        None => Err(ShareErrorCode::ActionUnavailable.into()),
    }
}
