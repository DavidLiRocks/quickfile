import {afterEach,expect,test,vi} from 'vitest';
import {AppController} from '../../src/app/controller';
import {BulkOpenCoordinator,type BulkPublicationCheckpoint} from '../../src/app/bulk-open-coordinator';
import {DocumentStore} from '../../src/app/document-store';
import {SessionCoordinator} from '../../src/session/coordinator';
import {ReaderFailure,readerError} from '../../src/domain/errors';
import type {RegisteredDocument} from '../../src/domain/document';
import type {BulkDocument,BulkProgress,BulkSegment} from '../../src/contracts/v03-bulk';
import type {SessionSnapshot} from '../../src/session/schema';
import type {RetireOpenBatch} from '../../src/native/bulk-retirement';
import type {HostEvent} from '../../src/app/renderer-host';
import type {DocumentAction,DocumentState} from '../../src/app/document-store';

const uuid=(n:number)=>`00000000-0000-4000-8000-${n.toString(16).padStart(12,'0')}`;
const document=(letter='b'):BulkDocument&{kind:'markdown';language:null}=>({id:letter.repeat(64),registrationId:uuid(20),fileRef:uuid(21),displayName:letter+'.md',displayPath:'/synthetic/'+letter+'.md',kind:'markdown',language:null,fingerprint:{size:10,modifiedMs:1}});
function gate(){let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return{promise,resolve};}
type Access={hostEvent(event:HostEvent):void;changed(state:DocumentState,action:DocumentAction):void;beginNavigationIntent():number;stopBulk():Promise<void>;pendingBulkNotice?:{documentId:string;generation:number;navigation:number;closeEpoch:number;message:unknown};closeEpoch:number;acceptBulk(progress:BulkProgress,navigation:number,freshPicker?:boolean):Promise<void>;resolveBulkLinkedDocument(token:string,link:string,gesture:string,current:()=>boolean):Promise<RegisteredDocument>;bulkPublished(segment:BulkSegment,progress:BulkProgress):void;cleanupRetiredBulk(id:string):void;navigationIntent:number;closing:boolean;linkedPublication?:{batchId:string;segment:BulkSegment|null};bulkTasks:Map<string,Promise<void>>;bulkSeen:Set<string>;bulkCheckpoints:Map<string,BulkPublicationCheckpoint>;};
function harness(){
 const storage=new Map<string,string>();vi.stubGlobal('sessionStorage',{getItem:(key:string)=>storage.get(key)??null,setItem:(key:string,value:string)=>storage.set(key,value)});
 const store=new DocumentStore();store.dispatch({type:'REGISTER_BATCH',at:1,batch:{successes:[{inputIndex:0,document:document('a')}],failures:[]}});
 const writes:SessionSnapshot[]=[],records=new Map<string,{progress:BulkProgress;segment:BulkSegment}>(),retired:string[]=[];
 let count=0,operations=100,failed=false,saveFailure=false,lostReply=false,retireFailure=false;
 let beforeAck:undefined|(()=>Promise<void>),afterRetire:undefined|(()=>void|Promise<void>);
 const error=readerError('FILE_NOT_FOUND','linked-target',{retryable:true});
 const client={getState:vi.fn(async(id:string)=>{const r=records.get(id);if(!r)throw new ReaderFailure(readerError('BATCH_UNKNOWN','state'));return structuredClone(r.progress);}),
  getSegment:vi.fn(async(id:string)=>{const r=records.get(id);if(!r)throw new ReaderFailure(readerError('BATCH_UNKNOWN','segment'));return structuredClone(r.segment);}),
  ack:vi.fn(async(request:{batchId:string})=>{await beforeAck?.();const r=records.get(request.batchId)!;r.progress={...r.progress,sequence:1,nextSegmentIndex:1,acceptedCount:r.segment.successes.length,failedCount:r.segment.failures.length,status:'completed'};return structuredClone(r.progress);}),
  cancel:vi.fn(async(request:{batchId:string})=>{const r=records.get(request.batchId)!;if(r.progress.status==='active')r.progress={...r.progress,sequence:r.progress.sequence+1,status:'cancelled'};return structuredClone(r.progress);})};
 const session=new SessionCoordinator({writer:{async save(snapshot){if(saveFailure)throw Error('session disk unavailable');writes.push(snapshot);return{committedRevision:snapshot.revision};}}});
 const link=vi.fn(async()=>{const id=uuid(++count),progress:BulkProgress={batchId:id,sequence:0,totalInputs:1,acceptedCount:0,failedCount:0,nextSegmentIndex:0,status:'active',origin:'link',timing:{clockId:'native-transport-double',startedNs:'1'}};const segment:BulkSegment={batchId:id,segmentIndex:0,globalInputOffset:0,inputCount:1,totalInputs:1,successes:failed?[]:[{inputIndex:0,document:document()}],failures:failed?[{inputIndex:0,error}]:[],done:true};records.set(id,{progress,segment});return structuredClone(progress);});
 const retire=vi.fn(async(request:RetireOpenBatch)=>{expect(session.hasPendingChanges).toBe(false);if(retireFailure)throw Error('retire offline');records.delete(request.batchId);retired.push(request.batchId);await afterRetire?.();if(lostReply)throw Error('reply lost');return{...request,retired:true as const};});
 const shell={stopReveal:vi.fn(),searchMembershipChanged:vi.fn(),stopSearch:vi.fn(),setLinkSource:vi.fn(),showError:vi.fn(),showNotice:vi.fn(),render:vi.fn(),resetReader:vi.fn(),commitDiagnostics:vi.fn(),setOutline:vi.fn(),dispose:vi.fn()};
 const app=Object.assign(Object.create(AppController.prototype),{store,coordinator:session,options:{bulk:{client,link,retire}},initialized:true,closing:false,disposed:false,closeEpoch:0,cleanups:[],host:{dispose:vi.fn(async()=>{})},commands:{invalidateLinks:vi.fn()},operations:Promise.resolve(),navigationIntent:0,bulkTasks:new Map(),bulkSeen:new Set(),bulkCheckpoints:new Map(),bulkFailures:new Map(),restoreBulkDocuments:new Map(),registrationWaiting:null,linkTrail:[],shell}) as AppController;
 const access=app as unknown as Access;
 const bulk=new BulkOpenCoordinator({native:client,store,session,retire,operationId:()=>uuid(++operations),checkpoint:value=>access.bulkCheckpoints.set(value.batchId,value),published:(segment,progress)=>access.bulkPublished(segment,progress),settled:id=>access.cleanupRetiredBulk(id)});
 Object.assign(app,{bulk});
 return{app,access,store,session,writes,shell,client,link,retire,records,retired,error,storage,bulk,open:(current=()=>true)=>access.resolveBulkLinkedDocument('lease','link','gesture',current),failTarget:()=>{failed=true;},failSave:()=>{saveFailure=true;},loseRetireReply:()=>{lostReply=true;},failRetire:()=>{retireFailure=true;},beforeAck:(fn:()=>Promise<void>)=>{beforeAck=fn;},afterRetire:(fn:()=>void|Promise<void>)=>{afterRetire=fn;}};
}
afterEach(()=>vi.unstubAllGlobals());
test('015 original legal link returns ACK-published target after native receipt retired; never rereads retired segment',async()=>{
 const h=harness(),result=await h.open();expect(result).toMatchObject(document());expect(h.retired).toEqual([uuid(1)]);expect(h.client.getSegment).toHaveBeenCalledTimes(1);expect(h.records.size).toBe(0);expect(h.writes.at(-1)?.activeDocumentId).toBe(result.id);expect(h.store.getSnapshot().documents.find(row=>row.id===result.id)?.registrationId).toBe(result.registrationId);
 expect(h.access.linkedPublication).toBeUndefined();expect(h.access.bulkTasks.size).toBe(0);expect(h.access.bulkCheckpoints.size).toBe(0);expect(JSON.parse(h.storage.get('quickfile.bulk-publication.v1')!)).toEqual([]);
});
test('real facade source-current check may end when this authorized link selects its target',async()=>{
 const h=harness(),source=h.store.getSnapshot().activeDocumentId;const result=await h.open(()=>h.store.getSnapshot().activeDocumentId===source);
 expect(result.id).toBe(document().id);expect(h.store.getSnapshot().activeDocumentId).toBe(result.id);expect(h.access.linkedPublication).toBeUndefined();
});
test('capture starts empty and cannot return target/owner until actual native ACK and Store publication',async()=>{
 const h=harness(),waiting=gate();h.beforeAck(()=>waiting.promise);const pending=h.open();let settled=false;void pending.then(()=>{settled=true;});
 await vi.waitFor(()=>expect(h.client.ack).toHaveBeenCalledOnce());expect(h.access.linkedPublication?.segment).toBeNull();expect(h.store.getSnapshot().documents).toHaveLength(1);expect(settled).toBe(false);expect(h.retire).not.toHaveBeenCalled();waiting.resolve();await pending;expect(h.access.linkedPublication).toBeUndefined();
});
test('failed target returns original typed failure after full terminal retirement, without guessing Store active target',async()=>{
 const h=harness();h.failTarget();await expect(h.open()).rejects.toMatchObject({error:h.error});expect(h.retired).toEqual([uuid(1)]);expect(h.store.getSnapshot().documents).toHaveLength(1);expect(h.access.linkedPublication).toBeUndefined();
 expect(h.shell.showNotice).toHaveBeenLastCalledWith({key:'app.openFailures',params:{details:'1: FILE_NOT_FOUND'}});
});
test.each(['navigation','source-close','closing'] as const)('late %s invalidation preserves ACK owner but prevents return/navigation permission and clears only its capture',async reason=>{
 const h=harness();h.afterRetire(()=>{if(reason==='navigation')h.access.navigationIntent++;if(reason==='closing')h.access.closing=true;if(reason==='source-close')h.store.dispatch({type:'CLOSE',documentId:document('a').id,at:100});});
 await expect(h.open()).rejects.toMatchObject({name:'AbortError'});expect(h.retired).toHaveLength(1);expect(h.store.getSnapshot().documents.some(row=>row.id===document().id)).toBe(true);expect(h.access.linkedPublication).toBeUndefined();
});
test('current invalidation before ACK publication cannot grant final target activation or return',async()=>{
 const h=harness(),source=h.store.getSnapshot().activeDocumentId;let current=true;h.beforeAck(async()=>{current=false;});
 await expect(h.open(()=>current)).rejects.toMatchObject({name:'AbortError'});expect(h.store.getSnapshot().activeDocumentId).toBe(source);expect(h.access.linkedPublication).toBeUndefined();expect(h.store.getSnapshot().documents.some(row=>row.id===document().id)).toBe(true);
});
test.each(['registrationId','fileRef'] as const)('publication return verifies exact current Store %s after retirement',async field=>{
 const h=harness();h.afterRetire(()=>{const snapshot=h.store.getSnapshot();Object.assign(h.app,{store:new DocumentStore({...snapshot,documents:snapshot.documents.map(row=>row.id===document().id?{...row,[field]:uuid(99)}:row)})});});
 await expect(h.open()).rejects.toMatchObject({error:{code:'BULK_PUBLICATION_RECOVERY'}});expect(h.access.linkedPublication).toBeUndefined();
});
test.each(['persist','retire'] as const)('%s failure preserves native recovery context/journal and never returns captured ownership',async stage=>{
 const h=harness();if(stage==='persist')h.failSave();else h.failRetire();await expect(h.open()).rejects.toThrow();expect(h.retired).toEqual([]);expect(h.records.size).toBe(1);expect(h.access.bulkCheckpoints.size).toBe(1);expect(h.access.linkedPublication).toBeUndefined();
});
test('lost retire reply is query-recovered and still returns the original published registration',async()=>{
 const h=harness();h.loseRetireReply();const result=await h.open();expect(result.registrationId).toBe(document().registrationId);expect(h.client.getState).toHaveBeenCalled();expect(h.retire).toHaveBeenCalledOnce();expect(h.access.linkedPublication).toBeUndefined();
});
test('actual Controller dispose invalidates synchronously while retirement response and stop barrier are pending',async()=>{
 const h=harness(),waiting=gate(),stop=gate();h.afterRetire(()=>waiting.promise);
 const running=h.open(),rejected=expect(running).rejects.toMatchObject({name:'AbortError'});
 await vi.waitFor(()=>expect(h.retire).toHaveBeenCalledOnce());expect(h.access.linkedPublication?.segment?.successes[0].document.id).toBe(document().id);
 // Only the already independently exercised stopBulk barrier is held here;
 // execute the real dispose entry and its synchronous capture invalidation.
 Object.assign(h.app,{stopBulk:()=>stop.promise,cleanups:[],host:{dispose:async()=>{}},shell:{stopSearch(){},dispose(){}}});
 const disposing=h.app.dispose();expect(h.access.linkedPublication).toBeUndefined();waiting.resolve();await rejected;stop.resolve();await disposing;
 expect(h.retired).toHaveLength(1);expect(h.access.linkedPublication).toBeUndefined();expect(h.store.getSnapshot().documents.find(row=>row.id===document().id)?.registrationId).toBe(document().registrationId);
});
test('two queued links keep one bounded capture and first finally cannot clear the next publication',async()=>{
 const h=harness(),waiting=gate();let calls=0;h.afterRetire(async()=>{if(++calls===1)await waiting.promise;});
 const first=h.open(),second=h.open();await vi.waitFor(()=>expect(h.retire).toHaveBeenCalledOnce());expect(h.link).toHaveBeenCalledOnce();expect(h.access.linkedPublication?.batchId).toBe(uuid(1));waiting.resolve();await Promise.all([first,second]);
 expect(h.link).toHaveBeenCalledTimes(2);expect(h.retired).toEqual([uuid(1),uuid(2)]);expect(h.access.linkedPublication).toBeUndefined();expect(h.records.size).toBe(0);expect(h.access.bulkCheckpoints.size).toBe(0);
});

