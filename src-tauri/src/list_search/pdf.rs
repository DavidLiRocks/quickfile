use super::*;
use crate::immutable_snapshot::{
    AuthorizedSnapshotSource, ImmutableSnapshot, ImmutableSnapshotStorage, SnapshotKind, MAX_PDF,
};
use std::{
    io::{ErrorKind, Write},
    process::ChildStdin,
    sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender, TrySendError},
    time::{Duration, Instant},
};

const PDF_DEADLINE: Duration = Duration::from_secs(25);
const MAX_CHUNK_BYTES: usize = 128 * 1024;
const MAX_EXTRACTED_BYTES: usize = 16 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Finish {
    Complete,
    Limited,
    Failed,
}
enum Input {
    Text(String),
    Finish(Finish),
}
pub(super) struct Lease {
    id: String,
    target: Target,
    snapshot: Mutex<Option<ImmutableSnapshot>>,
    input: SyncSender<Input>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Push {
    Accepted,
    Busy,
}
impl Lease {
    #[cfg(test)]
    pub(super) fn snapshot_bytes(&self) -> u64 {
        self.snapshot
            .lock()
            .unwrap()
            .as_ref()
            .map_or(0, ImmutableSnapshot::byte_length)
    }

    fn send(&self, input: Input) -> Result<Push, String> {
        match self.input.try_send(input) {
            Ok(()) => Ok(Push::Accepted),
            Err(TrySendError::Full(_)) => Ok(Push::Busy),
            Err(TrySendError::Disconnected(_)) => Err("TOKEN_EXPIRED".into()),
        }
    }
}

impl SearchService {
    pub(super) fn find_pdf(
        &self,
        broker: &Broker,
        request_id: u64,
        lease_id: &str,
    ) -> Result<(Arc<Job>, Arc<Lease>), String> {
        let job = self
            .0
            .state
            .lock()
            .map_err(|_| "INTERNAL")?
            .active
            .clone()
            .filter(|job| job.id == request_id && !job.cancelled())
            .ok_or("TOKEN_EXPIRED")?;
        let lease = job
            .lease
            .lock()
            .map_err(|_| "INTERNAL")?
            .clone()
            .filter(|lease| lease.id == lease_id)
            .ok_or("TOKEN_EXPIRED")?;
        if !broker.search_owner_current(&lease.target) {
            return Err("REGISTRATION_EXPIRED".into());
        }
        Ok((job, lease))
    }

    pub fn read_pdf(
        &self,
        broker: &Broker,
        request_id: u64,
        lease_id: &str,
        offset: u64,
        length: u64,
    ) -> Result<Vec<u8>, String> {
        if length == 0 || length > MAX_RANGE {
            return Err("RANGE_LIMIT".into());
        }
        let (job, lease) = self.find_pdf(broker, request_id, lease_id)?;
        let snapshot = lease.snapshot.lock().map_err(|_| "INTERNAL")?;
        if job.cancelled() {
            return Err("CANCELLED".into());
        }
        let bytes = snapshot
            .as_ref()
            .ok_or("TOKEN_EXPIRED")?
            .read_range(offset, length)
            .map_err(|error| error.0.to_owned())?;
        if job.cancelled() || !broker.search_owner_current(&lease.target) {
            return Err("TOKEN_EXPIRED".into());
        }
        Ok(bytes)
    }

    pub fn push_pdf(
        &self,
        broker: &Broker,
        request_id: u64,
        lease_id: &str,
        text: String,
    ) -> Result<Push, String> {
        if text.len() > MAX_CHUNK_BYTES || text.is_empty() {
            return Err("LIST_SEARCH_INVALID".into());
        }
        let (_, lease) = self.find_pdf(broker, request_id, lease_id)?;
        lease.send(Input::Text(text))
    }

