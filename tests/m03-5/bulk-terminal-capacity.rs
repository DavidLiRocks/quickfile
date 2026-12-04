//! Original-source causal probe: real SessionStore/Broker/Ingress and1000FS paths.
//! Passing this test means reproducing the capacity failure, not fixing it.
use crate::{
    broker::{bulk_open::*, Broker},
    bulk_ingress::BulkIngress,
    contracts03::{bulk::{BulkAck,BulkProgress}, Counter, Id},
    session::{SessionSnapshot, SessionStore},
};
use serde_json::json;
use std::{fs, path::PathBuf, sync::Arc};
use uuid::Uuid;

struct Temp(PathBuf);
impl Drop for Temp {
    fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
}
fn acknowledge(service: &BulkOpenService, batch: &str, index: u64) {
    let segment = service.get_segment(batch, index).unwrap();
    assert!(segment.failures.is_empty());
    service.ack(BulkAck { batch_id: Id(batch.into()), segment_index: Counter(index), operation_id: Id(Uuid::new_v4().to_string()) }).unwrap();
}
#[test]
#[ignore = "Historical original-source counterexample; fixed ingress retains the path"]
fn actual_restore1000_then63_acked_opens_rejects64th_and_does_not_retain_path() {
    let budget = crate::fd_budget::initialize_process_fd_budget().unwrap();
    let root = Temp(std::env::temp_dir().join(format!("qf-terminal64-{}",Uuid::new_v4())));
    fs::create_dir(&root.0).unwrap();
    let salt = vec![37;32];
    let old = Broker::with_salt(salt.clone());
    let initial_store = SessionStore::new(root.0.clone());
    initial_store.restore(&old).unwrap();
    let mut documents = Vec::new();let mut paths = Vec::new();let mut ids = Vec::new();
    for index in 0..1000 {
        let file = root.0.join(format!("document-{index}.md"));
        fs::write(&file,b"# unchanged original\n").unwrap();
        let binding = old.register_document(&file).unwrap();
        ids.push(binding.id.clone());paths.push(file);
        documents.push(json!({"id":binding.id,"fileRef":binding.file_ref,"kind":"markdown","language":null,"group":"reading","addedAt":1,"addedSequence":index+1,"groupJoinedAt":1,"pinnedAt":null,"pinOrder":null,"lastActivatedAt":1,"lastActivatedOrder":index+1,"viewState":{"kind":"markdown","mode":"preview","wrap":false,"codePreviewFormatting":false,"sourceLine":0,"sourceLineRatio":0,"sourceX":0,"preview":{"id":null,"ratio":0,"fallbackRatio":0},"previewX":0,"driver":"source","syncEnabled":true,"splitRatio":0.5}}));
    }
    let snapshot: SessionSnapshot = serde_json::from_value(json!({"schemaVersion":2,"revision":1,"activeDocumentId":ids[0],"documents":documents,"order":{"pinnedIds":[],"readingIds":ids},"layout":{"sidebarVisible":true,"outlineVisible":true,"sidebarWidth":228,"outlineWidth":216,"windowWidth":1180,"windowHeight":800}})).unwrap();
    initial_store.save(&old,snapshot).unwrap();drop(initial_store);drop(old);
    let broker = Arc::new(Broker::with_salt(salt));
    let service = Arc::new(BulkOpenService::new(Arc::new(BrokerRegistrationPort::new(broker.clone()))));
    let store = SessionStore::new(root.0.clone());
    let restored = store.restore_bulk(&broker,&service,service.capture_intent(Origin::Session)).unwrap();
    let restored = serde_json::to_value(restored).unwrap();
    let restore_id = restored["bulk"]["progress"]["batchId"].as_str().unwrap();
    for index in 0..4 { acknowledge(&service,restore_id,index); }
    let ingress = BulkIngress::default();ingress.attach(service.clone()).unwrap();
    for index in 0..63 {
        ingress.enqueue(service.capture_intent(Origin::Finder),vec![paths[index%20].clone()]).unwrap();
        let batch = service.list_batches().unwrap().into_iter().find(|batch|batch.status=="active").unwrap();
        acknowledge(&service,&batch.batch_id.0,0);
    }
    let before = service.list_batches().unwrap();
    assert_eq!(before.len(),64);assert!(before.iter().all(|batch|batch.status=="completed"));
    let rejected = ingress.enqueue(service.capture_intent(Origin::Finder),vec![paths[4].clone()]).unwrap_err();
    assert_eq!(rejected,"BATCH_CAPACITY");
    let (after,failures) = ingress.discover().unwrap();
    assert_eq!(after.len(),64);assert!(failures.iter().any(|code|code=="BATCH_CAPACITY"));
    assert!(ingress.pending_layout().is_empty(),"Original source drops rejected path rather than retaining it for retry");
    // Old accepted owners remain valid. Capacity rejection does not authorize
    // release of their registry entries or removal of lost-ACK replay receipts.
    let id = restored["snapshot"]["documents"][4]["id"].as_str().unwrap();
    let lease = broker.begin(id,1).unwrap();assert_eq!(broker.read(&lease.read_token,0,lease.size_bytes).unwrap(),b"# unchanged original\n");broker.end(&lease.read_token);
    assert_eq!(service.get_state(restore_id).unwrap().accepted_count.0,1000);
    println!("TERMINAL64_ORIGINAL_CAUSAL_PROOF={}",json!({"registeredPaths":1000,"realSessionRestore":true,"singleOpensAcknowledged":63,"completedReceiptsBefore":before.len(),"rejectedCode":rejected,"failures":failures,"pendingLayoutAfter":ingress.pending_layout(),"acceptedOwnerStillReadable":true,"nativeClock":before[0].timing.clock_id,"previousSoft":budget.previous_soft,"actualSoft":budget.actual_soft,"hard":budget.hard,"status":"reproduced-original-capacity-failure;notfixed;notCocoa-delivery-proof"}));
}

