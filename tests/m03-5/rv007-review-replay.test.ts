import {writeFileSync} from 'node:fs';
import {ReaderFailure,readerError} from '../../src/domain/errors';
import {SystemOpenCoordinator} from '../../src/app/system-open-coordinator';
import { expect, test } from 'vitest';
import { BulkOpenCoordinator, type BulkPublicationCheckpoint, type BulkOpenOptions } from '../../src/app/bulk-open-coordinator';
import { DocumentStore } from '../../src/app/document-store';
import { SessionCoordinator } from '../../src/session/coordinator';
import type { SessionSnapshot } from '../../src/session/schema';
import type { BulkAck, BulkDocument, BulkProgress, BulkSegment, CancelBatch } from '../../src/contracts/v03-bulk';
import type { BulkOpenClient } from '../../src/native/bulk-open-client';
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12,'0')}`;
function doc(index: number): BulkDocument & {kind:'markdown';language:null} { return { id: (index+1).toString(16).padStart(64,'0'), registrationId:uuid(index*2+1),fileRef:uuid(index*2+2),displayName:`file-${index}.md`,displayPath:`/synthetic/file-${index}.md`,kind:'markdown',language:null,fingerprint:{size:1024,modifiedMs:10} }; }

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
test('reviewer exact input replay: one native busy recovers on the original wake',async()=>{
 const h=harness();h.native.progress.origin='finder';let busy=true,pulls=0;
 const getSegment=h.native.getSegment.bind(h.native);h.native.getSegment=async(id,index)=>{pulls++;if(busy){busy=false;throw new ReaderFailure(readerError('BATCH_BUSY','bulk-pull'));}return getSegment(id,index);};
 const failures:string[]=[];let listCalls=0;
 const system=new SystemOpenCoordinator({client:{onOpenAvailable:async()=>()=>{},async listPendingOpenEvents(){listCalls++;return {events:[],failures:[],bulkBatches:[structuredClone(h.native.progress)]};},async ackOpenEvent(){}},restored:Promise.resolve(),captureNavigationIntent:()=>0,isNavigationCurrent:()=>true,acceptBatch:async()=>({status:'accepted' as const,ownership:'caller' as const}),acceptBulk:async(batch,navigation)=>{await h.coordinator.open(batch.batchId,navigation);},onError:error=>failures.push(error.error.code)});
 await system.start();await new Promise(r=>setTimeout(r,20));
 const before={listCalls,pulls,errors:[...failures],nativeStatus:h.native.progress.status,accepted:h.native.progress.acceptedCount,documents:h.store.getSnapshot().documents.length};
 expect(before.errors).toEqual([]);expect(before.pulls).toBe(2);expect(before.nativeStatus).toBe('completed');expect(before.accepted).toBe(3);expect(before.documents).toBe(3);
 // A new unrelated drain can rescue it, but neither worker becoming available nor
 // the original wake causes such a retry in the production integration.
 await system.drain();const after={listCalls,pulls,nativeStatus:h.native.progress.status,accepted:h.native.progress.acceptedCount,documents:h.store.getSnapshot().documents.length};
 expect(after.nativeStatus).toBe('completed');expect(after.documents).toBe(3);system.dispose();
 const output=process.env.QF_M03_REVIEW_BUSY_RESULT;if(output)writeFileSync(output,JSON.stringify({before,after},null,2)+'\n');
});
