use crate::contracts03::MAX_TEXT;
use super::*;
use crate::broker::{
    save::{SaveBeginRequest, SaveResult},
    RegisteredDto,
};

struct Fixture {
    root: PathBuf,
    source: PathBuf,
}

impl Fixture {
    fn new(initial: &[u8]) -> Self {
        Self::with_name("source.md", initial)
    }

    fn with_name(name: &str, initial: &[u8]) -> Self {
        let root = std::env::temp_dir().join(format!("quickfile-history-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let source = root.join(name);
        fs::write(&source, initial).unwrap();
        Self { root, source }
    }

    fn open(&self) -> (Broker, RegisteredDto) {
        let broker = Broker::default().with_document_history(&self.root);
        let doc = broker.register_document(&self.source).unwrap();
        (broker, doc)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.root).unwrap();
    }
}

fn stage(broker: &Broker, doc: &RegisteredDto, bytes: &[u8], operation: &str) -> SaveBeginRequest {
    let read = broker
        .begin_text_read(&doc.id, &doc.registration_id, 1)
        .unwrap();
    broker
        .retain_text_baseline(&doc.id, &doc.registration_id, &read.base_version)
        .unwrap();
    broker.end(&read.read_token);
    SaveBeginRequest {
        document_id: doc.id.clone(),
        registration_id: doc.registration_id.clone(),
        save_operation_id: operation.into(),
        buffer_revision: 1,
        base_version: read.base_version,
        byte_length: bytes.len() as u64,
        sha256: sha256(bytes),
        overwrite_conflict_token: None,
    }
}

fn upload(broker: &Broker, request: SaveBeginRequest, bytes: &[u8]) -> String {
    let result = broker.begin_document_save(request).unwrap();
    let SaveResult::Pending { save_token, .. } = result else {
        panic!("{result:?}");
    };
    if !bytes.is_empty() {
        broker
            .write_document_save_chunk(&save_token, 0, bytes)
            .unwrap();
    }
    save_token
}

fn list(broker: &Broker, doc: &RegisteredDto) -> Result<HistoryList, String> {
    broker.list_document_history(HistoryListRequest {
        document_id: doc.id.clone(),
        registration_id: doc.registration_id.clone(),
    })
}

fn read(broker: &Broker, doc: &RegisteredDto, version: u64) -> Result<HistoryRead, String> {
    broker.read_document_history(HistoryReadRequest {
        document_id: doc.id.clone(),
        registration_id: doc.registration_id.clone(),
        version,
    })
}

fn commit(broker: &Broker, token: &str) {
    let result = broker.commit_document_save(token).unwrap();
    assert!(matches!(result, SaveResult::Committed { .. }), "{result:?}");
}

#[test]
fn large_html_save_archives_the_original_and_preserves_other_text_limits() {
    let original = vec![b'a'; MAX_TEXT as usize + 1];
    let fixture = Fixture::with_name("source.htm", &original);
    let (broker, doc) = fixture.open();
    let mut edited = original.clone();
    edited[0] = b'b';
    let request = stage(&broker, &doc, &edited, "large-html");
    let SaveResult::Pending { save_token, .. } = broker.begin_document_save(request).unwrap()
    else {
        panic!("expected a writable HTML snapshot");
    };
    let chunk = crate::broker::MAX_RANGE as usize;
    for (index, part) in edited.chunks(chunk).enumerate() {
        broker.write_document_save_chunk(&save_token, (index * chunk) as u64, part).unwrap();
    }
    commit(&broker, &save_token);
    assert_eq!(fs::read(&fixture.source).unwrap(), edited);
    assert_eq!(read(&broker, &doc, 1).unwrap().text.as_bytes(), original);

    let other = Fixture::new(b"small");
    let (broker, doc) = other.open();
    let request = stage(&broker, &doc, &edited, "oversize-markdown");
    assert_eq!(broker.begin_document_save(request).unwrap_err(), "SAVE_INVALID");
    assert_eq!(fs::read(&other.source).unwrap(), b"small");
}

#[test]
fn pdf_archive_failure_keeps_the_live_read_and_previous_version_available() {
    let fixture = Fixture::with_name("source.pdf", b"%PDF-1.7\nold");
    let (broker, doc) = fixture.open();
    let old = broker.begin(&doc.id, 1).unwrap();
    broker.end(&old.read_token);

    let history = &broker.history.as_ref().unwrap().root;
    let backup = fixture.root.join("original-history");
    fs::rename(history, &backup).unwrap();
    fs::write(history, "blocked").unwrap();
    let updated = b"%PDF-1.7\nnew";
    fs::write(&fixture.source, updated).unwrap();
    let current = broker.begin(&doc.id, 2).unwrap();
    assert_eq!(
        broker
            .read(&current.read_token, 0, current.size_bytes)
            .unwrap(),
        updated
    );
    broker.end(&current.read_token);
    assert_eq!(list(&broker, &doc).unwrap_err(), READ_FAILED);
    fs::remove_file(history).unwrap();
    fs::rename(backup, history).unwrap();
    assert_eq!(list(&broker, &doc).unwrap().versions[0].version, 1);
}

#[test]
fn pdf_history_keeps_binary_versions_across_reopen_without_mutating_the_live_file() {
    let mut original = vec![0xff; MAX_TEXT as usize + 100];
    original[..9].copy_from_slice(b"%PDF-1.7\n");
    let fixture = Fixture::with_name("source.pdf", &original);
    let (broker, doc) = fixture.open();
    let first = broker.begin(&doc.id, 1).unwrap();
    broker.end(&first.read_token);
    assert!(list(&broker, &doc).unwrap().versions.is_empty());
    drop(broker);

    let current = b"%PDF-1.7\n\0\xfe current\n%%EOF";
    fs::write(&fixture.source, current).unwrap();
    let (broker, doc) = fixture.open();
    let live = broker.begin(&doc.id, 2).unwrap();
    let again = broker.begin(&doc.id, 3).unwrap();
    broker.end(&again.read_token);
    let versions = list(&broker, &doc).unwrap().versions;
    assert_eq!(versions.len(), 1);
    assert_eq!(versions[0].version, 1);
    assert_eq!(versions[0].byte_length, original.len() as u64);
    assert_eq!(read(&broker, &doc, 1).unwrap_err(), "FORMAT_READ_ONLY");
    let preview = |owner: &str, version| {
        broker.begin_pdf_history(
            &doc.id,
            4,
            PdfHistorySelection {
                registration_id: owner.into(),
                version,
            },
        )
    };
    assert_eq!(preview("expired", 1).unwrap_err(), "REGISTRATION_EXPIRED");
    assert_eq!(
        preview(&doc.registration_id, 0).unwrap_err(),
        VERSION_NOT_FOUND
    );
    let old = preview(&doc.registration_id, 1).unwrap();
    assert_eq!(old.disk_revision, live.disk_revision);
    assert_eq!(
        broker.read(&old.read_token, MAX_TEXT - 2, 4).unwrap(),
        [0xff; 4]
    );
    assert_eq!(
        broker.read(&live.read_token, 0, live.size_bytes).unwrap(),
        current
    );
    assert_eq!(fs::read(&fixture.source).unwrap(), current);
    assert_eq!(list(&broker, &doc).unwrap().versions.len(), 1);

    let dir = broker
        .history
        .as_ref()
        .unwrap()
        .document_dir(&fixture.source.canonicalize().unwrap());
    original[9] ^= 1;
    fs::write(dir.join("1/1.bytes"), original).unwrap();
    assert_eq!(broker.read(&old.read_token, 9, 1).unwrap(), [0xff]);
    broker.end(&old.read_token);
    assert_eq!(
        broker.read(&old.read_token, 0, 1).unwrap_err(),
        "TOKEN_EXPIRED"
    );
    assert_eq!(preview(&doc.registration_id, 1).unwrap_err(), READ_FAILED);
    broker.end(&live.read_token);
}

#[test]
fn preserves_raw_bytes_and_continues_through_replacement_restart_and_restore() {
    let original = b"\xef\xbb\xbfhello\r\nworld\rlast\nno-final";
    let updated = b"update";
    let external = b"replaced externally";
    let fixture = Fixture::new(original);
    let (broker, doc) = fixture.open();
    assert!(list(&broker, &doc).unwrap().versions.is_empty());
    assert_eq!(read(&broker, &doc, 1).unwrap_err(), VERSION_NOT_FOUND);

    let request = stage(&broker, &doc, updated, "first-save");
    let token = upload(&broker, request.clone(), updated);
    commit(&broker, &token);
    commit(&broker, &token);
    assert!(matches!(
        broker.begin_document_save(request).unwrap(),
        SaveResult::Committed { .. }
    ));

    let store = broker.history.as_ref().unwrap();
    let canonical = fixture.source.canonicalize().unwrap();
    let directory = store.document_dir(&canonical);
    assert!(Uuid::parse_str(directory.file_name().unwrap().to_str().unwrap()).is_ok());
    assert_eq!(fs::read(directory.join("1/1.bytes")).unwrap(), original);
    let metadata = read_metadata(&directory.join("1")).unwrap();
    assert_eq!(metadata.save_operation_id, "first-save");
    assert!(metadata.saved_at_ms > 0);
    let listed = serde_json::to_value(list(&broker, &doc).unwrap()).unwrap();
    assert_eq!(
        listed,
        serde_json::json!({ "versions": [{
            "version": 1, "savedAtMs": metadata.saved_at_ms, "byteLength": original.len()
        }] })
    );

    let replacement = fixture.root.join("replacement.md");
    fs::write(&replacement, external).unwrap();
    fs::rename(replacement, &fixture.source).unwrap();
    let reopened = broker.register_document(&fixture.source).unwrap();
    assert_eq!(reopened.id, doc.id);
    assert_eq!(list(&broker, &doc).unwrap_err(), "REGISTRATION_EXPIRED");
    assert_eq!(read(&broker, &doc, 1).unwrap_err(), "REGISTRATION_EXPIRED");
    drop(broker);

    let (broker, doc) = fixture.open();
    let restored = read(&broker, &doc, 1).unwrap().text;
    assert_eq!(restored.as_bytes(), original);
    let request = stage(&broker, &doc, restored.as_bytes(), "restore");
    commit(&broker, &upload(&broker, request, restored.as_bytes()));
    assert_eq!(fs::read(&fixture.source).unwrap(), original);
    let versions = list(&broker, &doc).unwrap().versions;
    assert_eq!(
        versions.iter().map(|v| v.version).collect::<Vec<_>>(),
        [2, 1]
    );
    assert_eq!(read(&broker, &doc, 2).unwrap().text.as_bytes(), external);

    broker.release_owned(&doc.id, Some(&doc.registration_id));
    assert_eq!(list(&broker, &doc).unwrap_err(), "DOCUMENT_NOT_REGISTERED");
    assert_eq!(
        read(&broker, &doc, 1).unwrap_err(),
        "DOCUMENT_NOT_REGISTERED"
    );

    let other = fixture.root.join("other.md");
    fs::write(&other, b"other original").unwrap();
    let other_doc = broker.register_document(&other).unwrap();
    assert!(list(&broker, &other_doc).unwrap().versions.is_empty());
    let request = stage(&broker, &other_doc, updated, "first-save");
    commit(&broker, &upload(&broker, request, updated));
    assert_eq!(read(&broker, &other_doc, 1).unwrap().text, "other original");
}

#[test]
fn history_failure_blocks_changes_and_conflict_overwrite_archives_latest_disk() {
    let fixture = Fixture::new(b"original");
    let (broker, doc) = fixture.open();
    let history_root = &broker.history.as_ref().unwrap().root;
    fs::write(history_root, "blocks history directory").unwrap();
    let request = stage(&broker, &doc, b"new", "blocked");
    let token = upload(&broker, request, b"new");
    let result = broker.commit_document_save(&token).unwrap();
    assert!(
        matches!(&result, SaveResult::Failed { error, .. } if error.code == SAVE_FAILED),
        "{result:?}"
    );
    assert_eq!(fs::read(&fixture.source).unwrap(), b"original");

    let request = stage(&broker, &doc, b"original", "no-change");
    commit(&broker, &upload(&broker, request, b"original"));
    fs::remove_file(history_root).unwrap();

    let request = stage(&broker, &doc, b"new", "conflict");
    let token = upload(&broker, request.clone(), b"new");
    fs::write(&fixture.source, b"external").unwrap();
    let result = broker.commit_document_save(&token).unwrap();
    let SaveResult::Conflict { conflict_token, .. } = result else {
        panic!("{result:?}");
    };
    assert!(list(&broker, &doc).unwrap().versions.is_empty());
    assert!(!history_root.exists());
    let overwrite = SaveBeginRequest {
        save_operation_id: "overwrite".into(),
        overwrite_conflict_token: Some(conflict_token),
        ..request
    };
    commit(&broker, &upload(&broker, overwrite, b"new"));
    assert_eq!(read(&broker, &doc, 1).unwrap().text, "external");
}

#[test]
fn retry_reuses_a_durable_archive_and_rejects_a_different_replacement() {
    let fixture = Fixture::new(b"original");
    let (broker, doc) = fixture.open();
    let original = b"original";
    let original_digest = sha256(original);
    let new = b"new";
    let store = broker.history.as_ref().unwrap();
    store
        .archive(
            &fixture.source.canonicalize().unwrap(),
            "retry",
            original,
            &original_digest,
            &sha256(new),
        )
        .unwrap();
    let saved_at = list(&broker, &doc).unwrap().versions[0].saved_at_ms;
    drop(broker);

    // The previous process persisted the archive but stopped before publishing.
    let (broker, doc) = fixture.open();
    let request = stage(&broker, &doc, b"other", "retry");
    let token = upload(&broker, request, b"other");
    let result = broker.commit_document_save(&token).unwrap();
    assert!(
        matches!(&result, SaveResult::Failed { error, .. } if error.code == "OPERATION_REUSED"),
        "{result:?}"
    );
    assert_eq!(fs::read(&fixture.source).unwrap(), original);
    drop(broker);

    let (broker, doc) = fixture.open();
    let request = stage(&broker, &doc, new, "retry");
    commit(&broker, &upload(&broker, request, new));
    let history = list(&broker, &doc).unwrap();
    assert_eq!(history.versions.len(), 1);
    assert_eq!(history.versions[0].saved_at_ms, saved_at);
    assert_eq!(fs::read(&fixture.source).unwrap(), new);
}
