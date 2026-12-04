// Fixed same-installed-candidate resource controls. External OS-open/FS inputs
// only; the default-disabled run has no DOM/paint proof and cannot pass timing.
import {spawn} from 'node:child_process';
import {readFile,writeFile,mkdir,mkdtemp,realpath,chmod,open} from 'node:fs/promises';
import {tmpdir,homedir} from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {acquireCandidateLock} from './candidate-lock.mjs';
import {nativeIdleEvidence} from './native-idle-evidence.mjs';
import {R30_POLICY,intentEnvelope,freezeControl,classifyRound} from './r30-oracle.mjs';
import {pairedHeap} from './paired-heap.mjs';
const [receipt,preparedFile,mode,diagnostic]=process.argv.slice(2);
if(!receipt||!preparedFile||!['ab','ab-enabled','md-return','md-r30','serial200','serial200-native'].includes(mode))throw Error('ordinary-memory-control CANDIDATE PREPARED_SESSION ab|ab-enabled|md-return|md-r30|serial200|serial200-native');
const r30Mode=mode==='md-r30';
const pairedHeapMode=diagnostic==='paired-heap';
if(diagnostic&&(!pairedHeapMode||!r30Mode))throw Error('Paired heap is limited to the fixed md-r30 diagnostic');
const nativeOnly=mode==='serial200-native',serialMode=mode.startsWith('serial200');
const profileMode=process.env.QF_M03_5_NATIVE_EVIDENCE==='1';
if(profileMode&&mode!=='md-return')throw Error('Native evidence is limited to md-return');
const hash=x=>createHash('sha256').update(x).digest('hex'),candidate=JSON.parse(await readFile(receipt));
if(!candidate.identifier?.startsWith('dev.quickfile.m03-5-perf.')||candidate.buildMode!=='release')throw Error('Dedicated ordinary release required');
const app=await realpath(candidate.installedApp),exe=await realpath(path.join(app,'Contents/MacOS/quickfile'));
if(hash(await readFile(exe))!==candidate.executableSha256)throw Error('Exact installed executable mismatch');
const dataRoot=path.join(homedir(),'Library/Application Support',candidate.identifier);await mkdir(dataRoot,{recursive:true,mode:0o700});const lease=await acquireCandidateLock(dataRoot,candidate);
const out=path.resolve('docs/0.3/implementation/m03-5-attachments',new Date().toISOString().replaceAll(/[:.]/g,'-')+'-ordinary-memory-'+mode);
await mkdir(out);const commands=[],attempts=[],resources=[],traces=[],errors=[],commandChildren=new Set();
const boundedMode=profileMode||r30Mode,profileAbort=boundedMode?new AbortController():null;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const workPause=ms=>!profileAbort?pause(ms):new Promise((resolve,reject)=>{const signal=profileAbort.signal;if(signal.aborted){reject(signal.reason);return;}const finish=()=>{signal.removeEventListener('abort',abort);resolve();},timer=setTimeout(finish,ms),abort=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);reject(signal.reason);};signal.addEventListener('abort',abort,{once:true});});
async function command(binary,args,record=true){return new Promise((resolve,reject)=>{
 const child=spawn(binary,args,{stdio:['ignore','pipe','pipe'],...(boundedMode?{timeout:8000}: {})});commandChildren.add(child);let stdout='',stderr='';child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);
 child.once('error',error=>{commandChildren.delete(child);reject(error);});child.once('close',code=>{commandChildren.delete(child);if(record)commands.push({binary,args,code,stdout,stderr});if(code===0)resolve(stdout);else reject(Error(`${binary}:${code}:${stderr}`));});
});}
async function owned(){return(await command('/bin/ps',['-axo','pid=,comm='],false)).split('\n').map(s=>s.trim().match(/^(\d+)\s+(.+)$/)).filter(r=>r?.[2]===exe).map(r=>Number(r[1]));}
async function until(read,ms=15000,cleanup=false){const start=Date.now();while(Date.now()-start<ms){if(!cleanup&&profileAbort?.signal.aborted)throw profileAbort.signal.reason;const r=await read();if(r)return r;await pause(25);}throw Error('endpoint timeout');}
const helper='/private/tmp/quickfile-m03-5-os-open',coalition=path.join(out,'coalition');
let pid=null,traceRoot=null,phase='setup',sampling=false,sampleTask,guard,guardExit,deadline,serial=0,enabled=false,evidence,profileWorkTimer;
let r30Window=null,r30PeakNextNs=0n,heapPair;
const abortProfile=reason=>{if(!profileAbort||profileAbort.signal.aborted)return;profileAbort.abort(reason instanceof Error?reason:Error(String(reason)));sampling=false;for(const child of commandChildren)child.kill('SIGTERM');};
const profileSignal=()=>abortProfile(Error('Diagnostic driver interrupted'));
if(boundedMode){process.once('SIGTERM',profileSignal);process.once('SIGINT',profileSignal);profileWorkTimer=setTimeout(()=>abortProfile(Error('Diagnostic work deadline270s;cleanup reserved within300s')),270000);}
const save=(name,data)=>writeFile(path.join(out,name),JSON.stringify(data,null,2)+'\n',{flag:'wx'});
async function trace(){if(!enabled||!pid)return[];try{return(await readFile(path.join(traceRoot,`trace-${pid}.jsonl`),'utf8')).split('\n').slice(0,-1).filter(Boolean).map(s=>JSON.parse(s));}catch(error){if(error.code==='ENOENT')return[];throw error;}}
function fdCounts(text){const result={};let current;for(const line of text.split('\n')){if(/^p\d+$/.test(line)){current=line.slice(1);result[current]=0;}else if(current&&/^f\d+/.test(line))result[current]++;}return result;}
const resourceFile=await open(path.join(out,'resources.jsonl'),'wx'),actionFile=await open(path.join(out,'actions.jsonl'),'wx');
async function mach(){const stamp=JSON.parse(await command(coalition,['--clock'],false));if(stamp.clock!=='mach-absolute'||!/^\d+$/.test(stamp.ns))throw Error('Mach clock unavailable');return BigInt(stamp.ns);}
async function heapSnapshot(){
 const readStartMachNs=String(await mach()),first=JSON.parse(await command(coalition,[String(pid)],false)),nativeState=JSON.parse(await command(helper,[app,'--state'],false)),rows=await trace(),second=JSON.parse(await command(coalition,[String(pid)],false)),readCompleteMachNs=String(await mach());
 return {rootPid:pid,rootExe:exe,identifier:candidate.identifier,readStartMachNs,readCompleteMachNs,first,second,nativeState,body:rows.findLast(r=>r.observation.event==='body-interactive'),counter:rows.findLast(r=>r.observation.event==='resource-counters')};
}
async function waitMach(target){while(true){if(profileAbort?.signal.aborted)throw profileAbort.signal.reason;const left=BigInt(target)-await mach();if(left<=0n)return;await workPause(Math.min(1000,Number(left)/1e6));}}
async function sample(){while(sampling){const at=new Date().toISOString(),start=process.hrtime.bigint(),scope=phase;
 let readStart;
 try{
  if(r30Mode)readStart=await mach();
  const first=JSON.parse(await command(coalition,[String(pid)],false)),fd=fdCounts(await command('/usr/sbin/lsof',['-nP','-p',first.members.map(m=>m.pid).join(','),'-Fpf'],false));
  const second=JSON.parse(await command(coalition,[String(pid)],false)),set=x=>JSON.stringify(x.members.map(m=>[m.pid,m.startNs]).sort());
  const rows=await trace(),last=rows.findLast(r=>r.observation.event==='resource-counters'),body=rows.findLast(r=>r.observation.event==='body-interactive');
  const nativeState=boundedMode?JSON.parse(await command(helper,[app,'--state'],false)):null;
  const row={phase:scope,pid,enabled,at,observerStartNs:start.toString(),observerMs:Number(process.hrtime.bigint()-start)/1e6,result:first,fd,fdSetStable:set(first)===set(second),counter:last??null,body:body??null,ownership:'all rawcoalition members retained;exclusive roles unverified',...(boundedMode?{diagnosticToolWindow:heapPair?.activeWindow??evidence?.activeWindow??null,nativeState}: {})};
  if(r30Mode){
   const b=body?.observation.data,c=last?.observation.data,finished=await mach(),p=rows.findLast(r=>r.observation.event==='bulk-progress')?.observation.data;
   const focused=nativeState.frontmostBundleIdentifier===candidate.identifier&&nativeState.ownedApplications.some(a=>a.pid===pid&&a.active&&!a.hidden);
   const contextKey=b?JSON.stringify([b.documentId,b.registrationId,b.contentVersion,b.bufferRevision,b.bodySha256]):null;
   const valid=!!(b&&c&&row.fdSetStable&&first.rootStartNs===second.rootStartNs&&!first.memberReadErrors&&!second.memberReadErrors&&first.observerSeparateCoalition&&focused&&b.visible&&b.focused&&b.readable&&b.interactive&&b.registrationId&&Number.isSafeInteger(b.bufferRevision)&&c.visible&&c.focused&&c.activeDocumentId===b.documentId&&c.contentVersion===b.contentVersion&&last.clockId===body.clockId&&finished>=BigInt(last.machAbsoluteNs)&&finished-BigInt(last.machAbsoluteNs)<=2500000000n&&p?.progress.status==='completed'&&p.publishedThrough>=0);
   const peakGrid=readStart>=r30PeakNextNs;if(peakGrid){if(!r30PeakNextNs)r30PeakNextNs=readStart;do{r30PeakNextNs+=1000000000n;}while(r30PeakNextNs<=readStart);}
   const previous=resources.at(-1),sampleGapNs=previous?.readCompleteMachNs?finished-BigInt(previous.readCompleteMachNs):null;
   Object.assign(row,{readStartMachNs:String(readStart),readCompleteMachNs:String(finished),sampleGapNs:sampleGapNs===null?null:String(sampleGapNs),clock:'mach-absolute',nativeClockId:last?.clockId??null,contextKey,epochKey:JSON.stringify([first.rootPid,first.rootStartNs,first.resourceCoalition,set(first)]),valid:valid&&(sampleGapNs===null||sampleGapNs<=BigInt(R30_POLICY.maxSampleGapNs)),peakGrid,privateCacheCounts:'unverified',pendingCleanup:'unverified'});
  }
  resources.push(row);await resourceFile.write(JSON.stringify(row)+'\n');await resourceFile.sync();evidence?.observe(row);
  if(boundedMode&&scope!=='launch'&&(nativeState.frontmostBundleIdentifier!==candidate.identifier||!nativeState.ownedApplications.some(a=>a.pid===pid&&a.active&&!a.hidden)))abortProfile(Error('Diagnostic actual native focus/visibility lost'));
 }catch(error){const row={phase:scope,pid,enabled,at,observerStartNs:start.toString(),error:String(error)};resources.push(row);await resourceFile.write(JSON.stringify(row)+'\n');await resourceFile.sync();if(r30Mode)abortProfile(error);}
 const highRate=r30Mode&&readStart!==undefined&&r30Window&&readStart>=BigInt(r30Window.highRateStartNs)-1000000000n&&readStart<=BigInt(r30Window.safeEndNs);
 await pause(r30Mode?Math.max(0,(highRate?250:1000)-Number(process.hrtime.bigint()-start)/1e6):1000);
}}
async function paths(files){const file=path.join(out,`urls-${serial++}.json`);await writeFile(file,JSON.stringify(files),{flag:'wx'});return JSON.parse(await command(helper,[app,file]));}
async function start(session,observe,reset=true){
 if((await owned()).length)throw Error('Candidate must be stopped before session preparation');
 enabled=observe;const bytes=Buffer.from(JSON.stringify(session));if(reset)await writeFile(path.join(dataRoot,'session-v2.json'),bytes);else if(JSON.stringify(JSON.parse(await readFile(path.join(dataRoot,'session-v2.json'))))!==JSON.stringify(session))throw Error('Persisted restart session changed before launch');await writeFile(path.join(out,`session-${serial++}.json`),bytes,{flag:'wx'});
 traceRoot=observe?await realpath(await mkdtemp(path.join(tmpdir(),'quickfile-m03-5-observe-'))):null;if(traceRoot)await chmod(traceRoot,0o700);
 await command('/usr/bin/open',['-n','-a',app,...(observe?['--args','--quickfile-observe-root',traceRoot]:[])]);pid=await until(async()=>{const rows=await owned();if(rows.length>1)throw Error('Multiple owned app processes');return rows[0];});
 phase='launch';sampling=true;sampleTask=sample();const activation=await paths([]);
 const readiness=observe?await until(async()=>(await trace()).find(r=>nativeOnly?r.observation.event==='resource-counters'&&r.observation.data.activeDocumentId===session.activeDocumentId&&!!r.observation.data.contentVersion:r.observation.event==='app-ready'&&r.observation.data.visible&&r.observation.data.focused),30000):null;
 return{pid,traceRoot,activation,readiness,disabledReadiness:'unverified;no observer/DOM endpoint in default-disabled product'};
}
async function stop(){
 if(!pid)return;
 sampling=false;await sampleTask;
 if(!(await owned()).includes(pid))throw Error('Owned process changed before cleanup');
 if(enabled){const file=`trace-${pid}.jsonl`,rows=await trace(),bytes=Buffer.from(rows.map(r=>JSON.stringify(r)).join('\n')+'\n');await writeFile(path.join(out,file),bytes,{flag:'wx'});traces.push({pid,path:file,sha256:hash(bytes)});}
 const target=pid;try{const request=JSON.parse(await command(helper,[app,'--terminate']));if(!request.terminationRequested)throw Error('Normal quit rejected');await until(async()=>!(await owned()).includes(target),15000,true);}
 catch(error){errors.push({phase:'normal-quit',pid:target,error:String(error)});if((await owned()).includes(target))process.kill(target,'SIGTERM');await until(async()=>!(await owned()).includes(target),5000,true);}
 if(enabled){const file=`trace-final-${target}.jsonl`,bytes=await readFile(path.join(traceRoot,`trace-${target}.jsonl`));await writeFile(path.join(out,file),bytes,{flag:'wx'});traces.push({pid:target,path:file,sha256:hash(bytes),scope:'exact original bytes including normal quit/flush, read after process exit'});}
 pid=null;
}
function select(source,documents){const ids=new Set(documents.map(d=>d.id)),pinned=documents.slice(0,Math.max(1,Math.floor(documents.length/10))).map(d=>d.id),fixed=new Set(pinned);
 return{...source,revision:1,documents:documents.map((d,i)=>({...d,group:fixed.has(d.id)?'pinned':'reading',pinnedAt:fixed.has(d.id)?1:null,pinOrder:fixed.has(d.id)?i+1:null})),order:{pinnedIds:pinned,readingIds:documents.filter(d=>!fixed.has(d.id)).map(d=>d.id)},activeDocumentId:ids.has(source.activeDocumentId)?source.activeDocumentId:documents[0]?.id??null};}
