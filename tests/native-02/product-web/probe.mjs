// Bundled only into the isolated default-feature runtime probe, never product dist.
import {invoke} from '@tauri-apps/api/core';
import {listen} from '@tauri-apps/api/event';
const report = {checks:{}, rejected:{}, fullscreenEvents:[], stage:'starting'};
const show = () => document.querySelector('#result').textContent=JSON.stringify(report,null,2);
const check=(name,value)=>{if(!value)throw new Error(name);report.checks[name]=true;show();};
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),byte=>byte.toString(16).padStart(2,'0')).join('');
const binding=doc=>({documentId:doc.id,registrationId:doc.registrationId});
async function rejected(name,args={}) {
  try {await invoke(name,args);} catch(error) {report.rejected[name]=String(error);return String(error);}
  throw new Error(`Unexpectedly allowed: ${name}`);
}
async function snapshot(doc) {
  const lease=await invoke('begin_text_read',{...binding(doc),generation:1});
  const bytes=await invoke('read_document_bytes',{readToken:lease.readToken,offset:0,length:lease.sizeBytes});
  check('binarySnapshot',bytes instanceof ArrayBuffer && await hash(bytes)===lease.disk.sha256);
  await invoke('retain_text_baseline',{...binding(doc),baseVersion:lease.baseVersion});
  await invoke('end_document_read',{readToken:lease.readToken});
  return lease;
}
async function begin(doc,baseVersion,text,revision) {
  const bytes=new TextEncoder().encode(text);
  const request={...binding(doc),saveOperationId:crypto.randomUUID(),bufferRevision:revision,baseVersion,byteLength:bytes.length,sha256:await hash(bytes),overwriteConflictToken:null};
  const pending=await invoke('begin_document_save',{request});
  if(pending.status!=='pending')throw new Error(JSON.stringify(pending));
  await invoke('write_document_save_chunk',bytes,{headers:{'x-save-token':pending.saveToken,'x-save-offset':'0'}});
  return {request,token:pending.saveToken};
}
async function commit(attempt) {
  const result=await invoke('commit_document_save',{saveToken:attempt.token});
  if(result.status!=='committed')throw new Error(JSON.stringify(result));
  return result;
}
let reportDoc;
async function writeReport(stage) {
  report.stage=stage;show();
  const lease=await snapshot(reportDoc);
  const saved=await commit(await begin(reportDoc,lease.baseVersion,JSON.stringify(report,null,2),1));
  await invoke('release_text_baseline',{...binding(reportDoc),baseVersion:saved.baseVersion});
}
async function opens(predicate) {
  for(let i=0;i<300;i++) {
    const pending=await invoke('list_pending_open_events');
    if(predicate(pending.events))return pending.events;
    await delay(100);
  }
  throw new Error('Open queue timeout');
}
async function nextRegistration(doc) {
  const events=await opens(events=>events.some(event=>event.batch.successes.some(item=>item.document.id===doc.id && item.document.registrationId!==doc.registrationId)));
  const next=events.flatMap(event=>event.batch.successes).find(item=>item.document.id===doc.id).document;
  for(const event of events)await invoke('ack_open_event',{eventId:event.eventId,accepted:true});
  return next;
}
async function run() {
  check('globalTauriAbsent',window.__TAURI__===undefined);
  const cold=await opens(events=>events.flatMap(event=>event.batch.successes).some(item=>item.document.displayName==='report.json'));
  const docs=cold.flatMap(event=>event.batch.successes).map(item=>item.document);
  let source=docs.find(doc=>doc.displayName==='source.md');
  reportDoc=docs.find(doc=>doc.displayName==='report.json');
  check('coldSystemOpen',!!source && cold.every(event=>event.origin==='system'));
  for(const event of cold)await invoke('ack_open_event',{eventId:event.eventId,accepted:true});
  const frame=document.createElement('iframe');frame.sandbox='allow-scripts';
  const isolated=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('Isolated iframe probe timed out')),5000);
    const handler=event=>{
      if(event.source!==frame.contentWindow || event.data?.protocol!=='product-ipc-probe')return;
      clearTimeout(timer);window.removeEventListener('message',handler);resolve(event.data);
    };
    window.addEventListener('message',handler);
  });
  const nonce=crypto.randomUUID();
  frame.srcdoc=`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'none'; object-src 'none'; base-uri 'none'"><script nonce="${nonce}" src="tauri://localhost/child.js"></script>`;
  document.body.append(frame);
  const child=await isolated;frame.remove();
  report.isolatedFrame=child;check('isolatedFrameDenied',!child.allowed);
  await listen('quickfile:reader-fullscreen-state',event=>report.fullscreenEvents.push(event.payload));
  let closeRequests=0;
  await listen('quickfile:close-requested',event=>{
    (async()=>{
      check('closeGateRequested',typeof event.payload==='string' && !!event.payload);
      if(++closeRequests===1) {
        await invoke('finish_close',{requestId:event.payload,exit:false});
        await writeReport('close-cancelled');
      } else {
        await writeReport('exit-approved');
        await invoke('finish_close',{requestId:event.payload,exit:true});
      }
    })().catch(error=>{report.closeError=String(error);show();});
  });
  for(const command of ['native_test_register','native_test_request_close','native_test_focus','native_test_html_escape','preflight_samples']) {
    const error=await rejected(command,command==='native_test_register'?{paths:[source.displayPath]}:{});
    check(`${command}NotRegistered`,error.includes('not found'));
  }
  const emitError=await rejected('plugin:event|emit',{event:'quickfile:command',payload:{command:'save',operationId:'forged'}});
  check('rendererCannotEmitNativeIntent',/not allowed|denied|not permitted/i.test(emitError));
  await rejected('finish_close',{requestId:crypto.randomUUID(),exit:false});
  const read=await snapshot(source);
  const scope=await invoke('open_document_resources',{...binding(source),generation:1});
  const resource=await invoke('resolve_resource',{readToken:scope.resourceScopeToken,relativeUrl:'image.png',baseResourceId:null});
  const first=await begin(source,read.baseVersion,'\ufeffruntime first\r\n\tline\rlast',7);
  await rejected('write_document_save_chunk',{saveToken:first.token,offset:0,bytes:[0]});
  const saved=await commit(first);
  check('atomicSave',saved.bufferRevision===7);
  const image=await invoke('read_resource_bytes',{resourceToken:resource.resourceToken,offset:0,length:resource.sizeBytes});
  check('resourcesSurviveSave',image instanceof ArrayBuffer && image.byteLength>8);
  check('saveQueryCommitted',(await invoke('get_document_save_result',{...binding(source),saveOperationId:first.request.saveOperationId})).status==='committed');
  const initial=await invoke('get_reader_fullscreen_state');
  check('fullscreenQuery',initial.confirmed && !initial.actual);
  for(const target of [true,false]) {
    const state=await invoke('set_reader_fullscreen',{operationId:crypto.randomUUID(),fullscreen:target});
    check(target?'fullscreenEntered':'fullscreenExited',state.confirmed && state.actual===target);
  }
  check('fullscreenAbsoluteEvents',report.fullscreenEvents.some(event=>event.actual) && report.fullscreenEvents.some(event=>!event.actual));
  const pre=await snapshot(source);
  const revoked=await begin(source,pre.baseVersion,'revoked draft',8);
  await writeReport('ready-for-register');
  const previous=source;
  source=await nextRegistration(source);
  const rejectedCommit=await invoke('commit_document_save',{saveToken:revoked.token});
  check('registrationBeforeCommitDeterminate',rejectedCommit.status==='failed' && rejectedCommit.error.code==='REGISTRATION_EXPIRED');
  check('revokedQueryDeterminate',(await invoke('get_document_save_result',{...binding(previous),saveOperationId:revoked.request.saveOperationId})).status==='failed');
  await invoke('transfer_text_baseline',{...binding(source),previousRegistrationId:previous.registrationId,baseVersion:pre.baseVersion});
  await invoke('release_text_baseline',{...binding(previous),baseVersion:pre.baseVersion});
  const finalText='\ufeffruntime final\r\n\tline\rlast';
  const finalAttempt=await begin(source,pre.baseVersion,finalText,9);
  const finalSaved=await commit(finalAttempt);
  await writeReport('ready-after-commit');
  const initiator=source;
  source=await nextRegistration(source);
  const queried=await invoke('get_document_save_result',{...binding(initiator),saveOperationId:finalAttempt.request.saveOperationId});
  check('registrationAfterCommitPreservesAck',queried.status==='committed' && queried.baseVersion===finalSaved.baseVersion);
  await invoke('transfer_text_baseline',{...binding(source),previousRegistrationId:initiator.registrationId,baseVersion:queried.baseVersion});
  await invoke('release_text_baseline',{...binding(initiator),baseVersion:queried.baseVersion});
  await invoke('release_text_baseline',{...binding(source),baseVersion:queried.baseVersion});
  await invoke('close_document_resources',{resourceScopeToken:scope.resourceScopeToken});
  await writeReport('passed');
}
run().catch(async error=>{report.error=String(error);report.stage='failed';show();if(reportDoc)try{await writeReport('failed');}catch{ /* DOM retains the failure when report writing also fails. */ }});
