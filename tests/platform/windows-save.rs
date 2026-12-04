use super::*;
use std::{
    fs,
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    process::Command,
};
use windows_sys::Win32::Storage::FileSystem::{
    LockFileEx, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, LOCKFILE_EXCLUSIVE_LOCK,
    LOCKFILE_FAIL_IMMEDIATELY, READ_CONTROL, WRITE_DAC,
};
use windows_sys::Win32::{Foundation::ERROR_LOCK_VIOLATION, System::IO::OVERLAPPED};

struct Fixture {
    root: PathBuf,
    path: PathBuf,
    broker: Broker,
    document: RegisteredDto,
    read: TextReadDto,
}

impl Fixture {
    fn new(bytes: &[u8]) -> Self {
        Self::with_name("source 文本.md", bytes)
    }

    fn with_name(name: &str, bytes: &[u8]) -> Self {
        let root = PathBuf::from(std::env::var_os("QF_M03_2_FS_ROOT").unwrap())
            .join(Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        let path = root.join(name);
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
            matches!(&reply, SaveResult::Failed { error, .. } if error.code == code),
            "{reply:?}"
        );
        assert_eq!(self.root_entries(), [self.path.file_name().unwrap()]);
    }

    fn set_fault(&self, token: &str, fault: &'static str) {
        self.broker.save_job(token).unwrap().lock().unwrap().fault = Some(fault);
    }

    fn before_commit(&self, token: &str, check: impl FnOnce() + Send + 'static) {
        self.broker
            .save_job(token)
            .unwrap()
            .lock()
            .unwrap()
            .before_commit = Some(Box::new(check));
    }

    fn lock_first_verification(&self, token: &str) -> Arc<Mutex<Option<File>>> {
        let lock = Arc::new(Mutex::new(None));
        let held = lock.clone();
        let path = self.path.clone();
        self.broker
            .save_job(token)
            .unwrap()
            .lock()
            .unwrap()
            .before_verification = Some(Box::new(move || {
            *held.lock().unwrap() = Some(lock_bytes(&path))
        }));
        lock
    }

    fn query(&self, request: &SaveBeginRequest) -> SaveResult {
        self.broker
            .get_document_save_result(
                &request.document_id,
                &request.registration_id,
                &request.save_operation_id,
            )
            .unwrap()
    }

    fn publish_with_lost_receipt(&self, content: &[u8], fault: &'static str) -> SaveBeginRequest {
        let request = self.request(content);
        self.broker
            .retain_text_baseline(
                &request.document_id,
                &request.registration_id,
                &request.base_version,
            )
            .unwrap();
        let token = self.upload(&request, content);
        self.set_fault(&token, fault);
        let locked = self.lock_first_verification(&token);
        assert!(matches!(
            self.broker.commit_document_save(&token).unwrap(),
            SaveResult::Unknown { .. }
        ));
        drop(locked.lock().unwrap().take());
        request
    }

