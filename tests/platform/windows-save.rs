use super::*;
use std::{fs, os::windows::fs::OpenOptionsExt, process::Command};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
};

struct Fixture {
    root: PathBuf,
    path: PathBuf,
    broker: Broker,
    document: RegisteredDto,
    read: TextReadDto,
}

impl Fixture {
    fn new(bytes: &[u8]) -> Self {
        let root = PathBuf::from(std::env::var_os("QF_M03_2_FS_ROOT").unwrap())
            .join(Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        let path = root.join("source 文本.md");
        fs::write(&path, bytes).unwrap();
        let broker = Broker::default();
        let document = broker.register_document(&path).unwrap();
        let read = broker
            .begin_text_read(&document.id, &document.registration_id, 1)
            .unwrap();
        Self {
            root,
            path,
            broker,
            document,
            read,
        }
    }

    fn request(&self, bytes: &[u8]) -> SaveBeginRequest {
        SaveBeginRequest {
            document_id: self.document.id.clone(),
            registration_id: self.document.registration_id.clone(),
            save_operation_id: Uuid::new_v4().to_string(),
            buffer_revision: 42,
            base_version: self.read.base_version.clone(),
            byte_length: bytes.len() as u64,
            sha256: sha256(bytes),
            overwrite_conflict_token: None,
        }
    }

    fn upload(&self, request: &SaveBeginRequest, bytes: &[u8]) -> String {
        let reply = self.broker.begin_document_save(request.clone()).unwrap();
        let SaveResult::Pending { save_token, .. } = reply else {
            panic!("{reply:?}")
        };
        if !bytes.is_empty() {
            let reply = self
                .broker
                .write_document_save_chunk(&save_token, 0, bytes)
                .unwrap();
            assert!(matches!(reply, SaveResult::Pending { .. }), "{reply:?}");
        }
        save_token
    }

    fn root_entries(&self) -> Vec<std::ffi::OsString> {
        fs::read_dir(&self.root)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect()
    }

    fn read(&self) -> TextReadDto {
        self.broker
            .begin_text_read(&self.document.id, &self.document.registration_id, 2)
            .unwrap()
    }

    fn assert_failed(&self, reply: SaveResult, code: &str) {
        assert!(
            matches!(&reply, SaveResult::Failed { error, recovery_file: None, .. } if error.code == code),
            "{reply:?}"
        );
        assert_eq!(self.root_entries(), [self.path.file_name().unwrap()]);
    }

    fn set_fault(&self, token: &str, fault: &'static str) {
        self.broker.save_job(token).unwrap().lock().unwrap().fault = Some(fault);
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.broker.release(&self.document.id);
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn broker_saves_a_unicode_ntfs_path_and_replays_the_exact_committed_revision() {
    let fixture = Fixture::new(b"\xef\xbb\xbfold\r\nsecond\rthird\n");
    assert!(fixture.read.writable);
    let content = b"\xef\xbb\xbfnew\r\nsecond\rthird\n";
    let request = fixture.request(content);
    let token = fixture.upload(&request, content);
    assert_eq!(
        fs::read(&fixture.path).unwrap(),
        b"\xef\xbb\xbfold\r\nsecond\rthird\n"
    );
    let reply = fixture.broker.commit_document_save(&token).unwrap();
    let SaveResult::Committed {
        buffer_revision: 42,
        disk_revision: Some(revision),
        durability_warning: None,
        ..
    } = &reply
    else {
        panic!("{reply:?}")
    };
    assert_eq!(fs::read(&fixture.path).unwrap(), content);
    assert_eq!(fixture.root_entries(), [fixture.path.file_name().unwrap()]);
    let read = fixture
        .broker
        .begin_text_read(&fixture.document.id, &fixture.document.registration_id, 2)
        .unwrap();
    assert_eq!(&read.disk_revision, revision);
    assert!(read.writable);
    let query = fixture
        .broker
        .get_document_save_result(
            &request.document_id,
            &request.registration_id,
            &request.save_operation_id,
        )
        .unwrap();
    assert_eq!(
        serde_json::to_value(query).unwrap(),
        serde_json::to_value(reply).unwrap()
    );
}

fn icacls(path: &Path, arguments: &[&str]) {
    let output = Command::new("icacls.exe")
        .arg(path)
        .args(arguments)
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
}

fn dacl_on_disk(file: &Path, output: &Path) -> String {
    let result = Command::new("icacls.exe")
        .arg(file)
        .arg("/save")
        .arg(output)
        .output()
        .unwrap();
    assert!(result.status.success(), "{result:?}");
    let bytes = fs::read(output).unwrap();
    fs::remove_file(output).unwrap();
    let text: Vec<_> = bytes
        .chunks_exact(2)
        .map(|b| u16::from_le_bytes([b[0], b[1]]))
        .collect();
    let descriptor =
        String::from_utf16(text.split(|c| *c == u16::from(b'\n')).nth(1).unwrap()).unwrap();
    // Windows may clear the auto-inherited control bit on a newly assigned DACL.
    descriptor.replacen("D:PAI(", "D:P(", 1)
}

#[test]
fn replacement_preserves_the_protected_ntfs_dacl() {
    let fixture = Fixture::new(b"original");
    icacls(
        &fixture.path,
        &["/inheritance:d", "/grant", "*S-1-5-32-545:(R)"],
    );
    let acl_file = fixture.root.join("acl.txt");
    let before = dacl_on_disk(&fixture.path, &acl_file);
    assert!(before.starts_with("D:P("));
    let staged = fixture.upload(&fixture.request(b"new"), b"new");
    let result = fixture.broker.commit_document_save(&staged).unwrap();
    assert!(matches!(result, SaveResult::Committed { .. }), "{result:?}");
    assert_eq!(dacl_on_disk(&fixture.path, &acl_file), before);
    assert_eq!(fs::read(&fixture.path).unwrap(), b"new");
}

#[test]
fn preserves_a_zone_identifier_without_changing_the_written_text() {
    let fixture = Fixture::new(b"original");
    let mut name = fixture.path.as_os_str().to_os_string();
    name.push(":Zone.Identifier");
    let zone = b"[ZoneTransfer]\r\nZoneId=3\r\n";
    fs::write(&name, zone).unwrap();
    let token = fixture.upload(&fixture.request(b"draft"), b"draft");
    let reply = fixture.broker.commit_document_save(&token).unwrap();
    assert!(matches!(reply, SaveResult::Committed { .. }), "{reply:?}");
    assert_eq!(fs::read(&fixture.path).unwrap(), b"draft");
    assert_eq!(fs::read(name).unwrap(), zone);
}

#[test]
fn readonly_attribute_file_acl_and_parent_acl_each_block_writeback() {
    let fixture = Fixture::new(b"original");
    let before = fs::metadata(&fixture.path).unwrap().permissions();
    let mut permissions = before.clone();
    permissions.set_readonly(true);
    fs::set_permissions(&fixture.path, permissions).unwrap();
    let read = fixture.read();
    fs::set_permissions(&fixture.path, before).unwrap();
    assert!(!read.writable);

    for (path, restriction, code) in [
        (&fixture.path, Some("*S-1-1-0:(WD)"), "SAVE_ACCESS_DENIED"),
        (&fixture.root, Some("*S-1-1-0:(WD)"), "SAVE_ACCESS_DENIED"),
        (&fixture.path, None, "SAVE_READ_ONLY"),
    ] {
        let permissions = fs::metadata(path).unwrap().permissions();
        if let Some(restriction) = restriction {
            icacls(path, &["/deny", restriction]);
        } else {
            let mut readonly = permissions.clone();
            readonly.set_readonly(true);
            fs::set_permissions(path, readonly).unwrap();
        }
        let read = fixture.read();
        let outcome = fixture
            .broker
            .begin_document_save(fixture.request(b"blocked"))
            .unwrap();
        if restriction.is_some() {
            icacls(path, &["/remove:d", "*S-1-1-0"]);
        } else {
            fs::set_permissions(path, permissions).unwrap();
        }
        assert!(!read.writable);
        fixture.assert_failed(outcome, code);
        assert_eq!(fs::read(&fixture.path).unwrap(), b"original");
    }
    let token = fixture.upload(&fixture.request(b"draft"), b"draft");
    let permissions = fs::metadata(&fixture.path).unwrap().permissions();
    let mut readonly = permissions.clone();
    readonly.set_readonly(true);
    fs::set_permissions(&fixture.path, readonly).unwrap();
    let outcome = fixture.broker.commit_document_save(&token).unwrap();
    fs::set_permissions(&fixture.path, permissions).unwrap();
    fixture.assert_failed(outcome, "SAVE_READ_ONLY");
    assert!(fixture.read().writable);
}

#[test]
fn sharing_failures_preserve_original_and_allow_retry_after_handles_close() {
    let fixture = Fixture::new(b"original");
    let reader = fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(&fixture.path)
        .unwrap();
    assert!(fixture.read().writable);
    let reply = fixture
        .broker
        .begin_document_save(fixture.request(b"blocked"))
        .unwrap();
    fixture.assert_failed(reply, "SAVE_SHARING_VIOLATION");
    drop(reader);

    let request = fixture.request(b"new");
    let token = fixture.upload(&request, b"new");
    let writer = fs::OpenOptions::new()
        .write(true)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
        .open(&fixture.path)
        .unwrap();
    let reply = fixture.broker.commit_document_save(&token).unwrap();
    fixture.assert_failed(reply, "SAVE_SHARING_VIOLATION");
    assert_eq!(fs::read(&fixture.path).unwrap(), b"original");
    drop(writer);
    let token = fixture.upload(&fixture.request(b"new"), b"new");
    assert!(matches!(
        fixture.broker.commit_document_save(&token).unwrap(),
        SaveResult::Committed { .. }
    ));
    assert_eq!(fs::read(&fixture.path).unwrap(), b"new");
}

#[test]
fn external_in_place_write_and_replacement_require_new_overwrite_confirmations() {
    let fixture = Fixture::new(b"before");
    let bytes = b"draft";
    let request = fixture.request(bytes);
    let staged = fixture.upload(&request, bytes);
    let times = fs::File::open(&fixture.path).unwrap().metadata().unwrap();
    fs::write(&fixture.path, b"writer").unwrap();
    fs::OpenOptions::new()
        .write(true)
        .open(&fixture.path)
        .unwrap()
        .set_times(fs::FileTimes::new().set_modified(times.modified().unwrap()))
        .unwrap();
    let reply = fixture.broker.commit_document_save(&staged).unwrap();
    let SaveResult::Conflict {
        disk,
        conflict_token,
        recovery_file: None,
        ..
    } = reply
    else {
        panic!("{reply:?}")
    };
    assert_eq!(disk.sha256, sha256(b"writer"));

    let mut overwrite = fixture.request(bytes);
    overwrite.overwrite_conflict_token = Some(conflict_token);
    let staged = fixture.upload(&overwrite, bytes);
    let next = fixture.root.join("external.md");
    fs::write(&next, b"writer").unwrap();
    fs::rename(next, &fixture.path).unwrap();
    let reply = fixture.broker.commit_document_save(&staged).unwrap();
    let SaveResult::Conflict {
        disk: replacement,
        conflict_token,
        recovery_file: None,
        ..
    } = reply
    else {
        panic!("{reply:?}")
    };
    assert_ne!(disk.identity, replacement.identity);
    assert_eq!(replacement.sha256, disk.sha256);
    assert_eq!(fs::read(&fixture.path).unwrap(), b"writer");

    let mut overwrite = fixture.request(bytes);
    overwrite.overwrite_conflict_token = Some(conflict_token);
    let staged = fixture.upload(&overwrite, bytes);
    assert!(matches!(
        fixture.broker.commit_document_save(&staged).unwrap(),
        SaveResult::Committed { .. }
    ));
    assert_eq!(fs::read(&fixture.path).unwrap(), bytes);
}

#[test]
fn failure_before_and_after_displacing_the_original_restores_the_original_identity() {
    let fixture = Fixture::new(b"unchanged");
    for (fault, code) in [
        ("metadata", "SAVE_METADATA_FAILED"),
        ("flush", "SAVE_FLUSH_FAILED"),
        ("rename", "SAVE_REPLACE_FAILED"),
        ("publish", "SAVE_REPLACE_FAILED"),
    ] {
        let token = fixture.upload(&fixture.request(b"draft"), b"draft");
        fixture.set_fault(&token, fault);
        fixture.assert_failed(fixture.broker.commit_document_save(&token).unwrap(), code);
        assert_eq!(fs::read(&fixture.path).unwrap(), b"unchanged");
        assert_eq!(fixture.read().disk.identity, fixture.read.disk.identity);
    }
}

#[test]
fn competing_file_at_publication_becomes_conflict_and_original_is_recoverable() {
    let fixture = Fixture::new(b"original");
    let token = fixture.upload(&fixture.request(b"draft"), b"draft");
    let target = fixture.path.clone();
    fixture
        .broker
        .save_job(&token)
        .unwrap()
        .lock()
        .unwrap()
        .before_publish = Some(Box::new(move || {
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(target)
            .unwrap()
            .write_all(b"external")
            .unwrap();
    }));
    let reply = fixture.broker.commit_document_save(&token).unwrap();
    let SaveResult::Conflict {
        disk,
        recovery_file: Some(backup),
        ..
    } = reply
    else {
        panic!("{reply:?}")
    };
    assert_eq!(disk.sha256, sha256(b"external"));
    assert_eq!(fs::read(&fixture.path).unwrap(), b"external");
    assert_eq!(fs::read(fixture.root.join(backup)).unwrap(), b"original");
    assert_eq!(fixture.root_entries().len(), 2);
}

#[test]
fn missing_ack_checks_installed_candidate_and_preserves_original_for_recovery() {
    let fixture = Fixture::new(b"original");
    let request = fixture.request(b"draft");
    let token = fixture.upload(&request, b"draft");
    fixture.set_fault(&token, "publish-ack");
    let reply = fixture.broker.commit_document_save(&token).unwrap();
    let SaveResult::Committed {
        disk_revision: Some(revision),
        durability_warning: Some(warning),
        recovery_file: Some(backup),
        ..
    } = &reply
    else {
        panic!("{reply:?}")
    };
    assert_eq!(warning, "COMMITTED_VERIFIED_AFTER_REPLACE_ERROR");
    assert_eq!(fs::read(fixture.root.join(backup)).unwrap(), b"original");
    assert_eq!(fs::read(&fixture.path).unwrap(), b"draft");
    assert_eq!(&fixture.read().disk_revision, revision);
    let retry = fixture.broker.abort_document_save(&token).unwrap();
    assert_eq!(
        serde_json::to_value(retry).unwrap(),
        serde_json::to_value(reply).unwrap()
    );
}

#[test]
fn staged_bytes_cannot_be_read_renamed_or_replaced_by_another_handle() {
    let fixture = Fixture::new(b"original");
    let token = fixture.upload(&fixture.request(b"draft"), b"draft");
    let stage = fixture
        .root_entries()
        .into_iter()
        .find(|name| name.to_string_lossy().starts_with(".quickfile-save-"))
        .unwrap();
    let stage = fixture.root.join(stage);
    assert!(fs::read(&stage).is_err());
    assert!(fs::rename(stage, fixture.root.join("substituted.md")).is_err());
    assert!(matches!(
        fixture.broker.commit_document_save(&token).unwrap(),
        SaveResult::Committed { .. }
    ));
    assert_eq!(fs::read(&fixture.path).unwrap(), b"draft");
}

#[test]
fn a_junction_inserted_at_the_destination_cannot_redirect_publication_or_rollback() {
    let fixture = Fixture::new(b"original");
    let token = fixture.upload(&fixture.request(b"draft"), b"draft");
    let junction = fixture.path.clone();
    let outside = fixture.root.join("outside");
    fs::create_dir(&outside).unwrap();
    let outside_file = outside.join(fixture.path.file_name().unwrap());
    fs::write(&outside_file, b"outside").unwrap();
    fixture
        .broker
        .save_job(&token)
        .unwrap()
        .lock()
        .unwrap()
        .before_publish = Some(Box::new(move || {
        crate::windows_tests::junction(&junction, &outside);
    }));
    let reply = fixture.broker.commit_document_save(&token).unwrap();
    let SaveResult::Failed {
        recovery_file: Some(backup),
        ..
    } = reply
    else {
        panic!("{reply:?}")
    };
    assert_eq!(fs::read(&outside_file).unwrap(), b"outside");
    assert_eq!(fs::read(fixture.root.join(backup)).unwrap(), b"original");
    assert!(!fixture
        .root_entries()
        .iter()
        .any(|name| name.to_string_lossy().starts_with(".quickfile-save-")));
    fs::remove_dir(&fixture.path).unwrap();
}
