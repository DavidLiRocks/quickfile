use super::contracts::{ShareErrorCode, ShareFailure};
use crate::{
    immutable_snapshot::{ImmutableSnapshot, MAX_TEXT},
    native_fs::{self, FileStamp},
};
use cap_std::fs::Dir;
use std::{
    ffi::OsStr,
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

pub(crate) const RESULT_NAME: &str = "result.txt";

pub(crate) struct AgentTask {
    directory: Dir,
    cwd: PathBuf,
    attachment_name: String,
    // Close the pinned directory before TempDir removes it on Windows.
    _temporary: tempfile::TempDir,
}

impl AgentTask {
    pub(crate) fn stage(
        file_name: &OsStr,
        snapshot: &ImmutableSnapshot,
    ) -> Result<Self, ShareFailure> {
        let task = Self::new(file_name).map_err(|_| ShareErrorCode::AttachmentUnavailable)?;
        let mut destination = native_fs::private_options()
            .write(true)
            .create_new(true)
            .open(task.cwd.join(task.attachment_name()))
            .map_err(|_| ShareErrorCode::AttachmentUnavailable)?;
        let mut offset = 0;
        while offset < snapshot.byte_length() {
            let length = (snapshot.byte_length() - offset).min(1024 * 1024);
            let bytes = snapshot
                .read_range(offset, length)
                .map_err(|e| ShareFailure::file(e.0))?;
            destination
                .write_all(&bytes)
                .map_err(|_| ShareErrorCode::AttachmentUnavailable)?;
            offset += length;
        }
        Ok(task)
    }

    pub(crate) fn new(file_name: &OsStr) -> io::Result<Self> {
        let mut builder = tempfile::Builder::new();
        builder.prefix("quickfile-agent-");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            builder.permissions(fs::Permissions::from_mode(0o700));
        }
        let temporary = builder.tempdir()?;
        let cwd = temporary.path().canonicalize()?;
        let directory = Dir::from_std_file(native_fs::open_canonical_directory(&cwd)?);
        let name = Path::new(file_name)
            .file_name()
            .and_then(OsStr::to_str)
            .unwrap_or("document");
        // Files named AGENTS.md or similar must stay out of the CLI's project root.
        directory.create_dir("input")?;
        let attachment_name = format!("input/{name}");
        Ok(Self {
            _temporary: temporary,
            directory,
            cwd,
            attachment_name,
        })
    }

    pub(crate) fn cwd(&self) -> &Path {
        &self.cwd
    }

    pub(crate) fn attachment_name(&self) -> &str {
        &self.attachment_name
    }

    pub(crate) fn read_result(&self) -> Result<Option<String>, ShareFailure> {
        use ShareErrorCode::*;
        if !native_fs::verify_directory(&self.directory, &self.cwd).unwrap_or(false) {
            return Err(FileForbidden.into());
        }
        let path = Path::new(RESULT_NAME);
        match self.directory.symlink_metadata(path) {
            Ok(metadata) if metadata.is_file() => (),
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            _ => return Err(FileForbidden.into()),
        }
        let mut file =
            native_fs::open_relative_file(&self.directory, path).map_err(|_| FileForbidden)?;
        let before = result_stamp(&file)?;
        if before.size > MAX_TEXT {
            return Err(FileTooLarge.into());
        }
        let mut bytes = Vec::with_capacity(before.size as usize);
        (&mut file)
            .take(MAX_TEXT + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| FileForbidden)?;
        if bytes.len() as u64 > MAX_TEXT {
            return Err(FileTooLarge.into());
        }
        let current =
            native_fs::open_relative_file(&self.directory, path).map_err(|_| FileChanged)?;
        if bytes.len() as u64 != before.size
            || result_stamp(&file)? != before
            || result_stamp(&current)? != before
            || !native_fs::verify_directory(&self.directory, &self.cwd).unwrap_or(false)
        {
            return Err(FileChanged.into());
        }
        let text = String::from_utf8(bytes).map_err(|_| FileForbidden)?;
        if text
            .chars()
            .any(|ch| ch.is_control() && !matches!(ch, '\t' | '\n' | '\r' | '\u{c}'))
        {
            return Err(FileForbidden.into());
        }
        Ok(Some(text))
    }
}

fn result_stamp(file: &File) -> Result<FileStamp, ShareFailure> {
    let metadata = file.metadata().map_err(|_| ShareErrorCode::FileForbidden)?;
    if !native_fs::regular_file(&metadata) {
        return Err(ShareErrorCode::FileForbidden.into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.nlink() != 1 {
            return Err(ShareErrorCode::FileForbidden.into());
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        };
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
            || info.nNumberOfLinks != 1
        {
            return Err(ShareErrorCode::FileForbidden.into());
        }
    }
    FileStamp::of(file).map_err(|_| ShareErrorCode::FileForbidden.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collects_only_the_fixed_regular_utf8_file_within_budget() {
        let task = AgentTask::new(OsStr::new("original name.md")).unwrap();
        let path = task.cwd().join(RESULT_NAME);
        fs::write(task.cwd().join("other.txt"), "ignored").unwrap();
        assert_eq!(task.read_result().unwrap(), None);
        fs::create_dir(&path).unwrap();
        assert_eq!(
            task.read_result().unwrap_err().code,
            ShareErrorCode::FileForbidden
        );
        fs::remove_dir(&path).unwrap();
        for invalid in [b"\xff".as_slice(), b"nul\0"] {
            fs::write(&path, invalid).unwrap();
            assert_eq!(
                task.read_result().unwrap_err().code,
                ShareErrorCode::FileForbidden
            );
        }
        fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_len(MAX_TEXT + 1)
            .unwrap();
        assert_eq!(
            task.read_result().unwrap_err().code,
            ShareErrorCode::FileTooLarge
        );
        fs::write(&path, "结果\r\n").unwrap();
        assert_eq!(task.read_result().unwrap().as_deref(), Some("结果\r\n"));
        fs::write(&path, "").unwrap();
        assert_eq!(task.read_result().unwrap().as_deref(), Some(""));
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symbolic_and_hard_links_and_a_replaced_task_directory() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let task = AgentTask::new(OsStr::new("source.txt")).unwrap();
        assert_eq!(
            fs::metadata(task.cwd()).unwrap().permissions().mode() & 0o777,
            0o700
        );
        let outside = tempfile::tempdir().unwrap();
        let external = outside.path().join("outside.txt");
        let result = task.cwd().join(RESULT_NAME);
        fs::write(&external, "outside").unwrap();
        symlink(&external, &result).unwrap();
        assert_eq!(
            task.read_result().unwrap_err().code,
            ShareErrorCode::FileForbidden
        );
        fs::remove_file(&result).unwrap();
        fs::hard_link(&external, &result).unwrap();
        assert_eq!(
            task.read_result().unwrap_err().code,
            ShareErrorCode::FileForbidden
        );
        fs::remove_file(&result).unwrap();
        fs::rename(task.cwd(), outside.path().join("moved")).unwrap();
        symlink(outside.path(), task.cwd()).unwrap();
        assert_eq!(
            task.read_result().unwrap_err().code,
            ShareErrorCode::FileForbidden
        );
        assert_eq!(fs::read_to_string(&external).unwrap(), "outside");
    }
}
