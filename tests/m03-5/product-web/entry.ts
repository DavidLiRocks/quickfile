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
let cancelNextBatch=false;
const textClient=createTextNativeClient(),active=createActiveDocumentClient(),bulk=createBulkOpenEntry(async<T>(command:string,args?:Record<string,unknown>):Promise<T>=>{
  const result=await invoke<T>(command,args);
  if(command==='ack_open_batch_segment'&&cancelNextBatch&&(result as BulkProgress).origin==='finder'&&(result as BulkProgress).totalInputs===1000){
    cancelNextBatch=false;
    return invoke<T>('cancel_open_batch',{request:{batchId:(result as BulkProgress).batchId,operationId:crypto.randomUUID()}});
  }
  return result;
});
const registry=new RendererRegistry();const source=nativeDocumentSource(nativeClient,error=>app.shell.showError(error));
const app=new AppController(document.querySelector<HTMLElement>('#app')!,nativeClient,registry,source,{bulk,
  editing:{textClient,desktop:desktopClient,activeClient:active}});
registerProductRenderers(registry,nativeClient,source,app.commands,context=>app.isRendererInteractive(context.documentId,context.generation),{showPdfControls:false});
const reporter=new TextSession({client:textClient,entryFor:id=>app.getSnapshot().documents.find(entry=>entry.id===id)});
const evidence:{stage:string;checks:string[];timeline:unknown[];error?:string;detail?:unknown}={stage:'boot',checks:[],timeline:[]};
const pause=(ms=25)=>new Promise(resolve=>setTimeout(resolve,ms));
async function until<T>(read:()=>T|Promise<T>,timeout=60000):Promise<NonNullable<T>>{const start=performance.now();while(performance.now()-start<timeout){const value=await read();if(value)return value as NonNullable<T>;await pause();}throw Error(`Timeout at ${evidence.stage}`);}
function check(condition:unknown,message:string){if(!condition)throw Error(message);evidence.checks.push(message);}
const entry=(name:string)=>app.getSnapshot().documents.find(doc=>doc.displayName===name);
async function report(stage:string,detail?:unknown){
  evidence.stage=stage;evidence.detail=detail;evidence.timeline.push({stage,ms:performance.now(),at:new Date().toISOString()});
  const document=await until(()=>entry('probe-result.json'));await reporter.ensure(document,app.getSnapshot().generation);
  const current=reporter.buffers.get(document.id);const changed=reporter.buffers.apply(document.id,{changes:{from:0,to:current.state.doc.length,insert:JSON.stringify(evidence,null,2)}});
  if(!changed.accepted||(await reporter.save(document.id)).status!=='committed')throw Error('Reporter native save failed');
}
async function run(){
  await invoke('show_main_window',{theme:'light'});await app.initialize();
  await until(()=>app.getSnapshot().documents.length===1001);
  const pending=await desktopClient.listPendingOpenEvents();
  const restored=pending.bulkBatches?.find(batch=>batch.origin==='session');
  if(restored){
    check(restored.totalInputs===1001&&restored.status==='completed'&&restored.acceptedCount===1001,'actual restarted app restores 1001 metadata entries through native session bulk ACK');
    check(app.getSnapshot().documents.every(doc=>!doc.registrationPending&&!!doc.registrationId&&!!doc.fileRef),'all restored owners publish only after native ACK');
    const selected=entry('sample-0000.md')!;
    check(app.getSnapshot().activeDocumentId===selected.id,'session batch preserves the original active document');
    await until(()=>app.isInteractive(selected.id,app.getSnapshot().generation));
    check(globalThis.document.querySelector('.qf-md-preview')?.textContent?.includes('DIRTY-BULK'),'restarted real WK body contains the actual saved dirty bytes');
    const resultDocument=entry('probe-result.json')!;await reporter.ensure(resultDocument,app.getSnapshot().generation);
    const prior=JSON.parse(reporter.buffers.get(resultDocument.id).state.doc.toString());
    check(JSON.stringify(prior.detail.order)===JSON.stringify(app.getSnapshot().order),'metadata restore retains exact library order rather than active-first registration order');
    check(globalThis.document.querySelectorAll('[data-document-id]').length<=200,'restarted 1001 library keeps bounded actual DOM rows');
    await app.flush();await report('session-passed',{restored,documents:app.getSnapshot().documents.length,order:app.getSnapshot().order});return;
  }
  const cold=pending.bulkBatches?.find(batch=>batch.totalInputs===1001);
  check(cold?.status==='completed'&&cold.acceptedCount===1001&&cold.failedCount===0,'real Finder/open-events 1001 paths crossed native <=256 segments and ACKed completely');
  check(!!cold?.timing.clockId&&!!cold.timing.startedNs,'native received-intent clock retained through startup and migration');
  check(app.getSnapshot().order.readingIds.length===1001,'actual Store has every accepted input');
  const rows=globalThis.document.querySelectorAll('[data-document-id]').length;check(rows<=200,'actual Shell row DOM remains bounded at 1001 entries');
  const document=entry('sample-0000.md')!;check(document,'cold source metadata present');
  await app.activate(document.id);await until(()=>app.isInteractive(document.id,app.getSnapshot().generation));
  check(document.id===app.getSnapshot().activeDocumentId&&globalThis.document.querySelector('.qf-md-preview')?.textContent?.includes('Bulk source 0'),'actual active Markdown body is readable after native batch');
  const owner=document.registrationId!,buffers=app.editing!.session.buffers;
  buffers.apply(document.id,{changes:{from:buffers.get(document.id).state.doc.length,insert:'\nDIRTY-BULK'}});
  const draft=buffers.get(document.id).state.doc.toString(),base=buffers.get(document.id).baseVersion;
  await report('await-duplicate',{cold,rows,owner,base});
  await until(async()=>{const batches=(await desktopClient.listPendingOpenEvents()).bulkBatches??[];return batches.filter(batch=>batch.totalInputs===1001&&batch.status==='completed').length===2;});
  check(!globalThis.document.querySelector('.bulk-progress'),'import status bar is absent');
  check(app.getSnapshot().documents.length===1001,'warm duplicate OS-open does not duplicate library');
  check(entry('sample-0000.md')?.registrationId===owner,'duplicate ACK preserves exact existing registration');
  check(buffers.get(document.id).baseVersion===base&&buffers.get(document.id).dirty&&buffers.get(document.id).state.doc.toString()===draft,'warm duplicate preserves actual dirty editor text and baseline');
  check((await app.editing!.save(document.id)).status==='committed','same existing dirty owner still saves through real native protocol');
  await app.activate(document.id);await until(()=>app.isInteractive(document.id,app.getSnapshot().generation));
  // Diagnostic native cancellation after the first committed prefix, without a UI button.
  cancelNextBatch=true;
  await report('await-cancel');
  const cancelled=await until(async()=>{const batches=(await desktopClient.listPendingOpenEvents()).bulkBatches??[];return batches.find(batch=>batch.totalInputs===1000&&batch.status==='cancelled');});
  check(cancelled.acceptedCount<1000,'actual protocol cancel stops a not-yet-accepted suffix');
  check(app.getSnapshot().activeDocumentId===document.id,'protocol cancel after the first ACK retains explicit active source for restart');
  await app.flush();await report('passed',{cold,cancelled,documents:app.getSnapshot().documents.length,domRows:globalThis.document.querySelectorAll('[data-document-id]').length,order:app.getSnapshot().order});
}
void run().catch(async cause=>{evidence.error=String(cause);try{await report('failed');}catch{console.error(cause);}});
