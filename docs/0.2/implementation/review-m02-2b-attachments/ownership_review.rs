//! Independent review cases, compiled only in a frozen temporary project.
use crate::broker::{save::{SaveBeginRequest, SaveResult}, text_read::sha256, Broker, RegisteredDto};
use crate::open_events::OpenEventQueue;
use std::{fs, path::PathBuf};

struct Fixture { root: PathBuf, broker: Broker, doc: RegisteredDto, request: SaveBeginRequest }
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("ff-m2b-review-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap(); fs::write(root.join("a.md"), b"old\r\n").unwrap();
        let broker = Broker::default(); let doc = broker.register_document(&root.join("a.md")).unwrap();
        let read = broker.begin_text_read(&doc.id, &doc.registration_id, 1).unwrap();
        broker.retain_text_baseline(&doc.id, &doc.registration_id, &read.base_version).unwrap(); broker.end(&read.read_token);
        let request = SaveBeginRequest { document_id: doc.id.clone(), registration_id: doc.registration_id.clone(),
            save_operation_id: uuid::Uuid::new_v4().to_string(), buffer_revision: 7, base_version: read.base_version,
            byte_length: 5, sha256: sha256(b"new\r\n"), overwrite_conflict_token: None };
        Self { root, broker, doc, request }
    }
    fn begin(&self) -> String { let SaveResult::Pending {save_token,..} = self.broker.begin_document_save(self.request.clone()).unwrap() else {panic!("begin")}; save_token }
    fn re_register(&self) -> RegisteredDto { self.broker.register_document(&self.root.join("a.md")).unwrap() }
    fn query(&self) -> SaveResult { self.broker.get_document_save_result(&self.doc.id, &self.doc.registration_id, &self.request.save_operation_id).unwrap() }
    fn content(&self) -> Vec<u8> { fs::read(self.root.join("a.md")).unwrap() }
    fn staging_count(&self) -> usize { fs::read_dir(&self.root).unwrap().filter_map(Result::ok).filter(|e| e.file_name().to_string_lossy().starts_with(".fast-file-save-")).count() }
}
impl Drop for Fixture { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.root); } }
fn json(value: &SaveResult) -> serde_json::Value { serde_json::to_value(value).unwrap() }
fn expect_revoked(value: &SaveResult) { assert!(matches!(value,SaveResult::Failed {error,..} if error.code == "REGISTRATION_EXPIRED" || error.code == "DOCUMENT_NOT_REGISTERED"), "{value:?}"); }

#[test]
fn revoked_uncommitted_matrix_cannot_modify_source_and_remains_observable() {
    for release in [false,true] {
        for endpoint in ["chunk","commit","query","retry","abort"] {
            let f = Fixture::new(); let token = f.begin();
            if endpoint != "chunk" { f.broker.write_document_save_chunk(&token,0,b"new\r\n").unwrap(); }
            if release { f.broker.release_owned(&f.doc.id,Some(&f.doc.registration_id)); }
            else { f.re_register(); }
            let result = match endpoint {
                "chunk"=>f.broker.write_document_save_chunk(&token,0,b"new\r\n").unwrap(),
                "commit"=>f.broker.commit_document_save(&token).unwrap(),
                "query"=>f.query(), "retry"=>f.broker.begin_document_save(f.request.clone()).unwrap(),
                _=>f.broker.abort_document_save(&token).unwrap(),
            };
            if endpoint == "abort" { assert!(matches!(result,SaveResult::Aborted{..})); } else { expect_revoked(&result); }
            assert_eq!(f.content(),b"old\r\n"); assert_eq!(f.staging_count(),0);
            for next in [f.query(),f.broker.commit_document_save(&token).unwrap(),f.broker.abort_document_save(&token).unwrap(),f.broker.begin_document_save(f.request.clone()).unwrap()] {
                assert_eq!(json(&next),json(&result));
            }
        }
    }
}

#[test]
fn committed_old_triple_survives_release_and_reregister_without_second_rename() {
    use std::os::unix::fs::MetadataExt;
    for release in [false,true] {
        let f=Fixture::new(); let token=f.begin(); f.broker.write_document_save_chunk(&token,0,b"new\r\n").unwrap();
        let result=f.broker.commit_document_save(&token).unwrap(); assert!(matches!(result,SaveResult::Committed{..}));
        let inode=fs::metadata(f.root.join("a.md")).unwrap().ino();
        if release {f.broker.release_owned(&f.doc.id,Some(&f.doc.registration_id));}
        let next=f.re_register();
        for actual in [f.query(),f.broker.commit_document_save(&token).unwrap(),f.broker.abort_document_save(&token).unwrap(),f.broker.begin_document_save(f.request.clone()).unwrap()] {assert_eq!(json(&actual),json(&result));}
        assert_eq!(f.content(),b"new\r\n"); assert_eq!(fs::metadata(f.root.join("a.md")).unwrap().ino(),inode);
        assert!(f.broker.get_document_save_result(&f.doc.id,"forged",&f.request.save_operation_id).is_err());
        let mut new_attempt=f.request.clone(); new_attempt.save_operation_id=uuid::Uuid::new_v4().to_string();
        assert!(f.broker.begin_document_save(new_attempt).is_err());
        assert!(matches!(f.broker.get_document_save_result(&next.id,&next.registration_id,&f.request.save_operation_id).unwrap(),SaveResult::Unknown{..}));
    }
}