const isBody=(row,doc,sha)=>row.observation.event==='body-interactive'&&row.observation.data.documentId===doc.id&&row.observation.data.bodySha256===sha&&row.observation.data.visible&&row.observation.data.focused&&row.observation.data.readable&&row.observation.data.interactive&&!row.observation.data.placeholder;
try{
 if(profileMode){const probe=await realpath(process.env.QF_M03_5_EVIDENCE_HELPER??'');if(hash(await readFile(probe))!==process.env.QF_M03_5_EVIDENCE_HELPER_SHA256)throw Error('Readonly helper SHA mismatch');evidence=nativeIdleEvidence({out,helper:probe,readCoalition:async()=>JSON.parse(await command(coalition,[String(pid)],false)),fail:abortProfile});await save('diagnostic-config.json',{helper:probe,helperSha256:process.env.QF_M03_5_EVIDENCE_HELPER_SHA256,totalBoundSeconds:300,workBoundSeconds:270,bundles:2,thresholdBytes:16*1024*1024,scope:'instrumented diagnostic only;not normalPERFsamples'});}
 await command('/usr/bin/clang',['-O2','tests/acceptance/performance/coalition.c','-o',coalition]);
 const consoleState=JSON.parse(await command(helper,[app,'--state']));await save('console-before.json',consoleState);
 if(!nativeOnly&&consoleState.frontmostBundleIdentifier==='com.apple.loginwindow')throw Error('environment-blocked-loginwindow;do not run hidden body controls');
 const guardSeconds=boundedMode?300:2400,guardArguments=[...(!nativeOnly?['-d']:[]),'-i',...(!nativeOnly&&process.env.QF_M03_5_USER_ACTIVE!=='0'?['-u']:[]),'-t',String(guardSeconds),'-w',String(process.pid)];
 guard=spawn('/usr/bin/caffeinate',guardArguments,{stdio:'ignore'});guardExit=new Promise(resolve=>guard.once('close',(code,signal)=>resolve({code,signal})));deadline=setTimeout(()=>guard.kill('SIGTERM'),guardSeconds*1000);deadline.unref();
 await save('power-assertion.json',{guardPid:guard.pid,driverPid:process.pid,arguments:guardArguments,readback:await command('/usr/bin/pmset',['-g','assertions'])});
 const sourceBytes=await readFile(preparedFile),source=JSON.parse(sourceBytes);if(source.documents.length!==1000)throw Error('Exactly frozen1000source session required');
 await save('inputs.json',{candidateReceipt:receipt,candidateReceiptSha256:hash(await readFile(receipt)),candidate,preparedSession:preparedFile,preparedSessionSha256:hash(sourceBytes),mode,layer:r30Mode?'nonofficial-budget-failed-release-profile;fixedconditionalR30curve;officialGate-not-run':'actualsameordinaryinstalledrelease;fixedexternalresourcecontrol,notnormal20/fullPERFacceptance'});
 if(r30Mode){
  if(candidate.layer!=='nonofficial-budget-failed-release-profile'||candidate.officialGate!=='not-run'||candidate.shellBudget.pass!==false)throw Error('Exact budget-failed diagnostic layer required');
  const seed='docs/0.3/implementation/m03-5-attachments/2026-12-03T09-47-01-468Z-ordinary-memory-md-return',inputs=[];
  for(const name of ['identity-salt-v1','settings-v1.json']){const bytes=await readFile(path.join(seed,'fixture-'+name));let reused=false;try{if(!(await readFile(path.join(dataRoot,name))).equals(bytes))throw Error('Existing dedicated fixture identity/settings mismatch');reused=true;}catch(error){if(error.code!=='ENOENT')throw error;await writeFile(path.join(dataRoot,name),bytes,{flag:'wx',mode:0o600});}inputs.push({name,bytes:bytes.length,sha256:hash(bytes),reusedExactExisting:reused});await writeFile(path.join(out,'fixture-'+name),bytes,{flag:'wx'});}
  await save('r30-fixed-config.json',{...R30_POLICY,seed,seedInputs:inputs,pairedHeap:pairedHeapMode,order:[...Array.from({length:19},(_,i)=>i+1),0],baseline:'one frozen reference only;control drift stops, never reset',ownership:'rawcoalition unknown retained;formal attribution unverified',scope:pairedHeapMode?'instrumented heap-pair diagnostic;tool pause may alter subsequent memory;not ordinaryPERF/RSS acceptance':'three-round conditional curve;not fullPERF/peakpass;ordinary privatecache/pendingcleanup counts unknown'});
  if(pairedHeapMode)heapPair=pairedHeap({out,readSnapshot:heapSnapshot,children:commandChildren,signal:profileAbort.signal});
 }
 if(process.env.QF_M03_5_TEST_IDENTITY_FROM){
  const seed=await realpath(process.env.QF_M03_5_TEST_IDENTITY_FROM);if(!path.basename(seed).startsWith('dev.quickfile.m03-5-perf.')||seed===dataRoot||(await owned()).length)throw Error('Unsafe fixture identity seed');
  const inputs=[];for(const name of ['identity-salt-v1','settings-v1.json']){const bytes=await readFile(path.join(seed,name));await writeFile(path.join(dataRoot,name),bytes,{flag:'wx',mode:0o600});inputs.push({name,bytes:bytes.length,sha256:hash(bytes)});await writeFile(path.join(out,'fixture-'+name),bytes,{flag:'wx'});}
  await save('fixture-identity-seed.json',{source:seed,scope:'Only prior dedicated test-candidate identity/settings, plus immutable prepared1000session; no production appdata/migration marker copied; allows exact original IDs/path/body reproduction',inputs});
 }
 for(const rel of ['tests/m03-5/ordinary-memory-control.mjs','tests/m03-5/candidate-lock.mjs','tests/m03-5/os-open.swift','tests/acceptance/performance/coalition.c',...(r30Mode?['tests/m03-5/r30-oracle.mjs','tests/m03-5/run-idle-evidence.mjs']:[]),...(pairedHeapMode?['tests/m03-5/paired-heap.mjs']:[]),...(profileMode?['tests/m03-5/native-idle-evidence.mjs','tests/m03-5/native-process-evidence.c']:[])]){const dest=path.join(out,'driver-inputs',rel);await mkdir(path.dirname(dest),{recursive:true});await writeFile(dest,await readFile(rel),{flag:'wx'});}
 if(mode==='ab'||mode==='ab-enabled')for(const count of [0,20,1000])for(const observe of mode==='ab-enabled'?[true]:[false,true]){
  const session=count?select(source,source.documents.slice(0,count)):{...source,revision:1,activeDocumentId:null,documents:[],order:{pinnedIds:[],readingIds:[]}};
  const attempt={id:randomUUID(),count,enabled:observe,startedAt:new Date().toISOString(),status:'running'};attempts.push(attempt);
  try{Object.assign(attempt,await start(session,observe));if(observe&&count){const doc=session.documents.find(d=>d.id===session.activeDocumentId),sha=hash(await readFile(doc.path));attempt.body=await until(async()=>(await trace()).find(r=>isBody(r,doc,sha)));}
   phase=`stable-${count}-${observe?'enabled':'disabled'}`;attempt.phase=phase;attempt.stableStartedNs=process.hrtime.bigint().toString();await pause(12000);attempt.status='complete-resource-control';
   const persisted=JSON.parse(await readFile(path.join(dataRoot,'session-v2.json')));attempt.sessionOrderMatches=JSON.stringify(persisted.order)===JSON.stringify(session.order)&&persisted.documents.length===count;
  }catch(error){attempt.status='failed';attempt.error=String(error);}finally{await stop();attempt.finishedAt=new Date().toISOString();await save(`attempt-${attempt.id}.json`,attempt);}
 }
 if(mode==='md-return'||serialMode||r30Mode){
  const documents=source.documents.filter(d=>d.kind==='markdown').slice(0,20);if(documents.length!==20)throw Error('20 distinctMD identities required');
  const bytes=await Promise.all(documents.map(d=>readFile(d.path))),sha=bytes.map(hash),versions=new Map();await save('md-fixtures.json',documents.map((d,i)=>({id:d.id,path:d.path,bytes:bytes[i].length,sha256:sha[i]})));
  // Keep the original mixed1000 metadata library; only20MD identities are
  // visited, matching the previous longrun's working-set condition.
  const ready=await start(source,true);await save('initial-ready.json',ready);
  const activate=async(index,stage)=>{
   const doc=documents[index],before=(await trace()).length,action={id:randomUUID(),stage,index,documentId:doc.id,expectedSha256:sha[index],startedAt:new Date().toISOString(),status:'running'};
   await actionFile.write(JSON.stringify({event:'started',...action})+'\n');await actionFile.sync();
   try{action.driver=await paths([doc.path]);action.endpoint=await until(async()=>(await trace()).slice(before).find(r=>nativeOnly?r.observation.event==='resource-counters'&&r.observation.data.activeDocumentId===doc.id&&!!r.observation.data.contentVersion:isBody(r,doc,sha[index])),30000);const v=action.endpoint.observation.data.contentVersion;
    if(nativeOnly){action.nativePublished=await until(async()=>(await trace()).slice(before).find(r=>r.observation.event==='bulk-progress'&&r.observation.data.progress.totalInputs===1&&r.observation.data.progress.status==='completed'&&r.observation.data.publishedThrough===0&&r.observation.data.documents===1000),15000);action.paintEvidence='unverified; native accepted/published/current baseline only, no visible body claim';}
    if(r30Mode){
     action.nativePublished=await until(async()=>(await trace()).slice(before).find(r=>r.observation.event==='bulk-progress'&&r.observation.data.progress.totalInputs===1&&r.observation.data.progress.status==='completed'&&r.observation.data.publishedThrough===0),15000);
     const records=(await trace()).slice(before).filter(r=>r.observation.event==='bulk-progress'&&r.observation.data.progress.totalInputs===1),ids=new Set(records.map(r=>r.observation.data.progress.batchId));
     if(ids.size!==1)throw Error('Ambiguous native intent batch');const earliest=records[0],timing=earliest.observation.data.progress.timing;
     action.intentEnvelope=intentEnvelope({lowerMachNs:action.driver.startedUptimeNs,upperMachNs:earliest.machAbsoluteNs,nativeStartedNs:timing.startedNs,nativeObservedNs:earliest.observedAtNs,nativeClockId:timing.clockId,traceClockId:earliest.clockId});
     if((await trace()).slice(before).some(r=>r.observation.event==='failure'))throw Error('Renderer failure during action');
    }
    if(versions.has(doc.id)&&versions.get(doc.id)!==v)throw Error('Samebytes identity changedversion;do not compare as sameversion');versions.set(doc.id,v);action.status='complete';
   }catch(error){action.status='failed';action.error=String(error);throw error;}finally{action.finishedAt=new Date().toISOString();attempts.push(action);await actionFile.write(JSON.stringify({event:'finished',...action})+'\n');await actionFile.sync();}
   return action;
  };
  if(r30Mode){
   const order=[...Array.from({length:19},(_,i)=>i+1),0],run=async(stage)=>{phase=stage;let last;for(const index of order)last=await activate(index,stage);return last.intentEnvelope;};
   const warm=await run('r30-warm20');phase='r30-warm-idle30';await waitMach(warm.waitUntilNs);
   if(heapPair){phase='instrumented-heap-before';await heapPair.take('before');}
   phase='r30-fixed-control';const controlStart=await mach();await until(()=>resources.filter(r=>r.phase===phase).length>=30,32000);const controls=resources.filter(r=>r.phase==='r30-fixed-control').slice(0,30);
   if(controls.some(r=>!r.readCompleteMachNs||BigInt(r.readCompleteMachNs)>controlStart+30000000000n))throw Error('Fixed30s control lacks30 completed points;no window extension');
   const baseline=freezeControl(controls,randomUUID());phase='r30-control-closed';await waitMach(controlStart+30000000000n);await save('r30-frozen-reference.json',{baseline,controlStartedMachNs:String(controlStart),controlCompletedMachNs:String(await mach()),privatePolicyProof:'unverified;no ordinary cacheTrimcounter'});
   const rounds=[];
   for(let round=1;round<=3;round++){
    const start=resources.length,envelope=await run(`r30-round-${round}`);phase=`r30-round-${round}-idle`;r30Window=envelope;
    await waitMach(envelope.waitUntilNs);r30Window=null;
    const rows=resources.slice(start),outcome=classifyRound(rows,envelope,baseline,baseline.id),grid=rows.filter(r=>r.peakGrid&&!r.error),Pi=Math.max(0,...grid.map(r=>r.result.rssBytes));
    const result={round,envelope,outcome,Pi,peakAboveReference:Pi-baseline.B,peakVerdict:'unverified;no user absolute peakcap or trendpass criterion',sampleCount:rows.length};rounds.push(result);await save(`r30-round-${round}.json`,result);
    if(outcome.returned===null)throw Error('R30 lacks three exact completed valid points;no supplementation');
   }
   phase='r30-complete';await save('r30-result.json',{baseline,rounds,status:rounds.every(r=>r.outcome.returned)?'limited-conditional-curve-support':'R30-return-failed',instrumentedHeapPair:pairedHeapMode,formalVerdict:'unverified',privatePolicyProof:'unverified',peakVerdict:'unverified',sameFixture:'20MD/1000metadata;noFSchanges;noediting;historydirtyuntouched'});
   if(heapPair){phase='instrumented-heap-after';await heapPair.take('after');}await stop();
  }else{
  const stages=serialMode?Array.from({length:10},(_,i)=>i?`warm-repeat-${i}`:'fill-working-set-19-new-plus-initial-anchor'):['fill-working-set-19-new-plus-initial-anchor','warm-repeat-1','warm-repeat-2','warm-repeat-3'];
  for(const stage of stages){
   phase=stage;for(const index of [...Array.from({length:19},(_,i)=>i+1),0])await activate(index,stage);
   phase=stage+'-anchor-settled';await workPause(10000);
  }
  phase='same-body-version-idle';const idleEnd=Date.now()+(process.env.QF_M03_5_IDLE_60==='1'?60000:30000);if(evidence)await evidence.beginIdle(resources);await workPause(Math.max(0,idleEnd-Date.now()));if(evidence){await evidence.finishIdle(resources.at(-1));await evidence.dispose();}await stop();
  if(serialMode){
   if(errors.length)throw Error('Normal quit failed; cannot claim restart success');
   const persisted=JSON.parse(await readFile(path.join(dataRoot,'session-v2.json')));
   if(persisted.documents.length!==1000||JSON.stringify(persisted.order)!==JSON.stringify(source.order)||JSON.stringify(persisted.documents.map(d=>d.id))!==JSON.stringify(source.documents.map(d=>d.id)))throw Error('After200 open count/order/IDs differ from original library');
   await save('after200-persisted.json',persisted);versions.clear();phase='normal-restart-after200';
   const restarted=await start(persisted,true,false);await activate(1,'post-restart-next-os-open');
   const counter=await until(async()=>(await trace()).findLast(r=>r.observation.event==='resource-counters'&&(nativeOnly||r.observation.data.visible&&r.observation.data.focused)));
   await save('restart-after200.json',{restarted,counter,originalOrder:source.order,persistedOrder:persisted.order,expectedDocuments:1000,nextOpen:attempts.at(-1)});await stop();
  }
  }
 }
}catch(error){errors.push({phase,error:String(error)});process.exitCode=1;}
finally{
 try{await evidence?.dispose();}catch(error){errors.push({phase:'evidence-dispose',error:String(error)});}
 try{await stop();}catch(error){errors.push({phase:'final-stop',error:String(error)});if(pid&&(await owned()).includes(pid)){process.kill(pid,'SIGTERM');await until(async()=>!(await owned()).includes(pid),5000,true);}pid=null;}
 clearTimeout(profileWorkTimer);if(boundedMode){process.removeListener('SIGTERM',profileSignal);process.removeListener('SIGINT',profileSignal);}
 clearTimeout(deadline);if(guard){guard.kill('SIGTERM');await guardExit;}
 await resourceFile.close();await actionFile.close();const lockRelease=await lease.release();
 if(attempts.some(attempt=>attempt.status==='failed')||errors.length)process.exitCode=1;
 await save('commands.json',commands);await save('result.json',{finishedAt:new Date().toISOString(),candidateSource:candidate.sourceFingerprint,executableSha256:candidate.executableSha256,mode,attempts,errors,traces,resourceSamples:resources.length,resourceErrors:resources.filter(r=>r.error).length,rawPeakBytes:Math.max(0,...resources.map(r=>r.result?.rssBytes??0)),scope:'fixeddiagnosticresourcecontrol;allrawcoalition/unknownmembersretained;nofootprintsubstitution/no20timing/fullmixedacceptance'});
 const assertions=await command('/usr/bin/pmset',['-g','assertions']);await save('cleanup.json',{recordedAt:new Date().toISOString(),ownedRemaining:await owned(),guardPid:guard?.pid,guardStillListed:guard?assertions.includes(`pid ${guard.pid}(`):false,lockRelease,assertions});
 console.log(JSON.stringify({out,mode,attempts:attempts.length,errors,resourceSamples:resources.length}));
}
