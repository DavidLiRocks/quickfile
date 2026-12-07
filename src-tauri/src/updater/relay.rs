use super::{install::replace_private, Result};
use crate::{
    broker::bulk_open::{
        IntentStamp, Origin, MAX_INPUTS, MAX_QUEUED_PATH_BYTES, MAX_RETAINED_INPUTS,
    },
    close_gate::CloseGate,
    open_events::OpenEventQueue,
};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs::{self, File, OpenOptions},
    io::{self, Read},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};
use uuid::Uuid;

const MAX_EVENTS: usize = 8;
const MAX_EVENT_BYTES: u64 = 3 * MAX_QUEUED_PATH_BYTES as u64 + 128 * 1024;
const ERROR: &str = "UPDATE_FINDER_HANDOFF";

#[derive(Default)]
struct ReplayState {
    last_order: Option<ReceivedOrder>,
    admitted: HashMap<Uuid, Admitted>,
    held: VecDeque<HeldEvent>,
    reported_error: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Publication {
    InMemory,
    OnDisk,
}

#[derive(Clone, Copy)]
enum Admission {
    Durable,
    Volatile(Publication),
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Storage {
    Primary,
    Fallback,
}

impl Storage {
    fn receipt(self) -> &'static str {
        match self {
            Self::Primary => "published-primary",
            Self::Fallback => "published-fallback",
        }
    }
}

struct HeldEvent {
    key: RecordKey,
    paths: Vec<PathBuf>,
    publication: Publication,
}

struct Admitted {
    key: RecordKey,
    source: Admission,
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct ReceivedOrder {
    epoch: u64,
    index: u64,
}

#[derive(Clone, Copy)]
struct RecordKey {
    id: Uuid,
    order: Option<ReceivedOrder>,
    tracked_storage: bool,
}

impl RecordKey {
    fn filename(self) -> String {
        match self.order {
            Some(order) => {
                let prefix = if self.tracked_storage { "r2-" } else { "" };
                format!("{prefix}{}-{}-{}.json", order.epoch, order.index, self.id)
            }
            None => format!("{}.json", self.id),
        }
    }

    fn parse(filename: &str) -> Option<Self> {
        let stem = filename.strip_suffix(".json")?;
        let (stem, tracked_storage) = match stem.strip_prefix("r2-") {
            Some(stem) => (stem, true),
            None => (stem, false),
        };
        let (id, order) = if let Ok(id) = Uuid::parse_str(stem) {
            (id, None)
        } else {
            let (epoch, rest) = stem.split_once('-')?;
            let (index, id) = rest.split_once('-')?;
            let order = ReceivedOrder {
                epoch: epoch.parse().ok()?,
                index: index.parse().ok()?,
            };
            (Uuid::parse_str(id).ok()?, Some(order))
        };
        let key = Self {
            id,
            order,
            tracked_storage,
        };
        (id.get_version_num() == 4 && key.filename() == filename).then_some(key)
    }
}

#[derive(PartialEq, Eq, PartialOrd, Ord)]
enum QueueOrder {
    Legacy(Option<SystemTime>),
    Received(ReceivedOrder),
}

enum Pending {
    Disk(RecordKey, PathBuf),
    Memory(RecordKey),
}

impl Pending {
    fn key(&self) -> RecordKey {
        match self {
            Self::Disk(key, _) | Self::Memory(key) => *key,
        }
    }