#[test]
fn exact_baseline_cleanup_cannot_release_a_transferred_or_other_document_baseline() {
    let f=Fixture::new(); let next=f.re_register();
    f.broker.transfer_text_baseline(&next.id,&f.doc.registration_id,&next.registration_id,&f.request.base_version).unwrap();
    f.broker.release_text_baseline(&f.doc.id,&f.doc.registration_id,&f.request.base_version).unwrap();
    f.broker.release_text_baseline("other-document",&next.registration_id,&f.request.base_version).unwrap();
    f.broker.retain_text_baseline(&next.id,&next.registration_id,&f.request.base_version).unwrap();
    f.broker.release_text_baseline(&next.id,&next.registration_id,&f.request.base_version).unwrap();
    assert!(f.broker.retain_text_baseline(&next.id,&next.registration_id,&f.request.base_version).is_err());
    f.broker.release_text_baseline(&next.id,&next.registration_id,&f.request.base_version).unwrap();
    let read=f.broker.begin_text_read(&next.id,&next.registration_id,2).unwrap();
    f.broker.retain_text_baseline(&next.id,&next.registration_id,&read.base_version).unwrap(); f.re_register();
    f.broker.release_text_baseline(&next.id,&next.registration_id,&read.base_version).unwrap(); f.broker.end(&read.read_token);
    assert!(f.broker.transfer_text_baseline(&next.id,&next.registration_id,&f.re_register().registration_id,&read.base_version).is_err());
}

#[test]
fn transferred_old_baseline_and_committed_new_baseline_have_distinct_owners() {
    let f=Fixture::new(); let token=f.begin(); f.broker.write_document_save_chunk(&token,0,b"new\r\n").unwrap();
    let committed=f.broker.commit_document_save(&token).unwrap();
    let SaveResult::Committed{base_version,..}=committed else {panic!("commit")};
    let next=f.re_register();
    assert!(f.broker.transfer_text_baseline(&next.id,&next.registration_id,&next.registration_id,&base_version).is_err());
    f.broker.transfer_text_baseline(&next.id,&f.doc.registration_id,&next.registration_id,&base_version).unwrap();
    f.broker.release_text_baseline(&next.id,&f.doc.registration_id,&base_version).unwrap();
    let mut request=f.request.clone(); request.registration_id=next.registration_id; request.base_version=base_version; request.save_operation_id=uuid::Uuid::new_v4().to_string();
    let SaveResult::Pending{save_token,..}=f.broker.begin_document_save(request).unwrap() else {panic!("new owner save")};
    f.broker.abort_document_save(&save_token).unwrap();
}

#[test]
fn register_versus_commit_and_transfer_versus_release_converge() {
    for _ in 0..30 {
        let f=Fixture::new(); let token=f.begin(); f.broker.write_document_save_chunk(&token,0,b"new\r\n").unwrap();
        let barrier=std::sync::Barrier::new(2);
        let result=std::thread::scope(|scope| {let task=scope.spawn(||{barrier.wait();f.broker.commit_document_save(&token).unwrap()});barrier.wait();f.re_register();task.join().unwrap()});
        assert_eq!(json(&result),json(&f.query()));
        if matches!(result,SaveResult::Committed{..}) {assert_eq!(f.content(),b"new\r\n");} else {expect_revoked(&result);assert_eq!(f.content(),b"old\r\n");}
    }
    for _ in 0..30 {
        let f=Fixture::new(); let next=f.re_register(); let barrier=std::sync::Barrier::new(2);
        let transferred=std::thread::scope(|scope| {let task=scope.spawn(||{barrier.wait();f.broker.transfer_text_baseline(&next.id,&f.doc.registration_id,&next.registration_id,&f.request.base_version)});barrier.wait();f.broker.release_text_baseline(&f.doc.id,&f.doc.registration_id,&f.request.base_version).unwrap();task.join().unwrap()});
        let retained=f.broker.retain_text_baseline(&next.id,&next.registration_id,&f.request.base_version);
        assert_eq!(transferred.is_ok(),retained.is_ok());
    }
}

#[test]
fn resources_and_queue_releases_stay_scoped_to_the_exact_owner() {
    let f=Fixture::new(); fs::write(f.root.join("image.png"),b"\x89PNG\r\n\x1a\ndata").unwrap();
    let resources=f.broker.open_document_resources(&f.doc.id,&f.doc.registration_id,1).unwrap();
    let image=f.broker.resolve_resource(&resources.resource_scope_token,None,"image.png").unwrap();
    let token=f.begin(); f.broker.write_document_save_chunk(&token,0,b"new\r\n").unwrap(); f.broker.commit_document_save(&token).unwrap();
    assert_eq!(f.broker.read_resource(&image.resource_token,8,4).unwrap(),b"data");
    let queue=OpenEventQueue::default(); let event=queue.reserve("system",1).unwrap();
    queue.complete(&event,OpenEventQueue::register_paths(&f.broker,&[f.root.join("a.md")])).unwrap();
    let current=f.re_register(); queue.ack(&f.broker,&event,false).unwrap();
    f.broker.release_owned(&f.doc.id,Some(&f.doc.registration_id)); f.broker.release_owned(&f.doc.id,None);
    assert!(f.broker.begin_text_read(&current.id,&current.registration_id,2).is_ok());
    assert_eq!(f.broker.read_resource(&image.resource_token,8,4).unwrap(),b"data");
    f.broker.release_owned(&current.id,Some(&current.registration_id));
    assert!(f.broker.read_resource(&image.resource_token,8,4).is_err());
}
