use super::{install::publish_private, Result};
use crate::broker::bulk_open::{IntentStamp, Origin, MAX_INPUTS, MAX_QUEUED_PATH_BYTES};
use std::{
    collections::HashSet,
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

pub struct FinderRelay {
    directory: PathBuf,
    queued: Mutex<HashSet<Uuid>>,
}

impl FinderRelay {
    pub fn new(root: &Path) -> Self {
        Self {
            directory: root.join("update-finder-v1"),
            queued: Mutex::new(HashSet::new()),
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
                if file.file_name() == format!("{id}.json").as_str() {
                    rows.push((id, file.path()));
                }
            }
        }
        // Records are published serially; creation time retains their arrival order.
        rows.sort_by_cached_key(|(id, path)| {
            (
                path.symlink_metadata().and_then(|meta| meta.created()).ok(),
                *id,
            )
        });
        Ok(rows)
    }

    pub fn record(&self, id: Uuid, paths: &[PathBuf]) -> Result<()> {
        let _queued = self.queued.lock().unwrap();
        self.ensure().map_err(|_| ERROR)?;
        let rows = self.records().map_err(|_| ERROR)?;
        let bytes = paths
            .iter()
            .map(|path| path.as_os_str().as_encoded_bytes().len())
            .sum::<usize>();
        let encoded_bytes = rows
            .iter()
            .try_fold(0, |total, (_, path)| {
                Ok::<_, io::Error>(total + path.symlink_metadata()?.len())
            })
            .map_err(|_| ERROR)?;
        if paths.len() > MAX_INPUTS || bytes > MAX_QUEUED_PATH_BYTES || rows.len() >= MAX_EVENTS {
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

    pub fn replay(&self, app: &AppHandle) -> Result<()> {
        let mut queued = self.queued.lock().unwrap();
        for (id, path) in self.records().map_err(|_| ERROR)? {
            if queued.contains(&id) {
                continue;
            }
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
            let paths = urls
                .iter()
                .map(crate::open_events::local_file_url)
                .collect::<std::result::Result<Vec<_>, _>>()
                .map_err(|_| ERROR)?;
            let stamp = IntentStamp::capture_with_id(Origin::Finder, id);
            app.state::<crate::open_events::OpenEventQueue>()
                .bulk
                .enqueue(stamp, paths)
                .map_err(|_| ERROR)?;
            queued.insert(id);
        }
        Ok(())
    }

    pub fn retire(&self, id: &str) -> Result<()> {
        let Ok(id) = Uuid::parse_str(id) else {
            return Ok(());
        };
        let mut queued = self.queued.lock().unwrap();
        if !queued.contains(&id) {
            return Ok(());
        }
        match fs::remove_file(self.directory.join(format!("{id}.json"))) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return Err(ERROR),
        }
        File::open(&self.directory)
            .and_then(|file| file.sync_all())
            .map_err(|_| ERROR)?;
        queued.remove(&id);
        Ok(())
    }
}
