use super::{install::publish_private, Result};
use crate::{
    broker::bulk_open::{
        IntentStamp, Origin, MAX_INPUTS, MAX_QUEUED_PATH_BYTES, MAX_RETAINED_INPUTS,
    },
    close_gate::CloseGate,
    open_events::OpenEventQueue,
};
use std::{
    collections::{HashSet, VecDeque},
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
    admitted: HashSet<Uuid>,
    volatile: HashSet<Uuid>,
    held: VecDeque<(Uuid, Vec<PathBuf>)>,
    reported_error: bool,
}

pub struct FinderRelay {
    directory: PathBuf,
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
            replay: Mutex::new(ReplayState::default()),
        }
    }

    fn ensure(&self) -> io::Result<()> {
        match fs::DirBuilder::new().mode(0o700).create(&self.directory) {
            Ok(()) => File::open(self.directory.parent().unwrap())?.sync_all()?,
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
        let meta = fs::symlink_metadata(&self.directory)?;
        if !meta.is_dir()
            || meta.uid() != unsafe { libc::geteuid() }
            || meta.permissions().mode() & 0o077 != 0
        {
            return Err(io::Error::other("invalid handoff directory"));
        }
        Ok(())
    }

    fn records(&self) -> io::Result<Vec<(Uuid, PathBuf)>> {
        let iter = match fs::read_dir(&self.directory) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            result => result?,
        };
        self.ensure()?;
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
        // The native event loop publishes serially. Retain that order on replay.
        rows.sort_by_cached_key(|(id, path)| {
            (
                path.symlink_metadata().and_then(|meta| meta.created()).ok(),
                *id,
            )
        });
        Ok(rows)
    }

    fn persist(&self, id: Uuid, paths: &[PathBuf]) -> Result<()> {
        self.ensure().map_err(|_| ERROR)?;
        let rows = self.records().map_err(|_| ERROR)?;
        let encoded_bytes = rows
            .iter()
            .try_fold(0, |total, (_, path)| {
                Ok::<_, io::Error>(total + path.symlink_metadata()?.len())
            })
            .map_err(|_| ERROR)?;
        if rows.len() >= MAX_EVENTS {
            return Err(ERROR);
        }
        let urls: Vec<url::Url> = paths
            .iter()
            .map(url::Url::from_file_path)
            .collect::<std::result::Result<_, _>>()
            .map_err(|_| ERROR)?;
        let data = serde_json::to_vec(&urls).map_err(|_| ERROR)?;
        if encoded_bytes + data.len() as u64 > MAX_EVENT_BYTES {
            return Err(ERROR);
        }
        publish_private(&self.directory, &format!("{id}.json"), &data).map_err(|_| ERROR)
    }

    /// Called with the close gate held. Err vetoes the update exit. Until
    /// rollback finishes, the relay owns the input even if bulk ingress is full.
    pub fn persist_or_hold(&self, id: Uuid, paths: &[PathBuf]) -> Result<()> {
        let mut state = self.replay.lock().unwrap();
        let bytes = path_bytes(paths);
        if paths.is_empty() || paths.len() > MAX_INPUTS || bytes > MAX_QUEUED_PATH_BYTES {
            return Err("BATCH_INPUT_LIMIT");
        }
        if self.persist(id, paths).is_ok() {
            return Ok(());
        }
        let inputs = state
            .held
            .iter()
            .map(|(_, paths)| paths.len())
            .sum::<usize>();
        let occupied = state
            .held
            .iter()
            .map(|(_, paths)| path_bytes(paths))
            .sum::<usize>();
        if state.held.len() < MAX_EVENTS
            && inputs + paths.len() <= MAX_RETAINED_INPUTS
            && occupied + bytes <= MAX_QUEUED_PATH_BYTES
        {
            state.held.push_back((id, paths.to_vec()));
            Err(ERROR)
        } else {
            Err("BATCH_CAPACITY")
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
        let (records, mut failed) = match self.records() {
            Ok(records) => (records, false),
            Err(_) => (vec![], true),
        };
        for (id, path) in records {
            if state.admitted.contains(&id) {
                continue;
            }
            let Ok(paths) = Self::read_paths(&path) else {
                failed = true;
                continue;
            };
            match admit(id, paths) {
                Ok(()) => {
                    state.admitted.insert(id);
                    if state.held.iter().any(|(held_id, _)| *held_id == id) {
                        state.volatile.insert(id);
                    }
                    state.held.retain(|(held_id, _)| *held_id != id);
                }
                Err(code) if code == "BATCH_CAPACITY" => {
                    return failure_changed(&mut state, failed)
                }
                Err(_) => failed = true,
            }
        }
        while let Some((id, paths)) = state.held.front() {
            let id = *id;
            if admit(id, paths.clone()).is_err() {
                break;
            }
            state.admitted.insert(id);
            state.volatile.insert(id);
            state.held.pop_front();
        }
        failure_changed(&mut state, failed)
    }

    pub fn has_volatile_events(&self) -> bool {
        let state = self.replay.lock().unwrap();
        !state.held.is_empty() || !state.volatile.is_empty()
    }

    pub fn retire(&self, id: &str) -> Result<()> {
        let Ok(id) = Uuid::parse_str(id) else {
            return Ok(());
        };
        let mut state = self.replay.lock().unwrap();
        if !state.admitted.contains(&id) {
            return Ok(());
        }
        match fs::remove_file(self.directory.join(format!("{id}.json"))) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return Err(ERROR),
        }
        match File::open(&self.directory).and_then(|file| file.sync_all()) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return Err(ERROR),
        }
        state.admitted.remove(&id);
        state.volatile.remove(&id);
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
                .persist_or_hold(*id, std::slice::from_ref(path))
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
        assert!(relay.records().unwrap().is_empty());
    }

    #[test]
    fn a_failed_write_replays_the_same_memory_record_after_rollback() {
        let root = tempfile::tempdir().unwrap();
        let relay = FinderRelay::new(root.path());
        fs::write(&relay.directory, b"not a directory").unwrap();
        let id = Uuid::new_v4();
        let path = PathBuf::from("/synthetic/retained.md");
        assert_eq!(
            relay.persist_or_hold(id, std::slice::from_ref(&path)),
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
}
