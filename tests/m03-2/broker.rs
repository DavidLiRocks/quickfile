use crate::{broker::Broker, contracts03::*};
use crate::broker::save::{SaveBeginRequest, SaveResult};
use std::{fs, path::PathBuf, time::Duration};
use uuid::Uuid;
struct Fixture {
    root: PathBuf,
    broker: Broker,
    watch: std::sync::Arc<crate::active_watch::ActiveFileWatchService>,
}
impl Fixture {
    fn new() -> Self {
        let root =
            PathBuf::from(std::env::var_os("QF_M03_2_FS_ROOT").expect("runner isolated fixtures"))
                .join(Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        let broker = Broker::default();
        let watch = broker.start_active_watch(|_| {}).unwrap();
        Self {
            root,
            broker,
            watch,
        }
    }
    fn file(&self, name: &str, body: &[u8]) -> crate::broker::RegisteredDto {
        let path = self.root.join(name);
        fs::write(&path, body).unwrap();
        self.broker.register_document(&path).unwrap()
    }
    fn bind(&self, doc: &crate::broker::RegisteredDto, epoch: u64) -> WatchHandle {
        let result = self
            .broker
            .set_active_watch(SetActiveWatchRequest {
                operation_id: id(),
                activation_epoch: Counter(epoch),
                expected: None,
                binding: Some(ActiveBinding {
                    document_id: Hash(doc.id.clone()),
                    registration_id: Id(doc.registration_id.clone()),
                    activation_epoch: Counter(epoch),
                }),
            })
            .unwrap();
        std::thread::sleep(Duration::from_millis(650));
        result.control.snapshot.unwrap().binding
    }
    fn probe(&self, handle: &WatchHandle, displayed: Option<String>) -> ProbeResult {
        self.broker
            .probe_active_document(ProbeRequest {
                handle: handle.clone(),
                displayed_disk_revision: displayed.map(Id),
                force_candidate: false,
                request_id: id(),
                generation: Counter(1),
            })
            .unwrap()
    }
    fn adopt_request(
        &self,
        candidate: &ProbeResult,
        baseline: Option<(&str, &str)>,
    ) -> AdoptProbeRequest {
        let ProbeResult::Candidate {
            stamp,
            probe_token,
            disk_revision,
            ..
        } = candidate
        else {
            panic!("candidate required")
        };
        AdoptProbeRequest {
            operation_id: id(),
            expected: stamp.clone(),
            probe_token: probe_token.clone(),
            disk_revision: disk_revision.clone(),
            observed_sequence: self
                .broker
                .get_active_watch_state()
                .unwrap()
                .snapshot
                .unwrap()
                .sequence,
            transfer_baseline: baseline.map(|(base, owner)| BaselineTransfer {
                base_version: Id(base.into()),
                previous_registration_id: Id(owner.into()),
            }),
        }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}
fn id() -> Id {
    Id(Uuid::new_v4().to_string())
}
fn save(
    broker: &Broker,
    doc: &crate::broker::RegisteredDto,
    base: &str,
    body: &[u8],
    grant: Option<String>,
) -> SaveResult {
    use sha2::Digest;
    let request = SaveBeginRequest {
        document_id: doc.id.clone(),
        registration_id: doc.registration_id.clone(),
        save_operation_id: Uuid::new_v4().to_string(),
        buffer_revision: 2,
        base_version: base.into(),
        byte_length: body.len() as u64,
        sha256: format!("{:x}", sha2::Sha256::digest(body)),
        overwrite_conflict_token: grant,
    };
    let SaveResult::Pending { save_token, .. } = broker.begin_document_save(request).unwrap()
    else {
        panic!("pending required")
    };
    if !body.is_empty() {
        broker
            .write_document_save_chunk(&save_token, 0, body)
            .unwrap();
    }
    broker.commit_document_save(&save_token).unwrap()
}

#[test]
fn large_html_pages_keep_utf8_boundaries_and_reject_changes() {
    use std::io::{Seek, SeekFrom, Write};
    let f = Fixture::new();
    let mut first = vec![b'a'; 65535];
    first.extend_from_slice("📄中文".as_bytes());
    first.resize(2 * 65536, b'z');
    let doc = f.file("paged.html", &first);
    let mut file = fs::OpenOptions::new().write(true).open(f.root.join("paged.html")).unwrap();
    file.set_len(MAX_HTML).unwrap();
    file.seek(SeekFrom::End(0)).unwrap();
    file.write_all(b"end").unwrap();
    Broker::validate_explicit_document_path(&f.root.join("paged.html")).unwrap();
    assert_eq!(f.broker.begin_text_read_with_options(&doc.id, &doc.registration_id, 1, true).unwrap_err(), "FILE_TOO_LARGE");
    let page = |index, revision: Option<&str>| f.broker.read_html_page(&doc.id, &doc.registration_id, index, revision);
    let a = page(0, None).unwrap();
    assert!(a.text.ends_with('📄'));
    let rev = Some(a.revision.as_str());
    let b = page(1, rev).unwrap();
    assert!(b.text.starts_with("中文"));
    assert_eq!((a.text + &b.text).as_bytes(), first);
    assert_eq!(page(a.page_count - 1, rev).unwrap().text, "end");
    assert_eq!(page(a.page_count, rev).unwrap_err(), "RANGE_INVALID");
    assert_eq!(page(1, None).unwrap_err(), "FILE_CHANGED");
    assert_eq!(page(2, rev).unwrap_err(), "BINARY_TEXT");
    assert!(f.broker.read_html_page(&doc.id, "unrelated", 0, None).is_err());
    file.write_all(b"!").unwrap();
    assert_eq!(page(1, rev).unwrap_err(), "FILE_CHANGED");
    let txt = f.file("note.txt", b"note");
    assert_eq!(f.broker.read_html_page(&txt.id, &txt.registration_id, 0, None).unwrap_err(), "FORMAT_INVALID");
}

#[test]
fn large_html_full_read_requires_opt_in_and_cannot_be_saved() {
    let f = Fixture::new();
    let doc = f.file("big.html", &vec![b'x'; MAX_HTML_EDIT as usize + 1]);
    assert_eq!(f.broker.begin_text_read(&doc.id, &doc.registration_id, 1).unwrap_err(), "FILE_TOO_LARGE");
    assert_eq!(f.broker.begin(&doc.id, 1).unwrap_err(), "FILE_TOO_LARGE");
    let read = f.broker.begin_text_read_with_options(&doc.id, &doc.registration_id, 1, true).unwrap();
    assert!(!read.writable);
    let request = SaveBeginRequest {
        document_id: doc.id, registration_id: doc.registration_id, save_operation_id: id().0,
        base_version: read.base_version, buffer_revision: 1, byte_length: 1,
        sha256: "0".repeat(64), overwrite_conflict_token: None,
    };
    assert!(!matches!(f.broker.begin_document_save(request), Ok(SaveResult::Pending { .. })));
    f.broker.end(&read.read_token);
}

#[test]
fn large_html_is_editable_and_keeps_text_validation_on_reload() {
    let f = Fixture::new();
    let path = f.root.join("report.HTM");
    let mut data = vec![b'x'; 6 * 1024 * 1024];
    data.extend_from_slice(b"tail");
    let doc = f.file("report.HTM", &data);
    let read = f.broker.begin_text_read(&doc.id, &doc.registration_id, 1).unwrap();
    assert!(read.writable);
    assert_eq!(read.size_bytes, data.len() as u64);
    assert_eq!(f.broker.read(&read.read_token, read.size_bytes - 4, 4).unwrap(), b"tail");
    f.broker.end(&read.read_token);
    let scope = f.broker.open_document_resources(&doc.id, &doc.registration_id, 1).unwrap();
    f.broker.close_document_resources(&scope.resource_scope_token);
    let handle = f.bind(&doc, 1);
    let candidate = f.probe(&handle, None);
    assert!(Contract::Probe(candidate.clone()).validate());
    let ProbeResult::Candidate { lease, probe_token, .. } = candidate else { panic!("candidate required") };
    assert_eq!(lease.writable, Some(true));
    assert_eq!(lease.byte_length.0, data.len() as u64);
    f.broker.release_document_probe(ReleaseProbeRequest {
        operation_id: id(), document_id: Hash(doc.id.clone()), probe_token,
    }).unwrap();

    data[6 * 1024 * 1024] = 0;
    fs::write(&path, &data).unwrap();
    assert_eq!(f.broker.begin_text_read(&doc.id, &doc.registration_id, 2).unwrap_err(), "BINARY_TEXT");
    assert_eq!(f.broker.begin(&doc.id, 2).unwrap_err(), "BINARY_TEXT");
    fs::write(&path, "<p>Small</p>").unwrap();
    let ProbeResult::Candidate { lease, probe_token, .. } = f.probe(&handle, None) else { panic!("candidate required") };
    assert_eq!(lease.writable, Some(true));
    f.broker.release_document_probe(ReleaseProbeRequest {
        operation_id: id(), document_id: Hash(doc.id.clone()), probe_token,
    }).unwrap();

    let file = fs::File::create(&path).unwrap();
    file.set_len(50 * 1024 * 1024 + 1).unwrap();
    Broker::validate_explicit_document_path(&path).unwrap();
    assert_eq!(f.broker.begin_text_read(&doc.id, &doc.registration_id, 3).unwrap_err(), "FILE_TOO_LARGE");
}

#[test]
fn pdf_history_records_only_adopted_external_changes_and_retains_the_live_watch_revision() {
    use crate::broker::document_history::{HistoryListRequest, PdfHistorySelection};
    let mut f = Fixture::new();
    f.broker = f.broker.clone().with_document_history(&f.root);
    let original = b"%PDF-1.7\noriginal\n%%EOF";
    let doc = f.file("observed.pdf", original);
    let live = f.broker.begin(&doc.id, 1).unwrap();
    f.broker.end(&live.read_token);
    let handle = f.bind(&doc, 1);
    let replacement = f.root.join("replacement.pdf");
    fs::write(&replacement, b"%PDF-1.7\nnew\n%%EOF").unwrap();
    fs::rename(replacement, f.root.join("observed.pdf")).unwrap();
    let candidate = f.probe(&handle, Some(live.disk_revision));
    let list = |owner: &str| {
        f.broker
            .list_document_history(HistoryListRequest {
                document_id: doc.id.clone(),
                registration_id: owner.into(),
            })
            .unwrap()
            .versions
    };
    assert!(list(&doc.registration_id).is_empty());
    let adopted = f
        .broker
        .adopt_document_probe(f.adopt_request(&candidate, None))
        .unwrap();
    let owner = &adopted.binding.registration_id.0;
    assert_eq!(list(owner).len(), 1);
    let old = f
        .broker
        .begin_pdf_history(
            &doc.id,
            2,
            PdfHistorySelection {
                registration_id: owner.clone(),
                version: 1,
            },
        )
        .unwrap();
    assert_eq!(
        f.broker.read(&old.read_token, 0, old.size_bytes).unwrap(),
        original
    );
    assert_eq!(old.disk_revision, adopted.disk_revision.0);
    f.broker.end(&old.read_token);
    f.broker.end(&adopted.lease.read_token.0);
    assert!(matches!(
        f.probe(&adopted.binding, Some(old.disk_revision)),
        ProbeResult::Unchanged { .. }
    ));
}

#[test]
fn product_pdf_ranges_are_immutable_across_restored_mtime_writes() {
    let f = Fixture::new();
    let before = b"%PDF-1.7\nAAAABBBB\n%%EOF\n";
    let after = b"%PDF-1.7\nCCCCDDDD\n%%EOF\n";
    let doc = f.file("sample.pdf", before);
    let path = f.root.join("sample.pdf");
    let old_time = path.metadata().unwrap().modified().unwrap();
    let lease = f.broker.begin(&doc.id, 1).unwrap();
    let first = f.broker.read(&lease.read_token, 9, 4).unwrap();
    fs::write(&path, after).unwrap();
    fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_times(fs::FileTimes::new().set_modified(old_time))
        .unwrap();
    assert_eq!(
        [first, f.broker.read(&lease.read_token, 13, 4).unwrap()].concat(),
        b"AAAABBBB"
    );
    f.broker.end(&lease.read_token);
}

#[test]
fn real_candidate_adopt_lost_ack_old_dirty_owner_transfer_and_late_release() {
    let f = Fixture::new();
    let mut doc = f.file("sample.md", b"old baseline");
    let read = f
        .broker
        .begin_text_read(&doc.id, &doc.registration_id, 0)
        .unwrap();
    f.broker
        .retain_text_baseline(&doc.id, &doc.registration_id, &read.base_version)
        .unwrap();
    f.broker.end(&read.read_token);
    let handle = f.bind(&doc, 1);
    assert!(matches!(
        f.probe(&handle, Some(read.disk_revision.clone())),
        ProbeResult::Unchanged { .. }
    ));
    let temp = f.root.join("new.tmp");
    fs::write(&temp, b"new baseline").unwrap();
    fs::rename(temp, f.root.join("sample.md")).unwrap();
    let candidate = f.probe(&handle, Some(read.disk_revision));
    let request = f.adopt_request(&candidate, Some((&read.base_version, &doc.registration_id)));
    let adopted = f.broker.adopt_document_probe(request.clone()).unwrap();
    assert_ne!(adopted.binding.registration_id.0, doc.registration_id);
    let recovered = f.broker.adopt_document_probe(request.clone()).unwrap();
    assert_eq!(
        serde_json::to_value(&adopted).unwrap(),
        serde_json::to_value(&recovered).unwrap()
    );
    assert!(matches!(
        f.broker
            .get_document_probe_result(OperationQuery {
                operation_id: request.operation_id,
                document_id: Hash(doc.id.clone())
            })
            .unwrap(),
        ProbeOperationResult::Adopted { .. }
    ));
    assert_eq!(
        f.broker
            .get_text_baseline_owner(BaselineOwnerQuery {
                document_id: Hash(doc.id.clone()),
                base_version: Id(read.base_version.clone())
            })
            .unwrap()
            .owner_registration_id,
        Some(adopted.binding.registration_id.clone())
    );
    f.broker
        .release_document_probe(ReleaseProbeRequest {
            operation_id: id(),
            document_id: Hash(doc.id.clone()),
            probe_token: adopted.probe_token.clone(),
        })
        .unwrap();
    assert_eq!(
        f.broker.read(&adopted.lease.read_token.0, 0, 12).unwrap(),
        b"new baseline"
    );
    doc.registration_id = adopted.binding.registration_id.0;
    let result = save(&f.broker, &doc, &read.base_version, b"dirty draft!", None);
    let SaveResult::Conflict { conflict_token, .. } = result else {
        panic!("dirty baseline was incorrectly advanced")
    };
    assert!(matches!(
        save(
            &f.broker,
            &doc,
            &read.base_version,
            b"dirty draft!",
            Some(conflict_token)
        ),
        SaveResult::Committed { .. }
    ));
    assert_eq!(fs::read(f.root.join("sample.md")).unwrap(), b"dirty draft!");
}

#[test]
fn ordinary_inode_replacement_conflicts_and_one_version_grant_reconflicts() {
    let f = Fixture::new();
    let doc = f.file("sample.md", b"old");
    let read = f
        .broker
        .begin_text_read(&doc.id, &doc.registration_id, 0)
        .unwrap();
    f.broker
        .retain_text_baseline(&doc.id, &doc.registration_id, &read.base_version)
        .unwrap();
    f.broker.end(&read.read_token);
    let replace = |body: &[u8]| {
        let tmp = f.root.join("new.tmp");
        fs::write(&tmp, body).unwrap();
        fs::rename(tmp, f.root.join("sample.md")).unwrap();
    };
    replace(b"external");
    let SaveResult::Conflict { conflict_token, .. } =
        save(&f.broker, &doc, &read.base_version, b"draft", None)
    else {
        panic!("typed conflict required")
    };
    replace(b"changed again");
    assert!(matches!(
        save(
            &f.broker,
            &doc,
            &read.base_version,
            b"draft",
            Some(conflict_token)
        ),
        SaveResult::Conflict { .. }
    ));
    assert_eq!(
        fs::read(f.root.join("sample.md")).unwrap(),
        b"changed again"
    );
}

#[cfg(windows)]
#[test]
fn watched_write_access_changes_without_replacing_the_text_baseline() {
    let f = Fixture::new();
    let name = "active 权限.md";
    let doc = f.file(name, b"unchanged text");
    let path = f.root.join(name);
    let read = f.broker.begin_text_read(&doc.id, &doc.registration_id, 1).unwrap();
    assert!(read.writable);
    let handle = f.bind(&doc, 1);
    let restore = path.metadata().unwrap().permissions();
    let mut readonly = restore.clone();
    readonly.set_readonly(true);
    fs::set_permissions(&path, readonly).unwrap();
    let unavailable = f.probe(&handle, Some(read.disk_revision));
    fs::set_permissions(&path, restore).unwrap();
    let ProbeResult::Unchanged { writable: Some(false), disk_revision, .. } = unavailable else {
        panic!("{unavailable:?}");
    };
    assert!(matches!(f.probe(&handle, Some(disk_revision.0)), ProbeResult::Unchanged { writable: Some(true), .. }));
    assert_eq!(f.broker.read(&read.read_token, 0, 14).unwrap(), b"unchanged text");
}

#[test]
fn transfer_lost_ack_queries_without_rechecking_the_old_owner() {
    let f = Fixture::new();
    let doc = f.file("sample.md", b"baseline");
    let read = f
        .broker
        .begin_text_read(&doc.id, &doc.registration_id, 0)
        .unwrap();
    f.broker
        .retain_text_baseline(&doc.id, &doc.registration_id, &read.base_version)
        .unwrap();
    f.broker.end(&read.read_token);
    let next = f
        .broker
        .register_document(&f.root.join("sample.md"))
        .unwrap();
    let request = TransferBaselineRequest {
        operation_id: id(),
        document_id: Hash(doc.id),
        previous_registration_id: Id(doc.registration_id),
        registration_id: Id(next.registration_id),
        base_version: Id(read.base_version),
    };
    let first = f
        .broker
        .transfer_text_baseline_v03(request.clone())
        .unwrap();
    let second = f
        .broker
        .transfer_text_baseline_v03(request.clone())
        .unwrap();
    assert_eq!(
        serde_json::to_value(first).unwrap(),
        serde_json::to_value(second).unwrap()
    );
    assert!(matches!(
        f.broker
            .get_text_baseline_transfer_result(OperationQuery {
                operation_id: request.operation_id,
                document_id: request.document_id
            })
            .unwrap(),
        TransferBaselineResult::Transferred { .. }
    ));
}

#[test]
fn changed_disk_and_old_handle_cannot_adopt_candidate_and_stop_releases_subscription() {
    let f = Fixture::new();
    let doc = f.file("a.md", b"first");
    let handle = f.bind(&doc, 1);
    let candidate = f.probe(&handle, None);
    let request = f.adopt_request(&candidate, None);
    fs::write(f.root.join("a.md"), b"other").unwrap();
    assert!(f.broker.adopt_document_probe(request).is_err());
    let other = f.file("b.md", b"B");
    let next = f.bind(&other, 2);
    assert!(f
        .broker
        .probe_active_document(ProbeRequest {
            handle,
            request_id: id(),
            generation: Counter(3),
            displayed_disk_revision: None,
            force_candidate: true
        })
        .is_err());
    f.broker
        .release_owned(&other.id, Some(&other.registration_id));
    assert!(f.watch.get_active_watch_state().unwrap().snapshot.is_none());
    assert!(f.watch.reconcile(next).is_err());
}

#[test]
fn actual_candidate_ttl_reaper_releases_immutable_read_but_keeps_old_dirty_baseline() {
    let f = Fixture::new();
    let doc = f.file("ttl.md", b"old");
    let old = f
        .broker
        .begin_text_read(&doc.id, &doc.registration_id, 0)
        .unwrap();
    f.broker
        .retain_text_baseline(&doc.id, &doc.registration_id, &old.base_version)
        .unwrap();
    f.broker.end(&old.read_token);
    let handle = f.bind(&doc, 1);
    fs::write(f.root.join("ttl.md"), b"new").unwrap();
    let ProbeResult::Candidate {
        lease, probe_token, ..
    } = f.probe(&handle, Some(old.disk_revision))
    else {
        panic!("candidate expected")
    };
    assert_eq!(f.broker.read(&lease.read_token.0, 0, 3).unwrap(), b"new");
    // Real monotonic TTL and actor reaper, with actual filesystem backing.
    std::thread::sleep(Duration::from_secs(32));
    assert!(f.broker.read(&lease.read_token.0, 0, 3).is_err());
    assert_eq!(
        f.broker
            .get_text_baseline_owner(BaselineOwnerQuery {
                document_id: Hash(doc.id.clone()),
                base_version: Id(old.base_version)
            })
            .unwrap()
            .owner_registration_id,
        Some(Id(doc.registration_id))
    );
    assert!(matches!(
        f.broker
            .release_document_probe(ReleaseProbeRequest {
                operation_id: id(),
                document_id: Hash(doc.id),
                probe_token
            })
            .unwrap(),
        ProbeOperationResult::Released { .. }
    ));
}
