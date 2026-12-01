import assert from 'node:assert/strict';
import {remote} from 'webdriverio';
import {spawn} from 'node:child_process';
import {mkdtemp, mkdir, writeFile, readFile, stat, realpath} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
const target=process.env.FAST_FILE_NATIVE02_TARGET ?? path.join(os.tmpdir(),'fast-file-native02-target');
const built=path.join(target,'debug/bundle/macos/Fast File Native 02.app');
const evidence=path.resolve('test-results/native-02');
const temporary=await mkdtemp(path.join(os.tmpdir(),'fast-file-native02-desktop-'));
const installed=path.join(temporary,'Fast File Native 02.app');
const port=4487;
await mkdir(evidence,{recursive:true});
const result={date:new Date().toISOString(),platform:os.platform(),arch:os.arch(),release:os.release(),temporary,installed,checks:{},timings:{},limits:{finderUi:'unverified',dockDrag:'unverified',defaultAssociation:'unverified',productIntegration:'unverified',finalReleaseBudget:'unverified'}};
async function command(cmd,args) {
  return new Promise((resolve,reject)=>{const child=spawn(cmd,args,{stdio:['ignore','pipe','pipe']});let out='',err='';child.stdout.on('data',data=>out+=data);child.stderr.on('data',data=>err+=data);child.on('error',reject);child.on('exit',code=>code===0?resolve(out):reject(new Error(`${cmd}: ${code} ${err}`)));});
}
async function poll(fn, timeout=20000) {const start=Date.now();while(Date.now()-start<timeout){try{const value=await fn();if(value)return value;}catch{ /* Wait for the embedded server to become ready. */ }await new Promise(resolve=>setTimeout(resolve,100));}throw new Error('POLL_TIMEOUT');}
const cold=path.join(temporary,'冷启动 %25 😀.md');
await writeFile(cold,'\ufeffold\r\ncontent\rlast');
await command('/usr/bin/ditto',[built,installed]);
const plist=JSON.parse(await command('/usr/bin/plutil',['-convert','json','-o','-',path.join(installed,'Contents/Info.plist')]));
result.associations=plist.CFBundleDocumentTypes;
const ext=new Set(result.associations.flatMap(item=>item.CFBundleTypeExtensions??[]));
for(const name of ['pdf','md','markdown','html','htm','txt','text','log','ini','conf','cfg','properties','csv','tsv','yaml','yml','toml','json','xml','js','mjs','cjs','jsx','ts','mts','cts','tsx','css','py','pyi','go']) assert.ok(ext.has(name),name);
result.checks.associationPlist=true;
let browser,appPid;
const executable=await realpath(path.join(installed,'Contents/MacOS/fast-file'));
async function processSnapshot() {
 const text=await command('/bin/ps',['-axo','pid=,ppid=,rss=,command=']);
 const all=text.trim().split('\n').map(line=>{const m=line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/);return m?{pid:+m[1],ppid:+m[2],rssKiB:+m[3],command:m[4]}:null;}).filter(Boolean);
 const own=all.filter(p=>p.command===executable||p.command.startsWith(`${executable} `));
 if(own.length)appPid=own[0].pid;
 const ids=new Set(own.map(p=>p.pid));let previous;
 do{previous=ids.size;for(const p of all)if(ids.has(p.ppid))ids.add(p.pid);}while(ids.size>previous);
 return {processes:all.filter(p=>ids.has(p.pid)),rssKiB:all.filter(p=>ids.has(p.pid)).reduce((sum,p)=>sum+p.rssKiB,0),appProcessCount:own.length,webkitAttribution:'Descendants only; independently parented XPC WebContent/GPU processes are not included. Not a full product RSS budget.'};
}
try {
 await writeFile(path.join(evidence,'app-stderr.log'), '');
 const launched=performance.now();
 // Real LaunchServices open-file event, before the main WebView exists.
 await command('/usr/bin/open',['-n','--env',`TAURI_WEBDRIVER_PORT=${port}`, '--stderr',path.join(evidence,'app-stderr.log'),'-a',installed,cold]);
 await poll(async()=>{const response=await fetch(`http://127.0.0.1:${port}/status`);return response.ok;});
 await processSnapshot();
 browser=await remote({hostname:'127.0.0.1',port,path:'/',capabilities:{browserName:'tauri'},logLevel:'warn'});
 await browser.waitUntil(()=>browser.execute(()=>!!window.native02?.info().bridgeReady),{timeout:30000});
 result.timings.launchServicesToDriverAndBridgeReadyMs=performance.now()-launched;
 const call=async(name,args={})=>browser.executeAsync((name,args,done)=>window.native02.invoke(name,args).then(value=>done({value}),error=>done({nativeError:String(error)})),name,args).then(reply=>{if(reply.nativeError)throw new Error(`${name}: ${reply.nativeError}`);return reply.value;});
 const info=()=>browser.execute(()=>window.native02.info());
 await poll(async()=>(await info()).count===1);
 result.cold=await info(); result.checks.coldLaunchServices=result.cold.records[0].origin==='system';assert.ok(result.checks.coldLaunchServices);
 assert.equal(result.cold.bridgeHasTauri,false);
 const doc=result.cold.records[0].batch.successes[0].document;
 await browser.execute(id=>window.native02.markDirty(id),doc.id);
 const recordsBefore=(await info()).records.length;
 await command('/usr/bin/open',['-a',installed,cold]);
 await poll(async()=>(await info()).records.length>recordsBefore);
 assert.equal((await info()).count,1);
 const dirty=await browser.execute(id=>window.native02.document(id),doc.id);
 assert.equal(dirty.dirty,true);assert.equal(dirty.buffer,'unsaved prototype buffer'); result.checks.hotSameIdentityPreservesPrototypeBuffer=true;
 const next=path.join(temporary,'next.md'),bad=path.join(temporary,'bad.bin');await writeFile(next,'next');await writeFile(bad,'invalid');
 await command('/usr/bin/open',['-a',installed,next,bad]);
 await poll(async()=>(await info()).count===2);
 assert.ok((await info()).records.some(event=>event.batch.failures.length===1));result.checks.partialBatch=true;
 const windows=await browser.getWindowHandles();assert.equal(windows.length,1);result.checks.singleWindow=true;
 result.memoryBefore=await processSnapshot();assert.equal(result.memoryBefore.appProcessCount,1);
 const savePath=path.join(temporary,'save.md');await writeFile(savePath,'\ufeffold\r\ncontent\rlast');
 const batch=await call('native_test_register',{paths:[savePath]});const saveDoc=batch.successes[0].document;
 const lease=await call('begin_text_read',{documentId:saveDoc.id,registrationId:saveDoc.registrationId,generation:1});
 await call('retain_text_baseline',{documentId:saveDoc.id,registrationId:saveDoc.registrationId,baseVersion:lease.baseVersion});
 const read=await browser.executeAsync((token,size,done)=>window.native02.invoke('read_document_bytes',{readToken:token,offset:0,length:size}).then(bytes=>done(Array.from(new Uint8Array(bytes))),error=>done({nativeError:String(error)})),lease.readToken,lease.sizeBytes);
 assert.equal(createHash('sha256').update(Buffer.from(read)).digest('hex'),lease.disk.sha256);
 await call('end_document_read',{readToken:lease.readToken});
 const bytes=Buffer.from('\ufeffnew\r\n\tcontent\rlast');
 const request={documentId:saveDoc.id,registrationId:saveDoc.registrationId,saveOperationId:crypto.randomUUID(),bufferRevision:7,baseVersion:lease.baseVersion,byteLength:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),overwriteConflictToken:null};
 const started=await call('begin_document_save',{request});assert.equal(started.status,'pending');
 const raw=await browser.executeAsync((token,text,done)=>window.native02.invoke('write_document_save_chunk',new TextEncoder().encode(text),{headers:{'x-save-token':token,'x-save-offset':'0'}}).then(value=>done({value}),error=>done({nativeError:String(error)})),started.saveToken,bytes.toString());
 assert.equal(raw.value?.receivedBytes,bytes.length,JSON.stringify(raw));
 const saved=await call('commit_document_save',{saveToken:started.saveToken});assert.equal(saved.status,'committed');assert.equal(saved.bufferRevision,7);assert.deepEqual(await readFile(savePath),bytes);
 assert.equal((await call('get_document_save_result',{documentId:saveDoc.id,registrationId:saveDoc.registrationId,saveOperationId:request.saveOperationId})).status,'committed');
 result.checks.binarySnapshotAndSaveIpc=true;result.save=saved;
 // 5 MiB in sequential raw 1 MiB chunks, without a JSON number-array body.
 const largePath=path.join(temporary,'large.md');await writeFile(largePath,'initial');
 const largeDoc=(await call('native_test_register',{paths:[largePath]})).successes[0].document;
 const largeRead=await call('begin_text_read',{documentId:largeDoc.id,registrationId:largeDoc.registrationId,generation:2});
 const largeHash=createHash('sha256').update(Buffer.alloc(5*1024*1024,120)).digest('hex');
 const largeRequest={documentId:largeDoc.id,registrationId:largeDoc.registrationId,saveOperationId:crypto.randomUUID(),bufferRevision:8,baseVersion:largeRead.baseVersion,byteLength:5*1024*1024,sha256:largeHash,overwriteConflictToken:null};
 const largeStarted=await call('begin_document_save',{request:largeRequest});
 const at=performance.now();
 const largeUpload=await browser.executeAsync((token,done)=>{const chunk=new Uint8Array(1024*1024).fill(120);(async()=>{for(let i=0;i<5;i++)await window.native02.invoke('write_document_save_chunk',chunk,{headers:{'x-save-token':token,'x-save-offset':String(i*chunk.length)}});return window.native02.invoke('commit_document_save',{saveToken:token});})().then(value=>done({value}),error=>done({nativeError:String(error)}));},largeStarted.saveToken);
 assert.equal(largeUpload.value?.status,'committed',JSON.stringify(largeUpload));assert.equal((await stat(largePath)).size,5*1024*1024);assert.equal(createHash('sha256').update(await readFile(largePath)).digest('hex'),largeHash);
 result.timings.fiveMiBRawUploadAndCommitMs=performance.now()-at;result.checks.fiveMiBRaw=true;result.memoryAfter=await processSnapshot();
 await call('native_test_focus');
 await new Promise(resolve=>setTimeout(resolve,500));
 const enter=await browser.executeAsync(done=>window.native02.fullscreen(true).then(value=>done({value}),error=>done({nativeError:String(error)})));
 assert.equal(enter.value?.actual,true,JSON.stringify(enter));assert.equal((await call('get_reader_fullscreen_state')).actual,true);result.fullscreenEnter=enter;
 await browser.saveScreenshot(path.join(evidence,'fullscreen.png'));
 // Focus the opaque iframe, then deliver Escape through the native event system.
 await browser.execute(()=>window.native02.frameFocus());
 await poll(async()=>(await info()).frameFocused);
 const escapesBefore=(await info()).escapeCount;
 try {
   result.nativeEscape = await command('/usr/bin/swift',[path.resolve('tests/native-02/escape.swift'),String(appPid)]);
   result.limits.physicalKeyboard='Native CGEvent posted to this test process; manual physical keyboard still unverified';
 } catch {
   result.nativeEscape='Own-window NSEvent injected through feature-only IPC; Accessibility unavailable';
   result.limits.physicalKeyboard='unverified: AXIsProcessTrusted is false for the Swift helper';
   await call('native_test_html_escape');
 }
 await poll(async()=>!(await call('get_reader_fullscreen_state')).actual);
 const afterEscape=await info();
 result.escapeIntentCount=afterEscape.escapeCount-escapesBefore;
 assert.ok(result.escapeIntentCount<=1);result.checks.opaqueIframeSingleEscape=true;
 await poll(()=>browser.execute(()=>!document.body.classList.contains('reader-fullscreen')));
 await browser.execute(()=>window.postMessage({protocol:'fast-file-native02',action:'EXIT_FULLSCREEN',token:'forged',generation:1},'*'));
 await poll(async()=>(await info()).rejected>afterEscape.rejected);result.checks.forgedBridgeRejected=true;
 await browser.saveScreenshot(path.join(evidence,'normal.png'));
 result.final=await info();result.status='passed';
} catch(error) {result.status='failed';result.error=String(error);process.exitCode=1;console.error(error);}
finally {
 if(browser){try{await browser.deleteSession();}catch{ /* The isolated app may already have exited. */ }}
 if(appPid){try{process.kill(appPid,'SIGTERM');}catch{ /* The isolated app may already have exited. */ }}
 await writeFile(path.join(evidence,'desktop.json'),JSON.stringify(result,null,2));
 console.log(JSON.stringify({status:result.status,checks:result.checks,timings:result.timings,evidence},null,2));
}
