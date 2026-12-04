//! Product ownership interleavings use actual registration and disk writes.
use super::*;

struct ProductFixture {
    root: PathBuf,
    broker: Broker,
    document: RegisteredDto,
    request: SaveBeginRequest,
}
impl ProductFixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("quickfile-product-{}", Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("source.md"), b"original\r\n").unwrap();
        let broker = Broker::default();
        let document = broker.register_document(&root.join("source.md")).unwrap();
        let read = broker
            .begin_text_read(&document.id, &document.registration_id, 1)
            .unwrap();
        broker
            .retain_text_baseline(&document.id, &document.registration_id, &read.base_version)
            .unwrap();
        broker.end(&read.read_token);
        let request = SaveBeginRequest {
            document_id: document.id.clone(),
            registration_id: document.registration_id.clone(),
            save_operation_id: Uuid::new_v4().to_string(),
            buffer_revision: 7,
            base_version: read.base_version,
            byte_length: 7,
            sha256: sha256(b"saved\r\n"),
            overwrite_conflict_token: None,
        };
        Self {
            root,
            broker,
            document,
            request,
        }
    }
    #[cfg(unix)]
    fn begin(&self) -> String {
        match self
            .broker
            .begin_document_save(self.request.clone())
            .unwrap()
        {
            SaveResult::Pending { save_token, .. } => save_token,
            other => panic!("{other:?}"),
        }
    }
    fn register_again(&self) -> RegisteredDto {
        self.broker
            .register_document(&self.root.join("source.md"))
            .unwrap()
    }
    #[cfg(unix)]
    fn query(&self) -> SaveResult {
        self.broker
            .get_document_save_result(
                &self.request.document_id,
                &self.request.registration_id,
                &self.request.save_operation_id,
            )
            .unwrap()
    }
    #[cfg(unix)]
    fn bytes(&self) -> Vec<u8> {
        std::fs::read(self.root.join("source.md")).unwrap()
    }
    #[cfg(unix)]
    fn assert_failed(result: SaveResult) {
        let SaveResult::Failed { error, .. } = result else {
            panic!("{result:?}")
        };
        assert_eq!(error.code, "REGISTRATION_EXPIRED");
    }
}
impl Drop for ProductFixture {
    fn drop(&mut self) {
        self.broker.release(&self.document.id);
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

#[test]
#[cfg(unix)]
fn registration_before_chunk_reconciles_to_terminal_without_refreshing_dirty_base() {
    let f = ProductFixture::new();
    let token = f.begin();
    let next = f.register_again();
    ProductFixture::assert_failed(
        f.broker
            .write_document_save_chunk(&token, 0, b"saved\r\n")
            .unwrap(),
    );
    ProductFixture::assert_failed(f.query());
    ProductFixture::assert_failed(f.broker.begin_document_save(f.request.clone()).unwrap());
    assert_eq!(f.bytes(), b"original\r\n");
    let before = f
        .broker
        .inner
        .lock()
        .unwrap()
        .text
        .bases
        .get(&f.request.base_version)
        .unwrap()
        .version
        .clone();
    f.broker
        .transfer_text_baseline(
            &next.id,
            &f.document.registration_id,
            &next.registration_id,
            &f.request.base_version,
        )
        .unwrap();
    let inner = f.broker.inner.lock().unwrap();
    assert_eq!(inner.text.bases[&f.request.base_version].version, before);
    assert_eq!(before.sha256, sha256(b"original\r\n"));
}

#[test]
#[cfg(unix)]
fn registration_before_commit_and_query_returns_definite_failure() {
    for query_first in [false, true] {
        let f = ProductFixture::new();
        let token = f.begin();
        f.broker
            .write_document_save_chunk(&token, 0, b"saved\r\n")
            .unwrap();
        f.register_again();
        if query_first {
            ProductFixture::assert_failed(f.query());
        }
        ProductFixture::assert_failed(f.broker.commit_document_save(&token).unwrap());
        ProductFixture::assert_failed(f.query());
        assert_eq!(f.bytes(), b"original\r\n");
    }
}

#[test]
#[cfg(unix)]
fn lost_commit_ack_then_registration_preserves_committed_observation_and_new_base() {
    let f = ProductFixture::new();
    let token = f.begin();
    f.broker
        .write_document_save_chunk(&token, 0, b"saved\r\n")
        .unwrap();
    let committed = f.broker.commit_document_save(&token).unwrap();
    let SaveResult::Committed { base_version, .. } = &committed else {
        panic!("{committed:?}")
    };
    let next = f.register_again();
    let expected = serde_json::to_value(&committed).unwrap();
    for actual in [
        f.query(),
        f.broker.commit_document_save(&token).unwrap(),
        f.broker.abort_document_save(&token).unwrap(),
        f.broker.begin_document_save(f.request.clone()).unwrap(),
    ] {
        assert_eq!(serde_json::to_value(actual).unwrap(), expected);
    }
    assert_eq!(f.bytes(), b"saved\r\n");
    f.broker
        .transfer_text_baseline(
            &next.id,
            &f.document.registration_id,
            &next.registration_id,
            base_version,
        )
        .unwrap();
    f.broker
        .release_owned(&next.id, Some(&f.document.registration_id));
    assert!(f
        .broker
        .begin_text_read(&next.id, &next.registration_id, 2)
        .is_ok());
    assert!(f
        .broker
        .get_document_save_result(&next.id, "forged-owner", &f.request.save_operation_id)
        .is_err());
    let mut forged = f.request.clone();
    forged.save_operation_id = Uuid::new_v4().to_string();
    assert_eq!(
        f.broker.begin_document_save(forged).unwrap_err(),
        "REGISTRATION_EXPIRED"
    );
}

#[test]
#[cfg(unix)]
fn release_and_reregister_cannot_revive_old_save_but_abort_remains_available() {
    for abort in [false, true] {
        let f = ProductFixture::new();
        let token = f.begin();
        f.broker
            .release_owned(&f.document.id, Some(&f.document.registration_id));
        f.register_again();
        let result = if abort {
            f.broker.abort_document_save(&token).unwrap()
        } else {
            f.query()
        };
        if abort {
            assert!(matches!(result, SaveResult::Aborted { .. }));
        } else {
            ProductFixture::assert_failed(result);
        }
        assert!(!matches!(
            f.query(),
            SaveResult::Unknown { .. } | SaveResult::Pending { .. }
        ));
        assert_eq!(f.bytes(), b"original\r\n");
    }
}

#[test]
#[cfg(unix)]
fn real_registration_racing_commit_has_one_observable_disk_result() {
    for _ in 0..20 {
        let f = ProductFixture::new();
        let token = f.begin();
        f.broker
            .write_document_save_chunk(&token, 0, b"saved\r\n")
            .unwrap();
        let barrier = std::sync::Barrier::new(2);
        let committed = std::thread::scope(|scope| {
            let task = scope.spawn(|| {
                barrier.wait();
                f.broker.commit_document_save(&token).unwrap()
            });
            barrier.wait();
            f.register_again();
            task.join().unwrap()
        });
        assert_eq!(
            serde_json::to_value(&committed).unwrap(),
            serde_json::to_value(f.query()).unwrap()
        );
        match committed {
            SaveResult::Committed { .. } => assert_eq!(f.bytes(), b"saved\r\n"),
            result => {
                ProductFixture::assert_failed(result);
                assert_eq!(f.bytes(), b"original\r\n");
            }
        }
    }
}

#[test]
fn cancelled_retained_read_can_release_old_owner_but_never_a_transferred_base() {
    let f = ProductFixture::new();
    f.register_again();
    f.broker
        .release_text_baseline(
            &f.document.id,
            &f.document.registration_id,
            &f.request.base_version,
        )
        .unwrap();
    assert!(!f
        .broker
        .inner
        .lock()
        .unwrap()
        .text
        .bases
        .contains_key(&f.request.base_version));
    let f = ProductFixture::new();
    let current = f.register_again();
    f.broker
        .transfer_text_baseline(
            &current.id,
            &f.document.registration_id,
            &current.registration_id,
            &f.request.base_version,
        )
        .unwrap();
    f.broker
        .release_text_baseline(
            &f.document.id,
            &f.document.registration_id,
            &f.request.base_version,
        )
        .unwrap();
    assert!(f.broker.inner.lock().unwrap().text.bases[&f.request.base_version].retained);
    f.broker
        .release_text_baseline(
            "different-document",
            &current.registration_id,
            &f.request.base_version,
        )
        .unwrap();
    assert!(f
        .broker
        .inner
        .lock()
        .unwrap()
        .text
        .bases
        .contains_key(&f.request.base_version));
    f.broker
        .release_text_baseline(
            &current.id,
            &current.registration_id,
            &f.request.base_version,
        )
        .unwrap();
    f.broker
        .release_text_baseline(
            &current.id,
            &current.registration_id,
            &f.request.base_version,
        )
        .unwrap();
    assert!(!f
        .broker
        .inner
        .lock()
        .unwrap()
        .text
        .bases
        .contains_key(&f.request.base_version));
}

#[test]
fn late_cancelled_read_release_then_end_reclaims_the_old_baseline() {
    let f = ProductFixture::new();
    let lease = f
        .broker
        .begin_text_read(&f.document.id, &f.document.registration_id, 2)
        .unwrap();
    f.broker
        .retain_text_baseline(
            &f.document.id,
            &f.document.registration_id,
            &lease.base_version,
        )
        .unwrap();
    f.register_again();
    f.broker
        .release_text_baseline(
            &f.document.id,
            &f.document.registration_id,
            &lease.base_version,
        )
        .unwrap();
    assert!(!f.broker.inner.lock().unwrap().text.bases[&lease.base_version].retained);
    f.broker.end(&lease.read_token);
    assert!(!f
        .broker
        .inner
        .lock()
        .unwrap()
        .text
        .bases
        .contains_key(&lease.base_version));
}