    fn sort_key(&self) -> (QueueOrder, Uuid) {
        let key = self.key();
        let order = match (key.order, self) {
            (Some(order), _) => QueueOrder::Received(order),
            (None, Self::Disk(_, path)) => {
                QueueOrder::Legacy(path.symlink_metadata().and_then(|meta| meta.created()).ok())
            }
            (None, Self::Memory(_)) => QueueOrder::Legacy(None),
        };
        (order, key.id)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum ExitStage {
    Pending,
    Committed,
}

pub struct FinderRelay {
    directory: PathBuf,
    fallback: PathBuf,
    receipts: PathBuf,
    replay: Mutex<ReplayState>,
}

fn path_bytes(paths: &[PathBuf]) -> usize {
    paths
        .iter()
        .map(|path| path.as_os_str().as_encoded_bytes().len())
        .sum()
}

impl FinderRelay {
    pub fn new(root: &Path) -> Self {
        Self {
            directory: root.join("update-finder-v1"),
            fallback: root.join("update-finder-fallback-v1"),
            receipts: root.join("update-finder-receipts-v1"),
            replay: Mutex::new(ReplayState::default()),
        }
    }

    fn directory(&self, storage: Storage) -> &Path {
        match storage {
            Storage::Primary => &self.directory,
            Storage::Fallback => &self.fallback,
        }
    }

    fn ensure(directory: &Path) -> io::Result<()> {
        match fs::DirBuilder::new().mode(0o700).create(directory) {
            Ok(()) => File::open(directory.parent().unwrap())?.sync_all()?,
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
        Self::check_directory(directory)
    }

    fn check_directory(directory: &Path) -> io::Result<()> {
        let meta = fs::symlink_metadata(directory)?;
        if !meta.is_dir()
            || meta.uid() != unsafe { libc::geteuid() }
            || meta.permissions().mode() & 0o077 != 0
        {
            return Err(io::Error::other("invalid handoff directory"));
        }
        Ok(())
    }

    fn records(directory: &Path) -> io::Result<Vec<(RecordKey, PathBuf)>> {
        let iter = match fs::read_dir(directory) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            result => result?,
        };
        Self::check_directory(directory)?;
        let mut rows = Vec::new();
        for file in iter {
            let file = file?;
            if let Some(key) = file.file_name().to_str().and_then(RecordKey::parse) {
                rows.push((key, file.path()));
            }
        }
        Ok(rows)
    }

    fn next_record(&self, state: &mut ReplayState, id: Uuid) -> RecordKey {
        let order = match state.last_order {
            Some(previous) => ReceivedOrder {
                index: previous.index + 1,
                ..previous
            },
            None => ReceivedOrder {
                epoch: self.start_epoch(),
                index: 0,
            },
        };
        state.last_order = Some(order);
        RecordKey {
            id,
            order: Some(order),
            tracked_storage: true,
        }
    }

    fn start_epoch(&self) -> u64 {
        // The startup lock gives this process sole ownership of the receipt
        // directory. Reserve a durable epoch before taking the first event.
        let last_epoch = Self::check_directory(&self.receipts)
            .ok()
            .and_then(|()| {
                let mut file = OpenOptions::new()
                    .read(true)
                    .custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW)
                    .open(self.receipts.join("epoch"))
                    .ok()?;
                let meta = file.metadata().ok()?;
                if !meta.is_file() || meta.len() != 8 {
                    return None;
                }
                let mut bytes = [0; 8];
                file.read_exact(&mut bytes).ok()?;
                Some(u64::from_le_bytes(bytes))
            })
            .unwrap_or(0);
        let stored = [&self.directory, &self.fallback, &self.receipts]
            .into_iter()
            .filter_map(|directory| Self::records(directory).ok())
            .flatten()
            .filter_map(|(key, _)| key.order.map(|order| order.epoch))
            .max()
            .unwrap_or(0);
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        let wall_clock = now.as_nanos().min(u128::from(u64::MAX)) as u64;
        let epoch = last_epoch.max(stored).saturating_add(1).max(wall_clock);
        if Self::ensure(&self.receipts)
            .and_then(|()| replace_private(&self.receipts, "epoch", &epoch.to_le_bytes()))
            .and_then(|()| File::open(&self.receipts)?.sync_all())
            .is_err()
        {
            eprintln!("QuickFile {ERROR}: receipt order watermark unavailable");
        }
        epoch
    }

    fn publish(&self, storage: Storage, key: RecordKey, paths: &[PathBuf]) -> Result<()> {
        let directory = self.directory(storage);
        Self::ensure(directory).map_err(|_| ERROR)?;
        let urls: Vec<url::Url> = paths
            .iter()
            .map(url::Url::from_file_path)
            .collect::<std::result::Result<_, _>>()
            .map_err(|_| ERROR)?;
        let data = serde_json::to_vec(&urls).map_err(|_| ERROR)?;
        if data.len() as u64 > MAX_EVENT_BYTES {
            return Err(ERROR);
        }
        if storage == Storage::Primary {
            let rows = Self::records(directory).map_err(|_| ERROR)?;
            let encoded_bytes = rows
                .iter()
                .try_fold(0, |total, (_, path)| {
                    Ok::<_, io::Error>(total + path.symlink_metadata()?.len())
                })
                .map_err(|_| ERROR)?;
            if rows.len() >= MAX_EVENTS || encoded_bytes + data.len() as u64 > MAX_EVENT_BYTES {
                return Err(ERROR);
            }
        }
        let name = key.filename();
        // A previous rename may have published this ID even if its sync failed.
        match directory.join(&name).symlink_metadata() {
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            _ => return Err(ERROR),
        }
        if key.tracked_storage {
            self.record_storage(storage).map_err(|_| ERROR)?;
        }
        replace_private(directory, &name, &data).map_err(|_| ERROR)
    }

    fn sync_directory(&self, storage: Storage) -> io::Result<()> {
        File::open(self.directory(storage))?.sync_all()
    }

    /// Called with the close gate held. A failed write vetoes a pending exit.
    pub fn persist_or_hold(&self, id: Uuid, paths: &[PathBuf], stage: ExitStage) -> Result<()> {
        let mut state = self.replay.lock().unwrap();
        let bytes = path_bytes(paths);
        if paths.is_empty() || paths.len() > MAX_INPUTS || bytes > MAX_QUEUED_PATH_BYTES {
            return Err("BATCH_INPUT_LIMIT");
        }
        let key = self.next_record(&mut state, id);
        let publication = if self.publish(Storage::Primary, key, paths).is_ok() {
            if self.sync_directory(Storage::Primary).is_ok() {
                return Ok(());
            }
            Publication::OnDisk
        } else {
            Publication::InMemory
        };
        // Once exit is committed, every valid delivery can be drained through
        // LaunchServices. The pending queue's capacity cannot veto that exit.
        if stage == ExitStage::Pending {
            let inputs = state
                .held
                .iter()
                .map(|event| event.paths.len())
                .sum::<usize>();
            let occupied = state
                .held
                .iter()
                .map(|event| path_bytes(&event.paths))
                .sum::<usize>();
            if state.held.len() >= MAX_EVENTS
                || inputs + paths.len() > MAX_RETAINED_INPUTS
                || occupied + bytes > MAX_QUEUED_PATH_BYTES
            {
                return Err("BATCH_CAPACITY");
            }
        }
        state.held.push_back(HeldEvent {
            key,
            paths: paths.to_vec(),
            publication,
        });
        match stage {
            ExitStage::Pending => Err(ERROR),
            ExitStage::Committed => Ok(()),
        }
    }

    fn read_paths(path: &Path) -> Result<Vec<PathBuf>> {
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(path)
            .map_err(|_| ERROR)?;
        let meta = file.metadata().map_err(|_| ERROR)?;
        if !meta.is_file() || meta.len() > MAX_EVENT_BYTES {
            return Err(ERROR);
        }
        let urls: Vec<url::Url> =
            serde_json::from_reader(file.take(MAX_EVENT_BYTES + 1)).map_err(|_| ERROR)?;
        if urls.is_empty() || urls.len() > MAX_INPUTS {
            return Err(ERROR);
        }
        let paths: Vec<_> = urls
            .iter()
            .map(crate::open_events::local_file_url)
            .collect::<std::result::Result<_, _>>()
            .map_err(|_| ERROR)?;
        if path_bytes(&paths) > MAX_QUEUED_PATH_BYTES {
            return Err(ERROR);
        }
        Ok(paths)
    }

    fn replay_into(
        &self,
        mut admit: impl FnMut(Uuid, Vec<PathBuf>) -> std::result::Result<(), String>,
    ) -> bool {
        let mut state = self.replay.lock().unwrap();
        let retired = self.reap_retired();
        let receipts_available = retired.is_ok();
        let mut failed = !receipts_available;
        let retired = retired.unwrap_or_default();
        let mut pending = Vec::new();
        if receipts_available {
            for storage in [Storage::Primary, Storage::Fallback] {
                match Self::records(self.directory(storage)) {
                    Ok(rows) => {
                        pending.extend(rows.into_iter().map(|(key, path)| Pending::Disk(key, path)))
                    }
                    Err(_) => failed = true,
                }
            }
        }
        // When completion receipts cannot be checked, wait to replay disk
        // records. A never-published event from this process can still retire.
        pending.extend(
            state
                .held
                .iter()
                .filter(|event| receipts_available || event.publication == Publication::InMemory)
                .map(|event| Pending::Memory(event.key)),
        );
        // Durable copies sort before their own in-memory copy. Separate events
        // follow the receipt order, even when they were written out of order.
        pending.sort_by_cached_key(Pending::sort_key);
        for source in pending {
            let key = source.key();
            if state.admitted.contains_key(&key.id) || retired.contains(&key.id) {
                continue;
            }
            let held = state.held.iter().position(|event| event.key.id == key.id);
            let (paths, admission) = match source {
                Pending::Disk(_, path) => {
                    let Ok(paths) = Self::read_paths(&path) else {
                        failed = true;
                        continue;
                    };
                    let admission = if held.is_some() {
                        Admission::Volatile(Publication::OnDisk)
                    } else {
                        Admission::Durable
                    };
                    (paths, admission)
                }
                Pending::Memory(_) => {
                    let event = &state.held[held.unwrap()];
                    (event.paths.clone(), Admission::Volatile(event.publication))
                }
            };
            match admit(key.id, paths) {
                Ok(()) => {
                    if let Some(index) = held {
                        state.held.remove(index);
                    }
                    state.admitted.insert(
                        key.id,
                        Admitted {
                            key,
                            source: admission,
                        },
                    );
                }
                Err(code) if code == "BATCH_CAPACITY" => break,
                Err(_) => failed = true,
            }
        }
        failure_changed(&mut state, failed)
    }

    pub fn has_volatile_events(&self) -> bool {
        let state = self.replay.lock().unwrap();
        !state.held.is_empty()
            || state
                .admitted
                .values()
                .any(|entry| matches!(entry.source, Admission::Volatile(_)))
    }

    /// Retry the primary and then the independent private spool. Only paths
    /// unavailable in both stores need a LaunchServices delivery.
    pub fn finish_exit(&self) -> Vec<Vec<PathBuf>> {
        let mut state = self.replay.lock().unwrap();
        state
            .held
            .drain(..)
            .filter_map(|event| {
                for storage in [Storage::Primary, Storage::Fallback] {
                    let directory = self.directory(storage);
                    let record = directory.join(event.key.filename());
                    if storage == Storage::Fallback || event.publication == Publication::InMemory {
                        let _ = self.publish(storage, event.key, &event.paths);
                    }
                    if Self::check_directory(directory).is_ok()
                        && Self::read_paths(&record).as_deref() == Ok(&event.paths)
                    {
                        // Keep a visible record under its original ID even if
                        // directory sync cannot guarantee it against power loss.
                        if self.sync_directory(storage).is_err() {
                            eprintln!("QuickFile {ERROR}: directory sync failed");
                        }
                        return None;
                    }
                }
                eprintln!("QuickFile {ERROR}: relay stores unavailable, using LaunchServices");
                Some(event.paths)
            })
            .collect()
    }

    pub fn retire(&self, id: &str) -> Result<()> {
        let Ok(id) = Uuid::parse_str(id) else {
            return Ok(());
        };
        let mut state = self.replay.lock().unwrap();
        let Some(entry) = state.admitted.get(&id) else {
            return Ok(());
        };
        if !matches!(entry.source, Admission::Volatile(Publication::InMemory)) {
            let key = entry.key;
            // Publish the completion before removing copies. An inaccessible
            // directory may contain a previously published copy of this ID.
            self.record_retired(key).map_err(|_| ERROR)?;
            if self.remove_copies(key) {
                self.clear_retired(key);
            }
        }
        state.admitted.remove(&id);
        Ok(())
    }

    fn record_retired(&self, key: RecordKey) -> io::Result<()> {
        Self::ensure(&self.receipts)?;
        replace_private(&self.receipts, &key.filename(), b"retired")?;
        File::open(&self.receipts)?.sync_all()
    }

    fn storage_used(&self, storage: Storage) -> io::Result<bool> {
        Self::check_directory(&self.receipts)?;
        match self.receipts.join(storage.receipt()).symlink_metadata() {
            Ok(_) => Ok(true),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(error),
        }
    }

    fn record_storage(&self, storage: Storage) -> io::Result<()> {
        Self::ensure(&self.receipts)?;
        if !self.storage_used(storage)? {
            replace_private(&self.receipts, storage.receipt(), b"published")?;
        }
        File::open(&self.receipts)?.sync_all()
    }

    fn clear_retired(&self, key: RecordKey) {
        if fs::remove_file(self.receipts.join(key.filename())).is_ok() {
            let _ = File::open(&self.receipts).and_then(|directory| directory.sync_all());
        }
    }

    fn remove_copies(&self, key: RecordKey) -> bool {
        let name = key.filename();
        let mut removed = true;
        for storage in [Storage::Primary, Storage::Fallback] {
            // New-format records require a durable lane marker before any
            // publication. Legacy records cannot make this distinction.
            if key.tracked_storage && matches!(self.storage_used(storage), Ok(false)) {
                continue;
            }
            let directory = self.directory(storage);
            let result = (|| {
                Self::check_directory(directory)?;
                match fs::remove_file(directory.join(&name)) {
                    // The entry may be missing after an earlier interrupted
                    // removal, so sync the directory before retiring the marker.
                    Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
                    _ => self.sync_directory(storage),
                }
            })();
            // An absent directory can be temporarily displaced. Keep the
            // marker until we can check the entry in both private directories.
            removed &= result.is_ok();
        }
        removed
    }

    fn reap_retired(&self) -> io::Result<HashSet<Uuid>> {
        let mut retired = HashSet::new();
        for (key, _) in Self::records(&self.receipts)? {
            retired.insert(key.id);
            if self.remove_copies(key) {
                self.clear_retired(key);
            }
        }
        Ok(retired)
    }
}

fn failure_changed(state: &mut ReplayState, failed: bool) -> bool {
    let newly_failed = failed && !state.reported_error;
    state.reported_error = failed;
    newly_failed
}

pub fn pump(app: &AppHandle) {
    app.state::<CloseGate>().with_relay_available(|| {
        let ingress = &app.state::<OpenEventQueue>().bulk;
        if app.state::<FinderRelay>().replay_into(|id, paths| {
            ingress.admit_relay(IntentStamp::capture_with_id(Origin::Finder, id), paths)
        }) {
            let _ = ingress.reject(ERROR);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retained_records_resume_after_capacity_and_keep_original_ids() {
        let root = tempfile::tempdir().unwrap();
        let relay = FinderRelay::new(root.path());
        let inputs = [
            (Uuid::new_v4(), PathBuf::from("/synthetic/first")),
            (Uuid::new_v4(), PathBuf::from("/synthetic/second")),
        ];
        for (id, path) in &inputs {
            relay
                .persist_or_hold(*id, std::slice::from_ref(path), ExitStage::Pending)
                .unwrap();
        }
        let relay = FinderRelay::new(root.path()); // Replacement process.
        let mut admitted = Vec::new();
        relay.replay_into(|id, paths| {
            if !admitted.is_empty() {
                return Err("BATCH_CAPACITY".into());
            }
            admitted.push((id, paths[0].clone()));
            Ok(())
        });
        assert_eq!(admitted.len(), 1);
        relay.retire(&admitted[0].0.to_string()).unwrap();
        for _ in 0..2 {
            relay.replay_into(|id, paths| {
                admitted.push((id, paths[0].clone()));
                Ok(())
            });
        }
        assert_eq!(admitted, inputs);
        relay.retire(&admitted[1].0.to_string()).unwrap();
        assert!(FinderRelay::records(&relay.directory).unwrap().is_empty());
    }

    #[test]
    fn a_failed_write_replays_the_same_memory_record_after_rollback() {
        let root = tempfile::tempdir().unwrap();
        let relay = FinderRelay::new(root.path());
        fs::write(&relay.directory, b"not a directory").unwrap();
        let id = Uuid::new_v4();
        let path = PathBuf::from("/synthetic/retained.md");
        assert_eq!(
            relay.persist_or_hold(id, std::slice::from_ref(&path), ExitStage::Pending),
            Err(ERROR)
        );
        let mut received = Vec::new();
        relay.replay_into(|_, _| Err("BATCH_CAPACITY".into()));
        fs::remove_file(&relay.directory).unwrap();
        for _ in 0..2 {
            relay.replay_into(|id, paths| {
                received.push((id, paths[0].clone()));
                Ok(())
            });
        }
        assert_eq!(received, [(id, path)]);
        assert!(relay.has_volatile_events());
        relay.retire(&id.to_string()).unwrap();
        assert!(!relay.has_volatile_events());
    }

    #[test]
    fn retiring_a_volatile_event_does_not_require_a_directory_sync() {
        let root = tempfile::tempdir().unwrap();
        let relay = FinderRelay::new(root.path());
        fs::write(&relay.directory, b"directory unavailable").unwrap();
        let id = Uuid::new_v4();
        let path = PathBuf::from("/synthetic/retained.md");
        assert_eq!(
            relay.persist_or_hold(id, std::slice::from_ref(&path), ExitStage::Pending),
            Err(ERROR)
        );
        let mut admitted = false;
        relay.replay_into(|received, received_paths| {
            assert_eq!(received, id);
            assert_eq!(received_paths, [path.clone()]);
            admitted = true;
            Ok(())
        });
        assert!(admitted);
        relay.retire(&id.to_string()).unwrap();
        assert!(!relay.has_volatile_events());
    }

    #[test]
    fn late_memory_event_retries_with_the_same_id_after_exit_commit() {
        let root = tempfile::tempdir().unwrap();
        let relay = FinderRelay::new(root.path());
        fs::write(&relay.directory, b"directory unavailable").unwrap();
        let id = Uuid::new_v4();
        let path = PathBuf::from("/synthetic/late.md");
        assert_eq!(
            relay.persist_or_hold(id, std::slice::from_ref(&path), ExitStage::Committed),
            Ok(())
        );
        fs::remove_file(&relay.directory).unwrap();
        assert!(relay.finish_exit().is_empty());
        assert!(relay.finish_exit().is_empty());
        let replacement = FinderRelay::new(root.path());
        let mut received = Vec::new();
        replacement.replay_into(|received_id, paths| {
            received.push((received_id, paths[0].clone()));
            Ok(())
        });
        assert_eq!(received, [(id, path)]);
        replacement.retire(&id.to_string()).unwrap();
        assert!(FinderRelay::records(&replacement.directory)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn late_event_after_exit_can_be_forwarded_when_disk_stays_unavailable() {
        let root = tempfile::tempdir().unwrap();
        let relay = FinderRelay::new(root.path());
        fs::write(&relay.directory, b"directory unavailable").unwrap();
        fs::write(&relay.fallback, b"fallback unavailable").unwrap();
        let batches: Vec<_> = (0..MAX_EVENTS + 1)
            .map(|index| vec![PathBuf::from(format!("/synthetic/forward-{index}.md"))])
            .collect();
        for paths in &batches {
            relay
                .persist_or_hold(Uuid::new_v4(), paths, ExitStage::Committed)
                .unwrap();
        }
        assert_eq!(relay.finish_exit(), batches);
        assert!(relay.finish_exit().is_empty());
    }

    #[test]
    fn fallback_keeps_a_large_delivery_whole_until_queue_capacity_returns() {
        let root = tempfile::tempdir().unwrap();
        let relay = FinderRelay::new(root.path());
        fs::write(&relay.directory, b"primary unavailable").unwrap();
        let id = Uuid::new_v4();
        let prefix = "a".repeat(100);
        let paths: Vec<_> = (0..MAX_INPUTS)
            .map(|index| PathBuf::from(format!("/synthetic/{prefix}/{index}.md")))
            .collect();
        assert!(path_bytes(&paths) > 8 * 64 * 1024);
        relay
            .persist_or_hold(id, &paths, ExitStage::Committed)
            .unwrap();
        assert!(relay.finish_exit().is_empty());

        let replacement = FinderRelay::new(root.path());
        replacement.replay_into(|received, batch| {
            assert_eq!(received, id);
            assert_eq!(batch, paths);
            Err("BATCH_CAPACITY".into())
        });
        assert_eq!(
            FinderRelay::records(&replacement.fallback).unwrap().len(),
            1
        );
        let mut admitted = 0;
        for _ in 0..2 {
            replacement.replay_into(|received, batch| {
                assert_eq!(received, id);
                assert_eq!(batch, paths);
                admitted += 1;
                Ok(())
            });
        }
        assert_eq!(admitted, 1);
        replacement.retire(&id.to_string()).unwrap();
        assert!(FinderRelay::records(&replacement.fallback)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn a_record_visible_in_both_stores_is_admitted_and_retired_once() {
        let root = tempfile::tempdir().unwrap();
        let relay = FinderRelay::new(root.path());
        let id = Uuid::new_v4();
        let paths = vec![PathBuf::from("/synthetic/retained.md")];
        let key = relay.next_record(&mut relay.replay.lock().unwrap(), id);
        for storage in [Storage::Primary, Storage::Fallback] {
            relay.publish(storage, key, &paths).unwrap();
        }
        let mut admissions = Vec::new();
        relay.replay_into(|id, paths| {
            admissions.push((id, paths));
            Ok(())
        });
        assert_eq!(admissions, [(id, paths)]);
        relay.retire(&id.to_string()).unwrap();
        for storage in [Storage::Primary, Storage::Fallback] {
            assert!(FinderRelay::records(relay.directory(storage))
                .unwrap()
                .is_empty());
        }
    }

    #[test]
    fn receipt_order_survives_late_publication_to_the_fallback_and_restart() {
        let root = tempfile::tempdir().unwrap();
        let relay = FinderRelay::new(root.path());
        let first = Uuid::new_v4();
        let second = Uuid::new_v4();
        let path = |name| vec![PathBuf::from(format!("/synthetic/{name}.md"))];
        fs::write(&relay.directory, b"primary unavailable for first event").unwrap();
        relay
            .persist_or_hold(first, &path("first"), ExitStage::Committed)
            .unwrap();
        fs::remove_file(&relay.directory).unwrap();
        relay
            .persist_or_hold(second, &path("second"), ExitStage::Committed)
            .unwrap();
        // Keep the first event out of the primary even though it recovered.
        for _ in 1..MAX_EVENTS {
            relay
                .persist_or_hold(Uuid::new_v4(), &path("queued"), ExitStage::Committed)
                .unwrap();
        }
        assert!(relay.finish_exit().is_empty());
        assert_eq!(
            FinderRelay::records(&relay.fallback).unwrap()[0].0.id,
            first
        );
        let replacement = FinderRelay::new(root.path());
        let mut received = Vec::new();
        replacement.replay_into(|id, _| {
            received.push(id);
            Ok(())
        });
        assert_eq!(received[..2], [first, second]);
    }

    #[test]
    fn receipt_order_includes_memory_while_keeping_legacy_records_readable() {
        let root = tempfile::tempdir().unwrap();
        let relay = FinderRelay::new(root.path());
        let first = Uuid::new_v4();
        let second = Uuid::new_v4();
        let legacy = Uuid::new_v4();
        let paths = vec![PathBuf::from("/synthetic/record.md")];
        fs::write(&relay.directory, b"primary unavailable").unwrap();
        assert_eq!(
            relay.persist_or_hold(first, &paths, ExitStage::Pending),
            Err(ERROR)
        );
        fs::remove_file(&relay.directory).unwrap();
        relay
            .persist_or_hold(second, &paths, ExitStage::Pending)
            .unwrap();
        relay
            .publish(
                Storage::Fallback,
                RecordKey {
                    id: legacy,
                    order: None,
                    tracked_storage: false,
                },
                &paths,
            )
            .unwrap();
        let mut received = Vec::new();
        relay.replay_into(|id, _| {
            received.push(id);
            Ok(())
        });
        assert_eq!(received, [legacy, first, second]);
    }

    #[test]
    fn a_new_process_continues_the_reserved_epoch_when_the_old_store_is_unavailable() {
        let root = tempfile::tempdir().unwrap();
        let relay = FinderRelay::new(root.path());
        let paths = vec![PathBuf::from("/synthetic/epoch.md")];
        FinderRelay::ensure(&relay.receipts).unwrap();
        // Model a wall clock that moved backwards between launches.
        let previous = u64::MAX - 4;
        replace_private(&relay.receipts, "epoch", &previous.to_le_bytes()).unwrap();
        let first = relay.next_record(&mut relay.replay.lock().unwrap(), Uuid::new_v4());
        relay.publish(Storage::Primary, first, &paths).unwrap();
        fs::rename(&relay.directory, root.path().join("withheld")).unwrap();
        drop(relay);
        let replacement = FinderRelay::new(root.path());
        let second =
            replacement.next_record(&mut replacement.replay.lock().unwrap(), Uuid::new_v4());
        assert_eq!(first.order.unwrap().epoch, previous + 1);
        assert_eq!(second.order.unwrap().epoch, previous + 2);
    }

    #[test]
    fn retired_fallback_id_is_suppressed_after_restart_and_primary_recovery() {
        let root = tempfile::tempdir().unwrap();
        let relay = FinderRelay::new(root.path());
        let id = Uuid::new_v4();
        let paths = vec![PathBuf::from("/synthetic/duplicate.md")];
        let mut state = relay.replay.lock().unwrap();
        let key = relay.next_record(&mut state, id);
        relay.publish(Storage::Primary, key, &paths).unwrap();
        // Simulate rename succeeding before the directory sync failed.
        state.held.push_back(HeldEvent {
            key,
            paths: paths.clone(),
            publication: Publication::OnDisk,
        });
        drop(state);
        let moved = root.path().join("unavailable-primary");
        fs::rename(&relay.directory, &moved).unwrap();
        assert!(relay.finish_exit().is_empty());
        // Fail the lookup before retirement, then also cover an absent path
        // while a subsequent process retries completion.
        fs::write(&relay.directory, b"primary unavailable").unwrap();
        let replacement = FinderRelay::new(root.path());
        let mut received = Vec::new();
        replacement.replay_into(|id, paths| {
            received.push((id, paths));
            Ok(())
        });
        assert_eq!(received, [(id, paths)]);
        replacement.retire(&id.to_string()).unwrap();
        assert!(!relay.fallback.join(key.filename()).exists());
        assert!(relay.receipts.join(key.filename()).is_file());
        drop(replacement);

        fs::remove_file(&relay.directory).unwrap();
        let waiting = FinderRelay::new(root.path());
        waiting.replay_into(|_, _| panic!("retired event must not replay"));
        assert!(relay.receipts.join(key.filename()).is_file());
        drop(waiting);
        fs::rename(&moved, &relay.directory).unwrap();
        let restarted = FinderRelay::new(root.path());
        restarted.replay_into(|_, _| panic!("retired event must not replay"));
        assert!(!relay.directory.join(key.filename()).exists());
        assert!(!relay.receipts.join(key.filename()).exists());
    }

    #[test]
    fn retirement_keeps_the_source_until_its_completion_can_be_persisted() {
        let root = tempfile::tempdir().unwrap();
        let relay = FinderRelay::new(root.path());
        let id = Uuid::new_v4();
        let paths = [PathBuf::from("/synthetic/retry.md")];
        relay
            .persist_or_hold(id, &paths, ExitStage::Pending)
            .unwrap();
        relay.replay_into(|_, _| Ok(()));
        fs::rename(&relay.receipts, root.path().join("withheld-receipts")).unwrap();
        fs::write(&relay.receipts, b"receipts unavailable").unwrap();
        assert_eq!(relay.retire(&id.to_string()), Err(ERROR));
        assert_eq!(FinderRelay::records(&relay.directory).unwrap().len(), 1);
    }

    #[test]
    fn repeated_primary_only_retirements_leave_no_receipts_across_launches() {
        let root = tempfile::tempdir().unwrap();
        let paths = [PathBuf::from("/synthetic/primary-only.md")];
        for _ in 0..3 {
            let relay = FinderRelay::new(root.path());
            let id = Uuid::new_v4();
            assert!(FinderRelay::records(&relay.receipts).unwrap().is_empty());
            relay
                .persist_or_hold(id, &paths, ExitStage::Pending)
                .unwrap();
            let replacement = FinderRelay::new(root.path());
            let mut admitted = Vec::new();
            replacement.replay_into(|id, _| {
                admitted.push(id);
                Ok(())
            });
            assert_eq!(admitted, [id]);
            replacement.retire(&id.to_string()).unwrap();
            replacement.retire(&id.to_string()).unwrap();
            assert!(!replacement.fallback.exists());
            assert!(FinderRelay::records(&replacement.directory)
                .unwrap()
                .is_empty());
            assert!(FinderRelay::records(&replacement.receipts)
                .unwrap()
                .is_empty());
        }
    }

    #[test]
    fn unreadable_completion_receipts_do_not_strand_pure_memory_events() {
        let root = tempfile::tempdir().unwrap();
        let relay = FinderRelay::new(root.path());
        let durable = Uuid::new_v4();
        let memory_only = Uuid::new_v4();
        let paths = [PathBuf::from("/synthetic/held.md")];
        relay
            .persist_or_hold(durable, &paths, ExitStage::Pending)
            .unwrap();
        fs::rename(&relay.receipts, root.path().join("withheld-receipts")).unwrap();
        fs::write(&relay.receipts, b"receipts unavailable").unwrap();
        fs::rename(&relay.directory, root.path().join("withheld-primary")).unwrap();
        fs::write(&relay.directory, b"primary unavailable").unwrap();
        assert_eq!(
            relay.persist_or_hold(memory_only, &paths, ExitStage::Pending),
            Err(ERROR)
        );
        fs::remove_file(&relay.directory).unwrap();
        fs::rename(root.path().join("withheld-primary"), &relay.directory).unwrap();
        let mut admitted = Vec::new();
        assert!(relay.replay_into(|id, _| {
            admitted.push(id);
            Ok(())
        }));
        assert_eq!(admitted, [memory_only]);
        relay.retire(&memory_only.to_string()).unwrap();
        assert!(!relay.has_volatile_events());
        assert_eq!(FinderRelay::records(&relay.directory).unwrap().len(), 1);
    }
}