test('bulk row failures use the existing notice surface with global input indices',()=>{
 const h=harness(),error=readerError('UNSUPPORTED_KIND','bulk-row');
 const segment:BulkSegment={batchId:uuid(9),segmentIndex:1,globalInputOffset:256,inputCount:2,totalInputs:258,successes:[],failures:[{inputIndex:0,error},{inputIndex:1,error}],done:true};
 h.access.bulkPublished(segment,{batchId:segment.batchId,sequence:2,totalInputs:258,acceptedCount:256,failedCount:2,nextSegmentIndex:2,status:'completed',origin:'finder',timing:{clockId:'test',startedNs:'1'}});
 expect(h.shell.showNotice).toHaveBeenCalledExactlyOnceWith({key:'app.openFailures',params:{details:'257: UNSUPPORTED_KIND; 258: UNSUPPORTED_KIND'}});
 expect(h.store.getSnapshot().documents).toHaveLength(1);
});
test('bulk progress remains observable without a presentation API',()=>{
 const bulk=vi.fn(),shell={showError:vi.fn()};
 const app=Object.assign(Object.create(AppController.prototype),{options:{observation:{bulk}},shell}) as AppController;
 const progress:BulkProgress={batchId:uuid(1),sequence:0,totalInputs:1,acceptedCount:0,failedCount:0,nextSegmentIndex:0,status:'active',origin:'finder',timing:{clockId:'test',startedNs:'1'}};
 (app as unknown as {bulkProgress(progress:BulkProgress,publishedThrough:number):void}).bulkProgress(progress,-1);
 expect(bulk).toHaveBeenCalledExactlyOnceWith(progress,-1);expect(shell).toEqual({showError:expect.any(Function)});
});

