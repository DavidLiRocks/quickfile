//! Compiled only for isolated update acceptance. The fixture uses its own
//! private migration/session directory and a fixed loopback-only build input.
use super::{release::Source, Result};
use std::{os::unix::fs::MetadataExt, path::PathBuf};

pub fn root() -> Result<PathBuf> {
    let input = option_env!("QUICKFILE_FIXTURE_ROOT").ok_or("UPDATE_FIXTURE_ROOT")?;
    let path = PathBuf::from(input);
    let meta = path.symlink_metadata().map_err(|_| "UPDATE_FIXTURE_ROOT")?;
    if !meta.is_dir()
        || meta.uid() != unsafe { libc::geteuid() }
        || meta.mode() & 0o077 != 0
        || !path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.starts_with("quickfile-updater-fixture-"))
        || path.canonicalize().ok().as_ref() != Some(&path)
        || std::fs::read(path.join("fixture-marker")).ok().as_deref()
            != Some(b"QuickFile updater fixture v1\n")
    {
        return Err("UPDATE_FIXTURE_ROOT");
    }
    Ok(path)
}

pub fn source() -> Result<Source> {
    let origin = option_env!("QUICKFILE_FIXTURE_ORIGIN")
        .ok_or("UPDATE_UNAVAILABLE")?
        .parse()
        .map_err(|_| "UPDATE_UNAVAILABLE")?;
    Source::loopback(origin)
}
