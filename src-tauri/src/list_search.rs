//! Window-owned queries over Broker registrations and saved source.
#[path = "list_search/grep.rs"]
mod grep;
#[path = "list_search/pdf.rs"]
mod pdf;
pub use pdf::{Finish, Push};
#[cfg(test)]
#[path = "list_search/tests.rs"]
mod tests;

use super::*;
use serde::Deserialize;
use std::{
    collections::{HashSet, VecDeque},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, RecvTimeoutError, SyncSender},
        Arc, Condvar,
    },
    thread,
    time::{Duration, Instant},
};

const BATCH_BYTES: usize = 512 * 1024;
const FIRST_TEXT_BATCH: usize = 8;
const TEXT_BATCH: usize = 32;
const PATH_BATCH: usize = 128;
const TARGETS_PER_BATCH: usize = 8192;
const TARGET_INPUT_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Target {
    document_id: String,
    registration_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SearchRequest {
    pub request_id: u64,
    terms: Vec<String>,
    targets: Vec<Target>,
    #[serde(default)]
    target_count: Option<usize>,
}

impl SearchRequest {
    fn valid(&self) -> bool {
        let count = self.target_count.unwrap_or(self.targets.len());
        self.request_id > 0
            && self.request_id <= 9_007_199_254_740_991
            && !self.terms.is_empty()
            && self
                .terms
                .iter()
                .map(|term| term.encode_utf16().count())
                .sum::<usize>()
                + self.terms.len()
                - 1
                <= 1024
            && self.terms.iter().map(|term| term.len() + 4).sum::<usize>() <= 8192
            && self.terms.iter().all(|term| {
                !term.is_empty() && !term.chars().any(|ch| ch == '\0' || ch.is_whitespace())
            })
            && count <= 9_007_199_254_740_991
            && self.targets.len() == count.min(TARGETS_PER_BATCH)
            && valid_targets(&self.targets)
    }
}

fn valid_targets(targets: &[Target]) -> bool {
    let mut ids = HashSet::new();
    targets.len() <= TARGETS_PER_BATCH
        && targets.iter().all(|target| {
            !target.document_id.is_empty()
                && target.document_id.len() <= 128
                && target
                    .registration_id
                    .as_ref()
                    .is_none_or(|id| !id.is_empty() && id.len() <= 128)
                && ids.insert(&target.document_id)
        })
}

struct Candidate {
    target: Target,
    path_complete: bool,
}

#[derive(Default)]
struct BodyTargets {
    text: VecDeque<Candidate>,
    pdf: Vec<Candidate>,
}

impl Broker {
    fn search_metadata(&self, target: &Target) -> Result<(PathBuf, String), String> {
        let inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        if let Some(owner) = &target.registration_id {
            Self::check_text_owner(&inner, &target.document_id, owner)?;
            let document = &inner.documents[&target.document_id];
            Ok((document.path.clone(), document.kind.into()))
        } else if !inner.documents.contains_key(&target.document_id) {
            inner
                .missing
                .get(&target.document_id)
                .cloned()
                .ok_or_else(|| "FILE_MISSING".into())
        } else {
            Err("REGISTRATION_EXPIRED".into())
        }
    }

    fn search_owner_current(&self, target: &Target) -> bool {
        self.inner.lock().is_ok_and(|inner| {
            let id = &target.document_id;
            match &target.registration_id {
                Some(owner) => Self::check_text_owner(&inner, id, owner).is_ok(),
                None => !inner.documents.contains_key(id) && inner.missing.contains_key(id),
            }
        })
    }

    fn search_text(&self, target: &Target) -> Result<Vec<u8>, String> {
        let owner = target.registration_id.as_deref().ok_or("FILE_MISSING")?;
        let document = self.authorize(&target.document_id, owner)?;
        let (_, bytes, _) = document.capture_source()?;
        Ok(bytes)
    }
}

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum Outcome {
    Matched { source: &'static str },
    Unmatched,
    Incomplete { reason: String },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    document_id: String,
    #[serde(flatten)]
    outcome: Outcome,
}
impl Row {
    fn new(target: &Target, outcome: Outcome) -> Self {
        Self {
            document_id: target.document_id.clone(),
            outcome,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Event {
    TargetsNeeded {
        offset: usize,
    },
    Results {
        rows: Vec<Row>,
    },
    Pdf {
        document_id: String,
        lease_id: String,
        size_bytes: u64,
    },
    TextFinished,
    Finished,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Envelope {
    request_id: u64,
    seq: u32,
    #[serde(flatten)]
    event: Event,
}
type Sender = Box<dyn Fn(Envelope) -> bool + Send>;

struct TargetInput {
    offset: usize,
    count: usize,
    sender: SyncSender<Vec<Target>>,
}

struct Job {
    id: u64,
    cancelled: AtomicBool,
    sender: Mutex<(u32, Sender)>,
    lease: Mutex<Option<Arc<pdf::Lease>>>,
    target_input: Mutex<Option<TargetInput>>,
}
impl Job {
    fn cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Relaxed)
    }

    fn emit(&self, event: Event) {
        let mut sender = self.sender.lock().expect("search sender");
        if !self.cancelled() {
            sender.0 += 1;
            if !sender.1(Envelope {
                request_id: self.id,
                seq: sender.0,
                event,
            }) {
                self.cancelled.store(true, Ordering::Relaxed);
            }
        }
    }

    fn next_targets(&self, offset: usize, count: usize) -> Option<Vec<Target>> {
        let (sender, receiver) = mpsc::sync_channel(1);
        *self.target_input.lock().expect("target input") = Some(TargetInput {
            offset,
            count,
            sender,
        });
        self.emit(Event::TargetsNeeded { offset });

        let deadline = Instant::now() + TARGET_INPUT_TIMEOUT;
        let mut received = None;
        while !self.cancelled() && Instant::now() < deadline {
            match receiver.recv_timeout(Duration::from_millis(8)) {
                Ok(targets) => {
                    received = Some(targets);
                    break;
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
        }
        self.target_input.lock().expect("target input").take();
        received
    }

    fn publish(&self, broker: &Broker, rows: Vec<(impl std::borrow::Borrow<Target>, Outcome)>) {
        if self.cancelled() || rows.is_empty() {
            return;
        }
        let rows = rows
            .into_iter()
            .map(|(target, outcome)| {
                let target = target.borrow();
                let outcome = if broker.search_owner_current(target) {
                    outcome
                } else {
                    Outcome::Incomplete {
                        reason: "REGISTRATION_EXPIRED".into(),
                    }
                };
                Row::new(target, outcome)
            })
            .collect();
        self.emit(Event::Results { rows });
    }
}

struct Work {
    request: SearchRequest,
    job: Arc<Job>,
}
#[derive(Default)]
struct State {
    latest: u64,
    running: bool,
    closed: bool,
    pending: Option<Work>,
    active: Option<Arc<Job>>,
}

#[derive(Default)]
struct Queue {
    state: Mutex<State>,
    idle: Condvar,
}

#[derive(Clone, Default)]
pub struct SearchService(Arc<Queue>);
impl SearchService {
    pub fn start(
        &self,
        broker: Broker,
        request: SearchRequest,
        sender: Sender,
    ) -> Result<(), String> {
        if !request.valid() {
            return Err("LIST_SEARCH_INVALID".into());
        }
        let mut state = self.0.state.lock().map_err(|_| "INTERNAL")?;
        if state.closed || request.request_id <= state.latest {
            return Err("CANCELLED".into());
        }
        state.latest = request.request_id;
        if let Some(job) = &state.active {
            job.cancelled.store(true, Ordering::Relaxed);
        }
        let job = Arc::new(Job {
            id: request.request_id,
            cancelled: AtomicBool::new(false),
            sender: Mutex::new((0, sender)),
            lease: Mutex::new(None),
            target_input: Mutex::new(None),
        });
        state.pending = Some(Work { request, job });
        if !state.running {
            let service = self.clone();
            thread::Builder::new()
                .name("reading-list-search".into())
                .spawn(move || service.run(&broker))
                .map_err(|_| {
                    state.pending = None;
                    "LIST_SEARCH_UNAVAILABLE"
                })?;
            state.running = true;
        }
        Ok(())
    }

    fn active_job(&self, request_id: u64) -> Result<Arc<Job>, String> {
        self.0
            .state
            .lock()
            .map_err(|_| "INTERNAL")?
            .active
            .clone()
            .filter(|job| job.id == request_id && !job.cancelled())
            .ok_or_else(|| "TOKEN_EXPIRED".into())
    }

    pub fn append_targets(
        &self,
        request_id: u64,
        offset: usize,
        targets: Vec<Target>,
    ) -> Result<(), String> {
        let job = self.active_job(request_id)?;
        let mut slot = job.target_input.lock().map_err(|_| "INTERNAL")?;
        if job.cancelled() {
            return Err("TOKEN_EXPIRED".into());
        }
        let Some(input) = slot.as_ref() else {
            return Err("LIST_SEARCH_UNEXPECTED_TARGETS".into());
        };
        if input.offset != offset || input.count != targets.len() || !valid_targets(&targets) {
            return Err("LIST_SEARCH_INVALID".into());
        }
        // The receiver accepts exactly one response for each requested offset.
        slot.take()
            .expect("validated target input")
            .sender
            .try_send(targets)
            .map_err(|_| "TOKEN_EXPIRED".into())
    }

    pub fn cancel(&self, through: Option<u64>) {
        if let Ok(mut state) = self.0.state.lock() {
            let through = through.unwrap_or(state.latest);
            state.latest = state.latest.max(through);
            if state
                .pending
                .as_ref()
                .is_some_and(|work| work.job.id <= through)
            {
                state.pending = None;
            }
            if let Some(job) = state.active.as_ref().filter(|job| job.id <= through) {
                job.cancelled.store(true, Ordering::Relaxed);
            }
        }
    }

    pub fn shutdown(&self, timeout: Duration) {
        if let Ok(mut state) = self.0.state.lock() {
            state.closed = true;
            state.pending = None;
            if let Some(job) = &state.active {
                job.cancelled.store(true, Ordering::Relaxed);
            }
            // Local snapshot/pipe work drains before exit. A blocked filesystem
            // syscall still has a bounded effect on the close gate.
            let _ = self
                .0
                .idle
                .wait_timeout_while(state, timeout, |state| state.running);
        }
    }

    fn run(&self, broker: &Broker) {
        loop {
            let work = {
                let mut state = self.0.state.lock().expect("search state");
                state.active = None;
                let Some(work) = state.pending.take() else {
                    state.running = false;
                    self.0.idle.notify_all();
                    return;
                };
                state.active = Some(work.job.clone());
                work
            };
            search(broker, work);
        }
    }
}

fn content_outcome(result: Option<bool>, path_complete: bool) -> Outcome {
    match result {
        Some(true) => Outcome::Matched { source: "content" },
        Some(false) if path_complete => Outcome::Unmatched,
        Some(false) => Outcome::Incomplete {
            reason: "GREP_PATH_FAILED".into(),
        },
        None => Outcome::Incomplete {
            reason: "GREP_CONTENT_FAILED".into(),
        },
    }
}

fn search(broker: &Broker, work: Work) {
    let Work { request, job } = work;
    let SearchRequest {
        terms,
        mut targets,
        target_count,
        ..
    } = request;
    let total = target_count.unwrap_or(targets.len());
    let mut seen = (total > targets.len()).then(HashSet::new);
    let mut bodies = BodyTargets::default();
    let mut offset = 0;
    loop {
        offset += targets.len();
        collect_paths(broker, &job, &terms, targets, &mut seen, &mut bodies);
        if job.cancelled() {
            return;
        }
        if offset == total {
            break;
        }
        let Some(next) = job.next_targets(offset, (total - offset).min(TARGETS_PER_BATCH)) else {
            job.emit(Event::Finished);
            return;
        };
        targets = next;
    }

    drop(seen);
    let BodyTargets { mut text, pdf } = bodies;
    let first = text.drain(..FIRST_TEXT_BATCH.min(text.len())).collect();
    let remaining = Mutex::new(text);
    thread::scope(|scope| {
        scope.spawn(|| pdf::search(broker, &job, &terms, pdf));
        thread::scope(|text_scope| {
            text_scope.spawn(|| search_text(broker, &job, &terms, first, &remaining));
            search_text(broker, &job, &terms, Vec::new(), &remaining);
        });
        job.emit(Event::TextFinished);
    });
    job.emit(Event::Finished);
}

fn collect_paths(
    broker: &Broker,
    job: &Job,
    terms: &[String],
    targets: Vec<Target>,
    seen: &mut Option<HashSet<String>>,
    bodies: &mut BodyTargets,
) {
    let mut targets = targets.into_iter().peekable();
    while targets.peek().is_some() && !job.cancelled() {
        let mut candidates = Vec::new();
        let mut rows = Vec::new();
        let mut bytes = 0;
        for target in targets.by_ref().take(PATH_BATCH) {
            if seen
                .as_mut()
                .is_some_and(|ids| !ids.insert(target.document_id.clone()))
            {
                continue;
            }
            match broker.search_metadata(&target) {
                Ok((path, kind)) => {
                    bytes += path.as_os_str().len() + 1;
                    candidates.push((target, path, kind));
                    // The final path may cross the threshold by at most one OS path.
                    if bytes >= BATCH_BYTES {
                        break;
                    }
                }
                Err(reason) => rows.push((target, Outcome::Incomplete { reason })),
            }
        }
        if !candidates.is_empty() && !job.cancelled() {
            let inputs: Vec<_> = candidates
                .iter()
                .map(|(_, path, _)| path.as_os_str().as_encoded_bytes())
                .collect();
            let (matches, complete) = grep::batch(terms, &inputs, &job.cancelled);
            for ((target, _, kind), matched) in candidates.into_iter().zip(matches) {
                if matched {
                    rows.push((target, Outcome::Matched { source: "path" }));
                } else if target.registration_id.is_none() {
                    rows.push((
                        target,
                        Outcome::Incomplete {
                            reason: "FILE_MISSING".into(),
                        },
                    ));
                } else {
                    let candidate = Candidate {
                        target,
                        path_complete: complete,
                    };
                    if kind == "pdf" {
                        bodies.pdf.push(candidate);
                    } else {
                        bodies.text.push_back(candidate);
                    }
                }
            }
        }
        job.publish(broker, rows);
    }
}

fn search_text(
    broker: &Broker,
    job: &Job,
    terms: &[String],
    mut candidates: Vec<Candidate>,
    remaining: &Mutex<VecDeque<Candidate>>,
) {
    while !job.cancelled() {
        if candidates.is_empty() {
            let mut remaining = remaining.lock().expect("search text queue");
            let count = remaining.len().min(TEXT_BATCH);
            if count == 0 {
                return;
            }
            candidates.extend(remaining.drain(..count));
        }

        let mut batch = Vec::new();
        let mut rows = Vec::new();
        let mut batch_bytes = 0;
        for candidate in &candidates {
            if job.cancelled() {
                return;
            }
            let bytes = match broker.search_text(&candidate.target) {
                Ok(bytes) => bytes,
                Err(reason) => {
                    rows.push((&candidate.target, Outcome::Incomplete { reason }));
                    continue;
                }
            };
            if batch_bytes + bytes.len() + 1 > BATCH_BYTES {
                flush_text(terms, job, &mut batch, &mut rows);
                batch_bytes = 0;
            }
            if job.cancelled() {
                return;
            }
            if bytes.len() >= BATCH_BYTES {
                let result = grep::single(terms, &bytes, &job.cancelled);
                rows.push((
                    &candidate.target,
                    content_outcome(result, candidate.path_complete),
                ));
            } else {
                batch_bytes += bytes.len() + 1;
                batch.push((candidate, bytes));
            }
        }
        flush_text(terms, job, &mut batch, &mut rows);
        job.publish(broker, rows);
        candidates.clear();
    }
}

fn flush_text<'a>(
    terms: &[String],
    job: &Job,
    batch: &mut Vec<(&'a Candidate, Vec<u8>)>,
    rows: &mut Vec<(&'a Target, Outcome)>,
) {
    if batch.is_empty() || job.cancelled() {
        return;
    }
    let inputs: Vec<_> = batch.iter().map(|(_, bytes)| bytes.as_slice()).collect();
    let (matches, complete) = grep::batch(terms, &inputs, &job.cancelled);
    rows.extend(
        batch
            .drain(..)
            .zip(matches)
            .map(|((candidate, _), matched)| {
                (
                    &candidate.target,
                    content_outcome(
                        (matched || complete).then_some(matched),
                        candidate.path_complete,
                    ),
                )
            }),
    );
}
