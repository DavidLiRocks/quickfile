import { describe, expect, test,vi } from 'vitest';
import {SystemOpenCoordinator} from '../../src/app/system-open-coordinator';
import {ReaderFailure,readerError} from '../../src/domain/errors';
import { BulkOpenCoordinator, type BulkPublicationCheckpoint, type BulkOpenOptions } from '../../src/app/bulk-open-coordinator';
import { DocumentStore, documentEntry } from '../../src/app/document-store';
import { SessionCoordinator } from '../../src/session/coordinator';
import type { SessionSnapshot } from '../../src/session/schema';
import type { BulkAck, BulkDocument, BulkProgress, BulkSegment, CancelBatch } from '../../src/contracts/v03-bulk';
import type { BulkOpenClient } from '../../src/native/bulk-open-client';
import {restoreDocumentState,sessionContent} from '../../src/session/snapshot';
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12,'0')}`;
function doc(index: number): BulkDocument & {kind:'markdown';language:null} { return { id: (index+1).toString(16).padStart(64,'0'), registrationId:uuid(index*2+1),fileRef:uuid(index*2+2),displayName:`file-${index}.md`,displayPath:`/synthetic/file-${index}.md`,kind:'markdown',language:null,fingerprint:{size:1024,modifiedMs:10} }; }
function deferred<T>() { let resolve!:(value:T)=>void;const promise=new Promise<T>(done=>{resolve=done;});return {promise,resolve}; }
class NativeBoundary implements BulkOpenClient {
  readonly id=uuid(9000); calls:{method:string;value:unknown}[]=[];
  progress:BulkProgress;
  ackMode:'ok'|'lost-after'|'lost-before'|'offline-after'='ok'; queryFails=false;
  onPull?:()=>Promise<void>; onAck?:()=>Promise<void>;
  constructor(readonly documents:BulkDocument[]) { this.progress={batchId:this.id,sequence:0,totalInputs:documents.length,acceptedCount:0,failedCount:0,nextSegmentIndex:0,status:'active',origin:'picker',timing:{clockId:'native-fake-transport',startedNs:'100'}}; }
  async getState(id:string) { this.calls.push({method:'state',value:id});if(this.queryFails)throw Error('query offline');return structuredClone(this.progress); }
  async getSegment(id:string,index:number):Promise<BulkSegment> {
    this.calls.push({method:'pull',value:index});await this.onPull?.();
    if(index>=this.progress.nextSegmentIndex && this.progress.status!=='active')throw Error('BATCH_CANCELLED');
    const offset=index*256,documents=this.documents.slice(offset,offset+256);
    return {batchId:id,segmentIndex:index,globalInputOffset:offset,inputCount:documents.length,totalInputs:this.documents.length,successes:documents.map((document,inputIndex)=>({inputIndex,document:structuredClone(document)})),failures:[],done:offset+documents.length===this.documents.length};
  }
  async ack(request:BulkAck) {
    this.calls.push({method:'ack',value:structuredClone(request)});
    if(this.ackMode==='lost-before') {this.ackMode='ok';throw Error('lost before native commit');}
    if(this.progress.status==='active' && request.segmentIndex===this.progress.nextSegmentIndex){this.progress.nextSegmentIndex++;this.progress.acceptedCount=Math.min(this.progress.nextSegmentIndex*256,this.progress.totalInputs);this.progress.sequence++;if(this.progress.acceptedCount===this.progress.totalInputs)this.progress.status='completed';}
    await this.onAck?.();
    if(this.ackMode==='lost-after'||this.ackMode==='offline-after'){if(this.ackMode==='offline-after')this.queryFails=true;this.ackMode='ok';throw Error('ACK response lost');}
    return structuredClone(this.progress);
  }
  async cancel(request:CancelBatch) {this.calls.push({method:'cancel',value:structuredClone(request)});if(this.progress.status==='active'){this.progress.status='cancelled';this.progress.sequence++;}return structuredClone(this.progress);}
}
function harness(documents=Array.from({length:3},(_,i)=>doc(i)),overrides:Partial<BulkOpenOptions>={}) {
  const native=new NativeBoundary(documents),store=new DocumentStore(),writes:SessionSnapshot[]=[],checkpoints:BulkPublicationCheckpoint[]=[];
  const session=new SessionCoordinator({writer:{async save(snapshot){writes.push(snapshot);return {committedRevision:snapshot.revision};}}});
  let op=10000;
  const options:BulkOpenOptions={native,store,session,checkpoint:value=>{checkpoints.push(value);},operationId:()=>uuid(++op),now:()=>100,...overrides};
  return {native,store,session,writes,checkpoints,options,coordinator:new BulkOpenCoordinator(options)};
}
function promotionTargets(store: DocumentStore) {
  const eligible: string[] = [];
  store.subscribe((_state, action) => {
    if (action.type === 'ACTIVATE' && action.sidebarOnReady === 'promote') eligible.push(action.documentId);
  });
  return eligible;
}
describe('bulk coordinator with actual DocumentStore/SessionCoordinator; native bridge double only',()=>{
  test.each(['current', 'superseded', 'new'])('only the final current batch target can move and reveal after reading (%s)', async mode => {
    const h = harness([doc(0), doc(1)]);
    const initial = mode === 'new' ? [doc(0)] : [doc(0), doc(1)];
    h.store.dispatch({ type: 'REGISTER_BATCH', batch: { successes: initial.map((document, inputIndex) => ({ document, inputIndex })), failures: [] }, at: 1 });
    const eligible = promotionTargets(h.store);
    if (mode === 'superseded') h.native.onAck = async () => { h.coordinator.newNavigationIntent(); };
    await h.coordinator.open(h.native.id, h.coordinator.newNavigationIntent());
    expect(eligible).toEqual(mode === 'superseded' ? [] : [doc(1).id]);
    expect(h.store.getSnapshot().order.readingIds).toEqual([doc(0).id, doc(1).id]);
  });
  test('one Finder wake survives a single native worker busy with actual SystemOpen/Store/Session',async()=>{
    const h=harness();h.native.progress.origin='finder';let pulls=0,lists=0;const errors:string[]=[];
    const pull=h.native.getSegment.bind(h.native);h.native.getSegment=async(id,index)=>{if(++pulls===1)throw new ReaderFailure(readerError('BATCH_BUSY','bulk-pull'));return pull(id,index);};
    const system=new SystemOpenCoordinator({client:{onOpenAvailable:async()=>()=>{},async listPendingOpenEvents(){lists++;return {events:[],failures:[],bulkBatches:[structuredClone(h.native.progress)]};},async ackOpenEvent(){}},restored:Promise.resolve(),captureNavigationIntent:()=>0,isNavigationCurrent:()=>true,acceptBatch:async()=>({status:'accepted',ownership:'caller'}),acceptBulk:async(batch,intent)=>{await h.coordinator.open(batch.batchId,intent);},onError:failure=>errors.push(failure.error.code)});
    await system.start();expect(pulls).toBe(2);expect(lists).toBeGreaterThanOrEqual(2);expect(errors).toEqual([]);
    expect(h.store.getSnapshot().documents).toHaveLength(3);expect(h.writes.at(-1)?.documents).toHaveLength(3);system.dispose();h.coordinator.dispose();
  });
  test('busy wait cancels promptly and removes its timer without ACK or new input',async()=>{
    vi.useFakeTimers();try{const h=harness();let pulls=0;h.native.getSegment=async()=>{pulls++;throw new ReaderFailure(readerError('BATCH_BUSY','bulk-pull'));};
      const running=h.coordinator.open(h.native.id,h.coordinator.newNavigationIntent());await vi.advanceTimersByTimeAsync(0);expect(pulls).toBe(1);
      await h.coordinator.cancel(h.native.id);expect((await running).status).toBe('cancelled');expect(vi.getTimerCount()).toBe(0);expect(h.native.calls.some(call=>call.method==='ack')).toBe(false);
    }finally{vi.useRealTimers();}
  });
  test('dispose aborts sleeping busy retry and no timer or new pull survives',async()=>{
    vi.useFakeTimers();try{const h=harness();let pulls=0;h.native.getSegment=async()=>{pulls++;throw new ReaderFailure(readerError('BATCH_BUSY','bulk-pull'));};
      const running=h.coordinator.open(h.native.id,h.coordinator.newNavigationIntent());const rejected=expect(running).rejects.toMatchObject({error:{code:'CANCELLED'}});
      await vi.advanceTimersByTimeAsync(0);h.coordinator.dispose();await rejected;await vi.advanceTimersByTimeAsync(10000);expect(pulls).toBe(1);expect(vi.getTimerCount()).toBe(0);
    }finally{vi.useRealTimers();}
  });
  test('bounded persistent busy keeps native batch and resumes same context after actual availability',async()=>{
    vi.useFakeTimers();try{const h=harness();let pulls=0;const pull=h.native.getSegment.bind(h.native);h.native.getSegment=async()=>{pulls++;throw new ReaderFailure(readerError('BATCH_BUSY','bulk-pull'));};
      const intent=h.coordinator.newNavigationIntent(),running=h.coordinator.open(h.native.id,intent),rejected=expect(running).rejects.toMatchObject({error:{code:'BATCH_BUSY',retryable:true}});
      await vi.runAllTimersAsync();await rejected;expect(pulls).toBe(24);expect(vi.getTimerCount()).toBe(0);expect(h.native.progress.status).toBe('active');expect(h.store.getSnapshot().documents).toHaveLength(0);
      h.native.getSegment=pull;await h.coordinator.open(h.native.id,intent);expect(h.store.getSnapshot().documents).toHaveLength(3);expect(h.writes.at(-1)?.documents).toHaveLength(3);
    }finally{vi.useRealTimers();}
  });
  test('session pending metadata keeps saved order/active and publishes file capabilities after ACK only',async()=>{
    const documents=Array.from({length:300},(_,i)=>doc(i)),h=harness(documents);
    h.store.dispatch({type:'REGISTER_BATCH',batch:{successes:documents.map((document,inputIndex)=>({document,inputIndex})),failures:[]},at:1});
    const saved={...sessionContent(h.store.getSnapshot()),revision:1};
    const restored=new DocumentStore(restoreDocumentState(saved,documents.map(document=>({id:document.id,fileRef:null,displayName:document.displayName,displayPath:document.displayPath,pending:true}))));
    h.native.progress.origin='session';h.native.onAck=async()=>{expect(restored.getSnapshot().documents.filter(document=>!document.registrationPending)).toHaveLength(h.native.progress.nextSegmentIndex===1?0:256);};
    const coordinator=new BulkOpenCoordinator({...h.options,store:restored});
    await coordinator.recover({batchId:h.native.id,publishedThrough:-1,pendingAck:null,cancellation:null});
    expect(restored.getSnapshot().order).toEqual(saved.order);expect(restored.getSnapshot().activeDocumentId).toBe(saved.activeDocumentId);
    expect(restored.getSnapshot().documents.every(document=>!document.registrationPending&&!!document.registrationId&&!!document.fileRef)).toBe(true);
  });
  test.each([90, 255, 256, 257, 999])('manual selection wins when row %i is first published', async row => {
    const documents = Array.from({ length: row === 90 ? 90 : 1000 }, (_, i) => doc(i));
    const h = harness(documents);
    h.native.progress.origin = 'finder';
    const selected = documents[row - 1].id;
    const eligible = promotionTargets(h.store);
    h.options.published = segment => {
      if (segment.segmentIndex !== Math.floor((row - 1) / 256)) return;
      expect(documentEntry(h.store.getSnapshot(), selected)).toBeDefined();
      h.coordinator.newNavigationIntent();
      h.store.dispatch({ type: 'ACTIVATE', documentId: selected, at: 101 });
      h.session.updateLazy(() => sessionContent(h.store.getSnapshot()));
    };
    const result = await h.coordinator.open(h.native.id, h.coordinator.newNavigationIntent());
    expect(result.status).toBe('completed');
    expect(h.store.getSnapshot().activeDocumentId).toBe(selected);
    expect(h.writes.at(-1)?.activeDocumentId).toBe(selected);
    expect(h.writes.at(-1)?.order.readingIds).toEqual(documents.map(entry => entry.id));
    if (row !== 90) expect(eligible).toHaveLength(0);
  });
  test.each([1, 90, 1000])('Finder uses each ACK to advance %i rows without polling between segments', async count => {
    const h = harness(Array.from({ length: count }, (_, i) => doc(i)));
    h.native.progress.origin = 'finder';
    const published: number[] = [];
    h.options.progress = (progress, through) => {
      if (through >= 0 && through + 1 === progress.nextSegmentIndex) {
        expect(h.store.getSnapshot().documents).toHaveLength(progress.acceptedCount);
        published.push(progress.acceptedCount);
      }
    };
    const segments = Math.ceil(count / 256);
    const beforeStep = vi.fn(async () => {});
    h.options.beforeStep = beforeStep;
    const yieldToUI = vi.fn(async () => {});
    h.options.yieldToUI = yieldToUI;
    await h.coordinator.open(h.native.id, h.coordinator.newNavigationIntent());
    expect(published).toEqual(Array.from({ length: segments }, (_, i) => Math.min((i + 1) * 256, count)));
    expect(yieldToUI).toHaveBeenCalledTimes(segments);
    expect(beforeStep).toHaveBeenCalledTimes(segments + 1);
    expect(h.native.calls.map(call => call.method)).toEqual(['state', ...Array(segments).fill(['pull', 'ack']).flat()]);
  });
  test('a native cancellation between segments is reconciled before any further ACK', async () => {
    const h = harness(Array.from({ length: 300 }, (_, i) => doc(i)));
    h.options.yieldToUI = async () => {
      h.native.progress.status = 'cancelled';
      h.native.progress.sequence++;
    };
    const result = await h.coordinator.open(h.native.id, h.coordinator.newNavigationIntent());
    expect(result.status).toBe('cancelled');
    expect(h.native.calls.filter(call => call.method === 'ack')).toHaveLength(1);
    expect(h.writes.at(-1)?.documents).toHaveLength(256);
    expect(h.coordinator.checkpoint(h.native.id).publishedThrough).toBe(0);
  });
  test('an owner changed while awaiting ACK cannot be replaced by the prepared row', async () => {
    const h = harness([doc(0)]);
    const replacement = { ...doc(0), registrationId: uuid(555) };
    h.native.onAck = async () => {
      h.store.dispatch({ type: 'REGISTER_BATCH', at: 1,
        batch: { successes: [{ inputIndex: 0, document: replacement }], failures: [] } });
    };
    await expect(h.coordinator.open(h.native.id, 0)).rejects.toMatchObject({ error: { code: 'BULK_OWNER_CONFLICT' } });
    expect(h.coordinator.checkpoint(h.native.id).publishedThrough).toBe(-1);
    expect(documentEntry(h.store.getSnapshot(), doc(0).id)?.registrationId).toBe(replacement.registrationId);
  });
  test('1000 rows publish only after ACK, stable input order, one final activation and persisted session',async()=>{
    const h=harness(Array.from({length:1000},(_,i)=>doc(i)));const actions:string[]=[];
    h.store.subscribe((state,action)=>{actions.push(action.type);if(action.type==='REGISTER_BATCH')expect(h.native.progress.acceptedCount).toBeGreaterThanOrEqual(state.documents.length);});
    const final=await h.coordinator.open(h.native.id,h.coordinator.newNavigationIntent());
    expect(final.status).toBe('completed');expect(h.store.getSnapshot().documents).toHaveLength(1000);
    expect(h.store.getSnapshot().order.readingIds).toEqual(Array.from({length:1000},(_,i)=>doc(i).id));
    expect(actions.filter(action=>action==='REGISTER_BATCH')).toHaveLength(4);expect(actions.filter(action=>action==='ACTIVATE')).toHaveLength(2);
    expect(h.store.getSnapshot().activeDocumentId).toBe(doc(999).id);expect(h.coordinator.checkpoint(h.native.id).publishedThrough).toBe(3);
    expect(h.writes.at(-1)?.order.readingIds).toHaveLength(1000);expect(h.session.hasPendingChanges).toBe(false);
  });
  test.each([3, 300])('only the final target of %i files is eligible for promotion', async count => {
    const h = harness(Array.from({ length: count }, (_, i) => doc(i)));
    const eligible = promotionTargets(h.store);
    await h.coordinator.open(h.native.id, h.coordinator.newNavigationIntent());
    expect(eligible).toEqual([doc(count - 1).id]);
    expect(h.store.getSnapshot().order.readingIds).toEqual(h.native.documents.map(row => row.id));
  });
  test('pending metadata never reaches Store before ACK and later navigation suppresses old final activation',async()=>{
    const h=harness();const gate=deferred<void>();h.native.onAck=()=>gate.promise;
    const running=h.coordinator.open(h.native.id,h.coordinator.newNavigationIntent());
    while(!h.native.calls.some(call=>call.method==='ack'))await Promise.resolve();
    expect(h.store.getSnapshot().documents).toHaveLength(0);
    h.store.dispatch({type:'REGISTER_BATCH',batch:{successes:[{inputIndex:0,document:doc(100)}],failures:[]},at:1});h.coordinator.newNavigationIntent();gate.resolve();
    await running;expect(h.store.getSnapshot().documents).toHaveLength(4);expect(h.store.getSnapshot().activeDocumentId).toBe(doc(100).id);
  });
  test('picker activates the last acknowledged document while the session write is pending', async () => {
    const h = harness();
    h.store.dispatch({ type: 'REGISTER_BATCH', batch: { successes: [{ inputIndex: 0, document: doc(100) }], failures: [] }, at: 1 });
    const saveGate = deferred<void>();
    const session = new SessionCoordinator({ writer: { async save(snapshot) {
      await saveGate.promise;
      h.writes.push(snapshot);
      return { committedRevision: snapshot.revision };
    } } });
    const retire = vi.fn<NonNullable<BulkOpenOptions['retire']>>(async request => {
      expect(h.writes.at(-1)?.activeDocumentId).toBe(doc(2).id);
      expect(request.committedRevision).toBe(session.committedRevision);
      return { ...request, retired: true };
    });
    const coordinator = new BulkOpenCoordinator({ ...h.options, session, retire });
    const opening = coordinator.open(h.native.id, coordinator.newNavigationIntent());
    try {
      await vi.waitFor(() => expect(h.store.getSnapshot().activeDocumentId).toBe(doc(2).id));
      expect(coordinator.checkpoint(h.native.id).publishedThrough).toBe(0);
      expect(h.native.progress.status).toBe('completed');
      expect(session.hasPendingChanges).toBe(true);
      expect(retire).not.toHaveBeenCalled();
    } finally {
      saveGate.resolve();
      await opening;
    }
    expect(session.hasPendingChanges).toBe(false);
    expect(retire).toHaveBeenCalledOnce();
  });
  test('lost ACK after native commit queries authoritative next index and publishes once',async()=>{
    const h=harness();h.native.ackMode='lost-after';await h.coordinator.open(h.native.id,h.coordinator.newNavigationIntent());
    expect(h.native.calls.filter(call=>call.method==='ack')).toHaveLength(1);expect(h.store.getSnapshot().documents).toHaveLength(3);expect(h.coordinator.checkpoint(h.native.id).publishedThrough).toBe(0);
  });
  test('lost ACK before commit retains SAME operation id and explicit retry commits once',async()=>{
    const h=harness();h.native.ackMode='lost-before';const intent=h.coordinator.newNavigationIntent();
    await expect(h.coordinator.open(h.native.id,intent)).rejects.toThrow('lost before');expect(h.store.getSnapshot().documents).toHaveLength(0);
    await h.coordinator.open(h.native.id,intent);const acks=h.native.calls.filter(call=>call.method==='ack');expect(acks).toHaveLength(2);expect(acks[0].value).toEqual(acks[1].value);
  });
  test('ACK commit then cancel-before-reply preserves and publishes accepted first segment',async()=>{
    const h=harness(Array.from({length:300},(_,i)=>doc(i)));h.store.dispatch({type:'REGISTER_BATCH',batch:{successes:[{inputIndex:0,document:doc(999)}],failures:[]},at:1});h.native.onAck=async()=>{h.native.onAck=undefined;await h.coordinator.cancel(h.native.id);};
    const result=await h.coordinator.open(h.native.id,h.coordinator.newNavigationIntent());
    expect(result.status).toBe('cancelled');expect(result.acceptedCount).toBe(256);expect(h.store.getSnapshot().documents).toHaveLength(257);expect(h.store.getSnapshot().activeDocumentId).toBe(doc(999).id);
  });
  test.each(['ok','lost-after'] as const)('empty library ACK->cancel (%s reply) persists its exact accepted prefix and repeat cancel succeeds',async mode=>{
    const h=harness(Array.from({length:300},(_,i)=>doc(i)));h.native.ackMode=mode;
    const eligible = promotionTargets(h.store);
    h.native.onAck=async()=>{h.native.onAck=undefined;await h.coordinator.cancel(h.native.id);};
    const result=await h.coordinator.open(h.native.id,h.coordinator.newNavigationIntent());
    expect(result.status).toBe('cancelled');expect(result.acceptedCount).toBe(256);
    expect(eligible).toEqual([]);
    expect(h.store.getSnapshot().documents).toHaveLength(256);expect(h.store.getSnapshot().activeDocumentId).toBe(doc(255).id);
    expect(h.writes.at(-1)?.documents).toHaveLength(256);expect(h.writes.at(-1)?.activeDocumentId).toBe(doc(255).id);
    expect(h.session.hasPendingChanges).toBe(false);expect((await h.coordinator.cancel(h.native.id)).acceptedCount).toBe(256);
    expect(h.native.calls.filter(call=>call.method==='ack')).toHaveLength(1);
  });
  test('accepted prefix fills missing active even after a newer intent, without overriding a newer actual selection',async()=>{
    const h=harness(Array.from({length:300},(_,i)=>doc(i)));
    h.store.dispatch({type:'REGISTER_BATCH',batch:{successes:[{inputIndex:0,document:doc(999)}],failures:[]},at:1,activate:false});
    h.native.onAck=async()=>{h.native.onAck=undefined;h.coordinator.newNavigationIntent();await h.coordinator.cancel(h.native.id);};
    await h.coordinator.open(h.native.id,h.coordinator.newNavigationIntent());
    expect(h.writes.at(-1)?.activeDocumentId).toBe(doc(255).id);expect(h.writes.at(-1)?.documents).toHaveLength(257);
    h.store.dispatch({type:'ACTIVATE',documentId:doc(999).id,at:2});h.coordinator.newNavigationIntent();
    await h.coordinator.cancel(h.native.id);expect(h.store.getSnapshot().activeDocumentId).toBe(doc(999).id);
  });
  test('empty recovery of an acknowledged cancelled prefix persists valid session without inventing a new intent',async()=>{
    const h=harness(Array.from({length:300},(_,i)=>doc(i)));
    h.native.progress={...h.native.progress,nextSegmentIndex:1,acceptedCount:256,status:'cancelled',sequence:2};
    await h.coordinator.recover({batchId:h.native.id,publishedThrough:-1,pendingAck:null,cancellation:{batchId:h.native.id,operationId:uuid(444)}});
    expect(h.writes.at(-1)?.activeDocumentId).toBe(doc(255).id);expect(h.writes.at(-1)?.documents).toHaveLength(256);
    expect(h.native.calls.some(call=>call.method==='ack')).toBe(false);
  });
  test('cancel during in-flight pull discards provisional rows and no ACK is sent',async()=>{
    const h=harness();const gate=deferred<void>();h.native.onPull=()=>gate.promise;
    const running=h.coordinator.open(h.native.id,h.coordinator.newNavigationIntent());while(!h.native.calls.some(call=>call.method==='pull'))await Promise.resolve();
    await h.coordinator.cancel(h.native.id);gate.resolve();expect((await running).status).toBe('cancelled');expect(h.store.getSnapshot().documents).toHaveLength(0);expect(h.native.calls.some(call=>call.method==='ack')).toBe(false);
  });
  test('recovery replays ACKed segments from verified cursor without a new ACK or navigation intent',async()=>{
    const h=harness();h.store.dispatch({type:'REGISTER_BATCH',batch:{successes:[{inputIndex:0,document:doc(999)}],failures:[]},at:1});h.native.progress={...h.native.progress,nextSegmentIndex:1,acceptedCount:3,status:'completed',sequence:1};
    await h.coordinator.recover({batchId:h.native.id,publishedThrough:-1,pendingAck:null,cancellation:null});
    expect(h.store.getSnapshot().order.readingIds).toEqual([doc(999).id,doc(0).id,doc(1).id,doc(2).id]);expect(h.native.calls.some(call=>call.method==='ack')).toBe(false);expect(h.store.getSnapshot().activeDocumentId).toBe(doc(999).id);
  });
  test('unknown/lost publication journal cannot silently re-add acknowledged documents',async()=>{
    const h=harness();h.native.progress={...h.native.progress,nextSegmentIndex:1,acceptedCount:3,status:'completed',sequence:1};
    await expect(h.coordinator.open(h.native.id,h.coordinator.newNavigationIntent())).rejects.toMatchObject({error:{code:'BULK_PUBLICATION_CHECKPOINT_REQUIRED'}});expect(h.store.getSnapshot().documents).toHaveLength(0);
    expect(()=>h.coordinator.cancel(uuid(1))).toThrow();
  });
  test('existing pinned document view/fingerprint/owner and repeat order survive Store publication',async()=>{
    const existing=doc(0),h=harness([existing,doc(1),existing]);h.store.dispatch({type:'REGISTER_BATCH',batch:{successes:[{inputIndex:0,document:existing}],failures:[]},at:1,activate:false});
    h.store.dispatch({type:'TOGGLE_PIN',documentId:existing.id,at:2});const before=documentEntry(h.store.getSnapshot(),existing.id)!;
    h.native.documents[0]={...existing,fingerprint:{size:99999,modifiedMs:9999}};
    await h.coordinator.open(h.native.id,h.coordinator.newNavigationIntent());const after=documentEntry(h.store.getSnapshot(),existing.id)!;
    expect(after.group).toBe('pinned');expect(after.registrationId).toBe(before.registrationId);expect(after.fingerprint).toEqual(before.fingerprint);expect(after.viewState).toEqual(before.viewState);expect(h.store.getSnapshot().order.readingIds).toEqual([doc(1).id]);
  });
  test('changed existing owner is rejected before ACK and no Store baseline metadata is renewed',async()=>{
    const h=harness([doc(0)]);h.store.dispatch({type:'REGISTER_BATCH',batch:{successes:[{inputIndex:0,document:{...doc(0),registrationId:uuid(555)}}],failures:[]},at:1,activate:false});
    await expect(h.coordinator.open(h.native.id,h.coordinator.newNavigationIntent())).rejects.toMatchObject({error:{code:'BULK_OWNER_CONFLICT'}});expect(h.native.calls.some(call=>call.method==='ack')).toBe(false);expect(documentEntry(h.store.getSnapshot(),doc(0).id)?.registrationId).toBe(uuid(555));
  });
  test('Store listener failure after state assignment retains published-through and retry persists without duplicate registration action',async()=>{
    const h=harness();let registrations=0;const unsubscribe=h.store.subscribe((_state,action)=>{if(action.type==='REGISTER_BATCH'){registrations++;throw Error('listener failed');}});const intent=h.coordinator.newNavigationIntent();
    await expect(h.coordinator.open(h.native.id,intent)).rejects.toThrow('listener failed');expect(h.coordinator.checkpoint(h.native.id).publishedThrough).toBe(0);unsubscribe();
    await h.coordinator.open(h.native.id,intent);expect(registrations).toBe(1);expect(h.store.getSnapshot().documents).toHaveLength(3);expect(h.writes.at(-1)?.documents).toHaveLength(3);
  });
  test('session flush failure preserves publication and retry never rolls back accepted native owner',async()=>{
    const h=harness();let failed=true;const session=new SessionCoordinator({writer:{async save(snapshot){if(failed)throw Error('disk full');return {committedRevision:snapshot.revision};}}});
    const coordinator=new BulkOpenCoordinator({...h.options,session});const intent=coordinator.newNavigationIntent();
    await expect(coordinator.open(h.native.id,intent)).rejects.toThrow();expect(coordinator.checkpoint(h.native.id).publishedThrough).toBe(0);expect(h.store.getSnapshot().documents).toHaveLength(3);
    failed=false;await coordinator.open(h.native.id,intent);expect(session.hasPendingChanges).toBe(false);expect(h.native.calls.filter(call=>call.method==='ack')).toHaveLength(1);
  });
  test('native commit with both ACK and query replies lost recovers from same journal without another ACK',async()=>{
    const h=harness();h.native.ackMode='offline-after';const intent=h.coordinator.newNavigationIntent();await expect(h.coordinator.open(h.native.id,intent)).rejects.toThrow('offline');expect(h.store.getSnapshot().documents).toHaveLength(0);
    const checkpoint=h.coordinator.checkpoint(h.native.id);expect(checkpoint.pendingAck).not.toBe(null);h.native.queryFails=false;
    h.store.dispatch({type:'REGISTER_BATCH',batch:{successes:[{inputIndex:0,document:doc(999)}],failures:[]},at:1});
    const next=new BulkOpenCoordinator(h.options);await next.recover(checkpoint);expect(h.store.getSnapshot().documents).toHaveLength(4);expect(h.native.calls.filter(call=>call.method==='ack')).toHaveLength(1);
  });
});

describe('014 terminal retirement with actual Store/Session boundary',()=>{
 test('retires only after ACK publication and actual committed session, then releases settled context',async()=>{
  const h=harness(),calls:unknown[]=[];h.options.retire=async request=>{expect(h.writes.at(-1)?.documents).toHaveLength(3);expect(h.session.hasPendingChanges).toBe(false);expect(request.committedRevision).toBe(h.session.committedRevision);expect(request.publishedThrough).toBe(0);calls.push(request);return{...request,retired:true};};
  const end=await h.coordinator.open(h.native.id,h.coordinator.newNavigationIntent());expect(end.status).toBe('completed');expect(calls).toHaveLength(1);expect(h.coordinator.canForgetRetired(h.native.id)).toBe(true);h.coordinator.forgetAfterOwnerResync(h.native.id);
 });
 test('failed session persist keeps full receipt recoverable and never calls retire; explicit retry commits it',async()=>{
  const h=harness();let failed=true;const retire=vi.fn(async(request:{batchId:string;operationId:string})=>({...request,retired:true as const}));const session=new SessionCoordinator({writer:{async save(snapshot){if(failed)throw Error('disk unavailable');h.writes.push(snapshot);return{committedRevision:snapshot.revision};}}});
  const coordinator=new BulkOpenCoordinator({...h.options,session,retire});const intent=coordinator.newNavigationIntent();await expect(coordinator.open(h.native.id,intent)).rejects.toMatchObject({error:{code:'SESSION_WRITE_FAILED'}});expect(retire).not.toHaveBeenCalled();expect(coordinator.checkpoint(h.native.id).publishedThrough).toBe(0);expect(h.store.getSnapshot().documents).toHaveLength(3);
  failed=false;await coordinator.open(h.native.id,intent);expect(retire).toHaveBeenCalledOnce();expect(coordinator.isRetired(h.native.id)).toBe(true);
 });
 test('retire commit then lost reply resolves by query UNKNOWN only with saved post-flush retirement journal',async()=>{
  const h=harness();h.options.retire=async()=>{h.native.getState=async()=>{throw new ReaderFailure(readerError('BATCH_UNKNOWN','query'));};throw Error('reply lost after retire');};
  await h.coordinator.open(h.native.id,h.coordinator.newNavigationIntent());expect(h.coordinator.isRetired(h.native.id)).toBe(true);const checkpoint=h.checkpoints.at(-1)!;expect(checkpoint.retirement?.request.committedRevision).toBeGreaterThan(0);expect(checkpoint.retirement?.progress.status).toBe('completed');
 });
 test('restart from saved retirement cursor retries identical operation without rereading or republishing old segment',async()=>{
  const h=harness();h.options.retire=async()=>{h.native.queryFails=true;throw Error('transport lost');};await expect(h.coordinator.open(h.native.id,h.coordinator.newNavigationIntent())).rejects.toThrow('transport lost');
  const checkpoint=h.coordinator.checkpoint(h.native.id),before=h.store.getSnapshot(),request=checkpoint.retirement!.request;const retire=vi.fn(async value=>({...value,retired:true}));const next=new BulkOpenCoordinator({...h.options,retire});const pulls=h.native.calls.filter(x=>x.method==='pull').length;
  await next.recover(checkpoint);expect(retire).toHaveBeenCalledWith(request);expect(h.store.getSnapshot()).toBe(before);expect(h.native.calls.filter(x=>x.method==='pull')).toHaveLength(pulls);
 });
 test('already persisted prefix may be closed/removed and navigation changed before retire, without resurrecting it',async()=>{
  const h=harness();h.options.retire=async request=>{expect(h.writes.some(s=>s.documents.length===3)).toBe(true);h.coordinator.newNavigationIntent();h.store.dispatch({type:'ACTIVATE',documentId:doc(0).id,at:101});h.store.dispatch({type:'CLOSE',documentId:doc(2).id,at:102});h.session.updateLazy(()=>sessionContent(h.store.getSnapshot()));await h.session.flush();return{...request,retired:true};};
  await h.coordinator.open(h.native.id,h.coordinator.newNavigationIntent());expect(h.store.getSnapshot().documents).toHaveLength(2);expect(h.store.getSnapshot().activeDocumentId).toBe(doc(0).id);expect(h.coordinator.isRetired(h.native.id)).toBe(true);
 });
 test('cancelled terminal waits boundedly for native worker instead of spinning; disposal aborts wait',async()=>{
  vi.useFakeTimers();try{const h=harness();h.native.onPull=()=>new Promise(()=>{});let attempts=0;h.options.retire=async _request=>{attempts++;throw new ReaderFailure(readerError('BATCH_BUSY','retire'));};
   const run=h.coordinator.open(h.native.id,h.coordinator.newNavigationIntent());void run.catch(()=>{});await vi.advanceTimersByTimeAsync(0);const cancel=h.coordinator.cancel(h.native.id);const rejected=expect(cancel).rejects.toMatchObject({error:{code:'CANCELLED'}});await vi.advanceTimersByTimeAsync(0);expect(attempts).toBe(1);await vi.advanceTimersByTimeAsync(249);expect(attempts).toBe(1);h.coordinator.dispose();await rejected;expect(vi.getTimerCount()).toBe(0);
  }finally{vi.useRealTimers();}
 });
 test('1000 sequential opens free settled coordinator capacity and preserve existing samepath registration',async()=>{
  const h=harness([doc(0)]);h.options.retire=async request=>({...request,retired:true});
  for(let i=0;i<1000;i++){
   const id=uuid(40000+i);Object.assign(h.native,{id,progress:{...h.native.progress,batchId:id,status:'active',sequence:0,nextSegmentIndex:0,acceptedCount:0}});
   await h.coordinator.open(id,h.coordinator.newNavigationIntent());expect(h.coordinator.canForgetRetired(id)).toBe(true);h.coordinator.forgetAfterOwnerResync(id);
  }
  expect(h.store.getSnapshot().documents).toHaveLength(1);expect(documentEntry(h.store.getSnapshot(),doc(0).id)?.registrationId).toBe(doc(0).registrationId);expect(h.session.hasPendingChanges).toBe(false);
 });
});

test('014 zeroaccepted cancel in initially empty revision0 session makes one real legal empty commit before retire',async()=>{
 const h=harness();let requested=false;const pull=h.native.getSegment.bind(h.native);h.native.getSegment=async(id,index)=>{if(!requested){requested=true;await h.coordinator.cancel(id);}return pull(id,index);};
 h.options.retire=async request=>{expect(request.publishedThrough).toBe(-1);expect(request.committedRevision).toBeGreaterThan(0);expect(h.writes.at(-1)?.documents).toEqual([]);expect(h.writes.at(-1)?.activeDocumentId).toBeNull();return{...request,retired:true};};
 expect((await h.coordinator.open(h.native.id,h.coordinator.newNavigationIntent())).status).toBe('cancelled');expect(h.coordinator.isRetired(h.native.id)).toBe(true);expect(h.session.hasPendingChanges).toBe(false);
});
test('014 bounded terminal-worker retry exhaustion retains recoverable journal and internal wake can finish same operation',async()=>{
 vi.useFakeTimers();try{const h=harness();let busy=true;const retire=vi.fn(async request=>{if(busy)throw new ReaderFailure(readerError('BATCH_BUSY','retire'));return{...request,retired:true as const};});h.options.retire=retire;
  const running=h.coordinator.open(h.native.id,h.coordinator.newNavigationIntent()),rejected=expect(running).rejects.toMatchObject({error:{code:'BATCH_BUSY'}});await vi.runAllTimersAsync();await rejected;expect(retire).toHaveBeenCalledTimes(24);expect(vi.getTimerCount()).toBe(0);const request=h.coordinator.checkpoint(h.native.id).retirement!.request;expect(h.coordinator.isRetired(h.native.id)).toBe(false);
  busy=false;await h.coordinator.recover(h.coordinator.checkpoint(h.native.id));expect(retire).toHaveBeenLastCalledWith(request);expect(h.coordinator.canForgetRetired(h.native.id)).toBe(true);
 }finally{vi.useRealTimers();}
});