test('mixed batch row failures remain visible after final activation and release their bounded notice context',async()=>{
 const h=harness(),id=uuid(7),error=readerError('FILE_NOT_FOUND','second-row');
 const progress:BulkProgress={batchId:id,sequence:0,totalInputs:2,acceptedCount:0,failedCount:0,nextSegmentIndex:0,status:'active',origin:'finder',timing:{clockId:'test',startedNs:'1'}};
 h.records.set(id,{progress,segment:{batchId:id,segmentIndex:0,globalInputOffset:0,inputCount:2,totalInputs:2,successes:[{inputIndex:0,document:document()}],failures:[{inputIndex:1,error}],done:true}});
 let visible:unknown;h.shell.showNotice.mockImplementation(notice=>{visible=notice;});
 h.store.subscribe((_state,action)=>{if(action.type==='ACTIVATE')visible=undefined;});
 await h.access.acceptBulk(progress,0,true);
 expect(h.store.getSnapshot().activeDocumentId).toBe(document().id);expect(h.retired).toEqual([id]);
 expect(visible).toEqual({key:'app.openFailures',params:{details:'2: FILE_NOT_FOUND'}});
 expect((h.app as unknown as {bulkFailures:Map<string,unknown>}).bulkFailures.size).toBe(0);
});


// Reviewer: one controlled reader, actual Store/Session/BulkCoordinator; native facade is the existing transport double.
test('reviewer pendingReader terminal mixed batch cannot block stopBulk closing',async()=>{
 const h=harness(),id=uuid(7),reader=gate(),failure=readerError('FILE_NOT_FOUND','mixed-row');
 Object.assign(h.app,{readerTask:reader.promise});
 h.records.set(id,{progress:{batchId:id,sequence:0,totalInputs:2,acceptedCount:0,failedCount:0,nextSegmentIndex:0,status:'active',origin:'finder',timing:{clockId:'test',startedNs:'1'}},segment:{batchId:id,segmentIndex:0,globalInputOffset:0,inputCount:2,totalInputs:2,successes:[{inputIndex:0,document:document()}],failures:[{inputIndex:1,error:failure}],done:true}});
 let taskSettled=false,stopSettled=false;
 const task=h.access.acceptBulk(h.records.get(id)!.progress,0,true).then(()=>{taskSettled=true;});
 let stop:Promise<void>|undefined;
 try{
  await vi.waitFor(()=>expect(h.retired).toEqual([id]),{timeout:250,interval:1});
  h.access.closing=true;
  stop=(h.app as unknown as {stopBulk():Promise<void>}).stopBulk().then(()=>{stopSettled=true;});
  await new Promise<void>(resolve=>setTimeout(resolve,15));
  const observed={ackCalls:h.client.ack.mock.calls.length,retired:[...h.retired],nativeRows:h.records.size,storeRows:h.store.getSnapshot().documents.length,sessionWrites:h.writes.length,sessionPending:h.session.hasPendingChanges,taskSettled,stopSettled,cancelCalls:h.client.cancel.mock.calls.length,canForgetRetired:h.bulk.canForgetRetired(id),bulkTaskCount:h.access.bulkTasks.size};
  console.log('REVIEWER_PENDING_READER='+JSON.stringify(observed));
  expect(observed.ackCalls).toBe(1);expect(observed.nativeRows).toBe(0);expect(observed.storeRows).toBe(2);expect(observed.sessionPending).toBe(false);
  expect(observed.stopSettled).toBe(true);
 }finally{reader.resolve();await task;await stop;}
},1000);

