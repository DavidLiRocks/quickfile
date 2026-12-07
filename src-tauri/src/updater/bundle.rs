use super::{release::system_version, Result, EXPANDED_LIMIT};
use flate2::bufread::GzDecoder;
use std::{
    collections::HashSet,
    fs::{self, File, OpenOptions},
    io::{self, Read},
    os::unix::fs::{symlink, OpenOptionsExt, PermissionsExt},
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
};
use tokio_util::sync::CancellationToken;

pub const APP: &str = "QuickFile.app";
pub const APP_ID: &str = "dev.quickfile.reader";
pub const EXECUTABLE: &str = "Contents/MacOS/quickfile";
pub const EXTENSION: &str = "Contents/PlugIns/QuickFileQuickLook.appex";
pub const EXTENSION_ID: &str = "dev.quickfile.reader.quicklook.markdown";

pub fn unpack(bytes: &[u8], root: &Path, cancel: &CancellationToken) -> Result<PathBuf> {
    let decoded = GzDecoder::new(bytes);
    let mut archive = tar::Archive::new(decoded.take(EXPANDED_LIMIT + 1));
    let invalid = |_| "UPDATE_ARCHIVE_INVALID";
    let mut seen = HashSet::new();
    let mut links = Vec::new();
    for entry in archive.entries().map_err(invalid)? {
        if cancel.is_cancelled() {
            return Err("UPDATE_CANCELLED");
        }
        let mut entry = entry.map_err(invalid)?;
        let kind = entry.header().entry_type();
        let relative = entry.path().map_err(invalid)?.into_owned();
        let mut parts = relative.components();
        if parts.next() != Some(Component::Normal(APP.as_ref()))
            || !parts.all(|part| matches!(part, Component::Normal(_)))
            || seen.len() >= 24_000
            || !seen.insert(relative.clone())
            || (relative == Path::new(APP) && !kind.is_dir())
        {
            return Err("UPDATE_ARCHIVE_INVALID");
        }
        let dest = root.join(relative);
        if kind.is_dir() {
            fs::create_dir_all(&dest).map_err(invalid)?;
        } else if kind.is_file() {
            fs::create_dir_all(dest.parent().unwrap()).map_err(invalid)?;
            let mode = if entry.header().mode().map_err(invalid)? & 0o111 == 0 {
                0o644
            } else {
                0o755
            };
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(mode)
                .open(dest)
                .map_err(invalid)?;
            let expected = entry.size();
            if io::copy(&mut entry, &mut file).map_err(invalid)? != expected {
                return Err("UPDATE_ARCHIVE_INVALID");
            }
        } else if kind.is_symlink() {
            let target = entry
                .link_name()
                .map_err(invalid)?
                .ok_or("UPDATE_ARCHIVE_INVALID")?
                .into_owned();
            if target.as_os_str().is_empty()
                || !target
                    .components()
                    .all(|part| matches!(part, Component::Normal(_) | Component::CurDir))
            {
                return Err("UPDATE_ARCHIVE_INVALID");
            }
            fs::create_dir_all(dest.parent().unwrap()).map_err(invalid)?;
            links.push((dest, target));
        } else {
            return Err("UPDATE_ARCHIVE_INVALID");
        }
    }
    // Consume gzip's footer and enforce the bound on actual expanded bytes, including tar padding.
    let mut decoded = archive.into_inner();
    let mut tail = [0; 8192];
    let mut padding = 0;
    loop {
        let read = decoded.read(&mut tail).map_err(invalid)?;
        if read == 0 {
            break;
        }
        padding += read;
        if padding > 64 * 1024 || tail[..read].iter().any(|byte| *byte != 0) {
            return Err("UPDATE_ARCHIVE_INVALID");
        }
    }
    if decoded.limit() == 0
        || !decoded.into_inner().into_inner().is_empty()
        || !seen.contains(Path::new(APP))
    {
        return Err("UPDATE_ARCHIVE_INVALID");
    }
    for (dest, target) in links {
        symlink(target, dest).map_err(invalid)?;
    }
    Ok(root.join(APP))
}

fn plist_field<'a>(info: &'a plist::Dictionary, name: &str) -> Result<&'a str> {
    info.get(name)
        .and_then(plist::Value::as_string)
        .ok_or("UPDATE_BUNDLE_INVALID")
}

