import '../../../src/style.css';
import {invoke} from '@tauri-apps/api/core';
import {nativeClient} from '../../../src/native/client';
import {createBulkOpenEntry} from '../../../src/native/bulk-open-client';
import {desktopClient} from '../../../src/native/desktop-client';
import {createActiveDocumentClient} from '../../../src/native/active-document-client';
import {createTextNativeClient} from '../../../src/native/text-client';
import {AppController} from '../../../src/app/controller';
import {RendererRegistry} from '../../../src/app/renderer-registry';
import {registerProductRenderers} from '../../../src/app/product-renderers';
import {nativeDocumentSource} from '../../../src/app/native-document-source';
import {TextSession} from '../../../src/app/text-session';
import type {BulkProgress} from '../../../src/contracts/v03-bulk';
import {ReaderFailure,readerError} from '../../../src/domain/errors';
let cancelledAfterAck=false;
let injectedBusy=false;
const pause=()=>new Promise(resolve=>setTimeout(resolve,20));
async function until<T>(read:()=>T|Promise<T>){const start=Date.now();while(Date.now()-start<30000){const result=await read();if(result)return result as NonNullable<T>;await pause();}throw Error('cancel checkpoint timeout');}
async function bridge<T>(command:string,args?:Record<string,unknown>):Promise<T>{
  if(command==='get_open_batch_segment'&&!injectedBusy){injectedBusy=true;throw new ReaderFailure(readerError('BATCH_BUSY','m5-injected-bridge-backpressure'));}
  const result=await invoke<T>(command,args);
  if(command==='ack_open_batch_segment'&&!cancelledAfterAck&&(result as BulkProgress).origin==='finder'){
    cancelledAfterAck=true;
    const progress=result as BulkProgress;
    if(progress.acceptedCount!==256)throw Error('Expected exact first committed prefix');
    // Diagnostic protocol cancellation; the import status bar has been removed.
    await invoke('cancel_open_batch',{request:{batchId:progress.batchId,operationId:crypto.randomUUID()}});
    await until(async()=>(await invoke<BulkProgress>('get_open_batch_state',{batchId:progress.batchId})).status==='cancelled');
    throw Error('M5 deliberately dropped first real ACK after native protocol cancel');
  }
  return result;
}
const textClient=createTextNativeClient(),registry=new RendererRegistry();
const source=nativeDocumentSource(nativeClient,error=>app.shell.showError(error));
const app:AppController=new AppController(document.querySelector<HTMLElement>('#app')!,nativeClient,registry,source,{bulk:createBulkOpenEntry(bridge),editing:{textClient,desktop:desktopClient,activeClient:createActiveDocumentClient()}});
registerProductRenderers(registry,nativeClient,source,app.commands,context=>app.isRendererInteractive(context.documentId,context.generation),{showPdfControls:false});
const reporter=new TextSession({client:textClient,entryFor:id=>app.getSnapshot().documents.find(entry=>entry.id===id)});
const evidence:{stage:string;checks:string[];error?:string;detail?:unknown}={stage:'boot',checks:[]};
function check(condition:unknown,message:string){if(!condition)throw Error(message);evidence.checks.push(message);}
async function report(stage:string,detail?:unknown){evidence.stage=stage;evidence.detail=detail;const entry=await until(()=>app.getSnapshot().documents.find(entry=>entry.displayName==='probe-result.json'));await reporter.ensure(entry,app.getSnapshot().generation);const old=reporter.buffers.get(entry.id);reporter.buffers.apply(entry.id,{changes:{from:0,to:old.state.doc.length,insert:JSON.stringify(evidence,null,2)}});if((await reporter.save(entry.id)).status!=='committed')throw Error('real report save failed');}
async function run(){await invoke('show_main_window',{theme:'light'});await app.initialize();await until(()=>app.getSnapshot().documents.length===256);const batches=(await desktopClient.listPendingOpenEvents()).bulkBatches??[];
 const cancelled=batches.find(batch=>batch.origin==='finder'&&batch.status==='cancelled');
 if(cancelled){check(cancelled.acceptedCount===256&&cancelled.nextSegmentIndex===1,'real first native ACK then protocol cancel retains exactly256');check(cancelledAfterAck,'real ACK response loss injected after genuine cancellation');}
 else check(batches.some(batch=>batch.origin==='session'&&batch.status==='completed'&&batch.acceptedCount===256),'real restarted session recovers all accepted256');
 const state=app.getSnapshot();check(!!state.activeDocumentId&&state.documents.some(entry=>entry.id===state.activeDocumentId),'accepted prefix has a real legal active ID');
 check(injectedBusy,'one injected bridge BATCH_BUSY recovers through the actual product pump without another OS wake (native gate proven separately)');
 await until(()=>app.isInteractive(state.activeDocumentId!,app.getSnapshot().generation));check(true,'selected accepted-prefix real WK body is interactive');
 await app.flush();await report(cancelled?'cancel-passed':'session-passed',{activeDocumentId:state.activeDocumentId,order:state.order,documents:state.documents.length,cancelled});}
void run().catch(async cause=>{evidence.error=String(cause);try{await report('failed');}catch{console.error(cause);}});
