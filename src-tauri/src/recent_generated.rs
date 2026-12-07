use crate::{error::io_code, session::atomic_write};
use cap_fs_ext::DirExt;
use cap_std::{
    ambient_authority,
    fs::{Dir, Metadata, MetadataExt},
};
use serde::{Deserialize, Serialize};
use std::{
    cmp::Reverse,
    collections::{BTreeMap, HashMap},
    fs::{self, OpenOptions},
    io::Read,
    os::unix::fs::{MetadataExt as StdMetadataExt, OpenOptionsExt},
    path::{Component, Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

const MAX_FILES: usize = 50;
const MAX_DEPTH: usize = 16;
const MAX_DIRECTORY_ENTRIES: usize = 4_096;
const MAX_SCAN_ENTRIES: usize = 20_000;
const MAX_PATH_BYTES: usize = 4_096;
const MAX_SETTING_BYTES: u64 = 32 * 1024;

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
struct Identity {
    device: u64,
    inode: u64,
    birth: Option<Duration>,
}

impl Identity {
    fn from_metadata(metadata: &Metadata) -> Self {
        Self {
            device: metadata.dev(),
            inode: metadata.ino(),
            birth: metadata.created().ok().and_then(|time| time.into_std().duration_since(UNIX_EPOCH).ok()),
        }
    }

    fn matches_file(self, metadata: &fs::Metadata) -> bool {
        self.device == metadata.dev()
            && self.inode == metadata.ino()
            && self.birth == metadata.created().ok().and_then(|time| time.duration_since(UNIX_EPOCH).ok())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SelectedRoot {
    path: PathBuf,
    identity: Identity,
}

impl SelectedRoot {
    fn open(&self) -> Result<Dir, String> {
        let dir = open_absolute_dir(&self.path)?;
        if Identity::from_metadata(&dir.dir_metadata().map_err(access_error)?) != self.identity {
            return Err("FILE_CHANGED".into());
        }
        Ok(dir)
    }
}

#[derive(Clone)]
pub struct RecentFile {
    root: Arc<SelectedRoot>,
    relative: PathBuf,
    parent: Identity,
    identity: Identity,
}

impl RecentFile {
    pub(super) fn path_bytes(&self) -> usize {
        self.root.path.as_os_str().len() + self.relative.as_os_str().len() + 1
    }

    pub(super) fn open_parent(&self) -> Result<(PathBuf, Dir), String> {
        let parent = self.relative.parent().ok_or("FILE_FORBIDDEN")?;
        let name = self.relative.file_name().ok_or("FILE_FORBIDDEN")?;
        let dir = descend(self.root.open()?, parent)?;
        if !self.parent_matches(&dir)? {
            return Err("FILE_CHANGED".into());
        }
        let metadata = dir.symlink_metadata(name).map_err(access_error)?;
        if !metadata.is_file() || Identity::from_metadata(&metadata) != self.identity {
            return Err("FILE_CHANGED".into());
        }
        Ok((self.root.path.join(&self.relative), dir))
    }

    pub(super) fn parent_matches(&self, parent: &Dir) -> Result<bool, String> {
        Ok(Identity::from_metadata(&parent.dir_metadata().map_err(access_error)?) == self.parent)
    }

    pub(super) fn matches_file(&self, metadata: &fs::Metadata) -> bool {
        self.identity.matches_file(metadata)
    }
}

fn access_error(error: std::io::Error) -> String {
    io_code(&error, "FILE_NOT_FOUND")
}

fn open_absolute_dir(path: &Path) -> Result<Dir, String> {
    let relative = path.strip_prefix("/").map_err(|_| "FILE_FORBIDDEN")?;
    let root = Dir::open_ambient_dir("/", ambient_authority()).map_err(access_error)?;
    descend(root, relative)
}

fn descend(mut directory: Dir, relative: &Path) -> Result<Dir, String> {
    for part in relative.components() {
        let Component::Normal(name) = part else {
            return Err("FILE_FORBIDDEN".into());
        };
        directory = directory.open_dir_nofollow(name).map_err(access_error)?;
    }
    Ok(directory)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentGeneratedList {
    directory: Option<String>,
    files: Vec<RecentGeneratedRow>,
    incomplete: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RecentGeneratedRow {
    id: String,
    name: String,
    relative_path: String,
    created_ms: u64,
}

#[derive(Default)]
struct State {
    root: Option<Arc<SelectedRoot>>,
    candidates: HashMap<String, RecentFile>,
    loaded: bool,
}

pub struct RecentGenerated {
    config: PathBuf,
    state: Mutex<State>,
}

impl RecentGenerated {
    pub fn new(app_data: &Path) -> Self {
        Self {
            config: app_data.join("recent-generated-directory.json"),
            state: Mutex::new(State::default()),
        }
    }

    pub fn list(&self) -> Result<RecentGeneratedList, String> {
        let mut state = self.state.lock().map_err(|_| "INTERNAL")?;
        state.candidates.clear();
        if !state.loaded {
            state.root = read_root(&self.config)?.map(Arc::new);
            state.loaded = true;
        }
        let Some(root) = state.root.clone() else {
            return Ok(RecentGeneratedList { directory: None, files: Vec::new(), incomplete: false });
        };
        let (response, candidates) = scan(&root, &root.open()?)?;
        state.candidates = candidates;
        Ok(response)
    }

    pub fn choose(&self, path: &Path) -> Result<RecentGeneratedList, String> {
        let mut state = self.state.lock().map_err(|_| "INTERNAL")?;
        // The OS picker explicitly authorizes its selection. Every subsequent
        // scan and registration opens this canonical root without symlinks.
        let path = path.canonicalize().map_err(access_error)?;
        if path.to_str().is_none() || path.as_os_str().len() > MAX_PATH_BYTES {
            return Err("FORMAT_INVALID".into());
        }
        let dir = open_absolute_dir(&path)?;
        let root = Arc::new(SelectedRoot {
            path,
            identity: Identity::from_metadata(&dir.dir_metadata().map_err(access_error)?),
        });
        let (response, candidates) = scan(&root, &dir)?;
        let content = serde_json::to_vec(&*root).map_err(|_| "SESSION_WRITE_FAILED")?;
        atomic_write(&self.config, &content)?;
        state.root = Some(root);
        state.candidates = candidates;
        state.loaded = true;
        Ok(response)
    }

    pub fn candidate(&self, id: &str) -> Result<RecentFile, String> {
        let state = self.state.lock().map_err(|_| "INTERNAL")?;
        let candidate = state.candidates.get(id).ok_or("FILE_NOT_FOUND")?;
        candidate.open_parent()?;
        Ok(candidate.clone())
    }
}

fn read_root(config: &Path) -> Result<Option<SelectedRoot>, String> {
    let mut options = OpenOptions::new();
    options.read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_NOCTTY);
    let file = match options.open(config) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(access_error(error)),
    };
    if !file.metadata().map_err(access_error)?.is_file() {
        return Err("FORMAT_INVALID".into());
    }
    let mut data = Vec::new();
    file.take(MAX_SETTING_BYTES + 1).read_to_end(&mut data).map_err(access_error)?;
    if data.len() as u64 > MAX_SETTING_BYTES {
        return Err("FORMAT_INVALID".into());
    }
    let root: SelectedRoot = serde_json::from_slice(&data).map_err(|_| "FORMAT_INVALID")?;
    if !root.path.is_absolute() || root.path.as_os_str().len() > MAX_PATH_BYTES {
        return Err("FORMAT_INVALID".into());
    }
    Ok(Some(root))
}

struct Scan {
    remaining: usize,
    newest: BTreeMap<(SystemTime, Reverse<PathBuf>), (Identity, Identity)>,
    incomplete: bool,
}

type Candidates = HashMap<String, RecentFile>;

fn scan(root: &Arc<SelectedRoot>, directory: &Dir) -> Result<(RecentGeneratedList, Candidates), String> {
    let mut scanner = Scan { remaining: MAX_SCAN_ENTRIES, newest: BTreeMap::new(), incomplete: false };
    scanner.directory(directory, Path::new(""), 0).map_err(access_error)?;
    let mut candidates = HashMap::new();
    let mut files = Vec::new();
    for ((time, Reverse(relative)), (parent, identity)) in scanner.newest.into_iter().rev() {
        let id = Uuid::new_v4().to_string();
        let name = relative.file_name().ok_or("INTERNAL")?.to_string_lossy().into_owned();
        let relative_path = relative.to_string_lossy().into_owned();
        let created_ms = time.duration_since(UNIX_EPOCH).unwrap_or_default().as_millis()
            .min(8_640_000_000_000_000) as u64;
        files.push(RecentGeneratedRow { id: id.clone(), name, relative_path, created_ms });
        candidates.insert(id, RecentFile { root: root.clone(), relative, parent, identity });
    }
    Ok((RecentGeneratedList {
        directory: Some(root.path.to_string_lossy().into_owned()),
        files,
        incomplete: scanner.incomplete,
    }, candidates))
}

impl Scan {
    fn directory(&mut self, directory: &Dir, relative: &Path, depth: usize) -> std::io::Result<()> {
        let parent = Identity::from_metadata(&directory.dir_metadata()?);
        let mut names = Vec::new();
        let limit = self.remaining.min(MAX_DIRECTORY_ENTRIES);
        for (index, entry) in directory.entries()?.enumerate() {
            if index == limit {
                // Discard an oversized directory rather than use an arbitrary
                // prefix in whatever order the filesystem returned.
                self.remaining = self.remaining.saturating_sub(1);
                self.incomplete = true;
                return Ok(());
            }
            self.remaining -= 1;
            match entry {
                Ok(entry) => names.push(entry.file_name()),
                Err(_) => self.incomplete = true,
            }
        }
        names.sort_unstable();
        for name in names {
            let Some(label) = name.to_str() else { continue };
            if label.starts_with('.') {
                continue;
            }
            let path = relative.join(&name);
            if path.as_os_str().len() > MAX_PATH_BYTES {
                self.incomplete = true;
                continue;
            }
            let Ok(metadata) = directory.symlink_metadata(&name) else {
                self.incomplete = true;
                continue;
            };
            if metadata.is_dir() {
                if matches!(label, "node_modules" | "bower_components" | "vendor" | "__pycache__") {
                    continue;
                }
                if depth == MAX_DEPTH || self.remaining == 0
                    || directory.open_dir_nofollow(&name)
                        .and_then(|child| self.directory(&child, &path, depth + 1)).is_err()
                {
                    self.incomplete = true;
                }
            } else if metadata.is_file() && generated_type(&path) {
                let Ok(time) = metadata.created().or_else(|_| metadata.modified()) else {
                    self.incomplete = true;
                    continue;
                };
                self.newest.insert((time.into_std(), Reverse(path)), (parent, Identity::from_metadata(&metadata)));
                if self.newest.len() > MAX_FILES {
                    self.newest.pop_first();
                }
            }
        }
        Ok(())
    }
}

fn generated_type(path: &Path) -> bool {
    path.extension().and_then(|extension| extension.to_str()).is_some_and(|extension| {
        ["md", "markdown", "html", "htm"].iter().any(|kind| extension.eq_ignore_ascii_case(kind))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::broker::{
        bulk_open::{BulkOpenRuntime, IntentStamp, Origin},
        Broker,
    };
    use crate::contracts03::{bulk::BulkAck, Counter, Id};
    use std::os::unix::fs::symlink;

    struct Temp(PathBuf);

    impl Temp {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("quickfile-recent-{}", Uuid::new_v4()));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn lists_supported_files_newest_first_and_remembers_the_directory() {
        let temp = Temp::new();
        let root = temp.0.join("outputs");
        for directory in ["nested", "node_modules", ".hidden"] {
            fs::create_dir_all(root.join(directory)).unwrap();
        }
        let old = root.join("old.md");
        fs::write(&old, b"first").unwrap();
        std::thread::sleep(Duration::from_millis(5));
        fs::write(root.join("nested/new.HTML"), b"last").unwrap();
        for name in ["other.txt", ".secret.md", ".hidden/secret.md", "node_modules/lib.md"] {
            fs::write(root.join(name), b"ignored").unwrap();
        }
        symlink(&old, root.join("linked.md")).unwrap();
        symlink(root.join("nested"), root.join("alias")).unwrap();

        let state = RecentGenerated::new(&temp.0);
        assert!(state.list().unwrap().directory.is_none());
        let listed = state.choose(&root).unwrap();
        assert!(!listed.incomplete);
        assert_eq!(listed.files.iter().map(|row| row.relative_path.as_str()).collect::<Vec<_>>(),
            ["nested/new.HTML", "old.md"]);
        let old_id = &listed.files[1].id;
        assert!(state.candidate(old_id).is_ok());
        assert!(state.candidate(old.to_str().unwrap()).is_err());
        assert_eq!(state.list().unwrap().files.len(), 2);
        assert!(state.candidate(old_id).is_err());

        let reopened = RecentGenerated::new(&temp.0).list().unwrap();
        assert_eq!(reopened.directory, listed.directory);
        assert_eq!(reopened.files.len(), 2);
    }

    #[test]
    fn candidate_cannot_open_an_unlinked_file_or_replaced_directory() {
        let temp = Temp::new();
        let root = temp.0.join("outputs");
        let nested = root.join("nested");
        fs::create_dir_all(&nested).unwrap();
        let file = nested.join("output.md");
        fs::write(&file, b"original").unwrap();
        let state = RecentGenerated::new(&temp.0);
        let listed = state.choose(&root).unwrap();
        let id = &listed.files[0].id;
        let candidate = state.candidate(id).unwrap();
        fs::rename(&nested, temp.0.join("moved")).unwrap();
        symlink(temp.0.join("moved"), &nested).unwrap();
        assert!(candidate.open_parent().is_err());
        assert!(state.candidate(id).is_err());
        fs::rename(&root, temp.0.join("first-outputs")).unwrap();
        fs::create_dir(&root).unwrap();
        assert!(state.list().is_err());
        assert!(state.candidate(id).is_err());
    }

    #[test]
    fn stage_rejects_a_replaced_file_and_accepts_a_freshly_listed_replacement() {
        let temp = Temp::new();
        let root = temp.0.join("outputs");
        fs::create_dir(&root).unwrap();
        let path = root.join("output.md");
        fs::write(&path, b"original").unwrap();
        let broker = Arc::new(Broker::default());
        let original = broker.register_document(&path).unwrap();
        let runtime = BulkOpenRuntime::new(broker.clone()).unwrap();
        let state = RecentGenerated::new(&temp.0);
        let listed = state.choose(&root).unwrap();
        let original_candidate = state.candidate(&listed.files[0].id).unwrap();
        let queued = runtime.service.begin_recent(IntentStamp::capture(Origin::Picker), original_candidate).unwrap();
        fs::rename(&path, temp.0.join("archived.md")).unwrap();
        fs::write(&path, b"replacement").unwrap();
        let stale = runtime.service.get_segment(&queued.batch_id.0, 0).unwrap();
        assert!(stale.successes.is_empty());
        assert_eq!(stale.failures[0].error.code, "FILE_CHANGED");

        let refreshed = state.list().unwrap();
        let candidate = state.candidate(&refreshed.files[0].id).unwrap();
        let queued = runtime.service.begin_recent(IntentStamp::capture(Origin::Picker), candidate).unwrap();
        let segment = runtime.service.get_segment(&queued.batch_id.0, 0).unwrap();
        assert_eq!(segment.successes.len(), 1);
        assert_eq!(segment.successes[0].document.id.0, original.id);
        assert_eq!(segment.successes[0].document.registration_id.0, original.registration_id);
        runtime.service.ack(BulkAck {
            batch_id: queued.batch_id,
            segment_index: Counter(0),
            operation_id: Id(Uuid::new_v4().to_string()),
        }).unwrap();
        let lease = broker.begin_text_read(&original.id, &original.registration_id, 1).unwrap();
        assert_eq!(broker.read(&lease.read_token, 0, lease.size_bytes).unwrap(), b"replacement");
    }

    #[test]
    fn keeps_the_top_fifty_and_reports_truncated_directory_scans() {
        let temp = Temp::new();
        let root = temp.0.join("outputs");
        fs::create_dir(&root).unwrap();
        for index in 0..MAX_FILES + 2 {
            fs::write(root.join(format!("{index:03}.md")), b"body").unwrap();
        }
        let state = RecentGenerated::new(&temp.0);
        let listed = state.choose(&root).unwrap();
        assert_eq!(listed.files.len(), MAX_FILES);
        assert!(!listed.incomplete);
        let dir = open_absolute_dir(&root.canonicalize().unwrap()).unwrap();
        let mut scanner = Scan { remaining: 1, newest: BTreeMap::new(), incomplete: false };
        scanner.directory(&dir, Path::new(""), 0).unwrap();
        assert!(scanner.incomplete);
        assert!(scanner.newest.is_empty());
    }
}