fn validate_one(
    root: &Path,
    version: &str,
    minimum: Option<&str>,
    id: &str,
    name: &str,
    kind: &str,
) -> Result<()> {
    if root.canonicalize().ok().as_deref() != Some(root) || !root.is_dir() {
        return Err("UPDATE_BUNDLE_INVALID");
    }
    let info_path = root.join("Contents/Info.plist");
    if info_path.canonicalize().ok().as_deref() != Some(&info_path) {
        return Err("UPDATE_BUNDLE_INVALID");
    }
    let info: plist::Dictionary =
        plist::from_file(info_path).map_err(|_| "UPDATE_BUNDLE_INVALID")?;
    if plist_field(&info, "CFBundleIdentifier")? != id
        || plist_field(&info, "CFBundlePackageType")? != kind
        || plist_field(&info, "CFBundleExecutable")? != name
        || plist_field(&info, "CFBundleShortVersionString")? != version
        || plist_field(&info, "CFBundleVersion")? != version
    {
        return Err("UPDATE_BUNDLE_INVALID");
    }
    let declared = system_version(plist_field(&info, "LSMinimumSystemVersion")?)?;
    if let Some(minimum) = minimum {
        if declared != system_version(minimum)? {
            return Err("UPDATE_BUNDLE_INVALID");
        }
    }
    let executable = root.join("Contents/MacOS").join(name);
    if executable.canonicalize().ok().as_deref() != Some(&executable)
        || !executable
            .metadata()
            .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
        || !macho_for_system(&executable, declared.major, declared.minor, declared.patch)
            .unwrap_or(false)
    {
        return Err("UPDATE_BUNDLE_INVALID");
    }
    Ok(())
}

fn macho_for_system(path: &Path, major: u64, minor: u64, patch: u64) -> io::Result<bool> {
    let mut file = File::open(path)?;
    let mut header = [0; 32];
    file.read_exact(&mut header)?;
    let word = |bytes: &[u8]| u32::from_le_bytes(bytes[..4].try_into().unwrap());
    let commands = word(&header[16..]);
    let size = word(&header[20..]) as usize;
    if word(&header) != 0xfeedfacf
        || word(&header[4..]) != 0x0100000c
        || word(&header[8..]) & 0xff != 0
        || word(&header[12..]) != 2
        || size > 1024 * 1024
    {
        return Ok(false);
    }
    let mut data = vec![0; size];
    file.read_exact(&mut data)?;
    let mut data = data.as_slice();
    let mut found = None;
    for _ in 0..commands {
        if data.len() < 8 {
            return Ok(false);
        }
        let length = word(&data[4..]) as usize;
        if !(8..=data.len()).contains(&length) {
            return Ok(false);
        }
        let minimum = match word(data) {
            0x32 if length >= 24 && word(&data[8..]) == 1 => Some(word(&data[12..])),
            0x32 => return Ok(false),
            0x24 if length >= 16 => Some(word(&data[8..])),
            _ => None,
        };
        if let Some(minimum) = minimum {
            if found.replace(minimum).is_some() {
                return Ok(false);
            }
        }
        data = &data[length..];
    }
    Ok(data.is_empty()
        && found.is_some_and(|value| {
            (
                u64::from(value >> 16),
                u64::from(value >> 8 & 255),
                u64::from(value & 255),
            ) <= (major, minor, patch)
        }))
}

pub fn validate(root: &Path, version: &str, minimum: Option<&str>) -> Result<String> {
    validate_one(root, version, minimum, APP_ID, "quickfile", "APPL")?;
    let extension = root.join(EXTENSION);
    validate_one(
        &extension,
        version,
        minimum,
        EXTENSION_ID,
        "QuickFileQuickLook",
        "XPC!",
    )?;
    let info: plist::Dictionary = plist::from_file(extension.join("Contents/Info.plist"))
        .map_err(|_| "UPDATE_BUNDLE_INVALID")?;
    if info
        .get("NSExtension")
        .and_then(plist::Value::as_dictionary)
        .and_then(|row| row.get("NSExtensionPointIdentifier"))
        .and_then(plist::Value::as_string)
        != Some("com.apple.quicklook.preview")
    {
        return Err("UPDATE_BUNDLE_INVALID");
    }
    if !Command::new("/usr/bin/codesign")
        .args(["--verify", "--strict", "--deep", "--all-architectures"])
        .arg(root)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
    {
        return Err("UPDATE_CODE_SIGNATURE");
    }
    let output = Command::new("/usr/bin/codesign")
        .args(["--display", "--verbose=4"])
        .arg(root)
        .output()
        .map_err(|_| "UPDATE_CODE_SIGNATURE")?;
    if !output.status.success() {
        return Err("UPDATE_CODE_SIGNATURE");
    }
    String::from_utf8_lossy(&output.stderr)
        .lines()
        .find_map(|line| line.strip_prefix("CDHash="))
        .filter(|value| value.len() == 40 && value.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .map(str::to_owned)
        .ok_or("UPDATE_CODE_SIGNATURE")
}

pub fn sync_tree(path: &Path) -> io::Result<()> {
    let meta = path.symlink_metadata()?;
    if meta.is_symlink() {
        return Ok(());
    }
    if meta.is_dir() {
        for item in fs::read_dir(path)? {
            sync_tree(&item?.path())?;
        }
    }
    File::open(path)?.sync_all()
}
