use super::*;
use std::{
    fs::{File, Metadata, OpenOptions},
    io::Read,
    os::unix::fs::{MetadataExt, OpenOptionsExt},
};

// CommonCrypto processes the full release digest within the menu's
// one-second probe budget, including for an unoptimized QuickFile build.
#[repr(C)]
#[derive(Default)]
struct Sha256Context {
    count: [u32; 2],
    hash: [u32; 8],
    buffer: [u32; 16],
}

extern "C" {
    fn CC_SHA256_Init(context: *mut Sha256Context) -> libc::c_int;
    fn CC_SHA256_Update(
        context: *mut Sha256Context,
        bytes: *const libc::c_void,
        length: u32,
    ) -> libc::c_int;
    fn CC_SHA256_Final(digest: *mut u8, context: *mut Sha256Context) -> libc::c_int;
}

pub(crate) const VERSION: &str = "1.9.0";
// From the official pi-darwin-arm64.tar.gz for v1.9.0. The binary
// loads these two external code resources from the extracted package.
const RELEASE_FILES: [(&str, u64, &str); 3] = [
    (
        "pi",
        103_723_490,
        "44f81946984ef485eed0d8644f10da3db03cd43ccb86f790f93c26ceed6f66c9",
    ),
    (
        "native/darwin/prebuilds/darwin-arm64/darwin-platform.node",
        52_024,
        "36e909adf35c2734a2a52b3d65b7dbfb83f2278f306d51b7e32c5045516dfb7f",
    ),
    (
        "photon_rs_bg.wasm",
        1_881_634,
        "10468181565c56004c867f3a4af96f89a0ef5a63a72f2b5fb12c1f1992a3615c",
    ),
];

const GHOSTTY: App = App {
    bundle: "com.mitchellh.ghostty",
    team: "24VZTF6M5V",
    product: None,
    evidence_version: "1.4.0",
    capabilities: AGENT_UNVERIFIED,
};

#[derive(Clone, Debug, Eq, PartialEq)]
struct Stamp {
    device: u64,
    inode: u64,
    size: u64,
    modified: (i64, i64),
    changed: (i64, i64),
}

impl From<Metadata> for Stamp {
    fn from(metadata: Metadata) -> Self {
        Self {
            device: metadata.dev(),
            inode: metadata.ino(),
            size: metadata.len(),
            modified: (metadata.mtime(), metadata.mtime_nsec()),
            changed: (metadata.ctime(), metadata.ctime_nsec()),
        }
    }
}

pub(crate) struct DraftRoute {
    pub(crate) executable: PathBuf,
    pub(crate) terminal: PathBuf,
    pub(crate) identity: [u8; 32],
    files: Vec<(PathBuf, Stamp)>,
}

impl DraftRoute {
    pub(crate) fn accepts_peer(&self, executable: &Path) -> bool {
        executable == self.executable && self.is_current()
    }

    pub(crate) fn is_current(&self) -> bool {
        files_are_current(&self.files)
    }
}

fn files_are_current(files: &[(PathBuf, Stamp)]) -> bool {
    files.iter().all(|(path, stamp)| {
        path.symlink_metadata()
            .is_ok_and(|metadata| metadata.is_file() && *stamp == metadata.into())
    })
}

pub(crate) fn installation(deadline: Instant) -> Result<Option<Installation>, Reason> {
    Ok(verified_pi(deadline)?.map(|(installation, _)| installation))
}

pub(crate) struct PiRoutes {
    pub(crate) installation: Installation,
    pub(crate) draft: Option<DraftRoute>,
    files: Vec<(PathBuf, Stamp)>,
}

impl PiRoutes {
    pub(crate) fn is_current(&self) -> bool {
        files_are_current(&self.files)
    }

    pub(crate) fn identity(&self) -> [u8; 32] {
        self.draft
            .as_ref()
            .map_or(self.installation.identity, |draft| draft.identity)
    }
}

pub(crate) fn routes(deadline: Instant) -> Result<Option<PiRoutes>, Reason> {
    let Some((installation, files)) = verified_pi(deadline)? else {
        return Ok(None);
    };
    let draft = terminal_route(&installation, files.clone(), deadline)
        .ok()
        .flatten();
    check_deadline(deadline)?;
    Ok(Some(PiRoutes {
        installation,
        draft,
        files,
    }))
}

#[cfg(test)]
fn draft_route(deadline: Instant) -> Result<Option<DraftRoute>, Reason> {
    Ok(routes(deadline)?.and_then(|routes| routes.draft))
}

fn terminal_route(
    pi: &Installation,
    mut files: Vec<(PathBuf, Stamp)>,
    deadline: Instant,
) -> Result<Option<DraftRoute>, Reason> {
    let mut terminals = app_paths(GHOSTTY.bundle)
        .into_iter()
        .filter_map(|path| inspect_app(&path.ok()?, &GHOSTTY, deadline).ok().flatten())
        .filter(|terminal| terminal.version == GHOSTTY.evidence_version);
    let Some(terminal) = terminals.next() else {
        check_deadline(deadline)?;
        return Ok(None);
    };
    if terminals.any(|other| other.path != terminal.path) {
        return Err(Reason::IdentityUnverified);
    }
    let binary = terminal.path.join("Contents/MacOS/ghostty");
    let meta = binary.symlink_metadata().map_err(|_| Reason::ProbeFailed)?;
    if !meta.is_file() {
        return Err(Reason::IdentityUnverified);
    }
    files.push((binary, meta.into()));
    let mut combined = Sha256::new();
    combined.update(pi.identity);
    combined.update(terminal.identity);
    Ok(Some(DraftRoute {
        executable: pi.path.clone(),
        terminal: terminal.path,
        identity: combined.finalize().into(),
        files,
    }))
}

