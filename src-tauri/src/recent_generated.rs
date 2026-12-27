use crate::{error::io_code, session::atomic_write};
use cap_fs_ext::DirExt;
use cap_std::{
    ambient_authority,
    fs::{Dir, Metadata, MetadataExt},
};
use serde::{Deserialize, Serialize};
use std::{
    cmp::Reverse,
    collections::{BTreeMap, HashMap, HashSet},
    fs::{self, OpenOptions},
    io::Read,
    os::fd::AsRawFd,
    os::unix::fs::{MetadataExt as StdMetadataExt, OpenOptionsExt},
    path::{Component, Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

const MAX_FILES: usize = 90;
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

// st_dev can be reassigned on the next mount. Only persisted roots need a
// stable volume identifier. Live file and parent checks still use Identity.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
struct RootIdentity {
    #[serde(flatten)]
    file: Identity,
    #[serde(rename = "volumeUuid", default, skip_serializing_if = "Option::is_none")]
    volume: Option<Uuid>,
}

impl RootIdentity {
    fn read(dir: &Dir) -> Result<Self, String> {
        Ok(Self {
            file: Identity::from_metadata(&dir.dir_metadata().map_err(access_error)?),
            volume: volume_uuid(dir),
        })
    }

    fn matches(self, current: Self) -> bool {
        match self.volume {
            Some(uuid) => {
                current.volume == Some(uuid)
                    && self.file.inode == current.file.inode
                    && self.file.birth == current.file.birth
                    && (self.file.device == current.file.device || self.file.birth.is_some())
            }
            None => self.file == current.file,
        }
    }
}

fn volume_uuid(dir: &Dir) -> Option<Uuid> {
    let mut attributes = libc::attrlist {
        bitmapcount: libc::ATTR_BIT_MAP_COUNT,
        reserved: 0,
        commonattr: 0,
        volattr: libc::ATTR_VOL_INFO | libc::ATTR_VOL_UUID,
        dirattr: 0,
        fileattr: 0,
        forkattr: 0,
    };
    // Darwin packs a 32-bit byte count followed by the single requested UUID.
    #[repr(C)]
    struct Volume {
        length: u32,
        uuid: [u8; 16],
    }
    let mut result = Volume { length: 0, uuid: [0; 16] };
    let size = std::mem::size_of::<Volume>();
    // SAFETY: the no-follow directory handle stays open, and both buffers are
    // live and writable for the duration of the call. No path is resolved again.
    let status = unsafe {
        libc::fgetattrlist(
            dir.as_raw_fd(),
            std::ptr::from_mut(&mut attributes).cast(),
            std::ptr::from_mut(&mut result).cast(),
            size,
            0,
        )
    };
    let uuid = Uuid::from_bytes(result.uuid);
    (status == 0 && result.length as usize == size && !uuid.is_nil()).then_some(uuid)
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SelectedRoot {
    id: Uuid,
    path: PathBuf,
    identity: RootIdentity,
}

impl SelectedRoot {
    fn open(&self) -> Result<(Dir, RootIdentity), String> {
        let dir = open_absolute_dir(&self.path)?;
        let current = RootIdentity::read(&dir)?;
        if !self.identity.matches(current) {
            return Err("FILE_CHANGED".into());
        }
        Ok((dir, current))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LegacyRoot {
    path: PathBuf,
    identity: RootIdentity,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum RootConfig {
    Multiple(Vec<SelectedRoot>),
    Single(LegacyRoot),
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
        let (root, _) = self.root.open()?;
        let dir = descend(root, parent)?;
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
    directories: Vec<RecentGeneratedDirectory>,
    files: Vec<RecentGeneratedRow>,
    incomplete: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    limit_reached: bool,
}

#[derive(Serialize)]
pub struct RecentGeneratedDirectory {
    id: Uuid,
    path: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    unavailable: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RecentGeneratedRow {
    id: String,
    directory_id: Uuid,
    name: String,
    relative_path: String,
    created_ms: u64,
}

#[derive(Default)]
struct State {
    roots: Option<Vec<Arc<SelectedRoot>>>,
    candidates: Candidates,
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
        let roots = Self::roots(&mut state, &self.config)?;
        let mut verified = roots.clone();
        let (response, candidates) = scan(&mut verified);
        if verified != *roots {
            // Upgrade only verified roots. Read-only or full preferences must
            // not prevent listing or opening the files we just verified.
            let _ = self.save(&mut state, verified);
        }
        state.candidates = candidates;
        Ok(response)
    }

    pub fn list_directories(&self) -> Result<Vec<RecentGeneratedDirectory>, String> {
        let mut state = self.state.lock().map_err(|_| "INTERNAL")?;
        Ok(describe_directories(Self::roots(&mut state, &self.config)?))
    }

    pub fn add_directory(&self, path: &Path) -> Result<Vec<RecentGeneratedDirectory>, String> {
        let mut state = self.state.lock().map_err(|_| "INTERNAL")?;
        // The OS picker explicitly authorizes its selection. Every subsequent
        // scan and registration opens this canonical root without symlinks.
        let path = path.canonicalize().map_err(access_error)?;
        if !valid_root_path(&path) {
            return Err("FORMAT_INVALID".into());
        }
        let dir = open_absolute_dir(&path)?;
        let identity = RootIdentity::read(&dir)?;
        let mut roots = match &state.roots {
            Some(roots) => roots.clone(),
            None => read_roots(&self.config, true)?,
        };
        if let Some(root) = roots.iter_mut().find(|root| root.path == path) {
            if root.identity == identity {
                state.roots = Some(roots);
            } else {
                *root = Arc::new(SelectedRoot { id: root.id, path, identity });
                self.save(&mut state, roots)?;
            }
        } else {
            roots.push(Arc::new(SelectedRoot { id: Uuid::new_v4(), path, identity }));
            self.save(&mut state, roots)?;
        }
        Ok(describe_directories(Self::roots(&mut state, &self.config)?))
    }

    pub fn delete_directory(&self, id: Uuid) -> Result<Vec<RecentGeneratedDirectory>, String> {
        let mut state = self.state.lock().map_err(|_| "INTERNAL")?;
        let existing = Self::roots(&mut state, &self.config)?;
        let mut roots = existing.clone();
        roots.retain(|root| root.id != id);
        if roots.len() != existing.len() {
            self.save(&mut state, roots)?;
        }
        Ok(describe_directories(Self::roots(&mut state, &self.config)?))
    }

    fn roots<'a>(state: &'a mut State, config: &Path) -> Result<&'a Vec<Arc<SelectedRoot>>, String> {
        if state.roots.is_none() {
            state.roots = Some(read_roots(config, false)?);
        }
        state.roots.as_ref().ok_or_else(|| "INTERNAL".into())
    }

    fn save(&self, state: &mut State, roots: Vec<Arc<SelectedRoot>>) -> Result<(), String> {
        let selections: Vec<_> = roots.iter().map(Arc::as_ref).collect();
        let content = serde_json::to_vec(&selections).map_err(|_| "SESSION_WRITE_FAILED")?;
        if content.len() as u64 > MAX_SETTING_BYTES {
            return Err("RECENT_DIRECTORY_LIMIT".into());
        }
        atomic_write(&self.config, &content)?;
        state.roots = Some(roots);
        state.candidates.clear();
        Ok(())
    }

    pub fn candidate(&self, id: &str) -> Result<RecentFile, String> {
        let state = self.state.lock().map_err(|_| "INTERNAL")?;
        let candidate = state.candidates.get(id).ok_or("FILE_NOT_FOUND")?;
        candidate.open_parent()?;
        Ok(candidate.clone())
    }
}

fn describe_directories(roots: &[Arc<SelectedRoot>]) -> Vec<RecentGeneratedDirectory> {
    roots.iter().map(|root| RecentGeneratedDirectory {
        id: root.id,
        path: root.path.to_string_lossy().into_owned(),
        unavailable: false,
    }).collect()
}

fn valid_root_path(path: &Path) -> bool {
    path.is_absolute()
        && path.to_str().is_some_and(|label| label.len() <= MAX_PATH_BYTES && !label.contains('\0'))
}

fn read_roots(config: &Path, recover: bool) -> Result<Vec<Arc<SelectedRoot>>, String> {
    let mut options = OpenOptions::new();
    options.read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_NOCTTY);
    let file = match options.open(config) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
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
    match decode_roots(&data) {
        Err(_) if recover => {
            // An explicit picker selection can recover malformed preferences once
            // the original bytes are preserved in the same application data folder.
            let backup = config.with_file_name(format!("recent-generated-directory.corrupt-{}.json", Uuid::new_v4()));
            atomic_write(&backup, &data)?;
            Ok(Vec::new())
        }
        result => result,
    }
}

fn decode_roots(data: &[u8]) -> Result<Vec<Arc<SelectedRoot>>, String> {
    let config = serde_json::from_slice(data).map_err(|_| "FORMAT_INVALID")?;
    let roots = match config {
        RootConfig::Multiple(roots) => roots,
        RootConfig::Single(root) => vec![SelectedRoot {
            id: Uuid::new_v4(),
            path: root.path,
            identity: root.identity,
        }],
    };
    let mut ids = HashSet::new();
    let mut paths = HashSet::new();
    if roots.iter().any(|root| {
        root.id.get_version() != Some(uuid::Version::Random)
            || root.id.get_variant() != uuid::Variant::RFC4122
            || !ids.insert(root.id)
            || !valid_root_path(&root.path)
            || !paths.insert(&root.path)
    }) {
        return Err("FORMAT_INVALID".into());
    }
    Ok(roots.into_iter().map(Arc::new).collect())
}

#[derive(Default)]
struct Scan {
    remaining: usize,
    newest: BTreeMap<(SystemTime, Reverse<PathBuf>), (Identity, Identity)>,
    incomplete: bool,
    limit_reached: bool,
}

type Candidates = HashMap<String, RecentFile>;

fn scan(roots: &mut [Arc<SelectedRoot>]) -> (RecentGeneratedList, Candidates) {
    let mut remaining = MAX_SCAN_ENTRIES;
    let mut incomplete = false;
    let mut limit_reached = false;
    let mut directories = describe_directories(roots);
    let mut unique = HashMap::new();
    for (index, root) in roots.iter_mut().enumerate() {
        let Ok((directory, identity)) = root.open() else {
            directories[index].unavailable = true;
            incomplete = true;
            continue;
        };
        if root.identity != identity {
            Arc::make_mut(root).identity = identity;
        }
        // Leave scan capacity for each remaining root and pass along unused capacity.
        let budget = remaining / (directories.len() - index);
        let mut scanner = Scan { remaining: budget, ..Scan::default() };
        if scanner.directory(&directory, Path::new(""), 0).is_err() || scanner.incomplete {
            incomplete = true;
        }
        limit_reached |= scanner.limit_reached;
        remaining -= budget - scanner.remaining;
        for ((time, Reverse(relative)), (parent, identity)) in scanner.newest {
            unique.entry(root.path.join(&relative)).or_insert_with(|| {
                (time, RecentFile { root: root.clone(), relative, parent, identity })
            });
        }
    }
    let mut newest: Vec<_> = unique.into_iter().collect();
    newest.sort_unstable_by(|(left_path, (left_time, _)), (right_path, (right_time, _))| {
        right_time.cmp(left_time).then_with(|| left_path.cmp(right_path))
    });
    let mut candidates = HashMap::new();
    let mut files = Vec::new();
    for (_, (time, candidate)) in newest.into_iter().take(MAX_FILES) {
        let Some(name) = candidate.relative.file_name() else { continue };
        let id = Uuid::new_v4().to_string();
        let created_ms = time.duration_since(UNIX_EPOCH).unwrap_or_default().as_millis()
            .min(8_640_000_000_000_000) as u64;
        files.push(RecentGeneratedRow {
            id: id.clone(),
            directory_id: candidate.root.id,
            name: name.to_string_lossy().into_owned(),
            relative_path: candidate.relative.to_string_lossy().into_owned(),
            created_ms,
        });
        candidates.insert(id, candidate);
    }
    (RecentGeneratedList { directories, files, incomplete, limit_reached }, candidates)
}

impl Scan {
    fn mark_limit(&mut self) {
        self.incomplete = true;
        self.limit_reached = true;
    }

    fn directory(&mut self, directory: &Dir, relative: &Path, depth: usize) -> std::io::Result<()> {
        let parent = Identity::from_metadata(&directory.dir_metadata()?);
        let mut names = Vec::new();
        let limit = self.remaining.min(MAX_DIRECTORY_ENTRIES);
        for (index, entry) in directory.entries()?.enumerate() {
            if index == limit {
                // Discard an oversized directory rather than use an arbitrary
                // prefix in whatever order the filesystem returned.
                self.remaining = self.remaining.saturating_sub(1);
                self.mark_limit();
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
                if depth == MAX_DEPTH || self.remaining == 0 {
                    self.mark_limit();
                } else if directory.open_dir_nofollow(&name)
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
        ["md", "markdown", "html", "htm", "pdf"].iter().any(|kind| extension.eq_ignore_ascii_case(kind))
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
        assert!(state.list().unwrap().directories.is_empty());
        state.add_directory(&root).unwrap();
        let listed = state.list().unwrap();
        assert!(!listed.incomplete);
        assert_eq!(listed.files.iter().map(|row| row.relative_path.as_str()).collect::<Vec<_>>(),
            ["nested/new.HTML", "old.md"]);
        let old_id = &listed.files[1].id;
        assert!(state.candidate(old_id).is_ok());
        assert!(state.candidate(old.to_str().unwrap()).is_err());
        assert_eq!(state.list().unwrap().files.len(), 2);
        assert!(state.candidate(old_id).is_err());

        let reopened = RecentGenerated::new(&temp.0).list().unwrap();
        assert_eq!(reopened.directories[0].id, listed.directories[0].id);
        assert_eq!(reopened.directories[0].path, listed.directories[0].path);
        assert_eq!(reopened.files.len(), 2);
    }

    #[test]
    fn a_verified_volume_survives_device_renumbering_but_not_a_volume_swap() {
        let temp = Temp::new();
        let root = temp.0.join("outputs");
        fs::create_dir(&root).unwrap();
        fs::write(root.join("result.md"), b"report").unwrap();
        let state = RecentGenerated::new(&temp.0);
        let id = state.add_directory(&root).unwrap()[0].id;
        let mut stored: serde_json::Value = serde_json::from_slice(&fs::read(&state.config).unwrap()).unwrap();
        let identity = &mut stored[0]["identity"];
        let device = identity["device"].as_u64().unwrap();
        identity["device"] = (device + 1).into();
        fs::write(&state.config, serde_json::to_vec(&stored).unwrap()).unwrap();

        let reopened = RecentGenerated::new(&temp.0);
        let listed = reopened.list().unwrap();
        assert!(!listed.incomplete);
        assert_eq!(listed.files[0].directory_id, id);
        assert!(reopened.candidate(&listed.files[0].id).is_ok());

        // Even reusing the original device number must not admit another volume.
        stored[0]["identity"]["device"] = device.into();
        stored[0]["identity"]["volumeUuid"] = Uuid::new_v4().to_string().into();
        fs::write(&state.config, serde_json::to_vec(&stored).unwrap()).unwrap();
        let swapped = RecentGenerated::new(&temp.0).list().unwrap();
        assert!(swapped.incomplete);
        assert!(swapped.files.is_empty());
    }

    #[test]
    fn legacy_folders_gain_a_volume_uuid_only_after_verification_or_reselection() {
        let temp = Temp::new();
        let root = temp.0.join("outputs");
        fs::create_dir(&root).unwrap();
        fs::write(root.join("result.md"), b"report").unwrap();
        let path = root.canonicalize().unwrap();
        let dir = open_absolute_dir(&path).unwrap();
        let identity = Identity::from_metadata(&dir.dir_metadata().unwrap());
        let id = Uuid::new_v4();
        let state = RecentGenerated::new(&temp.0);
        let legacy = serde_json::json!([{ "id": id, "path": path, "identity": identity }]);
        fs::write(&state.config, serde_json::to_vec(&legacy).unwrap()).unwrap();
        assert_eq!(state.list().unwrap().files[0].directory_id, id);
        let upgraded: serde_json::Value = serde_json::from_slice(&fs::read(&state.config).unwrap()).unwrap();
        assert!(upgraded[0]["identity"]["volumeUuid"].is_string());

        let mut stale = legacy;
        stale[0]["identity"]["device"] = (identity.device + 1).into();
        let original = serde_json::to_vec(&stale).unwrap();
        fs::write(&state.config, &original).unwrap();
        let reopened = RecentGenerated::new(&temp.0);
        let listed = reopened.list().unwrap();
        assert!(listed.incomplete);
        assert!(listed.directories[0].unavailable);
        assert!(!listed.limit_reached);
        assert!(listed.files.is_empty());
        assert_eq!(fs::read(&state.config).unwrap(), original);
        assert_eq!(reopened.add_directory(&path).unwrap()[0].id, id);
        assert_eq!(reopened.list().unwrap().files[0].directory_id, id);
    }

    #[test]
    fn merges_folders_by_creation_time_and_removes_only_the_chosen_folder() {
        let temp = Temp::new();
        let first = temp.0.join("first");
        let nested = first.join("nested");
        let second = temp.0.join("second");
        fs::create_dir_all(&nested).unwrap();
        fs::create_dir(&second).unwrap();
        fs::write(first.join("old.md"), b"first").unwrap();
        std::thread::sleep(Duration::from_millis(5));
        fs::write(nested.join("middle.md"), b"second").unwrap();
        std::thread::sleep(Duration::from_millis(5));
        fs::write(second.join("new.html"), b"last").unwrap();

        let state = RecentGenerated::new(&temp.0);
        let first_id = state.add_directory(&first).unwrap()[0].id;
        let duplicate = state.add_directory(&first).unwrap();
        assert_eq!(duplicate.len(), 1);
        assert_eq!(duplicate[0].id, first_id);
        state.add_directory(&nested).unwrap();
        state.add_directory(&second).unwrap();

        let reopened = RecentGenerated::new(&temp.0);
        let listed = reopened.list().unwrap();
        assert_eq!(listed.directories.len(), 3);
        assert!(!listed.incomplete);
        assert_eq!(listed.files.iter().map(|row| row.name.as_str()).collect::<Vec<_>>(),
            ["new.html", "middle.md", "old.md"]);
        let old_id = &listed.files[2].id;
        assert!(reopened.candidate(old_id).is_ok());

        reopened.delete_directory(first_id).unwrap();
        let removed = reopened.list().unwrap();
        assert_eq!(removed.directories.len(), 2);
        assert_eq!(removed.files.len(), 2);
        assert_eq!(removed.files[1].directory_id, listed.directories[1].id);
        assert!(reopened.candidate(old_id).is_err());
        assert!(first.join("old.md").exists());
        assert_eq!(RecentGenerated::new(&temp.0).list().unwrap().directories.len(), 2);
    }

    #[test]
    fn directory_settings_share_persisted_roots_without_scanning() {
        let temp = Temp::new();
        let first = temp.0.join("first");
        let second = temp.0.join("second");
        fs::create_dir(&first).unwrap();
        fs::create_dir(&second).unwrap();
        fs::write(first.join("notes.md"), b"first").unwrap();
        fs::write(second.join("report.html"), b"second").unwrap();

        let state = RecentGenerated::new(&temp.0);
        let first_id = state.add_directory(&first).unwrap()[0].id;
        assert_eq!(state.list().unwrap().files.len(), 1);
        let folders = state.add_directory(&second).unwrap();
        assert_eq!(folders.len(), 2);
        assert_eq!(folders[0].id, first_id);
        let second_id = folders[1].id;
        assert!(state.state.lock().unwrap().candidates.is_empty());

        let files = state.list().unwrap().files;
        assert_eq!(files.len(), 2);
        let folders = state.list_directories().unwrap();
        assert_eq!(folders[1].id, second_id);
        assert!(state.candidate(&files[0].id).is_ok());
        let remaining = state.delete_directory(first_id).unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].id, second_id);
        assert!(state.state.lock().unwrap().candidates.is_empty());
        assert!(first.join("notes.md").exists());

        let reopened = RecentGenerated::new(&temp.0);
        assert_eq!(reopened.list_directories().unwrap()[0].id, second_id);
        let listed = reopened.list().unwrap();
        assert_eq!(listed.files.len(), 1);
        assert_eq!(listed.files[0].name, "report.html");
    }

    #[test]
    fn imports_the_single_directory_configuration_and_keeps_scanning_when_it_is_missing() {
        let temp = Temp::new();
        let previous = temp.0.join("previous");
        let next = temp.0.join("next");
        fs::create_dir(&previous).unwrap();
        fs::create_dir(&next).unwrap();
        fs::write(next.join("new.md"), b"new").unwrap();
        let path = previous.canonicalize().unwrap();
        let dir = open_absolute_dir(&path).unwrap();
        let identity = Identity::from_metadata(&dir.dir_metadata().unwrap());
        let state = RecentGenerated::new(&temp.0);
        let legacy = serde_json::json!({ "path": path, "identity": identity });
        fs::write(&state.config, serde_json::to_vec(&legacy).unwrap()).unwrap();

        let listed = state.list().unwrap();
        assert_eq!(listed.directories[0].path, path.to_str().unwrap());
        let previous_id = listed.directories[0].id;
        fs::remove_dir(&previous).unwrap();
        state.add_directory(&next).unwrap();
        let added = state.list().unwrap();
        assert_eq!(added.directories.len(), 2);
        assert!(added.incomplete);
        assert!(added.directories[0].unavailable);
        assert!(!added.directories[1].unavailable);
        assert_eq!(added.files[0].name, "new.md");

        let reopened = RecentGenerated::new(&temp.0);
        assert_eq!(reopened.list().unwrap().directories[0].id, previous_id);
        reopened.delete_directory(previous_id).unwrap();
        let removed = reopened.list().unwrap();
        assert_eq!(removed.directories.len(), 1);
        assert!(!removed.incomplete);
    }

    #[test]
    fn an_explicit_choice_recovers_invalid_configuration_and_preserves_the_original() {
        let temp = Temp::new();
        let root = temp.0.join("outputs");
        fs::create_dir(&root).unwrap();
        let state = RecentGenerated::new(&temp.0);
        let malformed = br#"{"path":"/bad\u0000path","identity":{"device":0,"inode":0,"birth":null}}"#;
        fs::write(&state.config, malformed).unwrap();
        assert!(state.list().is_err());

        let recovered = state.add_directory(&root).unwrap();
        assert_eq!(recovered.len(), 1);
        assert_eq!(recovered[0].path, root.canonicalize().unwrap().to_str().unwrap());
        let backup = fs::read_dir(&temp.0).unwrap().map(Result::unwrap).find(|entry| {
            entry.file_name().to_string_lossy().starts_with("recent-generated-directory.corrupt-")
        }).unwrap();
        assert_eq!(fs::read(backup.path()).unwrap(), malformed);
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
        state.add_directory(&root).unwrap();
        let listed = state.list().unwrap();
        let id = &listed.files[0].id;
        let candidate = state.candidate(id).unwrap();
        fs::rename(&nested, temp.0.join("moved")).unwrap();
        symlink(temp.0.join("moved"), &nested).unwrap();
        assert!(candidate.open_parent().is_err());
        assert!(state.candidate(id).is_err());
        fs::rename(&root, temp.0.join("first-outputs")).unwrap();
        fs::create_dir(&root).unwrap();
        let unavailable = state.list().unwrap();
        assert!(unavailable.incomplete);
        assert!(unavailable.files.is_empty());
        assert!(state.candidate(id).is_err());
        fs::write(root.join("replacement.md"), b"replacement").unwrap();
        state.add_directory(&root).unwrap();
        let reselected = state.list().unwrap();
        assert!(!reselected.incomplete);
        assert_eq!(reselected.directories[0].id, listed.directories[0].id);
        assert_eq!(reselected.files[0].name, "replacement.md");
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
        state.add_directory(&root).unwrap();
        let listed = state.list().unwrap();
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
    fn opens_a_listed_pdf_through_the_document_reader() {
        let temp = Temp::new();
        let root = temp.0.join("outputs");
        fs::create_dir(&root).unwrap();
        let pdf = include_bytes!("../../tests/fixtures/pdf/bug_jpx.pdf");
        fs::write(root.join("report.PDF"), pdf).unwrap();

        let state = RecentGenerated::new(&temp.0);
        state.add_directory(&root).unwrap();
        let listed = state.list().unwrap();
        assert_eq!(listed.files.len(), 1);
        assert_eq!(listed.files[0].name, "report.PDF");
        let candidate = state.candidate(&listed.files[0].id).unwrap();

        let broker = Arc::new(Broker::default());
        let runtime = BulkOpenRuntime::new(broker.clone()).unwrap();
        let queued = runtime.service.begin_recent(IntentStamp::capture(Origin::Picker), candidate).unwrap();
        let segment = runtime.service.get_segment(&queued.batch_id.0, 0).unwrap();
        assert!(segment.failures.is_empty());
        assert_eq!(segment.successes.len(), 1);
        let document = &segment.successes[0].document;
        assert_eq!(document.kind, "pdf");
        runtime.service.ack(BulkAck {
            batch_id: queued.batch_id,
            segment_index: Counter(0),
            operation_id: Id(Uuid::new_v4().to_string()),
        }).unwrap();
        let lease = broker.begin(&document.id.0, 1).unwrap();
        assert_eq!(broker.read(&lease.read_token, 0, lease.size_bytes).unwrap(), pdf);
        broker.end(&lease.read_token);
    }

    #[test]
    fn keeps_the_newest_ninety_across_folders_and_reports_truncated_directory_scans() {
        let temp = Temp::new();
        let first = temp.0.join("first");
        let second = temp.0.join("second");
        fs::create_dir(&first).unwrap();
        fs::create_dir(&second).unwrap();
        for index in 0..60 {
            fs::write(first.join(format!("{index:03}.md")), b"body").unwrap();
        }
        std::thread::sleep(Duration::from_millis(5));
        for index in 0..35 {
            fs::write(second.join(format!("{index:03}.html")), b"body").unwrap();
        }
        let state = RecentGenerated::new(&temp.0);
        state.add_directory(&first).unwrap();
        state.add_directory(&second).unwrap();
        let listed = state.list().unwrap();
        assert_eq!(listed.files.len(), 90);
        assert!(listed.files[..35].iter().all(|row| row.directory_id == listed.directories[1].id));
        assert!(listed.files[35..].iter().all(|row| row.directory_id == listed.directories[0].id));
        assert!(listed.files.windows(2).all(|rows| rows[0].created_ms >= rows[1].created_ms));
        assert!(!listed.incomplete);
        let dir = open_absolute_dir(&first.canonicalize().unwrap()).unwrap();
        let mut scanner = Scan { remaining: 1, ..Scan::default() };
        scanner.directory(&dir, Path::new(""), 0).unwrap();
        assert!(scanner.incomplete);
        assert!(scanner.limit_reached);
        assert!(scanner.newest.is_empty());

        fs::create_dir_all(first.join("nested/".repeat(MAX_DEPTH + 1))).unwrap();
        let partial = state.list().unwrap();
        assert!(partial.incomplete && partial.limit_reached);
        assert!(!partial.directories[0].unavailable);
        assert_eq!(partial.files.len(), MAX_FILES);
    }
}
