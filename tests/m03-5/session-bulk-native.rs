//! Real SessionStore, production bulk staging, and actual filesystem paths.
use crate::{
    broker::{bulk_open::*, Broker},
    contracts03::{
        bulk::{BulkAck, CancelBatch},
        Counter, Id,
    },
    session::{SessionSnapshot, SessionStore},
};
use serde_json::{json, Value};
use std::{fs, path::PathBuf, sync::Arc};
use uuid::Uuid;
struct Fixture {
    root: PathBuf,
    salt: Vec<u8>,
    snapshot: SessionSnapshot,
    paths: Vec<PathBuf>,
}
impl Fixture {
    fn new(count: usize) -> Self {
        let root = std::env::temp_dir().join(format!("qf-bulk-session-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let salt = vec![19; 32];
        let broker = Broker::with_salt(salt.clone());
        let store = SessionStore::new(root.clone());
        store.restore(&broker).unwrap();
        let mut documents = Vec::new();
        let mut paths = Vec::new();
        let mut ids = Vec::new();
        for index in 0..count {
            let path = root.join(format!("document-{index}.md"));
            fs::write(&path, b"# original\n").unwrap();
            let binding = broker.register_document(&path).unwrap();
            ids.push(binding.id.clone());
            paths.push(path);
            documents.push(json!({"id":binding.id,"fileRef":binding.file_ref,"kind":"markdown","language":null,"group":"reading","addedAt":1,"addedSequence":index+1,"groupJoinedAt":1,"pinnedAt":null,"pinOrder":null,"lastActivatedAt":1,"lastActivatedOrder":index+1,"viewState":{"kind":"markdown","mode":"split","wrap":true,"codePreviewFormatting":false,"sourceLine":0,"sourceLineRatio":0,"sourceX":0,"preview":{"id":null,"ratio":0,"fallbackRatio":0},"previewX":0,"driver":"source","syncEnabled":true,"splitRatio":0.5}}));
        }
        let snapshot:SessionSnapshot=serde_json::from_value(json!({"schemaVersion":2,"revision":1,"activeDocumentId":ids.last(),"documents":documents,"order":{"pinnedIds":[],"readingIds":ids},"layout":{"sidebarVisible":true,"outlineVisible":true,"sidebarWidth":228,"outlineWidth":216,"windowWidth":1180,"windowHeight":800}})).unwrap();
        store.save(&broker, snapshot.clone()).unwrap();
        Self {
            root,
            salt,
            snapshot,
            paths,
        }
    }
    fn broker(&self) -> Arc<Broker> {
        Arc::new(Broker::with_salt(self.salt.clone()))
    }
    fn restore(&self, broker: &Arc<Broker>, service: &BulkOpenService) -> (SessionStore, Value) {
        let store = SessionStore::new(self.root.clone());
        let result = store
            .restore_bulk(broker, service, service.capture_intent(Origin::Session))
            .unwrap();
        (store, serde_json::to_value(result).unwrap())
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}
fn ack(service: &BulkOpenService, batch: &str, index: u64) {
    service
        .ack(BulkAck {
            batch_id: Id(batch.into()),
            segment_index: Counter(index),
            operation_id: Id(Uuid::new_v4().to_string()),
        })
        .unwrap();
}
fn cancel(service: &BulkOpenService, batch: &str) {
    service
        .cancel(CancelBatch {
            batch_id: Id(batch.into()),
            operation_id: Id(Uuid::new_v4().to_string()),
        })
        .unwrap();
}
#[test]
fn session_1000_metadata_is_persistable_before_ack_active_is_first_and_order_unchanged() {
    let f = Fixture::new(1000);
    let broker = f.broker();
    let runtime = BulkOpenRuntime::new(broker.clone()).unwrap();
    let (store, restored) = f.restore(&broker, &runtime.service);
    assert_eq!(
        restored["snapshot"]["order"],
        serde_json::to_value(&f.snapshot).unwrap()["order"]
    );
    assert!(restored["references"]
        .as_array()
        .unwrap()
        .iter()
        .all(|r| r["pending"] == true && r["fileRef"].is_null() && r.get("error").is_none()));
    for doc in &f.snapshot.documents {
        assert!(broker.begin(&doc.id, 1).is_err());
    }
    let mut pending: SessionSnapshot =
        serde_json::from_value(restored["snapshot"].clone()).unwrap();
    pending.revision += 1;
    store.save(&broker, pending).unwrap();
    let batch = restored["bulk"]["progress"]["batchId"].as_str().unwrap();
    assert_eq!(
        restored["bulk"]["documentIds"][0],
        f.snapshot.active_document_id.as_ref().unwrap().as_str()
    );
    for index in 0..4 {
        let segment = runtime.service.get_segment(batch, index).unwrap();
        assert!(segment.input_count.0 <= 256);
        if index == 0 {
            assert_eq!(
                segment.successes[0].document.id.0,
                *f.snapshot.active_document_id.as_ref().unwrap()
            );
            assert!(broker
                .begin(&segment.successes[0].document.id.0, 1)
                .is_err());
        }
        ack(&runtime.service, batch, index);
    }
    assert_eq!(
        runtime.service.get_state(batch).unwrap().accepted_count.0,
        1000
    );
    for doc in &f.snapshot.documents {
        assert!(broker.contains(&doc.id));
        let lease = broker.begin(&doc.id, 1).unwrap();
        broker.end(&lease.read_token);
    }
}
#[test]
#[cfg(unix)]
fn session_missing_and_replaced_symlink_remain_metadata_and_never_grant_target_authority() {
    let f = Fixture::new(3);
    fs::remove_file(&f.paths[0]).unwrap();
    fs::remove_file(&f.paths[1]).unwrap();
    std::os::unix::fs::symlink(&f.paths[2], &f.paths[1]).unwrap();
    let broker = f.broker();
    let runtime = BulkOpenRuntime::new(broker.clone()).unwrap();
    let (_, restored) = f.restore(&broker, &runtime.service);
    let batch = restored["bulk"]["progress"]["batchId"].as_str().unwrap();
    let segment = runtime.service.get_segment(batch, 0).unwrap();
    assert_eq!(segment.successes.len(), 1);
    assert_eq!(segment.failures.len(), 2);
    assert!(segment
        .failures
        .iter()
        .any(|f| f.error.code == "FILE_FORBIDDEN"));
    assert!(segment
        .failures
        .iter()
        .any(|f| f.error.code == "FILE_NOT_FOUND"));
    ack(&runtime.service, batch, 0);
    assert_eq!(
        restored["snapshot"]["documents"].as_array().unwrap().len(),
        3
    );
    assert!(broker.begin(&f.snapshot.documents[0].id, 1).is_err());
    assert!(broker.begin(&f.snapshot.documents[1].id, 1).is_err());
    assert!(broker.contains(&f.snapshot.documents[2].id));
}
#[test]
fn session_cancel_keeps_full_metadata_with_no_unacknowledged_owner() {
    let f = Fixture::new(300);
    let broker = f.broker();
    let runtime = BulkOpenRuntime::new(broker.clone()).unwrap();
    let (store, restored) = f.restore(&broker, &runtime.service);
    let batch = restored["bulk"]["progress"]["batchId"].as_str().unwrap();
    runtime.service.get_segment(batch, 0).unwrap();
    cancel(&runtime.service, batch);
    for doc in &f.snapshot.documents {
        assert!(broker.begin(&doc.id, 1).is_err());
    }
    let mut pending: SessionSnapshot =
        serde_json::from_value(restored["snapshot"].clone()).unwrap();
    pending.revision += 1;
    store.save(&broker, pending).unwrap();
    let disk: Value =
        serde_json::from_slice(&fs::read(f.root.join("session-v2.json")).unwrap()).unwrap();
    assert_eq!(disk["documents"].as_array().unwrap().len(), 300);
}
#[test]
fn session_warm_existing_owner_and_retained_baseline_survive_staging_cancel_and_metadata_persist() {
    let f = Fixture::new(3);
    let broker = f.broker();
    let existing = broker.register_document(&f.paths[0]).unwrap();
    let lease = broker
        .begin_text_read(&existing.id, &existing.registration_id, 1)
        .unwrap();
    broker
        .retain_text_baseline(&existing.id, &existing.registration_id, &lease.base_version)
        .unwrap();
    broker.end(&lease.read_token);
    let runtime = BulkOpenRuntime::new(broker.clone()).unwrap();
    let (store, restored) = f.restore(&broker, &runtime.service);
    let reference = restored["references"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == existing.id)
        .unwrap();
    assert_eq!(reference["registrationId"], existing.registration_id);
    assert_eq!(reference["fileRef"], existing.file_ref);
    let mut pending: SessionSnapshot =
        serde_json::from_value(restored["snapshot"].clone()).unwrap();
    pending.revision += 1;
    store.save(&broker, pending).unwrap();
    let batch = restored["bulk"]["progress"]["batchId"].as_str().unwrap();
    runtime.service.get_segment(batch, 0).unwrap();
    cancel(&runtime.service, batch);
    let next = broker
        .begin_text_read(&existing.id, &existing.registration_id, 2)
        .unwrap();
    assert_eq!(
        broker.read(&next.read_token, 0, next.size_bytes).unwrap(),
        b"# original\n"
    );
    broker.end(&next.read_token);
    broker
        .retain_text_baseline(&existing.id, &existing.registration_id, &lease.base_version)
        .unwrap();
}