fn verified_pi(deadline: Instant) -> Result<Option<(Installation, Vec<(PathBuf, Stamp)>)>, Reason> {
    let mut candidates = Vec::new();
    if let Some(home) = std::env::home_dir().filter(|home| home.is_absolute()) {
        candidates.push(home.join(".local/bin/pi"));
    }
    candidates.extend(["/opt/homebrew/bin/pi", "/usr/local/bin/pi"].map(PathBuf::from));

    let mut verified = None;
    let mut failure = None;
    for candidate in candidates {
        check_deadline(deadline)?;
        let Some(path) = existing_path(candidate)? else {
            continue;
        };
        if verified
            .as_ref()
            .is_some_and(|(install, _): &(Installation, _)| install.path == path)
        {
            continue;
        }
        match inspect_release(&path, deadline) {
            Ok(install) if verified.is_none() => verified = Some(install),
            Ok(_) => return Err(Reason::IdentityUnverified),
            Err(reason) => {
                failure.get_or_insert(reason);
            }
        }
    }
    check_deadline(deadline)?;
    verified.map_or_else(
        || failure.map_or(Ok(None), Err),
        |install| Ok(Some(install)),
    )
}

fn inspect_release(
    executable: &Path,
    deadline: Instant,
) -> Result<(Installation, Vec<(PathBuf, Stamp)>), Reason> {
    let root = executable.parent().ok_or(Reason::IdentityUnverified)?;
    let mut files = Vec::new();
    for (relative_path, size, digest) in RELEASE_FILES {
        let path = if relative_path == "pi" {
            executable.to_path_buf()
        } else {
            root.join(relative_path)
        };
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(&path)
            .map_err(|_| Reason::IdentityUnverified)?;
        let metadata = file.metadata().map_err(|_| Reason::ProbeFailed)?;
        if !metadata.is_file()
            || metadata.len() != size
            || (relative_path == "pi" && metadata.permissions().mode() & 0o111 == 0)
        {
            return Err(Reason::IdentityUnverified);
        }
        let stamp = Stamp::from(metadata);
        let hash = digest_file(&file, size, deadline)?;
        let current = file.metadata().map_err(|_| Reason::ProbeFailed)?;
        if hash != digest || stamp != current.into() {
            return Err(Reason::IdentityUnverified);
        }
        files.push((path, stamp));
    }
    let installation = Installation::new(
        Route::Cli,
        executable.to_path_buf(),
        VERSION.to_owned(),
        RELEASE_FILES[0].2.as_bytes(),
        Capabilities::Agent {
            draft: Capability::Unverified,
            project: Capability::Unverified,
            run: Capability::RunProtocolProbed,
        },
    );
    Ok((installation, files))
}

fn digest_file(file: &File, size: u64, deadline: Instant) -> Result<String, Reason> {
    let mut context = Sha256Context::default();
    if unsafe { CC_SHA256_Init(&mut context) } != 1 {
        return Err(Reason::ProbeFailed);
    }
    let mut file = file.take(size + 1);
    let mut buffer = vec![0; 128 * 1024];
    loop {
        check_deadline(deadline)?;
        let bytes = file.read(&mut buffer).map_err(|_| Reason::ProbeFailed)?;
        if bytes == 0 {
            break;
        }
        if unsafe { CC_SHA256_Update(&mut context, buffer.as_ptr().cast(), bytes as u32) } != 1 {
            return Err(Reason::ProbeFailed);
        }
    }
    let mut digest = [0u8; 32];
    if unsafe { CC_SHA256_Final(digest.as_mut_ptr(), &mut context) } != 1 {
        return Err(Reason::ProbeFailed);
    }
    Ok(digest.iter().map(|byte| format!("{byte:02x}")).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_file_stamp_rejects_an_installation_replaced_after_verification() {
        let directory = tempfile::tempdir().unwrap();
        let executable = directory.path().join("pi");
        std::fs::write(&executable, b"first").unwrap();
        let route = DraftRoute {
            executable: executable.clone(),
            terminal: directory.path().to_path_buf(),
            identity: [0; 32],
            files: vec![(executable.clone(), executable.metadata().unwrap().into())],
        };
        assert!(route.accepts_peer(&executable));
        assert!(!route.accepts_peer(&directory.path().join("unrelated")));
        let replacement = directory.path().join("replacement");
        std::fs::write(&replacement, b"other").unwrap();
        std::fs::rename(replacement, &executable).unwrap();
        assert!(!route.accepts_peer(&executable));
    }

    #[test]
    #[ignore = "requires the verified Pi 1.9.0 distribution and Ghostty 1.4.0"]
    fn real_pi_distribution_and_terminal_resolve_within_the_discovery_budget() {
        let deadline = Instant::now() + std::time::Duration::from_secs(1);
        let draft = autoreleasepool(|_| draft_route(deadline)).unwrap().unwrap();
        assert!(draft.is_current());
        assert!(Instant::now() < deadline);
    }
}
