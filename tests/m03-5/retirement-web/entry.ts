import {BulkOpenCoordinator,type BulkPublicationCheckpoint} from '../../../src/app/bulk-open-coordinator';
import {DocumentStore} from '../../../src/app/document-store';
import {SessionCoordinator} from '../../../src/session/coordinator';
import type {BulkProgress,BulkSegment} from '../../../src/contracts/v03-bulk';
import type {RetireOpenBatch} from '../../../src/native/bulk-retirement';
import type {SessionSnapshot} from '../../../src/session/schema';
const batchId='00000000-0000-4000-8000-000000000001',owner='00000000-0000-4000-8000-000000000002',ref='00000000-0000-4000-8000-000000000003';
const store=new DocumentStore(),writes:SessionSnapshot[]=[],journal:BulkPublicationCheckpoint[]=[],requests:RetireOpenBatch[]=[];
let operation=10,failSave=false,disposed=false;
let progress:BulkProgress={batchId,sequence:0,totalInputs:1,acceptedCount:0,failedCount:0,nextSegmentIndex:0,status:'active',origin:'finder',timing:{clockId:'diagnostic-native-double',startedNs:'1'}};
const session=new SessionCoordinator({writer:{async save(snapshot){if(failSave)throw Error('save rejected');writes.push(snapshot);return{committedRevision:snapshot.revision};}}});
const native={async getState(){return structuredClone(progress);},async getSegment():Promise<BulkSegment>{return {batchId,segmentIndex:0,globalInputOffset:0,inputCount:1,totalInputs:1,successes:[{inputIndex:0,document:{id:'1'.repeat(64),registrationId:owner,fileRef:ref,displayName:'source.md',displayPath:'/diagnostic/source.md',kind:'markdown',language:null,fingerprint:{size:10,modifiedMs:1}}}],failures:[],done:true};},async ack(){progress={...progress,sequence:1,acceptedCount:1,nextSegmentIndex:1,status:'completed'};return structuredClone(progress);},async cancel(){progress={...progress,sequence:progress.sequence+1,status:'cancelled'};return structuredClone(progress);}};
const coordinator=new BulkOpenCoordinator({store,session,native,checkpoint:value=>journal.push(value),operationId:()=>`00000000-0000-4000-8000-${(++operation).toString(16).padStart(12,'0')}`,retire:async request=>{requests.push(structuredClone(request));return{...request,retired:true};}});
let running:Promise<unknown>|undefined,result:unknown;
const start=(recover=false)=>{
 running=(recover?coordinator.recover(coordinator.checkpoint(batchId)):coordinator.open(batchId,coordinator.newNavigationIntent()))
  .then(value=>{result={status:'completed',value};},cause=>{result={status:'failed',error:String(cause)};});
};
Object.assign(window,{retirementProbe:{start,retry:()=>start(true),dispose(){disposed=true;coordinator.dispose();},failSave(value:boolean){failSave=value;},
 state:()=>({result,disposed,progress,requests,writes,journal,store:store.getSnapshot(),cursor:journal.at(-1),retired:coordinator.isRetired(batchId)}),settled:()=>running}});
