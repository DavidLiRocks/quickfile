use super::*;
use std::fs;
struct Fixture {
    root: PathBuf,
    broker: Broker,
    doc: RegisteredDto,
    read: TextReadDto,
}
impl Fixture {
    fn new(bytes: &[u8]) -> Self {
        let root = std::env::temp_dir().join(format!("quickfile-native02-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        fs::write(root.join("source.md"), bytes).unwrap();
        let broker = Broker::default();
        let doc = broker.register_document(&root.join("source.md")).unwrap();
        let read = broker
            .begin_text_read(&doc.id, &doc.registration_id, 1)
            .unwrap();
        Self {
            root,
            broker,
            doc,
            read,
        }
    }
    fn request(&self, bytes: &[u8]) -> SaveBeginRequest {
        SaveBeginRequest {
            document_id: self.doc.id.clone(),
            registration_id: self.doc.registration_id.clone(),
            save_operation_id: Uuid::new_v4().to_string(),
            buffer_revision: 42,
            base_version: self.read.base_version.clone(),
            byte_length: bytes.len() as u64,
            sha256: sha256(bytes),
            overwrite_conflict_token: None,
        }
    }
    fn begin(&self, request: &SaveBeginRequest) -> String {
        match self.broker.begin_document_save(request.clone()).unwrap() {
            SaveResult::Pending { save_token, .. } => save_token,
            result => panic!("{result:?}"),
        }
    }
    fn upload(&self, request: &SaveBeginRequest, bytes: &[u8]) -> String {
        let token = self.begin(request);
        if !bytes.is_empty() {
            self.broker
                .write_document_save_chunk(&token, 0, bytes)
                .unwrap();
        }
        token
    }
    fn bytes(&self) -> Vec<u8> {
        fs::read(self.root.join("source.md")).unwrap()
    }
    fn no_staging(&self) {
        assert_eq!(
            fs::read_dir(&self.root)
                .unwrap()
                .filter_map(Result::ok)
                .filter(|entry| entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with(".quickfile-save-"))
                .count(),
            0
        );
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}
#[test]
fn immutable_utf8_bytes_and_summary_are_one_version() {
    let f = Fixture::new(b"\xef\xbb\xbfhello\r\nworld\rlast\nno-final");
    let bytes = f.bytes();
    assert_eq!(f.read.disk.sha256, sha256(&bytes));
    fs::write(f.root.join("source.md"), b"external").unwrap();
    assert_eq!(
        f.broker
            .read(&f.read.read_token, 0, bytes.len() as u64)
            .unwrap(),
        bytes
    );
    f.broker.end(&f.read.read_token);
    assert!(f.broker.read(&f.read.read_token, 0, 1).is_err());
}
#[test]
fn rejects_binary_non_utf8_and_line_overflow() {
    for bytes in [b"\xff".as_slice(), b"a\0b", b"a\x01b"] {
        let f = Fixture::new(b"valid");
        fs::write(f.root.join("source.md"), bytes).unwrap();
        assert!(f
            .broker
            .begin_text_read(&f.doc.id, &f.doc.registration_id, 2)
            .is_err());
    }
    assert!(validate_text(&vec![b'\n'; 49_999]).is_ok());
    assert!(validate_text(&vec![b'\n'; 50_000]).is_err());
    assert!(validate_text(&vec![b'x'; MAX_TEXT as usize]).is_ok());
    assert!(validate_text(&vec![b'x'; MAX_TEXT as usize + 1]).is_err());
}
#[test]
fn committed_snapshot_replays_and_resources_outlive_source_reads() {
    let f = Fixture::new(b"old");
    fs::write(f.root.join("image.png"), b"\x89PNG\r\n\x1a\ndata").unwrap();
    let scope = f
        .broker
        .open_document_resources(&f.doc.id, &f.doc.registration_id, 1)
        .unwrap();
    let image = f
        .broker
        .resolve_resource(&scope.resource_scope_token, None, "image.png")
        .unwrap();
    f.broker
        .retain_text_baseline(&f.doc.id, &f.doc.registration_id, &f.read.base_version)
        .unwrap();
    f.broker.end(&f.read.read_token);
    let bytes = b"\xef\xbb\xbfnew\r\n\ttext\rlast";
    let req = f.request(bytes);
    let token = f.upload(&req, bytes);
    assert!(matches!(
        f.broker.commit_document_save(&token).unwrap(),
        SaveResult::Committed {
            buffer_revision: 42,
            ..
        }
    ));
    assert_eq!(f.bytes(), bytes);
    assert!(matches!(
        f.broker.abort_document_save(&token).unwrap(),
        SaveResult::Committed { .. }
    ));
    assert!(matches!(
        f.broker.commit_document_save(&token).unwrap(),
        SaveResult::Committed { .. }
    ));
    assert!(matches!(
        f.broker.begin_document_save(req.clone()).unwrap(),
        SaveResult::Committed { .. }
    ));
    assert!(matches!(
        f.broker
            .get_document_save_result(
                &req.document_id,
                &req.registration_id,
                &req.save_operation_id
            )
            .unwrap(),
        SaveResult::Committed { .. }
    ));
    assert_eq!(
        f.broker.read_resource(&image.resource_token, 8, 4).unwrap(),
        b"data"
    );
    f.broker
        .close_document_resources(&scope.resource_scope_token);
    assert!(f.broker.read_resource(&image.resource_token, 0, 1).is_err());
    f.no_staging();
}
#[test]
fn same_size_and_mtime_rewrite_conflicts_and_overwrite_is_one_version() {
    let f = Fixture::new(b"old");
    let path = f.root.join("source.md");
    let modified = fs::metadata(&path).unwrap().modified().unwrap();
    let req = f.request(b"new");
    let token = f.upload(&req, b"new");
    fs::write(&path, b"ext").unwrap();
    File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_times(std::fs::FileTimes::new().set_modified(modified))
        .unwrap();
    assert_eq!(fs::metadata(&path).unwrap().modified().unwrap(), modified);
    let conflict = match f.broker.commit_document_save(&token).unwrap() {
        SaveResult::Conflict {
            conflict_token,
            disk,
            ..
        } => {
            assert_eq!(disk.sha256, sha256(b"ext"));
            conflict_token
        }
        result => panic!("{result:?}"),
    };
    assert_eq!(f.bytes(), b"ext");
    f.no_staging();
    let mut overwrite = f.request(b"new");
    overwrite.overwrite_conflict_token = Some(conflict);
    let next = f.upload(&overwrite, b"new");
    fs::write(&path, b"xxx").unwrap();
    let renewed = match f.broker.commit_document_save(&next).unwrap() {
        SaveResult::Conflict { conflict_token, .. } => conflict_token,
        result => panic!("{result:?}"),
    };
    let mut final_req = f.request(b"new");
    final_req.overwrite_conflict_token = Some(renewed);
    let final_token = f.upload(&final_req, b"new");
    assert!(matches!(
        f.broker.commit_document_save(&final_token).unwrap(),
        SaveResult::Committed { .. }
    ));
    assert_eq!(f.bytes(), b"new");
}
#[test]
fn request_reuse_chunks_truncation_and_digest_are_checked() {
    let f = Fixture::new(b"old");
    let req = f.request(b"new");
    let token = f.begin(&req);
    assert_eq!(f.begin(&req), token);
    let mut changed = req.clone();
    changed.buffer_revision += 1;
    assert_eq!(
        f.broker.begin_document_save(changed).unwrap_err(),
        "OPERATION_REUSED"
    );
    assert!(f
        .broker
        .write_document_save_chunk(&token, 1, b"new")
        .is_err());
    assert!(f
        .broker
        .write_document_save_chunk(&token, 0, b"toolong")
        .is_err());
    f.broker.write_document_save_chunk(&token, 0, b"n").unwrap();
    assert!(f.broker.write_document_save_chunk(&token, 0, b"n").is_err());
    assert!(matches!(
        f.broker.commit_document_save(&token).unwrap(),
        SaveResult::Failed { .. }
    ));
    assert_eq!(f.bytes(), b"old");
    f.no_staging();
    let token = f.upload(&f.request(b"new"), b"bad");
    assert!(
        matches!(f.broker.commit_document_save(&token).unwrap(), SaveResult::Failed {error:ReaderError {code, ..}, ..} if code == "SAVE_DIGEST_MISMATCH")
    );
    assert_eq!(f.bytes(), b"old");
    f.no_staging();
}
#[test]
fn old_owner_and_arbitrary_baselines_are_rejected_without_refreshing_dirty_baseline() {
    let f = Fixture::new(b"old");
    let old = f.request(b"new");
    let doc = f
        .broker
        .register_document(&f.root.join("source.md"))
        .unwrap();
    assert_eq!(
        f.broker.begin_document_save(old.clone()).unwrap_err(),
        "REGISTRATION_EXPIRED"
    );
    let mut current = old.clone();
    current.registration_id = doc.registration_id.clone();
    assert_eq!(
        f.broker.begin_document_save(current.clone()).unwrap_err(),
        "BASE_EXPIRED"
    );
    f.broker
        .transfer_text_baseline(
            &doc.id,
            &old.registration_id,
            &doc.registration_id,
            &old.base_version,
        )
        .unwrap();
    f.broker.release_owned(&doc.id, Some(&old.registration_id));
    let token = f.upload(&current, b"new");
    assert!(matches!(
        f.broker.commit_document_save(&token).unwrap(),
        SaveResult::Committed { .. }
    ));
    assert!(f.broker.begin_document_save(f.request(b"new")).is_err());
}
#[test]
fn inode_final_symlink_parent_retarget_and_missing_are_safe() {
    for variation in ["replace", "symlink", "missing", "parent"] {
        let f = Fixture::new(b"old");
        let req = f.request(b"new");
        let token = f.upload(&req, b"new");
        let path = f.root.join("source.md");
        match variation {
            "replace" => {
                fs::write(f.root.join("other.md"), b"other").unwrap();
                fs::rename(f.root.join("other.md"), &path).unwrap();
            }
            "symlink" => {
                fs::write(f.root.join("other.md"), b"other").unwrap();
                fs::remove_file(&path).unwrap();
                std::os::unix::fs::symlink("other.md", &path).unwrap();
            }
            "missing" => {
                fs::remove_file(&path).unwrap();
            }
            "parent" => {
                let moved = f.root.with_extension("moved");
                fs::rename(&f.root, &moved).unwrap();
                fs::create_dir(&f.root).unwrap();
                fs::write(&path, b"other").unwrap();
                assert!(matches!(
                    f.broker.commit_document_save(&token).unwrap(),
                    SaveResult::Failed { .. }
                ));
                assert_eq!(f.bytes(), b"other");
                fs::remove_dir_all(moved).unwrap();
                continue;
            }
            _ => unreachable!(),
        }
        let outcome = f.broker.commit_document_save(&token).unwrap();
        if variation == "replace" {
            assert!(matches!(outcome, SaveResult::Conflict { .. }));
        } else {
            assert!(matches!(outcome, SaveResult::Failed { .. }));
        }
        f.no_staging();
        if variation != "missing" {
            assert_eq!(f.bytes(), b"other");
        }
    }
}
#[test]
fn permission_metadata_and_faults_leave_original_complete() {
    use std::os::unix::fs::PermissionsExt;
    for fault in ["chunk", "metadata", "flush", "rename"] {
        let f = Fixture::new(b"old");
        let token = f.begin(&f.request(b"new"));
        f.broker.save_job(&token).unwrap().lock().unwrap().fault = Some(fault);
        f.broker
            .write_document_save_chunk(&token, 0, b"new")
            .unwrap();
        let result = f.broker.commit_document_save(&token).unwrap();
        assert!(
            matches!(result, SaveResult::Failed { .. }),
            "{fault}: {result:?}"
        );
        assert_eq!(f.bytes(), b"old");
        f.no_staging();
    }
    let f = Fixture::new(b"old");
    let token = f.upload(&f.request(b"new"), b"new");
    fs::set_permissions(f.root.join("source.md"), fs::Permissions::from_mode(0o444)).unwrap();
    assert!(matches!(
        f.broker.commit_document_save(&token).unwrap(),
        SaveResult::Failed { .. }
    ));
    assert_eq!(f.bytes(), b"old");
    f.no_staging();
    let read = f
        .broker
        .begin_text_read(&f.doc.id, &f.doc.registration_id, 2)
        .unwrap();
    assert!(!read.writable);
}
#[test]
fn real_macos_mode_owner_xattrs_acl_are_preserved() {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    let f = Fixture::new(b"old");
    let path = f.root.join("source.md");
    fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
    assert!(std::process::Command::new("/usr/bin/xattr")
        .args(["-w", "dev.quickfile.preflight", "metadata-value"])
        .arg(&path)
        .status()
        .unwrap()
        .success());
    assert!(std::process::Command::new("/bin/chmod")
        .args(["+a", "everyone allow readattr,readextattr,readsecurity"])
        .arg(&path)
        .status()
        .unwrap()
        .success());
    let acl_before = std::process::Command::new("/bin/ls")
        .args(["-le"])
        .arg(&path)
        .output()
        .unwrap()
        .stdout;
    let meta = fs::metadata(&path).unwrap();
    // Metadata changes are detected too; acquire an explicit new baseline.
    let read = f
        .broker
        .begin_text_read(&f.doc.id, &f.doc.registration_id, 2)
        .unwrap();
    let mut req = f.request(b"new");
    req.base_version = read.base_version;
    let token = f.upload(&req, b"new");
    assert!(matches!(
        f.broker.commit_document_save(&token).unwrap(),
        SaveResult::Committed { .. }
    ));
    let after = fs::metadata(&path).unwrap();
    assert_eq!(
        (meta.mode(), meta.uid(), meta.gid()),
        (after.mode(), after.uid(), after.gid())
    );
    assert_ne!(meta.ino(), after.ino());
    assert_eq!(
        std::process::Command::new("/usr/bin/xattr")
            .args(["-p", "dev.quickfile.preflight"])
            .arg(&path)
            .output()
            .unwrap()
            .stdout,
        b"metadata-value\n"
    );
    let acl_after = std::process::Command::new("/bin/ls")
        .args(["-le"])
        .arg(&path)
        .output()
        .unwrap()
        .stdout;
    assert_eq!(
        String::from_utf8(acl_before)
            .unwrap()
            .lines()
            .skip(1)
            .collect::<Vec<_>>(),
        String::from_utf8(acl_after)
            .unwrap()
            .lines()
            .skip(1)
            .collect::<Vec<_>>()
    );
}
#[test]
fn idle_expiry_and_cancel_commit_race_have_one_determined_outcome() {
    let f = Fixture::new(b"old");
    let token = f.begin(&f.request(b"new"));
    f.broker.save_job(&token).unwrap().lock().unwrap().touched -= IDLE;
    assert!(matches!(
        f.broker.abort_document_save(&token).unwrap(),
        SaveResult::Failed { .. }
    ));
    f.no_staging();
    let token = f.upload(&f.request(b"new"), b"new");
    std::thread::scope(|scope| {
        let a = scope.spawn(|| f.broker.abort_document_save(&token).unwrap());
        let b = scope.spawn(|| f.broker.commit_document_save(&token).unwrap());
        let a = a.join().unwrap();
        let b = b.join().unwrap();
        assert_eq!(
            serde_json::to_value(&a).unwrap(),
            serde_json::to_value(&b).unwrap()
        );
        match a {
            SaveResult::Committed { .. } => assert_eq!(f.bytes(), b"new"),
            SaveResult::Aborted { .. } => assert_eq!(f.bytes(), b"old"),
            _ => panic!("{a:?}"),
        }
    });
    f.no_staging();
}
#[test]
fn committed_ack_loss_query_never_rewrites_and_old_reads_expire() {
    let f = Fixture::new(b"old");
    let req = f.request(b"new");
    let token = f.upload(&req, b"new");
    f.broker.save_job(&token).unwrap().lock().unwrap().fault = Some("after-rename");
    let result = f.broker.commit_document_save(&token).unwrap();
    assert!(matches!(
        result,
        SaveResult::Committed {
            durability_warning: Some(_),
            ..
        }
    ));
    let meta = fs::metadata(f.root.join("source.md")).unwrap();
    assert_eq!(
        f.broker.read(&f.read.read_token, 0, 1).unwrap_err(),
        "TOKEN_EXPIRED"
    );
    assert!(matches!(
        f.broker
            .get_document_save_result(
                &req.document_id,
                &req.registration_id,
                &req.save_operation_id
            )
            .unwrap(),
        SaveResult::Committed { .. }
    ));
    f.broker.commit_document_save(&token).unwrap();
    use std::os::unix::fs::MetadataExt;
    assert_eq!(
        meta.ino(),
        fs::metadata(f.root.join("source.md")).unwrap().ino()
    );
}
#[test]
fn pdf_and_resource_tokens_cannot_authorize_saves() {
    let f = Fixture::new(b"old");
    fs::write(f.root.join("read.pdf"), b"%PDF").unwrap();
    let pdf = f
        .broker
        .register_document(&f.root.join("read.pdf"))
        .unwrap();
    assert!(f
        .broker
        .begin_text_read(&pdf.id, &pdf.registration_id, 1)
        .is_err());
    let mut req = f.request(b"new");
    req.document_id = pdf.id;
    req.registration_id = pdf.registration_id;
    assert_eq!(
        f.broker.begin_document_save(req).unwrap_err(),
        "FORMAT_READ_ONLY"
    );
    let mut req = f.request(b"new");
    req.base_version = f
        .broker
        .open_document_resources(&f.doc.id, &f.doc.registration_id, 1)
        .unwrap()
        .resource_scope_token;
    assert_eq!(
        f.broker.begin_document_save(req).unwrap_err(),
        "BASE_EXPIRED"
    );
}
#[test]
fn repeated_reads_reload_and_pinned_dirty_base_have_bounded_lifetimes() {
    let f = Fixture::new(b"old");
    f.broker
        .retain_text_baseline(&f.doc.id, &f.doc.registration_id, &f.read.base_version)
        .unwrap();
    f.broker.end(&f.read.read_token);
    for _ in 0..600 {
        let read = f
            .broker
            .begin_text_read(&f.doc.id, &f.doc.registration_id, 3)
            .unwrap();
        f.broker.end(&read.read_token);
        assert!(!f
            .broker
            .inner
            .lock()
            .unwrap()
            .text
            .bases
            .contains_key(&read.base_version));
    }
    assert_eq!(f.broker.inner.lock().unwrap().text.bases.len(), 1);
    let req = f.request(b"new");
    let token = f.upload(&req, b"new");
    let committed = f.broker.commit_document_save(&token).unwrap();
    let SaveResult::Committed { base_version, .. } = committed else {
        panic!("{committed:?}")
    };
    assert!(!f
        .broker
        .inner
        .lock()
        .unwrap()
        .text
        .bases
        .contains_key(&f.read.base_version));
    assert_eq!(f.broker.inner.lock().unwrap().text.bases.len(), 1);
    f.broker
        .release_text_baseline(&f.doc.id, &f.doc.registration_id, &base_version)
        .unwrap();
    for _ in 0..600 {
        let read = f
            .broker
            .begin_text_read(&f.doc.id, &f.doc.registration_id, 4)
            .unwrap();
        f.broker
            .retain_text_baseline(&f.doc.id, &f.doc.registration_id, &read.base_version)
            .unwrap();
        f.broker.end(&read.read_token);
        f.broker
            .release_text_baseline(&f.doc.id, &f.doc.registration_id, &read.base_version)
            .unwrap();
    }
    assert!(f.broker.inner.lock().unwrap().text.bases.is_empty());
}
#[test]
fn text_content_scope_and_save_capabilities_are_distinct() {
    let f = Fixture::new(b"old");
    let scope = f
        .broker
        .open_document_resources(&f.doc.id, &f.doc.registration_id, 1)
        .unwrap();
    assert!(f.broker.read(&scope.resource_scope_token, 0, 1).is_err());
    assert!(f
        .broker
        .register_link(&f.read.read_token, "https://example.org")
        .is_err());
    assert!(f
        .broker
        .resolve_resource(&f.read.read_token, None, "image.png")
        .is_err());
    assert!(f
        .broker
        .register_link(&scope.resource_scope_token, "https://example.org")
        .is_ok());
    let token = f.begin(&f.request(b"new"));
    assert!(f.broker.read(&token, 0, 1).is_err());
    assert!(f
        .broker
        .register_link(&token, "https://example.org")
        .is_err());
    f.broker.abort_document_save(&token).unwrap();
}
#[test]
fn unrelated_document_save_is_not_blocked_by_locked_transaction() {
    let f = Fixture::new(b"old");
    let first = f.begin(&f.request(b"new"));
    fs::write(f.root.join("other.md"), b"other").unwrap();
    let doc = f
        .broker
        .register_document(&f.root.join("other.md"))
        .unwrap();
    let read = f
        .broker
        .begin_text_read(&doc.id, &doc.registration_id, 1)
        .unwrap();
    let mut req = f.request(b"new");
    req.document_id = doc.id;
    req.registration_id = doc.registration_id;
    req.base_version = read.base_version;
    let job = f.broker.save_job(&first).unwrap();
    let _locked = job.lock().unwrap();
    let second = f.begin(&req);
    assert_ne!(first, second);
    f.broker.abort_document_save(&second).unwrap();
}
#[test]
fn substituted_staging_file_symlink_and_deleted_name_fail_without_touching_source() {
    for variant in ["file", "symlink", "missing", "in-place"] {
        let f = Fixture::new(b"old");
        let req = f.request(b"new");
        let token = f.upload(&req, b"new");
        let stage = f
            .broker
            .save_job(&token)
            .unwrap()
            .lock()
            .unwrap()
            .temp
            .as_ref()
            .unwrap()
            .name
            .clone();
        let stage = f.root.join(stage);
        if variant == "in-place" {
            fs::write(&stage, b"bad").unwrap();
        } else {
            fs::remove_file(&stage).unwrap();
        }
        match variant {
            "file" => fs::write(&stage, b"wrong").unwrap(),
            "symlink" => {
                fs::write(f.root.join("other.md"), b"wrong").unwrap();
                std::os::unix::fs::symlink("other.md", &stage).unwrap();
            }
            _ => {}
        }
        let result = f.broker.commit_document_save(&token).unwrap();
        assert!(
            matches!(result, SaveResult::Failed { error:ReaderError { ref code, .. }, .. } if code == "SAVE_STAGING_REPLACED" || code == "SAVE_DIGEST_MISMATCH"),
            "{variant}: {result:?}"
        );
        assert_eq!(f.bytes(), b"old");
        assert!(!fs::symlink_metadata(f.root.join("source.md"))
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(
            serde_json::to_value(result).unwrap(),
            serde_json::to_value(
                f.broker
                    .get_document_save_result(
                        &req.document_id,
                        &req.registration_id,
                        &req.save_operation_id
                    )
                    .unwrap()
            )
            .unwrap()
        );
        if variant == "file" {
            assert_eq!(fs::read(&stage).unwrap(), b"wrong");
        }
        if variant == "symlink" {
            assert!(fs::symlink_metadata(&stage)
                .unwrap()
                .file_type()
                .is_symlink());
            assert_eq!(fs::read(f.root.join("other.md")).unwrap(), b"wrong");
        }
    }
}
#[test]
fn empty_snapshot_and_result_cache_limits_do_not_drop_pending_transactions() {
    let f = Fixture::new(b"old");
    let empty = f.request(b"");
    let token = f.upload(&empty, b"");
    let committed = f.broker.commit_document_save(&token).unwrap();
    let SaveResult::Committed { base_version, .. } = committed else {
        panic!("{committed:?}")
    };
    assert!(f.bytes().is_empty());
    fs::write(f.root.join("other.md"), b"other").unwrap();
    let other = f
        .broker
        .register_document(&f.root.join("other.md"))
        .unwrap();
    let other_read = f
        .broker
        .begin_text_read(&other.id, &other.registration_id, 1)
        .unwrap();
    let mut pending = f.request(b"new");
    pending.document_id = other.id.clone();
    pending.registration_id = other.registration_id.clone();
    pending.base_version = other_read.base_version;
    let pending_token = f.begin(&pending);
    let mut first = None;
    for _ in 0..70 {
        let mut request = f.request(b"new");
        request.base_version = base_version.clone();
        if first.is_none() {
            first = Some(request.save_operation_id.clone());
        }
        let token = f.begin(&request);
        f.broker.abort_document_save(&token).unwrap();
    }
    assert!(matches!(
        f.broker
            .get_document_save_result(&f.doc.id, &f.doc.registration_id, &first.unwrap())
            .unwrap(),
        SaveResult::Unknown { .. }
    ));
    assert!(matches!(
        f.broker
            .get_document_save_result(
                &other.id,
                &other.registration_id,
                &pending.save_operation_id
            )
            .unwrap(),
        SaveResult::Pending { .. }
    ));
    f.broker.abort_document_save(&pending_token).unwrap();
    let state = f.broker.saves.state.lock().unwrap();
    assert!(state.jobs.len() <= 66);
}
#[test]
fn fifo_staging_never_blocks_commit_abort_or_cleanup_and_is_not_unlinked() {
    use std::os::unix::fs::{FileTypeExt, OpenOptionsExt};
    for abort in [false, true] {
        let f = Fixture::new(b"old");
        let token = f.upload(&f.request(b"new"), b"new");
        let name = f
            .broker
            .save_job(&token)
            .unwrap()
            .lock()
            .unwrap()
            .temp
            .as_ref()
            .unwrap()
            .name
            .clone();
        let path = f.root.join(name);
        fs::remove_file(&path).unwrap();
        let fifo = std::ffi::CString::new(path.as_os_str().as_encoded_bytes()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
        let (sender, receiver) = std::sync::mpsc::sync_channel(1);
        std::thread::scope(|scope| {
            let handle = scope.spawn(|| {
                let result = if abort {
                    f.broker.abort_document_save(&token)
                } else {
                    f.broker.commit_document_save(&token)
                };
                let _ = sender.send(result);
            });
            let result = receiver.recv_timeout(Duration::from_secs(1));
            // Keep a writer open only on regression, so a failed assertion does not hang Cargo.
            let _rescue = if result.is_err() {
                Some(
                    fs::OpenOptions::new()
                        .read(true)
                        .write(true)
                        .custom_flags(libc::O_NONBLOCK)
                        .open(&path)
                        .unwrap(),
                )
            } else {
                None
            };
            handle.join().unwrap();
            let result = result.expect("FIFO open blocked without a writer").unwrap();
            if abort {
                assert!(matches!(result, SaveResult::Aborted { .. }));
            } else {
                assert!(
                    matches!(result,SaveResult::Failed{error:ReaderError{code,..},..} if code=="SAVE_STAGING_REPLACED")
                );
            }
        });
        assert_eq!(f.bytes(), b"old");
        assert!(fs::symlink_metadata(&path).unwrap().file_type().is_fifo());
    }
}
#[test]
fn fifo_documents_and_resources_are_rejected_without_waiting_for_writers() {
    use std::os::unix::fs::OpenOptionsExt;
    let f = Fixture::new(b"old");
    for (name, resource) in [("source.md", false), ("image.png", true)] {
        let scope = f
            .broker
            .open_document_resources(&f.doc.id, &f.doc.registration_id, 1)
            .unwrap();
        let path = f.root.join(name);
        let _ = fs::remove_file(&path);
        let fifo = std::ffi::CString::new(path.as_os_str().as_encoded_bytes()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
        let (sender, receiver) = std::sync::mpsc::sync_channel(1);
        std::thread::scope(|scope_threads| {
            let handle = scope_threads.spawn(|| {
                let rejected = if resource {
                    f.broker
                        .resolve_resource(&scope.resource_scope_token, None, name)
                        .is_err()
                } else {
                    f.broker
                        .begin_text_read(&f.doc.id, &f.doc.registration_id, 1)
                        .is_err()
                        && f.broker.register_document(&path).is_err()
                };
                let _ = sender.send(rejected);
            });
            let result = receiver.recv_timeout(Duration::from_secs(1));
            let _rescue = if result.is_err() {
                Some(
                    fs::OpenOptions::new()
                        .read(true)
                        .write(true)
                        .custom_flags(libc::O_NONBLOCK)
                        .open(&path)
                        .unwrap(),
                )
            } else {
                None
            };
            handle.join().unwrap();
            assert!(result.expect("FIFO document/resource open blocked"));
        });
        fs::remove_file(&path).unwrap();
        if !resource {
            fs::write(&path, b"old").unwrap();
        }
    }
}