    pub fn finish_pdf(
        &self,
        broker: &Broker,
        request_id: u64,
        lease_id: &str,
        status: Finish,
    ) -> Result<Push, String> {
        let (_, lease) = self.find_pdf(broker, request_id, lease_id)?;
        lease.send(Input::Finish(status))
    }
}

pub(super) fn search(broker: &Broker, job: &Job, terms: &[String], candidates: Vec<Candidate>) {
    if candidates.is_empty() || job.cancelled() {
        return;
    }
    // This slot is independent of the active reader's preview and reload snapshots.
    let storage = Dir::open_ambient_dir(std::env::temp_dir(), ambient_authority())
        .map_err(|_| "SNAPSHOT_STORAGE")
        .and_then(|parent| {
            ImmutableSnapshotStorage::create_in(parent, MAX_PDF, 1).map_err(|error| error.0)
        });
    for candidate in candidates {
        if job.cancelled() {
            return;
        }
        let outcome = storage
            .as_ref()
            .map_err(|reason| reason.to_string())
            .and_then(|storage| search_one(broker, job, terms, &candidate, storage))
            .unwrap_or_else(|reason| Outcome::Incomplete { reason });
        job.publish(broker, vec![(&candidate.target, outcome)]);
    }
}

fn search_one(
    broker: &Broker,
    job: &Job,
    terms: &[String],
    candidate: &Candidate,
    storage: &ImmutableSnapshotStorage,
) -> Result<Outcome, String> {
    let target = &candidate.target;
    let document = broker.authorize(
        &target.document_id,
        target.registration_id.as_deref().ok_or("TOKEN_EXPIRED")?,
    )?;
    let source = AuthorizedSnapshotSource::from_authorized_parent(
        document.parent,
        document.path.parent().ok_or("FILE_FORBIDDEN")?.to_owned(),
        document.name,
        SnapshotKind::Pdf,
    )
    .map_err(|error| error.0)?;
    let snapshot = storage
        .capture(&source, &job.cancelled)
        .map_err(|error| error.0)?;
    drop(source);
    if job.cancelled() || !broker.search_owner_current(target) {
        return Err("TOKEN_EXPIRED".into());
    }
    let size_bytes = snapshot.byte_length();
    if size_bytes == 0 {
        return Err("FORMAT_INVALID".into());
    }
    let (mut process, input) =
        grep::Process::spawn(terms, true).map_err(|_| "GREP_CONTENT_FAILED")?;
    let (sender, receiver) = mpsc::sync_channel(1);
    let lease = Arc::new(Lease {
        id: Uuid::new_v4().to_string(),
        target: target.clone(),
        snapshot: Mutex::new(Some(snapshot)),
        input: sender,
    });
    *job.lease.lock().map_err(|_| "INTERNAL")? = Some(lease.clone());
    job.emit(Event::Pdf {
        document_id: target.document_id.clone(),
        lease_id: lease.id.clone(),
        size_bytes,
    });

    let stop = AtomicBool::new(false);
    let deadline = Instant::now() + PDF_DEADLINE;
    let (exit, finish) = thread::scope(|scope| {
        let writer = scope.spawn(|| write_to_grep(input, receiver, &stop, &job.cancelled));
        let exit = loop {
            if job.cancelled() || Instant::now() >= deadline {
                break None;
            }
            match process.poll() {
                Ok(Some(status)) => break status.code(),
                Ok(None) => thread::sleep(Duration::from_millis(4)),
                Err(_) => break None,
            }
        };
        stop.store(true, Ordering::Relaxed);
        drop(process);
        let finish = writer.join().unwrap_or(Err("GREP_CONTENT_FAILED"));
        (exit, finish)
    });
    job.lease.lock().map_err(|_| "INTERNAL")?.take();
    // Wait for any already executing range read before the next PDF may capture.
    lease.snapshot.lock().map_err(|_| "INTERNAL")?.take();

    match (exit, finish) {
        (Some(0), _) => Ok(Outcome::Matched { source: "content" }),
        (Some(1), Ok(Finish::Complete)) => {
            Ok(content_outcome(Some(false), candidate.path_complete))
        }
        (Some(1), Ok(Finish::Limited)) => Err("PDF_TEXT_LIMIT".into()),
        (Some(1), Ok(Finish::Failed)) => Err("PDF_TEXT_FAILED".into()),
        (None, _) if Instant::now() >= deadline => Err("PDF_TIMEOUT".into()),
        (_, Err(reason)) => Err(reason.into()),
        _ => Err("GREP_CONTENT_FAILED".into()),
    }
}

fn write_to_grep(
    mut input: ChildStdin,
    receiver: Receiver<Input>,
    stop: &AtomicBool,
    cancelled: &AtomicBool,
) -> Result<Finish, &'static str> {
    let mut bytes = 0;
    while !stop.load(Ordering::Relaxed) && !cancelled.load(Ordering::Relaxed) {
        match receiver.recv_timeout(Duration::from_millis(8)) {
            Ok(Input::Text(text)) => {
                bytes += text.len();
                if bytes > MAX_EXTRACTED_BYTES {
                    return Ok(Finish::Limited);
                }
                input.write_all(text.as_bytes()).map_err(|error| {
                    if error.kind() == ErrorKind::BrokenPipe {
                        "TOKEN_EXPIRED"
                    } else {
                        "GREP_CONTENT_FAILED"
                    }
                })?;
            }
            Ok(Input::Finish(status)) => return Ok(status),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    Err("TOKEN_EXPIRED")
}
