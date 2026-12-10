use crate::native_fs::{identity, open_canonical_directory, open_private_file, FileIdentity};
use std::{
    collections::HashMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
};

const MAX_TRUST_BYTES: u64 = 256 * 1024;
const MAX_GIT_POINTER_BYTES: u64 = 4096;

#[derive(Debug, Eq, PartialEq)]
pub(super) struct DraftProject {
    source: PathBuf,
    pub(super) directory: PathBuf,
    pub(super) agent_directory: PathBuf,
    identity: FileIdentity,
    agent_identity: FileIdentity,
}

impl DraftProject {
    pub(super) fn locate(source: &Path) -> Option<Self> {
        let configured = std::env::var_os("PI_CODING_AGENT_DIR")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from);
        let directory = match configured {
            Some(path) if path.is_absolute() => path,
            Some(path) => std::env::home_dir()?.join(path.strip_prefix("~").ok()?),
            None => std::env::home_dir()?.join(".pi/agent"),
        };
        Self::resolve(source, &directory.canonicalize().ok()?)
    }

    pub(super) fn is_current(&self) -> bool {
        Self::resolve(&self.source, &self.agent_directory).as_ref() == Some(self)
    }

    pub(super) fn resolve(source: &Path, agent_directory: &Path) -> Option<Self> {
        let parent = source.parent()?;
        if !parent.is_absolute() || parent.canonicalize().ok()?.as_path() != parent {
            return None;
        }
        let directory = nearest_git_worktree(parent)?;
        // Launch Services transports arguments as Unicode strings.
        directory.to_str()?;
        agent_directory.to_str()?;
        let config = read_bounded(&agent_directory.join("trust.json"), MAX_TRUST_BYTES)?;
        let config = config.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&config);
        let trust: HashMap<PathBuf, Option<bool>> = serde_json::from_slice(config).ok()?;
        // Pi stores canonical paths from its project trust prompt or /trust.
        // Require an explicit decision for this workspace, respecting a denial
        // in the original file's subtree.
        if trust.get(directory) != Some(&Some(true))
            || parent
                .ancestors()
                .take_while(|path| *path != directory)
                .find_map(|path| trust.get(path).copied().flatten())
                == Some(false)
        {
            return None;
        }
        let project_identity = identity(&open_canonical_directory(directory).ok()?).ok()?;
        let agent_identity = identity(&open_canonical_directory(agent_directory).ok()?).ok()?;
        Some(Self {
            source: source.to_path_buf(),
            directory: directory.to_path_buf(),
            agent_directory: agent_directory.to_path_buf(),
            identity: project_identity,
            agent_identity,
        })
    }
}

fn nearest_git_worktree(parent: &Path) -> Option<&Path> {
    for directory in parent.ancestors().filter(|path| path.parent().is_some()) {
        let marker = directory.join(".git");
        let meta = match fs::symlink_metadata(&marker) {
            Ok(meta) => meta,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => return None,
        };
        if meta.is_dir() {
            return marker.join("HEAD").is_file().then_some(directory);
        }
        // Worktrees and submodules have a gitfile. Any unexpected marker also
        // stops the scan so a nearer workspace never falls through to an outer one.
        if !meta.is_file() {
            return None;
        }
        let raw = read_bounded(&marker, MAX_GIT_POINTER_BYTES)?;
        let target = std::str::from_utf8(&raw).ok()?.strip_prefix("gitdir: ")?;
        let target = target.trim_end_matches(['\n', '\r']);
        return (!target.is_empty() && directory.join(target).join("HEAD").is_file())
            .then_some(directory);
    }
    None
}

fn read_bounded(path: &Path, limit: u64) -> Option<Vec<u8>> {
    let mut bytes = Vec::new();
    open_private_file(path)
        .ok()?
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    (bytes.len() as u64 <= limit).then_some(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn trust(directory: &Path, entries: serde_json::Value) {
        fs::write(directory.join("trust.json"), entries.to_string()).unwrap();
    }

    fn repository(directory: &Path) {
        fs::create_dir_all(directory.join(".git")).unwrap();
        fs::write(directory.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
    }

    #[test]
    fn uses_only_the_nearest_explicitly_trusted_workspace() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let config = root.join("profile");
        fs::create_dir(&config).unwrap();
        let project = root.join("项目 + #");
        let parent = project.join("sources");
        let source = parent.join("文件.txt");
        repository(&project);
        fs::create_dir(&parent).unwrap();
        fs::write(&source, "synthetic").unwrap();
        trust(&config, json!({(root.to_str().unwrap()):true}));
        assert!(DraftProject::resolve(&source, &config).is_none());

        trust(&config, json!({(project.to_str().unwrap()):true}));
        let draft = DraftProject::resolve(&source, &config).unwrap();
        assert_eq!(draft.directory, project);
        assert_eq!(draft.source, source);
        assert!(draft.is_current());

        trust(
            &config,
            json!({
                (project.to_str().unwrap()):true,
                (parent.to_str().unwrap()):false
            }),
        );
        assert!(!draft.is_current());
        let child = parent.join("trusted");
        fs::create_dir(&child).unwrap();
        let child_source = child.join("file.txt");
        fs::write(&child_source, "synthetic").unwrap();
        trust(
            &config,
            json!({
                (project.to_str().unwrap()): true,
                (parent.to_str().unwrap()): false,
                (child.to_str().unwrap()): true
            }),
        );
        assert_eq!(
            DraftProject::resolve(&child_source, &config)
                .unwrap()
                .directory,
            project
        );
        trust(&config, json!({(project.to_str().unwrap()):true}));

        repository(&parent);
        assert!(!draft.is_current());
        assert!(DraftProject::resolve(&source, &config).is_none());
        trust(&config, json!({(parent.to_str().unwrap()):true}));
        assert_eq!(
            DraftProject::resolve(&source, &config).unwrap().directory,
            parent
        );
    }

    #[test]
    fn supports_gitfiles_and_detects_workspace_replacement() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let project = root.join("worktree");
        let metadata = root.join("worktree data");
        fs::create_dir(&project).unwrap();
        fs::create_dir(&metadata).unwrap();
        fs::write(metadata.join("HEAD"), "ref: refs/heads/main\n").unwrap();
        fs::write(project.join(".git"), "gitdir: ../worktree data\n").unwrap();
        let source = project.join("source.md");
        fs::write(&source, "synthetic").unwrap();
        trust(&root, json!({(project.to_str().unwrap()):true}));
        let draft = DraftProject::resolve(&source, &root).unwrap();
        assert_eq!(draft.directory, project);

        fs::rename(&project, root.join("renamed")).unwrap();
        repository(&project);
        fs::write(&source, "synthetic").unwrap();
        assert!(!draft.is_current());
    }
}