function mixed(h:ReturnType<typeof harness>,id=uuid(7),target=document(),code='FILE_NOT_FOUND'){
 const progress:BulkProgress={batchId:id,sequence:0,totalInputs:2,acceptedCount:0,failedCount:0,nextSegmentIndex:0,status:'active',origin:'finder',timing:{clockId:'test',startedNs:'1'}};
 h.records.set(id,{progress,segment:{batchId:id,segmentIndex:0,globalInputOffset:0,inputCount:2,totalInputs:2,successes:[{inputIndex:0,document:target}],failures:[{inputIndex:1,error:readerError(code,'mixed-row')}],done:true}});
 return h.access.acceptBulk(progress,h.access.navigationIntent,true);
}
function ready(h:ReturnType<typeof harness>,type:'ready'|'failed'='ready'):HostEvent{
 const state=h.store.getSnapshot(),stamp={documentId:state.activeDocumentId!,generation:state.generation};
 return type==='ready'?{...stamp,type,outline:[]}:{...stamp,type,error:readerError('READ_FAILED','reader'),retainedBody:false};
}
test('dispose completes with a controlled pending reader after ACK/retire, without late notice',async()=>{
 const h=harness(),reader=gate();Object.assign(h.app,{readerTask:reader.promise});
 const task=mixed(h);let disposed=false;
 try{
  await vi.waitFor(()=>expect(h.retired).toEqual([uuid(7)]),{timeout:250,interval:1});
  const ending=h.app.dispose().then(()=>{disposed=true;});
  expect(h.access.pendingBulkNotice).toBeUndefined();
  await vi.waitFor(()=>expect(disposed).toBe(true),{timeout:250,interval:1});await ending;await task;
  expect(h.access.bulkTasks.size).toBe(0);expect(h.shell.dispose).toHaveBeenCalledOnce();
  const calls=h.shell.showNotice.mock.calls.length;h.access.hostEvent(ready(h));expect(h.shell.showNotice).toHaveBeenCalledTimes(calls);
 }finally{reader.resolve();await task;}
});
test.each(['ready','failed'] as const)('current %s replays the terminal error once without a reader Promise continuation',async type=>{
 const h=harness(),reader=gate();Object.assign(h.app,{readerTask:reader.promise});
 try{
  await mixed(h);expect(h.access.bulkTasks.size).toBe(0);expect(h.access.pendingBulkNotice).toBeDefined();
  const calls=h.shell.showNotice.mock.calls.length;
  h.access.hostEvent(ready(h,type));expect(h.shell.showNotice).toHaveBeenCalledTimes(calls+1);
  expect(h.shell.showNotice).toHaveBeenLastCalledWith({key:'app.openFailures',params:{details:'2: FILE_NOT_FOUND'}});
  expect(h.access.pendingBulkNotice).toBeUndefined();h.access.hostEvent(ready(h,type));expect(h.shell.showNotice).toHaveBeenCalledTimes(calls+1);
 }finally{reader.resolve();}
});
test.each(['navigation','document','generation','close-epoch'] as const)('late reader event cannot replay across %s',async boundary=>{
 const h=harness();await mixed(h);const event=ready(h,boundary==='generation'?'failed':'ready');
 expect(h.access.pendingBulkNotice).toBeDefined();
 if(boundary==='navigation')h.access.beginNavigationIntent();
 else if(boundary==='close-epoch')h.access.closeEpoch++;
 else{
  h.store.dispatch(boundary==='document'?{type:'ACTIVATE',documentId:document('a').id,at:2}:{type:'RELOAD',documentId:document().id});
  h.access.changed(h.store.getSnapshot(),{type:'LOAD_READY',documentId:h.store.getSnapshot().activeDocumentId!,generation:h.store.getSnapshot().generation});
 }
 const calls=h.shell.showNotice.mock.calls.length;h.access.hostEvent(event);expect(h.shell.showNotice).toHaveBeenCalledTimes(calls);
 if(boundary!=='close-epoch')expect(h.access.pendingBulkNotice).toBeUndefined();
});
test('close synchronously drops its pending notice and late failed cannot republish after close',async()=>{
 const h=harness();await mixed(h);const event=ready(h,'failed');
 const finish=vi.fn(async()=>{});Object.assign(h.app,{client:{finishClose:finish},flush:async()=>{}});Object.assign(h.shell,{showExit:vi.fn()});
 const closing=h.app.requestClose('request');expect(h.access.pendingBulkNotice).toBeUndefined();await closing;expect(finish).toHaveBeenCalledExactlyOnceWith('request',true);
 const calls=h.shell.showNotice.mock.calls.length;h.access.hostEvent(event);expect(h.shell.showNotice).toHaveBeenCalledTimes(calls);
});
test('replacement failure notice holds only the latest document/generation and is consumed once',async()=>{
 const h=harness();await mixed(h);const first=h.access.pendingBulkNotice,oldEvent=ready(h);
 await mixed(h,uuid(8),document('c'),'UNSUPPORTED_KIND');expect(h.access.pendingBulkNotice).not.toBe(first);expect(h.access.pendingBulkNotice?.documentId).toBe(document('c').id);
 const calls=h.shell.showNotice.mock.calls.length;h.access.hostEvent(oldEvent);expect(h.shell.showNotice).toHaveBeenCalledTimes(calls);
 h.access.hostEvent(ready(h));expect(h.shell.showNotice).toHaveBeenLastCalledWith({key:'app.openFailures',params:{details:'2: UNSUPPORTED_KIND'}});expect(h.access.pendingBulkNotice).toBeUndefined();
});
