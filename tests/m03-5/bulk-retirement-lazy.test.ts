import {beforeEach,expect,test,vi} from 'vitest';
import {BulkOpenCoordinator,type BulkPublicationCheckpoint,type BulkOpenOptions} from '../../src/app/bulk-open-coordinator';
import {DocumentStore} from '../../src/app/document-store';
import {SessionCoordinator} from '../../src/session/coordinator';
import type {BulkProgress} from '../../src/contracts/v03-bulk';
import type {SessionSnapshot} from '../../src/session/schema';
import type {RetireOpenBatch} from '../../src/native/bulk-retirement';

const loading={calls:0,gate:Promise.resolve(),fail:false};
const id='00000000-0000-4000-8000-000000000001';
const op='00000000-0000-4000-8000-000000000002';
function terminal(batchId=id):BulkProgress{return {batchId,sequence:1,totalInputs:1,acceptedCount:0,failedCount:0,nextSegmentIndex:0,status:'cancelled',origin:'finder',timing:{clockId:'test-native',startedNs:'1'}};}
function harness(){
 const writes:SessionSnapshot[]=[],journal:BulkPublicationCheckpoint[]=[],retire=vi.fn(async(request:RetireOpenBatch)=>({...request,retired:true as const}));
 const store=new DocumentStore(),session=new SessionCoordinator({writer:{async save(snapshot){writes.push(snapshot);return{committedRevision:snapshot.revision};}}});
 const native={getState:vi.fn(async(batchId:string)=>terminal(batchId)),getSegment:vi.fn(),ack:vi.fn(),cancel:vi.fn(async()=>terminal())};
 const options:BulkOpenOptions={store,session,native,retire,checkpoint:value=>journal.push(value),operationId:()=>op};
 return{writes,journal,retire,store,session,native,options,coordinator:new BulkOpenCoordinator(options)};
}
function gate(){let release!:()=>void;loading.gate=new Promise<void>(resolve=>{release=resolve;});return release;}
beforeEach(()=>{
 vi.resetModules();loading.calls=0;loading.gate=Promise.resolve();loading.fail=false;
 vi.doMock('../../src/app/bulk-retirement',async()=>{
  loading.calls++;await loading.gate;if(loading.fail)throw Error('chunk unavailable');return vi.importActual('../../src/app/bulk-retirement');
 });
});
test('empty construction and checkpoint rejection do not load executor or mutate native/Store/session/journal',()=>{
 const h=harness(),before=h.store.getSnapshot();expect(loading.calls).toBe(0);
 const bad={batchId:id,publishedThrough:-1,pendingAck:null,cancellation:null,retirement:{request:{batchId:id,operationId:op,publishedThrough:-1,committedRevision:1},progress:terminal()}};
 const candidates=[{...bad,retirement:null},{...bad,retirement:{...bad.retirement,request:null}},{...bad,retirement:{...bad.retirement,progress:null}},{...bad,retirement:{...bad.retirement,progress:{...terminal(),status:'active'}}},{...bad,retirement:{...bad.retirement,request:{...bad.retirement.request,batchId:op}}},{...bad,retirement:{...bad.retirement,progress:{...terminal(),nextSegmentIndex:1}}}];
 for(const value of candidates)expect(()=>h.coordinator.recover(value as unknown as BulkPublicationCheckpoint)).toThrow();
 expect(loading.calls).toBe(0);expect(h.native.getState).not.toHaveBeenCalled();expect(h.retire).not.toHaveBeenCalled();expect(h.store.getSnapshot()).toBe(before);expect(h.writes).toEqual([]);expect(h.journal).toEqual([]);
});
test('delayed import shares one module promise; dispose before resolution cannot retire, write session or journal',async()=>{
 const release=gate(),h=harness();const first=h.coordinator.open(id,0),second=h.coordinator.open(id,0);
 expect(second).toBe(first);const rejected=expect(first).rejects.toMatchObject({error:{code:'CANCELLED'}});
 await vi.waitFor(()=>expect(loading.calls).toBe(1));h.coordinator.dispose();release();await rejected;
 expect(h.retire).not.toHaveBeenCalled();expect(h.writes).toEqual([]);expect(h.journal).toEqual([]);expect(h.coordinator.isRetired(id)).toBe(false);
});
test('two terminal batches share import without retiring a different batch or granting navigation',async()=>{
 const release=gate(),h=harness(),other='00000000-0000-4000-8000-000000000003';
 const first=h.coordinator.open(id,0),second=h.coordinator.open(other,0);
 await vi.waitFor(()=>expect(loading.calls).toBe(1));expect(h.retire).not.toHaveBeenCalled();release();await Promise.all([first,second]);
 expect(h.retire.mock.calls.map(([request])=>request.batchId).sort()).toEqual([id,other]);expect(h.store.getSnapshot().activeDocumentId).toBeNull();
});
test('failed import retains context and journal; a retried module resolution can finish the same terminal batch',async()=>{
 loading.fail=true;const h=harness();await expect(h.coordinator.open(id,0)).rejects.toMatchObject({cause:{message:'chunk unavailable'}});
 const cursor=h.coordinator.checkpoint(id);expect(h.retire).not.toHaveBeenCalled();expect(h.writes).toEqual([]);expect(h.coordinator.isRetired(id)).toBe(false);
 // Simulate a subsequent successful chunk fetch, without replacing the actual
 // coordinator, context, native receipt or Store/Session instances.
 vi.doUnmock('../../src/app/bulk-retirement');
 await h.coordinator.recover(cursor);expect(h.retire).toHaveBeenCalledOnce();expect(h.coordinator.isRetired(id)).toBe(true);expect(h.writes).toHaveLength(1);
});
test('dispose while the initial legal empty session save is pending forbids late retirement checkpoint and native mutation',async()=>{
 const h=harness();let saving!:()=>void,release!:()=>void;const started=new Promise<void>(resolve=>{saving=resolve;}),held=new Promise<void>(resolve=>{release=resolve;});
 h.options.session=new SessionCoordinator({writer:{async save(snapshot){saving();await held;return{committedRevision:snapshot.revision};}}});
 const running=h.coordinator.open(id,0),rejected=expect(running).rejects.toMatchObject({error:{code:'CANCELLED'}});await started;h.coordinator.dispose();release();await rejected;
 expect(h.journal).toEqual([]);expect(h.retire).not.toHaveBeenCalled();expect(h.coordinator.isRetired(id)).toBe(false);
});