    fn probe(
        &self,
        document: &RegisteredDto,
        displayed: Option<String>,
    ) -> crate::contracts03::ProbeResult {
        use crate::contracts03::{
            ActiveBinding, Counter, Hash, Id, ProbeRequest, SetActiveWatchRequest,
        };
        let _watch = self.broker.start_active_watch(|_| {}).unwrap();
        let watch = self
            .broker
            .set_active_watch(SetActiveWatchRequest {
                operation_id: Id(Uuid::new_v4().to_string()),
                activation_epoch: Counter(1),
                expected: None,
                binding: Some(ActiveBinding {
                    document_id: Hash(document.id.clone()),
                    registration_id: Id(document.registration_id.clone()),
                    activation_epoch: Counter(1),
                }),
            })
            .unwrap();
        self.broker
            .probe_active_document(ProbeRequest {
                handle: watch.control.snapshot.unwrap().binding,
                request_id: Id(Uuid::new_v4().to_string()),
                generation: Counter(1),
                displayed_disk_revision: displayed.map(Id),
                force_candidate: false,
            })
            .unwrap()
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

fn lock_bytes(path: &Path) -> File {
    // Deny reads of bytes while allowing other processes to open the file.
    let owner = fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
        .open(path)
        .unwrap();
    let mut range = OVERLAPPED::default();
    assert_ne!(
        unsafe {
            LockFileEx(
                owner.as_raw_handle(),
                LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY,
                0,
                8,
                0,
                &mut range,
            )
        },
        0,
        "{}",
        std::io::Error::last_os_error(),
    );
    owner
}

#[test]
fn byte_range_lock_reports_occupied_reads_and_save_then_allows_retry() {
    let fixture = Fixture::new(b"original");
    let draft = b"draft";
    let token = fixture.upload(&fixture.request(draft), draft);
    let owner = lock_bytes(&fixture.path);
    assert_eq!(
        fs::read(&fixture.path).unwrap_err().raw_os_error(),
        Some(ERROR_LOCK_VIOLATION as i32)
    );
    assert_eq!(
        fixture
            .broker
            .begin_text_read(&fixture.document.id, &fixture.document.registration_id, 3)
            .unwrap_err(),
        "FILE_IN_USE"
    );
    assert_eq!(
        fixture
            .broker
            .begin(&fixture.document.id, 3)
            .err()
            .as_deref(),
        Some("FILE_IN_USE")
    );
    assert_eq!(
        fixture.broker.read(&fixture.read.read_token, 0, 8).unwrap(),
        b"original"
    );
    let reply = fixture.broker.commit_document_save(&token).unwrap();
    assert!(
        matches!(&reply, SaveResult::Failed { error, .. } if error.retryable && error.message_key == "error.file_in_use"),
        "{reply:?}"
    );
    fixture.assert_failed(reply, "SAVE_SHARING_VIOLATION");
    drop(owner);
    assert_eq!(fs::read(&fixture.path).unwrap(), b"original");
    let retry = fixture.upload(&fixture.request(draft), draft);
    let result = fixture.broker.commit_document_save(&retry).unwrap();
    assert!(matches!(result, SaveResult::Committed { .. }), "{result:?}");
    assert_eq!(fs::read(&fixture.path).unwrap(), draft);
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
fn failure_before_commit_keeps_the_original_name_bytes_and_identity() {
    let fixture = Fixture::new(b"unchanged");
    for (fault, code) in [
        ("metadata", "SAVE_METADATA_FAILED"),
        ("flush", "SAVE_FLUSH_FAILED"),
        ("rename", "SAVE_REPLACE_FAILED"),
        ("publish", "SAVE_REPLACE_FAILED"),
        ("atomic-unavailable", "SAVE_ATOMIC_UNAVAILABLE"),
    ] {
        let token = fixture.upload(&fixture.request(b"draft"), b"draft");
        fixture.set_fault(&token, fault);
        if matches!(fault, "publish" | "atomic-unavailable") {
            let target = fixture.path.clone();
            fixture.before_commit(&token, move || {
                assert_eq!(fs::read(target).unwrap(), b"unchanged");
            });
        }
        fixture.assert_failed(fixture.broker.commit_document_save(&token).unwrap(), code);
        assert_eq!(fs::read(&fixture.path).unwrap(), b"unchanged");
        assert_eq!(fixture.read().disk.identity, fixture.read.disk.identity);
    }
}

#[test]
fn transactional_replacement_keeps_the_old_name_visible_and_excludes_external_writers() {
    let fixture = Fixture::new(b"original");
    let retained = fs::File::open(&fixture.path).unwrap();
    let token = fixture.upload(&fixture.request(b"draft"), b"draft");
    let target = fixture.path.clone();
    let incoming = fixture.root.join("external.tmp");
    fs::write(&incoming, b"external").unwrap();
    let external_path = incoming.clone();
    fixture.before_commit(&token, move || {
        for _ in 0..32 {
            assert_eq!(fs::read(&target).unwrap(), b"original");
        }
        assert_transaction_conflict(
            fs::OpenOptions::new()
                .write(true)
                .open(&target)
                .unwrap_err(),
        );
        assert_transaction_conflict(fs::rename(&external_path, &target).unwrap_err());
        let permissions = fs::OpenOptions::new()
            .access_mode(WRITE_DAC)
            .open(&target)
            .unwrap_err();
        assert_transaction_conflict(permissions);
    });
    let reply = fixture.broker.commit_document_save(&token).unwrap();
    assert!(matches!(reply, SaveResult::Committed { .. }), "{reply:?}");
    assert_eq!(fs::read(&fixture.path).unwrap(), b"draft");
    let mut old_bytes = Vec::new();
    (&retained).read_to_end(&mut old_bytes).unwrap();
    assert_eq!(old_bytes, b"original");
    assert_eq!(fs::read(&incoming).unwrap(), b"external");
    assert_ne!(fixture.read().disk.identity, fixture.read.disk.identity);
}

fn assert_transaction_conflict(error: std::io::Error) {
    assert!(crate::error::windows_sharing_violation(&error), "{error:?}");
}

#[test]
fn missing_ack_checks_the_transaction_without_touching_a_later_write() {
    let fixture = Fixture::new(b"original");
    let request = fixture.request(b"draft");
    let token = fixture.upload(&request, b"draft");
    fixture.set_fault(&token, "publish-ack");
    let target = fixture.path.clone();
    fixture
        .broker
        .save_job(&token)
        .unwrap()
        .lock()
        .unwrap()
        .after_commit = Some(Box::new(move || {
        assert_eq!(fs::read(&target).unwrap(), b"draft");
        fs::write(target, b"external after commit").unwrap();
    }));
    let reply = fixture.broker.commit_document_save(&token).unwrap();
    let SaveResult::Committed {
        disk_revision: Some(revision),
        durability_warning: Some(warning),
        sha256: digest,
        ..
    } = &reply
    else {
        panic!("{reply:?}")
    };
    assert_eq!(warning, "COMMITTED_VERIFIED_AFTER_REPLACE_ERROR");
    assert_eq!(digest, &sha256(b"draft"));
    assert_eq!(fs::read(&fixture.path).unwrap(), b"external after commit");
    assert_ne!(&fixture.read().disk_revision, revision);
    assert_eq!(fixture.root_entries(), [fixture.path.file_name().unwrap()]);
    let retry = fixture.broker.abort_document_save(&token).unwrap();
    assert_eq!(
        serde_json::to_value(retry).unwrap(),
        serde_json::to_value(reply).unwrap()
    );
}

#[test]
fn without_a_transaction_receipt_only_the_exact_published_file_can_confirm_save() {
    for replace_after_commit in [false, true] {
        let fixture = Fixture::new(b"original");
        let request = fixture.request(b"draft");
        let token = fixture.upload(&request, b"draft");
        fixture.set_fault(&token, "publish-unknown");
        if replace_after_commit {
            let locked = fixture.lock_first_verification(&token);
            let incoming = fixture.root.join("same-bytes.md");
            let target = fixture.path.clone();
            // An external replacement can have the same bytes as the draft
            // without being the staged file whose publication we must verify.
            fs::write(&incoming, b"draft").unwrap();
            let external = native_fs::identity(&File::open(&incoming).unwrap()).unwrap();
            fixture
                .broker
                .save_job(&token)
                .unwrap()
                .lock()
                .unwrap()
                .after_commit = Some(Box::new(move || fs::rename(incoming, target).unwrap()));
            assert!(matches!(
                fixture.broker.commit_document_save(&token).unwrap(),
                SaveResult::Unknown { .. }
            ));
            drop(locked.lock().unwrap().take());
            let result = fixture.query(&request);
            assert!(
                matches!(&result, SaveResult::Conflict { disk, .. }
                if disk.identity == external && disk.sha256 == request.sha256),
                "{result:?}"
            );
            assert!(fixture
                .broker
                .inner
                .lock()
                .unwrap()
                .text
                .bases
                .contains_key(&request.base_version));
            assert!(matches!(
                fixture.broker.abort_document_save(&token).unwrap(),
                SaveResult::Conflict { .. }
            ));
            assert_eq!(
                native_fs::identity(&File::open(&fixture.path).unwrap()).unwrap(),
                external
            );
        } else {
            let reply = fixture.broker.commit_document_save(&token).unwrap();
            assert!(
                matches!(
                    reply,
                    SaveResult::Committed {
                        durability_warning: Some(_),
                        ..
                    }
                ),
                "{reply:?}"
            );
        }
        assert_eq!(fs::read(&fixture.path).unwrap(), b"draft");
        assert_eq!(fixture.root_entries(), [fixture.path.file_name().unwrap()]);
    }
}

#[test]
fn a_rolled_back_save_reconciles_after_the_first_verification_read_fails() {
    for action in [SaveAction::Observe, SaveAction::Commit, SaveAction::End] {
        let fixture = Fixture::new(b"old body");
        let request = fixture.request(b"draft");
        let token = fixture.upload(&request, b"draft");
        fixture.set_fault(&token, "publish-rollback-unavailable");
        let locked = fixture.lock_first_verification(&token);
        assert!(matches!(
            fixture.broker.commit_document_save(&token).unwrap(),
            SaveResult::Unknown { .. }
        ));
        assert!(fixture
            .broker
            .document_save_pending(&fixture.document.id)
            .unwrap());
        assert_eq!(
            fs::read(&fixture.path).unwrap_err().raw_os_error(),
            Some(ERROR_LOCK_VIOLATION as i32)
        );
        let receipt = match action {
            SaveAction::Observe => fixture.query(&request),
            SaveAction::Commit => fixture.broker.commit_document_save(&token).unwrap(),
            SaveAction::End => fixture.broker.abort_document_save(&token).unwrap(),
        };
        fixture.assert_failed(receipt, "SAVE_REPLACE_FAILED");
        assert!(!fixture
            .broker
            .document_save_pending(&fixture.document.id)
            .unwrap());
        drop(locked.lock().unwrap().take());
        assert_eq!(fs::read(&fixture.path).unwrap(), b"old body");
        assert_eq!(fixture.read().disk.identity, fixture.read.disk.identity);
        let retry = fixture.upload(&fixture.request(b"second draft"), b"second draft");
        assert!(matches!(
            fixture.broker.commit_document_save(&retry).unwrap(),
            SaveResult::Committed { .. }
        ));
        assert_eq!(fs::read(&fixture.path).unwrap(), b"second draft");
    }
}

#[test]
fn committed_retry_replays_one_receipt_then_saves_new_input_on_that_baseline() {
    let fixture = Fixture::new(b"old body");
    let request = fixture.request(b"draft");
    let token = fixture.upload(&request, b"draft");
    fixture.set_fault(&token, "publish-commit-unavailable");
    let locked = fixture.lock_first_verification(&token);
    assert!(matches!(
        fixture.broker.commit_document_save(&token).unwrap(),
        SaveResult::Unknown { .. }
    ));
    drop(locked.lock().unwrap().take());
    // The same commit request reconciles the original transaction.
    let reply = fixture.broker.commit_document_save(&token).unwrap();
    let SaveResult::Committed {
        base_version,
        disk_revision: Some(revision),
        ..
    } = &reply
    else {
        panic!("{reply:?}")
    };
    let registered = fixture.broker.inner.lock().unwrap().documents[&fixture.document.id].identity;
    assert_eq!(fixture.read().disk.identity, registered);
    assert_eq!(&fixture.read().disk_revision, revision);
    fixture
        .broker
        .save_job(&token)
        .unwrap()
        .lock()
        .unwrap()
        .touched = Instant::now() - RESULT_TTL;
    assert_eq!(
        serde_json::to_value(fixture.query(&request)).unwrap(),
        serde_json::to_value(&reply).unwrap()
    );
    assert_eq!(
        serde_json::to_value(fixture.broker.abort_document_save(&token).unwrap()).unwrap(),
        serde_json::to_value(&reply).unwrap()
    );
    assert_eq!(fs::read(&fixture.path).unwrap(), b"draft");
    let mut retry = fixture.request(b"new input");
    retry.base_version.clone_from(base_version);
    let next = fixture.upload(&retry, b"new input");
    assert!(matches!(
        fixture.broker.commit_document_save(&next).unwrap(),
        SaveResult::Committed { .. }
    ));
    assert_eq!(fs::read(&fixture.path).unwrap(), b"new input");
}

#[test]
fn ending_an_unconfirmed_save_releases_the_document_without_a_false_ack() {
    let fixture = Fixture::new(b"old body");
    let request = fixture.request(b"draft");
    let token = fixture.upload(&request, b"draft");
    fixture.set_fault(&token, "publish-unknown");
    let locked = fixture.lock_first_verification(&token);
    assert!(matches!(
        fixture.broker.commit_document_save(&token).unwrap(),
        SaveResult::Unknown { .. }
    ));
    assert!(matches!(
        fixture
            .broker
            .end_document_save(
                &request.document_id,
                &request.registration_id,
                &request.save_operation_id
            )
            .unwrap(),
        SaveResult::Unconfirmed { .. }
    ));
    assert!(!fixture
        .broker
        .document_save_pending(&fixture.document.id)
        .unwrap());
    drop(locked.lock().unwrap().take());
    assert!(matches!(
        fixture.query(&request),
        SaveResult::Unconfirmed { .. }
    ));
    let retry = fixture.upload(&fixture.request(b"second draft"), b"second draft");
    assert!(matches!(
        fixture.broker.commit_document_save(&retry).unwrap(),
        SaveResult::Conflict { .. }
    ));
    assert_eq!(fs::read(&fixture.path).unwrap(), b"draft");
}

#[test]
fn recovered_commit_preserves_a_new_registration_and_deduplicates_the_same_disk_version() {
    use crate::contracts03::ProbeResult;
    for (existing_read, fault) in [
        (false, "publish-commit-unavailable"),
        (true, "publish-unknown"),
    ] {
        let fixture = Fixture::new(b"old body");
        let request = fixture.publish_with_lost_receipt(b"draft", fault);
        let newer = fixture.broker.register_document(&fixture.path).unwrap();
        let read_current = || {
            fixture
                .broker
                .begin_text_read(&newer.id, &newer.registration_id, 2)
                .unwrap()
        };
        let read = existing_read.then(read_current);
        let reply = fixture.query(&request);
        let SaveResult::Committed {
            base_version,
            disk_revision: Some(revision),
            ..
        } = reply
        else {
            panic!("{reply:?}")
        };
        let read = read.unwrap_or_else(read_current);
        assert_eq!(revision, read.disk_revision);
        assert_eq!(read.disk.sha256, request.sha256);
        {
            let inner = fixture.broker.inner.lock().unwrap();
            let registered = &inner.documents[&newer.id];
            assert_eq!(registered.registration_id, newer.registration_id);
            assert_eq!(registered.identity, read.disk.identity);
            assert_eq!(
                inner.text.bases[&base_version].owner,
                request.registration_id
            );
            assert_eq!(
                inner.text.bases[&read.base_version].owner,
                newer.registration_id
            );
        }
        assert_eq!(
            fixture
                .broker
                .read(&read.read_token, 0, read.size_bytes)
                .unwrap(),
            b"draft"
        );
        assert!(matches!(fixture.probe(&newer, Some(revision.clone())),
            ProbeResult::Unchanged { disk_revision, .. } if disk_revision.0 == revision));
    }
}

#[test]
fn recovered_commit_does_not_deduplicate_an_outside_replacement_or_rewrite() {
    use crate::contracts03::ProbeResult;
    for replace in [false, true] {
        let fixture = Fixture::new(b"old body");
        let request = fixture.publish_with_lost_receipt(b"draft", "publish-commit-unavailable");
        let outside: &[u8] = if replace {
            let other = fixture.root.join("external");
            fs::write(&other, b"draft").unwrap();
            fs::rename(other, &fixture.path).unwrap();
            b"draft"
        } else {
            fs::write(&fixture.path, b"outside edit").unwrap();
            b"outside edit"
        };
        let newer = fixture.broker.register_document(&fixture.path).unwrap();
        let read = fixture
            .broker
            .begin_text_read(&newer.id, &newer.registration_id, 2)
            .unwrap();
        let reply = fixture.query(&request);
        let SaveResult::Committed {
            base_version,
            disk_revision: None,
            ..
        } = reply
        else {
            panic!("{reply:?}")
        };
        assert_eq!(
            fixture
                .broker
                .read(&read.read_token, 0, read.size_bytes)
                .unwrap(),
            outside
        );
        assert!(
            matches!(fixture.probe(&newer, None), ProbeResult::Candidate { content_sha256, .. }
            if content_sha256.0 == sha256(outside))
        );
        fixture
            .broker
            .transfer_text_baseline(
                &newer.id,
                &request.registration_id,
                &newer.registration_id,
                &base_version,
            )
            .unwrap();
        let mut next = fixture.request(b"later draft");
        next.registration_id = newer.registration_id;
        next.base_version = base_version;
        let token = fixture.upload(&next, b"later draft");
        assert!(matches!(
            fixture.broker.commit_document_save(&token).unwrap(),
            SaveResult::Conflict { .. }
        ));
        assert_eq!(fs::read(&fixture.path).unwrap(), outside);
    }
}

#[test]
fn a_slow_commit_leaves_other_text_and_pdf_operations_available() {
    use std::sync::mpsc::channel;
    let fixture = Fixture::new(b"original");
    let token = fixture.upload(&fixture.request(b"draft"), b"draft");
    let text_path = fixture.root.join("other.md");
    let pdf_path = fixture.root.join("other.pdf");
    let pdf_bytes = b"%PDF-1.7\nIsolated PDF fixture\n%%EOF";
    fs::write(&text_path, b"other text").unwrap();
    fs::write(&pdf_path, pdf_bytes).unwrap();
    let text = fixture.broker.register_document(&text_path).unwrap();
    let pdf = fixture.broker.register_document(&pdf_path).unwrap();
    let (paused_tx, paused_rx) = channel();
    let (release_tx, release_rx) = channel();
    fixture.before_commit(&token, move || {
        paused_tx.send(()).unwrap();
        release_rx.recv_timeout(Duration::from_secs(6)).unwrap();
    });
    let (finished_tx, finished_rx) = channel();
    std::thread::scope(|scope| {
        let save = scope.spawn(|| fixture.broker.commit_document_save(&token).unwrap());
        paused_rx.recv_timeout(Duration::from_secs(3)).unwrap();
        let broker = &fixture.broker;
        scope.spawn(move || {
            let other = broker
                .begin_text_read(&text.id, &text.registration_id, 1)
                .unwrap();
            let data = broker.read(&other.read_token, 0, other.size_bytes).unwrap();
            broker.end(&other.read_token);
            let paper = broker.begin(&pdf.id, 1).unwrap();
            let bytes = broker.read(&paper.read_token, 0, paper.size_bytes).unwrap();
            broker.end(&paper.read_token);
            finished_tx.send((data, bytes)).unwrap();
        });
        let read = finished_rx.recv_timeout(Duration::from_secs(3));
        release_tx.send(()).unwrap();
        assert!(matches!(save.join().unwrap(), SaveResult::Committed { .. }));
        assert_eq!(read.unwrap(), (b"other text".to_vec(), pdf_bytes.to_vec()));
    });
}

#[test]
fn a_delayed_begin_can_only_replay_its_ended_operation() {
    let fixture = Fixture::new(b"original");
    let request = fixture.request(b"draft");
    assert!(matches!(
        fixture
            .broker
            .end_document_save(
                &request.document_id,
                &request.registration_id,
                &request.save_operation_id
            )
            .unwrap(),
        SaveResult::Unconfirmed { .. }
    ));
    assert!(matches!(
        fixture.broker.begin_document_save(request).unwrap(),
        SaveResult::Unconfirmed { .. }
    ));
    assert_eq!(fs::read(&fixture.path).unwrap(), b"original");
    assert_eq!(fixture.root_entries(), [fixture.path.file_name().unwrap()]);
}

#[test]
fn save_admission_evicts_old_ordinary_receipts_at_capacity() {
    let fixture = Fixture::new(b"original");
    {
        let mut state = fixture.broker.saves.state.lock().unwrap();
        let mut inner = fixture.broker.inner.lock().unwrap();
        let now = Instant::now();
        // Seed the receipt cache. Only the requests being admitted need real staging.
        for index in 0..SAVE_JOB_LIMIT {
            let token = format!("cached-{index}");
            let mut request = fixture.request(b"draft");
            request.document_id = format!("{index:064x}");
            let operation = request.save_operation_id.clone();
            let document = request.document_id.clone();
            let result = if index < 128 {
                let base = Uuid::new_v4().to_string();
                inner.text.bases.insert(
                    base.clone(),
                    Baseline {
                        document_id: document.clone(),
                        owner: request.registration_id.clone(),
                        version: fixture.read.disk.clone(),
                        retained: true,
                    },
                );
                SaveResult::Committed {
                    document_id: document.clone(),
                    save_operation_id: operation.clone(),
                    disk_revision: None,
                    buffer_revision: request.buffer_revision,
                    base_version: base,
                    sha256: request.sha256.clone(),
                    durability_warning: None,
                }
            } else {
                SaveResult::Aborted {
                    document_id: document.clone(),
                    save_operation_id: operation.clone(),
                }
            };
            state.document_jobs.insert(document.clone(), token.clone());
            state
                .operations
                .insert((document, operation), token.clone());
            state.jobs.insert(
                token,
                Arc::new(Mutex::new(Transaction {
                    request,
                    expected: fixture.read.disk.clone(),
                    temp: None,
                    result,
                    touched: now - Duration::from_millis((SAVE_JOB_LIMIT - index) as u64),
                    publication: None,
                    fault: None,
                    before_commit: None,
                    after_commit: None,
                    before_verification: None,
                })),
            );
        }
    }
    let first = fixture.request(b"draft");
    let first_token = fixture.upload(&first, b"draft");
    let other = fixture.root.join("other.md");
    fs::write(&other, b"other").unwrap();
    let other = fixture.broker.register_document(&other).unwrap();
    let read = fixture
        .broker
        .begin_text_read(&other.id, &other.registration_id, 1)
        .unwrap();
    let mut second = fixture.request(b"other draft");
    second.document_id = other.id;
    second.registration_id = other.registration_id;
    second.base_version = read.base_version;
    let second_token = fixture.upload(&second, b"other draft");
    assert!(matches!(fixture.query(&first), SaveResult::Pending { .. }));
    {
        let state = fixture.broker.saves.state.lock().unwrap();
        assert_eq!(state.jobs.len(), SAVE_JOB_LIMIT);
        assert!((0..128).all(|index| state.jobs.contains_key(&format!("cached-{index}"))));
        for index in [128, 129] {
            let evicted = format!("cached-{index}");
            assert!(!state.jobs.contains_key(&evicted));
            assert!(!state.operations.values().any(|token| token == &evicted));
            assert!(!state.document_jobs.values().any(|token| token == &evicted));
        }
    }
    fixture.broker.abort_document_save(&first_token).unwrap();
    fixture.broker.abort_document_save(&second_token).unwrap();
}

#[test]
fn staged_bytes_cannot_be_read_renamed_or_replaced_by_another_handle() {
    let fixture = Fixture::new(b"original");
    let token = fixture.upload(&fixture.request(b"draft"), b"draft");
    let job = fixture.broker.save_job(&token).unwrap();
    let stage = job.lock().unwrap().temp.as_ref().unwrap().path.clone();
    assert_eq!(fixture.root_entries(), [fixture.path.file_name().unwrap()]);
    assert!(fs::read(&stage).is_err());
    assert!(fs::rename(&stage, fixture.root.join("substituted.md")).is_err());
    assert_transaction_conflict(
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(stage)
            .unwrap_err(),
    );
    assert!(matches!(
        fixture.broker.commit_document_save(&token).unwrap(),
        SaveResult::Committed { .. }
    ));
    assert_eq!(fs::read(&fixture.path).unwrap(), b"draft");
}

#[test]
fn a_substituted_junction_and_a_parent_move_cannot_redirect_the_save() {
    let fixture = Fixture::new(b"original");
    let token = fixture.upload(&fixture.request(b"draft"), b"draft");
    let displaced = fixture.root.join("original.md");
    assert!(fs::rename(&fixture.root, fixture.root.with_extension("moved")).is_err());
    let outside = fixture.root.join("outside");
    fs::create_dir(&outside).unwrap();
    let outside_file = outside.join(fixture.path.file_name().unwrap());
    fs::write(&outside_file, b"outside").unwrap();
    fs::rename(&fixture.path, &displaced).unwrap();
    crate::windows_tests::junction(&fixture.path, &outside);
    let reply = fixture.broker.commit_document_save(&token).unwrap();
    assert!(matches!(reply, SaveResult::Failed { .. }), "{reply:?}");
    assert_eq!(fs::read(&outside_file).unwrap(), b"outside");
    assert_eq!(fs::read(displaced).unwrap(), b"original");
    assert!(!fixture
        .root_entries()
        .iter()
        .any(|name| name.to_string_lossy().starts_with(".quickfile-save-")));
    fs::remove_dir(&fixture.path).unwrap();
}

#[test]
fn writer_enlistment_rejects_an_acl_writer_and_later_uses_the_updated_dacl() {
    let fixture = Fixture::new(b"unchanged source");
    let token = fixture.upload(&fixture.request(b"draft"), b"draft");
    let acl = fs::OpenOptions::new()
        .access_mode(WRITE_DAC | READ_CONTROL)
        .open(&fixture.path)
        .unwrap();
    fixture.assert_failed(
        fixture.broker.commit_document_save(&token).unwrap(),
        "SAVE_SHARING_VIOLATION",
    );
    drop(acl);
    assert_eq!(fs::read(&fixture.path).unwrap(), b"unchanged source");

    let token = fixture.upload(&fixture.request(b"second draft"), b"second draft");
    icacls(
        &fixture.path,
        &["/inheritance:d", "/grant", "*S-1-5-32-545:(R)"],
    );
    let acl_file = fixture.root.join("acl.txt");
    let updated = dacl_on_disk(&fixture.path, &acl_file);
    let reply = fixture.broker.commit_document_save(&token).unwrap();
    assert!(matches!(reply, SaveResult::Committed { .. }), "{reply:?}");
    assert_eq!(dacl_on_disk(&fixture.path, &acl_file), updated);
}

#[test]
fn long_unicode_path_can_roll_back_and_commit_without_truncated_recovery_names() {
    let name = format!("{}😀مرحبا 文本.md", "a".repeat(179));
    let fixture = Fixture::with_name(&name, b"old");
    assert!(
        fixture
            .path
            .as_os_str()
            .to_string_lossy()
            .encode_utf16()
            .count()
            > 260
    );
    let token = fixture.upload(&fixture.request(b"draft"), b"draft");
    let job = fixture.broker.save_job(&token).unwrap();
    let stage_path = job.lock().unwrap().temp.as_ref().unwrap().path.clone();
    assert!(stage_path.file_name().unwrap().to_str().unwrap().is_ascii());
    fixture.set_fault(&token, "publish");
    fixture.assert_failed(
        fixture.broker.commit_document_save(&token).unwrap(),
        "SAVE_REPLACE_FAILED",
    );
    assert_eq!(fs::read(&fixture.path).unwrap(), b"old");
    let token = fixture.upload(&fixture.request(b"draft"), b"draft");
    assert!(matches!(
        fixture.broker.commit_document_save(&token).unwrap(),
        SaveResult::Committed { .. }
    ));
    assert_eq!(fs::read(&fixture.path).unwrap(), b"draft");
    assert_eq!(fixture.root_entries(), [fixture.path.file_name().unwrap()]);
}
