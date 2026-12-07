use super::{install::replace_private, Result};
use crate::{
    broker::bulk_open::{
        IntentStamp, Origin, MAX_INPUTS, MAX_QUEUED_PATH_BYTES, MAX_RETAINED_INPUTS,
    },
    close_gate::CloseGate,
    open_events::OpenEventQueue,
};
use std::{
    collections::{HashMap, VecDeque},
    fs::{self, File, OpenOptions},
    io::{self, Read},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager};
use uuid::Uuid;

const MAX_EVENTS: usize = 8;
const MAX_EVENT_BYTES: u64 = 3 * MAX_QUEUED_PATH_BYTES as u64 + 128 * 1024;
const ERROR: &str = "UPDATE_FINDER_HANDOFF";

#[derive(Default)]
struct ReplayState {
    admitted: HashMap<Uuid, Admission>,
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
    Durable(Storage),
    Volatile(Publication),
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Storage {
    Primary,
    Fallback,
}

struct HeldEvent {
    id: Uuid,
    paths: Vec<PathBuf>,
    publication: Publication,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum ExitStage {
    Pending,
    Committed,
}

pub struct FinderRelay {
    directory: PathBuf,
    fallback: PathBuf,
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

    fn records(directory: &Path) -> io::Result<Vec<(Uuid, PathBuf)>> {
        let iter = match fs::read_dir(directory) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            result => result?,
        };
        Self::check_directory(directory)?;
        let mut rows = Vec::new();
        for file in iter {
            let file = file?;
            if let Some(id) = file
                .path()
                .file_stem()
                .and_then(|name| name.to_str())
                .and_then(|name| Uuid::parse_str(name).ok())
            {
                if id.get_version_num() == 4 && file.file_name() == format!("{id}.json").as_str() {
                    rows.push((id, file.path()));
                }
            }
        }
        Ok(rows)
    }

    fn publish(&self, storage: Storage, id: Uuid, paths: &[PathBuf]) -> Result<()> {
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
        let name = format!("{id}.json");
        // A previous rename may have published this ID even if its sync failed.
        match directory.join(&name).symlink_metadata() {
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            _ => return Err(ERROR),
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
        let publication = if self.publish(Storage::Primary, id, paths).is_ok() {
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
            id,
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
        let mut failed = false;
        let mut records = Vec::new();
        for storage in [Storage::Primary, Storage::Fallback] {
            match Self::records(self.directory(storage)) {
                Ok(rows) => records.extend(rows.into_iter().map(|(id, path)| (id, path, storage))),
                Err(_) => failed = true,
            }
        }
        // Preserve publication order across both stores.
        records.sort_by_cached_key(|(id, path, _)| {
            (
                path.symlink_metadata().and_then(|meta| meta.created()).ok(),
                *id,
            )
        });
        for (id, path, storage) in records {
            if state.admitted.contains_key(&id) {
                continue;
            }
            let Ok(paths) = Self::read_paths(&path) else {
                failed = true;
                continue;
            };
            match admit(id, paths) {
                Ok(()) => {
                    let admission =
                        if let Some(index) = state.held.iter().position(|event| event.id == id) {
                            state.held.remove(index);
                            Admission::Volatile(Publication::OnDisk)
                        } else {
                            Admission::Durable(storage)
                        };
                    state.admitted.insert(id, admission);
                }
                Err(code) if code == "BATCH_CAPACITY" => {
                    return failure_changed(&mut state, failed)
                }
                Err(_) => failed = true,
            }
        }
        while let Some(event) = state.held.front() {
            if admit(event.id, event.paths.clone()).is_err() {
                break;
            }
            let event = state.held.pop_front().unwrap();
            state
                .admitted
                .insert(event.id, Admission::Volatile(event.publication));
        }
        failure_changed(&mut state, failed)
    }

    pub fn has_volatile_events(&self) -> bool {
        let state = self.replay.lock().unwrap();
        !state.held.is_empty()
            || state
                .admitted
                .values()
                .any(|source| matches!(source, Admission::Volatile(_)))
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
                    let record = directory.join(format!("{}.json", event.id));
                    if storage == Storage::Fallback || event.publication == Publication::InMemory {
                        let _ = self.publish(storage, event.id, &event.paths);
                    }
                    if Self::ensure(directory).is_ok()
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
        let storage = match state.admitted.get(&id) {
            None => return Ok(()),
            Some(Admission::Volatile(Publication::InMemory)) => None,
            Some(Admission::Volatile(Publication::OnDisk)) => Some(Storage::Primary),
            Some(Admission::Durable(storage)) => Some(*storage),
        };
        if let Some(source) = storage {
            let name = format!("{id}.json");
            for storage in [Storage::Primary, Storage::Fallback] {
                let directory = self.directory(storage);
                let path = directory.join(&name);
                // A primary record with uncertain publication may reappear
                // after fallback. Retire both copies under the same receipt.
                if storage != source
                    && (Self::check_directory(directory).is_err()
                        || path.symlink_metadata().is_err())
                {
                    continue;
                }
                match fs::remove_file(path) {
                    Ok(()) => {}
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                    Err(_) => return Err(ERROR),
                }
                match self.sync_directory(storage) {
                    Ok(()) => {}
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                    Err(_) => return Err(ERROR),
                }
            }
        }
        state.admitted.remove(&id);
        Ok(())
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
        for storage in [Storage::Primary, Storage::Fallback] {
            relay.publish(storage, id, &paths).unwrap();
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
}