struct Ready {
    _root:Temp, broker:Arc<Broker>,service:Arc<BulkOpenService>,store:SessionStore,snapshot:serde_json::Value,paths:Vec<PathBuf>,
}
impl Ready{
    fn new(count:usize)->Self{
        crate::fd_budget::initialize_process_fd_budget().unwrap();
        let root=Temp(std::env::temp_dir().join(format!("qf-retire-{}",Uuid::new_v4())));fs::create_dir(&root.0).unwrap();
        let broker=Arc::new(Broker::with_salt(vec![49;32]));let store=SessionStore::new(root.0.clone());store.restore(&broker).unwrap();
        let mut docs=Vec::new();let mut paths=Vec::new();let mut ids=Vec::new();
        for index in 0..count{
            let path=root.0.join(format!("document-{index}.md"));fs::write(&path,b"# original baseline\n").unwrap();let dto=broker.register_document(&path).unwrap();ids.push(dto.id.clone());paths.push(path);
            docs.push(json!({"id":dto.id,"fileRef":dto.file_ref,"kind":"markdown","language":null,"group":"reading","addedAt":1,"addedSequence":index+1,"groupJoinedAt":1,"pinnedAt":null,"pinOrder":null,"lastActivatedAt":1,"lastActivatedOrder":index+1,"viewState":{"kind":"markdown","mode":"preview","wrap":false,"codePreviewFormatting":false,"sourceLine":0,"sourceLineRatio":0,"sourceX":0,"preview":{"id":null,"ratio":0,"fallbackRatio":0},"previewX":0,"driver":"source","syncEnabled":true,"splitRatio":0.5}}));
        }
        let snapshot=json!({"schemaVersion":2,"revision":1,"activeDocumentId":ids[0],"documents":docs,"order":{"pinnedIds":[],"readingIds":ids},"layout":{"sidebarVisible":true,"outlineVisible":true,"sidebarWidth":228,"outlineWidth":216,"windowWidth":1180,"windowHeight":800}});
        let service=Arc::new(BulkOpenService::new(Arc::new(BrokerRegistrationPort::new(broker.clone()))));
        Self{_root:root,broker,service,store,snapshot,paths}
    }
    fn commit(&mut self)->u64{
        let revision=self.snapshot["revision"].as_u64().unwrap()+1;self.snapshot["revision"]=json!(revision);
        let(revision,refs)=self.store.save_with_publication(&self.broker,serde_json::from_value(self.snapshot.clone()).unwrap()).unwrap();
        self.service.record_session_commit(revision,&refs).unwrap();revision
    }
    fn begin_ack(&self,index:usize)->BulkProgress{
        let p=self.service.begin(self.service.capture_intent(Origin::Finder),vec![self.paths[index%self.paths.len()].clone()]).unwrap();acknowledge(&self.service,&p.batch_id.0,0);self.service.get_state(&p.batch_id.0).unwrap()
    }
    fn request(&self,p:&BulkProgress,revision:u64)->crate::bulk_retirement::RetireOpenBatch{
        crate::bulk_retirement::RetireOpenBatch{batch_id:p.batch_id.clone(),operation_id:Id(Uuid::new_v4().to_string()),published_through:p.next_segment_index.0 as i64-1,committed_revision:Counter(revision)}
    }
    fn retire(&self,q:crate::bulk_retirement::RetireOpenBatch)->Result<crate::bulk_retirement::RetireReply,String>{
        let(revision,refs)=self.store.committed_bulk_publication(q.committed_revision.0)?;self.service.retire(q,revision,&refs)
    }
}
#[test]
fn retired1000_serial_samepath_opens_do_not_exhaust_receipts_or_release_owner(){
    let mut f=Ready::new(20);let mut previous=None;
    for index in 0..1000{
        let p=f.begin_ack(index);let segment=f.service.get_segment(&p.batch_id.0,0).unwrap();let owner=segment.successes[0].document.registration_id.clone();
        if index%20==0{if let Some(old)=previous.take(){assert_eq!(old,owner);}previous=Some(owner);}
        let revision=f.commit();let request=f.request(&p,revision);f.retire(request.clone()).unwrap();f.retire(request).unwrap();
        assert!(f.service.list_batches().unwrap().is_empty());
    }
    let id=f.snapshot["documents"][0]["id"].as_str().unwrap();let lease=f.broker.begin(id,1).unwrap();assert_eq!(f.broker.read(&lease.read_token,0,lease.size_bytes).unwrap(),b"# original baseline\n");f.broker.end(&lease.read_token);
}
#[test]
fn full_unconfirmed64_receipts_keep_ack_query_and_queue_next_path_until_commit_retire(){
    let mut f=Ready::new(2);let ingress=BulkIngress::default();ingress.attach(f.service.clone()).unwrap();let mut batches=Vec::new();
    for _ in 0..64{batches.push(f.begin_ack(0));}
    let request=f.request(&batches[0],1);assert_eq!(f.retire(request.clone()).unwrap_err(),"BULK_SESSION_UNCOMMITTED");
    ingress.enqueue(f.service.capture_intent(Origin::Finder),vec![f.paths[1].clone()]).unwrap();assert_eq!(ingress.pending_layout(),vec![vec![1]]);
    let listed=ingress.discover().unwrap();assert!(listed.1.is_empty());assert_eq!(listed.0.len(),64);assert_eq!(f.service.get_segment(&batches[0].batch_id.0,0).unwrap().successes.len(),1);
    let revision=f.commit();f.retire(f.request(&batches[0],revision)).unwrap();let(after,failures)=ingress.discover().unwrap();assert!(failures.is_empty());assert!(ingress.pending_layout().is_empty());assert_eq!(after.len(),64);assert!(after.iter().any(|b|b.status=="active"));
}
#[test]
fn true_commit_prefix_survives_later_legal_remove_but_uncommitted_removed_row_does_not(){
    let mut f=Ready::new(2);let a=f.begin_ack(0);let revision=f.commit();
    let b=f.begin_ack(1);let removed=f.snapshot["documents"][1]["id"].as_str().unwrap().to_owned();
    f.snapshot["documents"].as_array_mut().unwrap().remove(1);f.snapshot["order"]["readingIds"].as_array_mut().unwrap().retain(|id|id.as_str()!=Some(&removed));let newer=f.commit();
    f.retire(f.request(&a,revision)).unwrap();assert_eq!(f.retire(f.request(&b,newer)).unwrap_err(),"BULK_SESSION_UNCOMMITTED");assert!(f.service.get_state(&b.batch_id.0).is_ok());
}
#[test]
fn committed_then_removed_own_success_can_retire_and_lost_reply_is_idempotent(){
    let mut f=Ready::new(2);let a=f.begin_ack(1);let revision=f.commit();let request=f.request(&a,revision);
    let removed=f.snapshot["documents"][1]["id"].as_str().unwrap().to_owned();f.snapshot["documents"].as_array_mut().unwrap().remove(1);f.snapshot["order"]["readingIds"].as_array_mut().unwrap().retain(|id|id.as_str()!=Some(&removed));f.commit();
    f.retire(request.clone()).unwrap();assert_eq!(f.service.get_state(&a.batch_id.0).unwrap_err(),"BATCH_UNKNOWN");f.retire(request.clone()).unwrap();
    let mut reused=request;reused.published_through = -1;assert_eq!(f.retire(reused).unwrap_err(),"OPERATION_REUSED");
}
#[test]
fn dirty_samepath_retire_keeps_retained_baseline_and_actual_safe_save(){
    use crate::broker::save::{SaveBeginRequest,SaveResult};
    let mut f=Ready::new(2);let id=f.snapshot["documents"][0]["id"].as_str().unwrap().to_owned();
    let p=f.begin_ack(0);let document=f.service.get_segment(&p.batch_id.0,0).unwrap().successes[0].document.clone();
    let input=f.broker.begin_text_read(&id,&document.registration_id.0,1).unwrap();f.broker.retain_text_baseline(&id,&document.registration_id.0,&input.base_version).unwrap();
    let revision=f.commit();f.retire(f.request(&p,revision)).unwrap();
    let again=f.begin_ack(0);let same=f.service.get_segment(&again.batch_id.0,0).unwrap().successes[0].document.clone();assert_eq!(same.registration_id,document.registration_id);let revision=f.commit();f.retire(f.request(&again,revision)).unwrap();
    let draft=b"# dirty draft survives receipt retirement\n";
    let pending=f.broker.begin_document_save(SaveBeginRequest{document_id:id.clone(),registration_id:document.registration_id.0.clone(),save_operation_id:Uuid::new_v4().to_string(),buffer_revision:4,base_version:input.base_version.clone(),byte_length:draft.len()as u64,sha256:crate::broker::text_read::sha256(draft),overwrite_conflict_token:None}).unwrap();
    let SaveResult::Pending{save_token,..}=pending else{panic!("dirty baseline lost: {pending:?}")};f.broker.write_document_save_chunk(&save_token,0,draft).unwrap();assert!(matches!(f.broker.commit_document_save(&save_token).unwrap(),SaveResult::Committed{..}));assert_eq!(fs::read(&f.paths[0]).unwrap(),draft);
}
struct BlockStage{real:Arc<BrokerRegistrationPort>,entered:std::sync::Barrier,resume:std::sync::Barrier}
impl RegistrationPort for BlockStage{
    fn open_batch(&self,id:&str)->Result<(),String>{self.real.open_batch(id)}
    fn stage(&self,id:&str,path:&std::path::Path)->Result<StageTicket,String>{let ticket=self.real.stage(id,path);self.entered.wait();self.resume.wait();ticket}
    fn commit(&self,id:&str,tickets:&[StageTicket])->Result<(),String>{self.real.commit(id,tickets)}
    fn abort(&self,id:&str)->Result<(),String>{self.real.abort(id)}
    fn forget(&self,id:&str)->Result<(),String>{self.real.forget(id)}
}
#[test]
fn cancelled_worker_blocks_retirement_until_late_real_stage_guard_exits(){
    use crate::contracts03::bulk::CancelBatch;
    let mut f=Ready::new(2);let gate=Arc::new(BlockStage{real:Arc::new(BrokerRegistrationPort::new(f.broker.clone())),entered:std::sync::Barrier::new(2),resume:std::sync::Barrier::new(2)});
    f.service=Arc::new(BulkOpenService::new(gate.clone()));let p=f.service.begin(f.service.capture_intent(Origin::Finder),vec![f.paths[0].clone()]).unwrap();
    let service=f.service.clone();let batch=p.batch_id.0.clone();let worker=std::thread::spawn(move||service.get_segment(&batch,0));gate.entered.wait();
    let cancelled=f.service.cancel(CancelBatch{batch_id:p.batch_id.clone(),operation_id:Id(Uuid::new_v4().to_string())}).unwrap();let revision=f.commit();let request=f.request(&cancelled,revision);
    assert_eq!(f.retire(request.clone()).unwrap_err(),"BATCH_BUSY");gate.resume.wait();assert!(worker.join().unwrap().is_err());f.retire(request).unwrap();assert_eq!(gate.real.pending_count(),0);
    let id=f.snapshot["documents"][0]["id"].as_str().unwrap();let lease=f.broker.begin(id,1).unwrap();f.broker.end(&lease.read_token);
}
#[test]
fn failed_native_session_write_and_active_prefix_cannot_retire_or_lose_replay(){
    let mut f=Ready::new(2);let p=f.begin_ack(0);let mut wrong=f.snapshot.clone();wrong["revision"]=json!(2);wrong["documents"][0]["fileRef"]=json!(Uuid::new_v4().to_string());
    assert!(f.store.save_with_publication(&f.broker,serde_json::from_value(wrong).unwrap()).is_err());assert_eq!(f.retire(f.request(&p,2)).unwrap_err(),"BULK_SESSION_UNCOMMITTED");assert_eq!(f.service.get_segment(&p.batch_id.0,0).unwrap().successes.len(),1);
    let active=f.service.begin(f.service.capture_intent(Origin::Finder),vec![f.paths[1].clone()]).unwrap();let revision=f.commit();assert_eq!(f.retire(f.request(&active,revision)).unwrap_err(),"BATCH_NOT_TERMINAL");
}
#[test]
fn empty_allfailed_and_zeroaccepted_cancel_retire_only_after_real_empty_session_commit(){
    use crate::contracts03::bulk::CancelBatch;
    let root=Temp(std::env::temp_dir().join(format!("qf-retire-empty-{}",Uuid::new_v4())));fs::create_dir(&root.0).unwrap();let broker=Arc::new(Broker::default());let store=SessionStore::new(root.0.clone());assert_eq!(store.restore(&broker).unwrap().snapshot.revision,0);
    let service=BulkOpenService::new(Arc::new(BrokerRegistrationPort::new(broker)));let batch=service.begin(service.capture_intent(Origin::Finder),vec![root.0.join("missing.md")]).unwrap();let segment=service.get_segment(&batch.batch_id.0,0).unwrap();assert!(segment.successes.is_empty());assert_eq!(segment.failures.len(),1);service.ack(BulkAck{batch_id:batch.batch_id.clone(),operation_id:Id(Uuid::new_v4().to_string()),segment_index:Counter(0)}).unwrap();
    assert_eq!(store.committed_bulk_publication(1).unwrap_err(),"BULK_SESSION_UNCOMMITTED");let mut empty=SessionSnapshot::empty();empty.revision=1;let(revision,refs)=store.save_with_publication(&Broker::default(),empty).unwrap();service.record_session_commit(revision,&refs).unwrap();
    service.retire(crate::bulk_retirement::RetireOpenBatch{batch_id:batch.batch_id,operation_id:Id(Uuid::new_v4().to_string()),published_through:0,committed_revision:Counter(revision)},revision,&refs).unwrap();
    let next=service.begin(service.capture_intent(Origin::Finder),vec![root.0.join("still-missing.md")]).unwrap();service.cancel(CancelBatch{batch_id:next.batch_id.clone(),operation_id:Id(Uuid::new_v4().to_string())}).unwrap();service.record_session_commit(revision,&refs).unwrap();service.retire(crate::bulk_retirement::RetireOpenBatch{batch_id:next.batch_id,operation_id:Id(Uuid::new_v4().to_string()),published_through:-1,committed_revision:Counter(revision)},revision,&refs).unwrap();assert!(service.list_batches().unwrap().is_empty());
}
