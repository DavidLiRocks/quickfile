import {spawn} from 'node:child_process';
import {readFile,writeFile,mkdir,mkdtemp,realpath,chmod,unlink,open} from 'node:fs/promises';
import path from 'node:path';import {tmpdir,homedir} from 'node:os';import {createHash,randomUUID} from 'node:crypto';
import {materializeScale} from '../m03-0/scale-fixtures.mjs';
import {performanceFixtures} from '../acceptance/performance/fixtures.mjs';
import {sourceInventory} from './freeze-source.mjs';
import {acquireCandidateLock} from './candidate-lock.mjs';
const root=path.resolve(import.meta.dirname,'../..'),hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const [receiptPath,phase='smoke',countArg='20',formatArg='markdown']=process.argv.slice(2),count=Number(countArg);
if(!receiptPath||!['smoke','empty','native-empty','bulk','restore','mixed-subset','stress-present','stress-missing','native-bulk','native-baseline-bulk','native-subset-30min','native-stress-present','native-stress-missing','native-formatter-control','native-restore','render-limit','render-first','render-hot','report-first','report-figure','diagram-first','external-update','visible-subset-30min'].includes(phase)||!Number.isSafeInteger(count)||count<1||count>40)throw Error('external-performance.mjs CANDIDATE_JSON phase [sample-count]');
const requestedMode=process.env.QF_M03_5_MODE??'preview';if(!['preview','split'].includes(requestedMode))throw Error('Unknown measured mode');
const matrix=['render-limit','render-first','render-hot','report-first','report-figure','diagram-first'].includes(phase);
const candidate=JSON.parse(await readFile(receiptPath,'utf8'));
if(!candidate.installedApp||!candidate.executableSha256||!/^dev\.quickfile\.m03-5-(?:perf|release)\./.test(candidate.identifier??''))throw Error('Dedicated isolated release identity required');
const installed=await realpath(candidate.installedApp),executable=await realpath(path.join(installed,'Contents/MacOS/quickfile'));
if(hash(await readFile(executable))!==candidate.executableSha256||candidate.buildMode!=='release')throw Error('Installed release identity mismatch');
const productionInput=await sourceInventory();if(productionInput.releaseSourceFingerprint!==candidate.sourceFingerprint)throw Error('Production source changed since sealed release; new freeze required');
const dataRoot=path.join(homedir(),'Library/Application Support',candidate.identifier);
const out=path.resolve('docs/0.3/implementation/m03-5-attachments',new Date().toISOString().replaceAll(/[:.]/g,'-')+'-external-'+phase);await mkdir(out,{recursive:true});
await mkdir(dataRoot,{recursive:true,mode:0o700});
let driverLock;
try{driverLock=await acquireCandidateLock(dataRoot,candidate);}
catch(error){await writeFile(path.join(out,'driver-lock-rejected.json'),JSON.stringify({recordedAt:new Date().toISOString(),status:'orchestration-rejected-before-session-mutation',error:String(error),candidateSha256:candidate.executableSha256})+'\n',{flag:'wx'});throw error;}
try{
const fixture=phase==='empty'||phase==='native-empty'?null:await materializeScale(phase.includes('stress')?10000:1000);
if(fixture)await writeFile(path.join(out,'fixture-manifest.json'),JSON.stringify(fixture,null,2)+'\n',{flag:'wx'});
const helper='/private/tmp/quickfile-m03-5-os-open',coalition=path.join(out,'coalition'),writer=path.join(out,'fs-write');
const commandLog=[];
async function command(binary,args,{record=true}={}){return new Promise((resolve,reject)=>{const child=spawn(binary,args,{cwd:root,stdio:['ignore','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',x=>{stdout+=x});child.stderr.on('data',x=>{stderr+=x});child.on('error',reject);child.on('close',code=>{if(record)commandLog.push({binary,args,code,stdout,stderr});if(code===0)resolve(stdout);else reject(Error(`${binary} ${code}: ${stderr}`));});});}
await command('/usr/bin/clang',['-O2','tests/acceptance/performance/coalition.c','-o',coalition]);
if(phase==='external-update'||phase==='visible-subset-30min'||phase==='native-subset-30min')await command('/usr/bin/clang',['-O2','tests/m03-5/fs-write.c','-o',writer]);
await command('/usr/bin/swiftc',['tests/m03-5/os-open.swift','-o',helper]);
const consoleState=JSON.parse(await command(helper,[installed,'--state']));await writeFile(path.join(out,'console-state.json'),JSON.stringify(consoleState,null,2)+'\n',{flag:'wx'});
const environment={recordedAt:new Date().toISOString(),model:(await command('/usr/sbin/sysctl',['-n','hw.model'])).trim(),memoryBytes:(await command('/usr/sbin/sysctl',['-n','hw.memsize'])).trim(),os:(await command('/usr/bin/sw_vers',['-productVersion'])).trim(),power:await command('/usr/bin/pmset',['-g','batt']),lowPower:await command('/usr/bin/pmset',['-g','custom']),display:await command('/usr/sbin/system_profiler',['SPDisplaysDataType','-json']),consoleState,scope:'Read-only pre-execution observations;24GiB machine differs from16GiB specification;no settings changed;actual viewport in eachpaintreceipt'};
await writeFile(path.join(out,'environment.json'),JSON.stringify(environment,null,2)+'\n',{flag:'wx'});

const driverInputs=[];for(const file of [
 ...(phase==='render-limit'?['tests/m03-5/limit-fixtures.mjs']:[]),'tests/m03-5/external-performance.mjs','tests/m03-5/candidate-lock.mjs','tests/m03-5/freeze-source.mjs','tests/m03-5/os-open.swift','tests/acceptance/performance/coalition.c','tests/acceptance/performance/fixtures.mjs','tests/m03-0/scale-fixtures.mjs','tests/pdf/samples.ts','tests/m03-5/fs-write.c']){const bytes=await readFile(path.join(root,file)),destination=path.join(out,'driver-inputs',file);await mkdir(path.dirname(destination),{recursive:true});await writeFile(destination,bytes,{flag:'wx'});driverInputs.push({path:file,bytes:bytes.length,sha256:hash(bytes)});}
const guardVisible=!phase.startsWith('native-');
const userActiveRequested=process.env.QF_M03_5_USER_ACTIVE==='1';
const userActive=userActiveRequested&&guardVisible&&consoleState.frontmostBundleIdentifier!=='com.apple.loginwindow';
const assertionArguments=[...(guardVisible?['-d']:[]),'-i',...(userActive?['-u','-t','2400']:[]),'-w',String(process.pid)];
const wakeGuard=spawn('/usr/bin/caffeinate',assertionArguments,{stdio:'ignore'});
const guardClosed=new Promise(resolve=>wakeGuard.once('close',(code,signal)=>resolve({code,signal})));
// The runner deadline is independent of caffeinate's -t/-w parsing. -w also
// drops the assertion if this runner dies before its finally block can execute.
const assertionDeadline=setTimeout(()=>wakeGuard.kill('SIGTERM'),2400000);assertionDeadline.unref();
const powerAssertion={recordedAt:new Date().toISOString(),guardPid:wakeGuard.pid,driverPid:process.pid,args:assertionArguments,userActiveRequested,userActiveEnabled:userActive,
  scope:'temporary assertion ends on driver exit, explicit finally cleanup, or2400s useractive timeout; no input/unlock/global setting change; actual visible/focus still required',
  readback:await command('/usr/bin/pmset',['-g','assertions'])};
await writeFile(path.join(out,'power-assertion.json'),JSON.stringify(powerAssertion,null,2)+'\n',{flag:'wx'});
async function releasePowerAssertion(){
 clearTimeout(assertionDeadline);wakeGuard.kill('SIGTERM');let deadline;
 try{
  const exit=await Promise.race([guardClosed,new Promise(resolve=>{deadline=setTimeout(()=>{wakeGuard.kill('SIGKILL');resolve({timeout:true});},2000);})]);
  const readback=await command('/usr/bin/pmset',['-g','assertions']);
  return{recordedAt:new Date().toISOString(),guardPid:wakeGuard.pid,exit,readback,guardStillListed:new RegExp(`pid ${wakeGuard.pid}\\(`).test(readback)};
 }catch(error){return{recordedAt:new Date().toISOString(),guardPid:wakeGuard.pid,error:String(error)};}
 finally{clearTimeout(deadline);}
}
const attemptsRaw=await open(path.join(out,'attempts.jsonl'),'wx'),resourceRaw=await open(path.join(out,'resources.jsonl'),'wx');
const attempts=[],resources=[],processTraces=[];let ownedPid=null,traceRoot=null,lastTrace=[],resourcePhase='initializing',sampling=true,environmentBlocked=false,stoppedAfterFailure=false;
async function processes(){return(await command('/bin/ps',['-axo','pid=,comm='],{record:false})).split('\n').map(line=>line.trim().match(/^(\d+)\s+(.+)$/)).filter(Boolean).map(row=>({pid:Number(row[1]),command:row[2]}));}
async function until(read,timeout=30000){const started=Date.now();while(Date.now()-started<timeout){const value=await read();if(value)return value;await new Promise(resolve=>setTimeout(resolve,20));}throw Error('endpoint timeout');}
async function trace(){if(!ownedPid)return[];try{const raw=await readFile(path.join(traceRoot,`trace-${ownedPid}.jsonl`),'utf8');return raw.split('\n').slice(0,-1).filter(Boolean).map(line=>JSON.parse(line));}catch(error){if(error.code==='ENOENT')return[];throw error;}}
async function stop(normal=false){
 if(!ownedPid)return{method:'already-stopped'};
 const pid=ownedPid,current=(await processes()).find(process=>process.pid===pid);if(current?.command!==executable)throw Error('Owned PID changed');
 lastTrace=await trace();const raw=Buffer.from(lastTrace.map(row=>JSON.stringify(row)).join('\n')+'\n'),traceFile=`process-trace-${pid}.jsonl`;await writeFile(path.join(out,traceFile),raw,{flag:'wx'});processTraces.push({pid,path:traceFile,sha256:hash(raw),traceRoot});
 if(normal){const request=JSON.parse(await command(helper,[installed,'--terminate']));if(!request.terminationRequested)throw Error('Normal native quit request rejected');await until(async()=>!(await processes()).some(process=>process.pid===pid),15000);ownedPid=null;return{method:'NSRunningApplication.terminate normal native quit',pid};}
 process.kill(pid,'SIGTERM');ownedPid=null;await until(async()=>!(await processes()).some(process=>process.pid===pid),10000);return{method:'exact-owned-process SIGTERM cleanup',pid};
}
async function resetOwnSession(){
 if(ownedPid||!path.basename(dataRoot).startsWith('dev.quickfile.m03-5-')||(await processes()).some(process=>process.command===executable))throw Error('Unsafe test session preparation: candidate must be stopped');
 // Migration's committed marker requires a valid session file. This is test-only
 // data preparation between processes, never deletion of an initialized target.
 try{await readFile(path.join(dataRoot,'identity-salt-v1'));}catch(error){if(error.code==='ENOENT')return;throw error;}
 const empty={schemaVersion:2,revision:1,activeDocumentId:null,documents:[],order:{pinnedIds:[],readingIds:[]},layout:{sidebarVisible:true,outlineVisible:true,sidebarWidth:228,outlineWidth:216,windowWidth:1180,windowHeight:800}};
 await writeFile(path.join(dataRoot,'session-v2.json'),JSON.stringify(empty));
}
async function launch(){resourcePhase='cold-launch-action';if((await processes()).some(process=>process.command===executable))throw Error('Candidate already running');traceRoot=await realpath(await mkdtemp(path.join(tmpdir(),'quickfile-m03-5-observe-')));await chmod(traceRoot,0o700);await command('/usr/bin/open',['-n','-a',installed,'--args','--quickfile-observe-root',traceRoot]);ownedPid=await until(async()=>(await processes()).find(process=>process.command===executable)?.pid);const activationFile=path.join(out,`activate-${ownedPid}.json`);await writeFile(activationFile,'[]',{flag:'wx'});await command(helper,[installed,activationFile]);return until(async()=>(await trace()).find(row=>phase.startsWith('native-')?['resource-counters','body-interactive'].includes(row.observation.event):row.observation.event==='app-ready'&&row.observation.data.visible&&row.observation.data.focused),30000);}
async function openPaths(paths){resourcePhase='native-OS-open-action';const file=path.join(out,`urls-${randomUUID()}.json`);await writeFile(file,JSON.stringify(paths),{flag:'wx'});return JSON.parse(await command(helper,[installed,file]));}
const isBody=(row,id)=>row.observation.event==='body-interactive'&&row.observation.data.visible&&row.observation.data.focused&&row.observation.data.readable&&row.observation.data.interactive&&!row.observation.data.placeholder&&(!id||row.observation.data.documentId===id)&&(row.observation.data.kind!=='pdf'||row.observation.data.painted);
async function bulk(paths){const before=(await trace()).length;await openPaths(paths);return until(async()=>(await trace()).slice(before).find(row=>{const {event,data}=row.observation;return event==='bulk-progress'&&data.progress.status==='completed'&&data.progress.totalInputs===paths.length&&data.publishedThrough===Math.ceil(paths.length/256)-1&&data.documents>=paths.length;}),120000);}
const timingOnly=process.env.QF_M03_5_TIMING_ONLY==='1';
async function sampleResources(seconds,label){resourcePhase=label;if(!timingOnly)await new Promise(resolve=>setTimeout(resolve,seconds*1000));}
async function writeActive(index,previous,native=false,actionId=randomUUID()){
 const bytes=Buffer.concat([await readFile(paths[index]),Buffer.from(`\nExternal stable update ${randomUUID()}\n`)]),payload=path.join(out,`write-${randomUUID()}.txt`);
 await writeFile(payload,bytes,{flag:'wx'});await attemptsRaw.write(JSON.stringify({type:'workload-action-started',actionId,kind:'actual-FS-external-write',index,startedAt:new Date().toISOString(),expectedSha256:hash(bytes),payload:path.basename(payload)})+'\n');await attemptsRaw.sync();const before=(await trace()).length;resourcePhase='actual-FS-external-write-action';
 const action=JSON.parse(await command(writer,[paths[index],payload]));
 const id=previous.observation.data.documentId??previous.observation.data.activeDocumentId;
 const endpoint=await until(async()=>(await trace()).slice(before).find(row=>native?row.observation.event==='resource-counters'&&row.observation.data.activeDocumentId===id&&!!row.observation.data.contentVersion&&row.observation.data.contentVersion!==previous.observation.data.contentVersion:isBody(row,id)&&row.observation.data.contentVersion!==previous.observation.data.contentVersion&&row.observation.data.bodySha256===hash(bytes)),15000);
 const paintEndpoint=native?(await trace()).slice(before).find(row=>isBody(row,id)&&row.observation.data.contentVersion===endpoint.observation.data.contentVersion&&row.observation.data.bodySha256===hash(bytes)):endpoint;
 const durationMs=paintEndpoint?Number(BigInt(paintEndpoint.machAbsoluteNs)-BigInt(action.stableWriteNs))/1e6:null;if(durationMs!==null&&durationMs<0)throw Error('FS/body clock ordering invalid');
 return{actionId,action,endpoint,paintEndpoint:paintEndpoint??null,durationMs,paintEvidence:paintEndpoint?'exact body hash/version/visiblefocusedtwoframes':'unverified; native baseline changed only',rawSha256:hash(bytes),expectedBodySha256:hash(bytes),payload:path.basename(payload),clockBasis:paintEndpoint?'external mach-absolute fsync+close to same-mach exact hash/two visible frames':'external mach-absolute fsync+close; native baseline observation only, body endpoint unverified'};
}

function fdCounts(output){const rows=new Map();let current=null;for(const line of output.split('\n')){if(/^p[0-9]+$/.test(line)){current=Number(line.slice(1));rows.set(current,new Set());}else if(current&&/^f[0-9]+/.test(line))rows.get(current).add(Number(line.match(/^f([0-9]+)/)[1]));}return Object.fromEntries([...rows].map(([pid,descriptors])=>[pid,descriptors.size]));}
const resourceTask=(async()=>{while(sampling){const pid=ownedPid,phase=resourcePhase,started=process.hrtime.bigint();if(pid){let row;try{const result=JSON.parse(await command(coalition,[String(pid)],{record:false}));let fd=null,fdError=null;try{fd=fdCounts(await command('/usr/sbin/lsof',['-nP','-p',result.members.map(member=>member.pid).join(','),'-Fpf'],{record:false}));}catch(error){fdError=String(error);}const recheck=JSON.parse(await command(coalition,[String(pid)],{record:false}));const sameSet=JSON.stringify(result.members.map(member=>[member.pid,member.startNs]).sort())===JSON.stringify(recheck.members.map(member=>[member.pid,member.startNs]).sort());row={phase,atNs:started.toString(),observerMs:Number(process.hrtime.bigint()-started)/1e6,result,fd,fdError,fdSetStable:sameSet,ownership:'rawcoalition;exclusive role/worker attribution pending; unknowns retained'};}catch(error){row={phase,atNs:started.toString(),error:String(error)};}resources.push(row);await resourceRaw.write(JSON.stringify(row)+'\n');await resourceRaw.sync();}await new Promise(resolve=>setTimeout(resolve,1000));}})();

function elapsed(row,start){if(row.clockId!==start.clockId)throw Error('clock mismatch');return Number(BigInt(row.observedAtNs)-BigInt(start.startedNs))/1e6;}
async function record(label,run){if(environmentBlocked||stoppedAfterFailure)return;lastTrace=[];const attempt={attemptId:randomUUID(),label,startedAt:new Date().toISOString(),status:'running',candidateSha256:candidate.executableSha256};attempts.push(attempt);await attemptsRaw.write(JSON.stringify({type:'attempt-started',...attempt})+'\n');await attemptsRaw.sync();await writeFile(path.join(out,'attempts.json'),JSON.stringify(attempts,null,2)+'\n');try{Object.assign(attempt,await run());attempt.status=attempt.functionalFailure?'failed':'complete';if(attempt.status!=='complete')stoppedAfterFailure=true;}catch(error){attempt.status=String(error).includes('timeout')?'timeout':'failed';attempt.error=String(error);stoppedAfterFailure=true;const actualConsole=JSON.parse(await command(helper,[installed,'--state']));attempt.consoleOnFailure=actualConsole;if(actualConsole.frontmostBundleIdentifier==='com.apple.loginwindow'){attempt.environment='environment-blocked-loginwindow';environmentBlocked=true;}}finally{attempt.finishedAt=new Date().toISOString();try{await stop();}catch(error){attempt.stopError=String(error);attempt.status='failed';}const file=`trace-${attempt.attemptId}.jsonl`;await writeFile(path.join(out,file),lastTrace.map(row=>JSON.stringify(row)).join('\n')+'\n',{flag:'wx'});attempt.trace={path:file,sha256:hash(await readFile(path.join(out,file)))};await attemptsRaw.write(JSON.stringify({type:'attempt-finished',...attempt})+'\n');await attemptsRaw.sync();await writeFile(path.join(out,'attempts.json'),JSON.stringify(attempts,null,2)+'\n');}}
const paths=fixture?.entries.map(entry=>path.join(fixture.root,entry.path));
let target=null;
if(matrix){
 const standard=await performanceFixtures(),ids={markdown:'MD-A',html:'HTML-A',pdf:'PDF-A'},extensions={text:'txt',json:'json',xml:'xml',javascript:'js',jsx:'jsx',typescript:'ts',tsx:'tsx',css:'css',python:'py',go:'go'};
 let file,source;
 if(phase==='render-limit'){
  const {limitFixture}=await import('./limit-fixtures.mjs');source=await limitFixture(formatArg);file=source.file;
 }else if(phase==='report-first'||phase==='report-figure'){
  const originalManifest=JSON.parse(await readFile('tests/fixtures/preview-regressions/manifest.json','utf8'));
  const original=originalManifest.fixtures.find(row=>row.id===formatArg);if(!original)throw Error('Unknown immutable report fixture');
  const bytes=await readFile(path.join('tests/fixtures/preview-regressions',original.file));if(hash(bytes)!==original.sha256||bytes.length!==original.bytes)throw Error('Original report changed');
  file=path.join(standard.root,original.file);await writeFile(file,bytes,{flag:'wx'});source={original,manifestSha256:hash(await readFile('tests/fixtures/preview-regressions/manifest.json'))};
 }else if(phase==='diagram-first'||phase==='report-figure'){
  file=standard.files[`FIRST-${formatArg}`];if(!file)throw Error('Unknown diagram format');source=standard.entries.find(row=>row.id===`FIRST-${formatArg}`);
 }else{
  file=ids[formatArg]?standard.files[ids[formatArg]]:extensions[formatArg]?path.join(fixture.root,'templates',`${formatArg}.${extensions[formatArg]}`):null;
  if(!file)throw Error('Unknown standard format');source=standard.entries.find(row=>row.id===ids[formatArg])??fixture.entries.find(row=>row.template===formatArg);
 }
 file=await realpath(file);
 const bytes=await readFile(file);target={format:formatArg,file,bytes:bytes.length,rawSha256:hash(bytes),bufferSha256:formatArg==='pdf'||source?.kind==='pdf'?null:hash(Buffer.from(bytes.toString('utf8').replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n'))),source};
 if(phase==='report-figure'){
  const figureIndex=Number(process.argv[6]??'1');if(formatArg!=='PREVIEW-CHATKIT'||![1,2,3].includes(figureIndex))throw Error('Three immutable ChatKit figures only');
  const {createServer}=await import('vite'),server=await createServer({root,configFile:false,optimizeDeps:{noDiscovery:true,include:[]},server:{middlewareMode:true},cacheDir:path.join(out,'parser-cache')});
  try{const {parseMarkdownBytes}=await server.ssrLoadModule('/src/renderers/markdown/parser.ts');const parsed=parseMarkdownBytes(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)),figure=parsed.diagrams[figureIndex-1];if(parsed.diagrams.length!==3||!figure)throw Error('Immutable report diagram layout changed');target.figure={index:figureIndex,blockId:figure.id,language:figure.language,sourceLine:figure.sourceLine,sourceSha256:hash(Buffer.from(figure.source)),parserSha256:hash(await readFile(path.join(root,'src/renderers/markdown/parser.ts')))};}finally{await server.close();}
 }

 // This derived library still contains exactly 1000 real paths and 100/900 groups.
 // The immutable original scale manifest stays intact; all replacements are explicit.
 paths[1]=file;await writeFile(path.join(out,'render-fixtures.json'),JSON.stringify({target,standard,derivedPaths:paths,scaleManifestSha256:hash(await readFile(path.join(out,'fixture-manifest.json')))},null,2)+'\n',{flag:'wx'});
}
const executionStartedAt=new Date().toISOString();
try{
 if(phase==='native-empty')await record('empty-no-document-native-RSS-baseline',async()=>{await resetOwnSession();const counter=await launch();await sampleResources(10,'empty-native-settled');return{counter,scope:'Actual empty app initialized/resource counter available; rawcoalition RSS baseline only. Hidden app-ready paint/P95 unverified, exclusive-role proof separate.'};});
 if(phase==='empty'||phase==='smoke')for(let index=0;index<(phase==='smoke'?1:count);index++)await record('cold-empty',async()=>{await resetOwnSession();const endpoint=await launch();const birth=JSON.parse(await command(coalition,[String(ownedPid)],{record:false}));await sampleResources(10,'empty-settled');return{durationMs:Number(BigInt(endpoint.machAbsoluteNs)-BigInt(birth.rootStartNs))/1e6,endpoint,clockBasis:'same-mach-absolute-kernel-birth-to-native-receipt-after-two-WK-frames',processEpoch:{pid:ownedPid,startNs:birth.rootStartNs},pageCache:'OS-page-cache-warm-or-unknown',mode:'enabled-observer-overhead-included'};});
 if(phase==='bulk'||phase==='smoke'||phase==='native-bulk')for(let index=0;index<(phase==='smoke'?1:count);index++)await record(phase==='native-bulk'?'metadata-only-native-OS-open-1000':'fresh-library-native-OS-open-1000',async()=>{
  await resetOwnSession();await launch();const endpoint=await bulk(paths),timing=endpoint.observation.data.progress.timing;
  const metadataDurationMs=elapsed(endpoint,timing);let completionFence=null;
  if(phase!=='native-bulk'){
   // The last metadata progress callback precedes terminal flush/lazy retire.
   // A subsequent native OS-open is consumed by the same SystemOpen pump only
   // after that acceptBulk Promise settles. Its exact current body bounds the
   // whole lifecycle conservatively, including first executor chunk fetch.
   const saved=await until(async()=>{try{const value=JSON.parse(await readFile(path.join(dataRoot,'session-v2.json')));return value.documents.length===1000&&value;}catch{return false;}},15000);
   const target=saved.documents.find(document=>document.path===paths[0]);if(!target)throw Error('Bulk lifecycle fence missing registered target');
   const bytes=await readFile(paths[0]),expectedSha256=hash(Buffer.from(bytes.toString('utf8').replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n'))),before=(await trace()).length;
   const driverReceipt=await openPaths([paths[0]]);
   const body=await until(async()=>(await trace()).slice(before).find(row=>isBody(row,target.id)&&row.observation.data.bodySha256===expectedSha256),30000);
   const published=await until(async()=>(await trace()).slice(before).find(row=>row.observation.event==='bulk-progress'&&row.observation.data.progress.totalInputs===1&&row.observation.data.progress.status==='completed'&&row.observation.data.publishedThrough===0),15000);
   completionFence={targetId:target.id,expectedSha256,body,published,driverReceipt,durationMs:elapsed(body,timing),scope:'Conservative original batch native intent→subsequent OS-open exact visible/focused current body; includes terminal persistence, first retirement chunk load/await, and extra followup open/read/paint. Not exact retirement latency; metadata endpoint separately reported.'};
  }
  await sampleResources(10,'SCALE-1000-settled');return{durationMs:completionFence?.durationMs??metadataDurationMs,metadataDurationMs,endpoint,completionFence,entry:'native-OS-open',temperature:'warm-process-first-new-library',engineState:'initially-unloaded',pageCache:'warm-or-unknown'};
 });
 if(phase==='restore'||phase==='mixed-subset'||phase==='native-subset-30min'||phase.includes('stress')||phase==='native-formatter-control'||phase==='native-baseline-bulk'||phase==='native-restore'||phase==='external-update'||phase==='visible-subset-30min'||matrix){
  await resetOwnSession();await launch();const initial=await bulk(paths);await until(async()=>{try{const session=JSON.parse(await readFile(path.join(dataRoot,'session-v2.json'),'utf8'));return session.documents.length===paths.length&&session;}catch{return false;}},60000);await stop();
  const saved=JSON.parse(await readFile(path.join(dataRoot,'session-v2.json'),'utf8'));
  // Test data preparation only, outside measured intervals; preserves exact real native IDs/paths.
  const idByPath=new Map(saved.documents.map(document=>[document.path,document.id]));
  const ids=paths.map(file=>idByPath.get(file));if(ids.some(id=>!id))throw Error('fixture/native path mismatch');
  const pinned=new Set(ids.slice(0,paths.length/10));saved.order={pinnedIds:ids.filter(id=>pinned.has(id)),readingIds:ids.filter(id=>!pinned.has(id))};saved.activeDocumentId=ids[matrix?3:0];
  for(const document of saved.documents){document.group=pinned.has(document.id)?'pinned':'reading';document.pinnedAt=pinned.has(document.id)?1:null;document.pinOrder=pinned.has(document.id)?ids.indexOf(document.id)+1:null;}
  if(matrix){const targetDocument=saved.documents.find(row=>row.id===ids[1]);if(targetDocument.kind!=='pdf')targetDocument.viewState.mode=requestedMode;if(target.figure){targetDocument.viewState.driver='preview';targetDocument.viewState.syncEnabled=false;targetDocument.viewState.sourceLine=target.figure.sourceLine;targetDocument.viewState.preview={id:target.figure.blockId,ratio:0,fallbackRatio:0};}}
  const firstHash=hash(await readFile(paths[0]));
  const prepared=Buffer.from(JSON.stringify(saved));await writeFile(path.join(out,'prepared-session-v2.json'),prepared,{flag:'wx'});
  if(phase==='native-baseline-bulk'){
    const pinnedOnly={...saved,documents:saved.documents.filter(row=>pinned.has(row.id)),order:{pinnedIds:saved.order.pinnedIds,readingIds:[]}};
    const base=Buffer.from(JSON.stringify(pinnedOnly));await writeFile(path.join(out,'prepared-100-pinned-session.json'),base,{flag:'wx'});
    for(let index=0;index<count;index++)await record('1000-input-batch-from100-pinned-to100fixed900reading',async()=>{
      await writeFile(path.join(dataRoot,'session-v2.json'),base);await launch();
      const endpoint=await bulk(paths),final=await until(async()=>{try{const value=JSON.parse(await readFile(path.join(dataRoot,'session-v2.json')));return value.documents.length===1000&&value.order.readingIds.length===900&&value;}catch{return false;}},10000);
      const groupsValid=JSON.stringify(final.order.pinnedIds)===JSON.stringify(saved.order.pinnedIds)&&new Set(final.documents.map(row=>row.id)).size===1000;
      return{endpoint,durationMs:elapsed(endpoint,endpoint.observation.data.progress.timing),groupsValid,functionalFailure:groupsValid?null:'pinned group/count/order changed',inputs:1000,existingPinned:100,newReading:900,scope:'Actual1000-file nativebatch with100 already accepted pinned owners+900 new paths; final100fixed900reading. No firstpaint/control responsiveness acceptance while hidden. Distinct from1000-all-new emptylibrary scenario.'};
    });
  }
  if(phase==='native-restore')await record('native-only-SCALE-1000-restore-next-open',async()=>{
    await writeFile(path.join(dataRoot,'session-v2.json'),prepared);await launch();
    const ready=await until(async()=>(await trace()).find(row=>row.observation.event==='resource-counters'&&row.observation.data.activeDocumentId===ids[0]&&!!row.observation.data.contentVersion),30000);
    const before=(await trace()).length,driverReceipt=await openPaths([paths[13]]);
    const published=await until(async()=>(await trace()).slice(before).find(row=>row.observation.event==='bulk-progress'&&row.observation.data.progress.totalInputs===1&&row.observation.data.progress.status==='completed'),15000);
    const counter=await until(async()=>(await trace()).slice(before).find(row=>row.observation.event==='resource-counters'&&row.observation.data.activeDocumentId===ids[13]&&!!row.observation.data.contentVersion),15000);
    const final=JSON.parse(await readFile(path.join(dataRoot,'session-v2.json')));await sampleResources(10,'SCALE-1000-native-restore-next-open');
    return{ready,published,counter,driverReceipt,metadataOrderPreserved:JSON.stringify(final.order)===JSON.stringify(saved.order)&&final.documents.length===1000,scope:'native registration/publication+actual current baseline counter only; strict visiblepaint/app-ready remains separately unverified',appReadyObserved:(await trace()).some(row=>row.observation.event==='app-ready')};
  });
  if(phase==='restore')for(let index=0;index<count;index++)await record('cold-SCALE-1000-session',async()=>{await writeFile(path.join(dataRoot,'session-v2.json'),prepared);const ready=await launch();const endpoint=await until(async()=>(await trace()).find(row=>isBody(row,ids[0])&&row.observation.data.bodySha256===firstHash),30000);const birth=JSON.parse(await command(coalition,[String(ownedPid)],{record:false}));await sampleResources(8,'SCALE-1000-restored');
    const nextHash=hash(await readFile(paths[13])),before=(await trace()).length;await openPaths([paths[13]]);const next=await until(async()=>(await trace()).slice(before).find(row=>isBody(row,ids[13])&&row.observation.data.bodySha256===nextHash),15000);
    const counter=await until(async()=>(await trace()).find(row=>row.observation.event==='resource-counters'&&row.observation.data.activeDocumentId===ids[13]),5000);
    return{postRestoreNextOpen:next,postRestoreCounter:counter,durationMs:Number((BigInt(ready.machAbsoluteNs)>BigInt(endpoint.machAbsoluteNs)?BigInt(ready.machAbsoluteNs):BigInt(endpoint.machAbsoluteNs))-BigInt(birth.rootStartNs))/1e6,ready,endpoint,processEpoch:{pid:ownedPid,startNs:birth.rootStartNs},sessionFixtureSha256:hash(prepared)};});
  if(matrix)for(let index=0;index<count;index++)await record(`${phase}-${formatArg}`,async()=>{
    await writeFile(path.join(dataRoot,'session-v2.json'),prepared);await launch();
    const starter=await until(async()=>(await trace()).find(row=>isBody(row,ids[3])),30000),warmup=[];
    const activate=async(documentIndex,expectedHash)=>{
      const before=(await trace()).length,driverReceipt=await openPaths([paths[documentIndex]]);
      const endpoint=await until(async()=>(await trace()).slice(before).find(row=>isBody(row,ids[documentIndex])&&!!row.observation.data.contentVersion&&(!expectedHash||row.observation.data.bodySha256===expectedHash)),30000);
      const progress=await until(async()=>(await trace()).slice(before).find(row=>row.observation.event==='bulk-progress'&&row.observation.data.progress.totalInputs===1&&row.observation.data.progress.status==='completed'),10000);
      const body=endpoint.observation.data;if(body.kind==='code'&&(body.formattingRequested!==true||!Array.isArray(body.diagnosticCodes)||body.diagnosticCodes.some(code=>code.startsWith('FORMAT_'))))throw Error('Default formatted preview lacks successful formatter evidence: '+JSON.stringify({formattingRequested:body.formattingRequested,diagnosticCodes:body.diagnosticCodes}));
      return{endpoint,progress,driverReceipt,durationMs:elapsed(endpoint,progress.observation.data.progress.timing)};
    };
    if(phase==='render-hot'){
      warmup.push(await activate(1,target.bufferSha256));
      warmup.push(await activate(3,hash(await readFile(paths[3]))));
    }
    const result=await activate(1,target.bufferSha256);
    let diagram=null;
    if(phase==='diagram-first'||phase==='report-figure'){
      diagram=await until(async()=>(await trace()).find(row=>row.observation.event==='diagram-painted'&&row.observation.data.documentId===ids[1]&&row.observation.data.painted&&row.observation.data.visible&&row.observation.data.focused&&row.observation.data.contentVersion===result.endpoint.observation.data.contentVersion&&(!target.figure||row.observation.data.blockId===target.figure.blockId)),30000);
      result.bodyDurationMs=result.durationMs;result.durationMs=elapsed(diagram,result.progress.observation.data.progress.timing);
    }
    await sampleResources(1,`SCALE-1000-${phase}-${formatArg}`);
    return{...result,diagram,warmup,starter,format:formatArg,mode:formatArg==='pdf'||target.source?.kind==='pdf'?'preview':requestedMode,target,temperature:phase==='render-hot'?'visited target; fresh process per independent hot sample; explicit warmup excluded':'target first activation in fresh process; plain text starter only',engineState:formatArg==='text'?'plain text infrastructure already loaded':phase==='render-hot'?'target engine used in warmup; family idle expiry remains real product behavior':'target-format engine not visited before measured OS intent',cache:'OS page-cache warm or unknown; no OS cache purge',clockBasis:'native ingress startedNs to native read-only receipt of two real visible frames; same process NativeClock envelope includes IPC/hash overhead',scope:'actual installed release, native OS-open target in grouped 1000 library; no input bridge; HTML nested images and physical text selection are separate evidence'};
  });
  if(phase==='external-update')for(let index=0;index<count;index++)await record('active-100KiB-markdown-stable-external-write',async()=>{
    await writeFile(path.join(dataRoot,'session-v2.json'),prepared);await launch();const previous=await until(async()=>(await trace()).find(row=>isBody(row,ids[0])),30000);
    const result=await writeActive(0,previous);await sampleResources(1,'SCALE-1000-current-file-updated');return{...result,entry:'real external FS write; active document only',fixtureBytes:(await readFile(paths[0])).length};
  });
  if(phase==='native-formatter-control')await record('diagnostic-MD-TS-Python-MD-engine-retention-control',async()=>{
    await writeFile(path.join(dataRoot,'session-v2.json'),prepared);await launch();const stages=[];
    for(const [label,index]of [['markdown',0],['typescript',255],['python',999],['markdown-return',0]]){
      const before=(await trace()).length;await openPaths([paths[index]]);
      const endpoint=await until(async()=>(await trace()).slice(before).find(row=>row.observation.event==='resource-counters'&&row.observation.data.activeDocumentId===ids[index]&&!!row.observation.data.contentVersion),15000);
      const firstSample=resources.length;await sampleResources(10,`diagnostic-engine-${label}`);stages.push({label,index,endpoint,firstSample,lastSample:resources.length-1,fixtureSha256:hash(await readFile(paths[index])),visibleBodies:(await trace()).slice(before).filter(row=>isBody(row,ids[index]))});
    }
    return{stages,scope:'actual installed release RSS control only; exact visible body receipts retained when present; default formatted preview preserved; not final acceptance',initial};
  });
  if(phase==='mixed-subset'||phase==='native-subset-30min'||phase==='visible-subset-30min')await record('SCALE-1000-30min-external-subset',async()=>{
    const native=phase==='native-subset-30min';
    await writeFile(path.join(dataRoot,'session-v2.json'),prepared);await launch();const started=Date.now(),actions=[];let round=0;
    const append=async action=>{actions.push(action);await attemptsRaw.write(JSON.stringify({type:'workload-action',...action})+'\n');await attemptsRaw.sync();};
    while(Date.now()-started<1800000){
      const index=native||phase==='visible-subset-30min'?((round+1)%20)*13:(round*13)%paths.length,before=(await trace()).length,expectedHash=hash(await readFile(paths[index]));
      const action={actionId:randomUUID(),kind:'OS-open-switch',index,documentId:ids[index],startedAt:new Date().toISOString(),status:'running'};
      await attemptsRaw.write(JSON.stringify({type:'workload-action-started',...action})+'\n');await attemptsRaw.sync();
      try{
        action.driverReceipt=await openPaths([paths[index]]);
        const endpoint=await until(async()=>(await trace()).slice(before).find(row=>native?row.observation.event==='resource-counters'&&row.observation.data.activeDocumentId===ids[index]&&!!row.observation.data.contentVersion:isBody(row,ids[index])&&row.observation.data.bodySha256===expectedHash),15000);
        const rows=(await trace()).slice(before),paint=native?rows.find(row=>isBody(row,ids[index])&&row.observation.data.bodySha256===expectedHash&&row.observation.data.contentVersion===endpoint.observation.data.contentVersion):endpoint;
        const intent=rows.find(row=>row.observation.event==='bulk-progress'&&row.observation.data.progress.totalInputs===1&&row.observation.data.progress.status==='completed');
        action.endpoint=endpoint;action.paintEndpoint=paint??null;action.paintDurationMs=paint&&intent?elapsed(paint,intent.observation.data.progress.timing):null;action.paintEvidence=paint?'exact target/hash/version/visiblefocusedtwoframes':'unverified; native selected baseline only';action.status='complete';
      }catch(error){action.status=String(error).includes('timeout')?'timeout':'failed';action.error=String(error);}
      action.finishedAt=new Date().toISOString();await append(action);
      if(action.status==='complete'&&round%2===0){
        const write={actionId:randomUUID(),kind:'actual-FS-external-write',index,documentId:ids[index],startedAt:new Date().toISOString(),status:'running'};
        try{Object.assign(write,await writeActive(index,action.endpoint,native,write.actionId));write.status='complete';}
        catch(error){write.status=String(error).includes('timeout')?'timeout':'failed';write.error=String(error);}
        write.finishedAt=new Date().toISOString();await append(write);
      }
      await sampleResources(native||phase==='visible-subset-30min'?15:5,'SCALE-1000-mixed-subset');round++;
    }
    const finalSession=JSON.parse(await readFile(path.join(dataRoot,'session-v2.json'),'utf8')),preserved=JSON.stringify(finalSession.order)===JSON.stringify(saved.order)&&finalSession.documents.length===1000;
    await writeFile(path.join(out,'before-normal-quit-session-v2.json'),JSON.stringify(finalSession,null,2)+'\n',{flag:'wx'});
    const activePath=paths[ids.indexOf(finalSession.activeDocumentId)],finalActiveHash=hash(await readFile(activePath));
    const quit=await stop(true);await launch();const restarted=await until(async()=>(await trace()).find(row=>native?row.observation.event==='resource-counters'&&row.observation.data.activeDocumentId===finalSession.activeDocumentId:isBody(row,finalSession.activeDocumentId)&&row.observation.data.bodySha256===finalActiveHash),30000);await sampleResources(8,'SCALE-1000-restarted');
    return{functionalFailure:actions.some(action=>action.status!=='complete')?'workload contains failed/incomplete actions':!preserved?'metadata/order changed':null,durationMs:Date.now()-started,actions,rounds:round,normalQuit:quit,restarted,metadataOrderPreserved:preserved,coverage:'partial-external-actions-only',environment:native?'native-only liveness; optional strict paint proof retained per individual action when visible':'visiblefocused exact-body endpoints required',unverified:['search/resize/draft-edit/theme/locale/diagram-zoom/pin/drag/IME/full-mixed-load-acceptance',...(native?['rendered body wherever per-action paintEndpoint is null']:[])],initial};
  });
  if(phase.includes('stress'))await record(phase,async()=>{if(phase.endsWith('stress-missing')){for(let index=9;index<paths.length;index+=10)await unlink(paths[index]);}await writeFile(path.join(dataRoot,'session-v2.json'),prepared);const ready=await launch();const endpoint=await until(async()=>(await trace()).find(row=>phase.startsWith('native-')?['resource-counters','body-interactive'].includes(row.observation.event)&&(row.observation.data.activeDocumentId??row.observation.data.documentId)===ids[0]&&!!row.observation.data.contentVersion:isBody(row,ids[0])&&row.observation.data.bodySha256===firstHash),120000);await sampleResources(12,'SCALE-10000');
    const beforeProbe=(await trace()).length,postRestore={targetId:ids[13],path:paths[13],status:'running'};
    try{
      postRestore.driverReceipt=await openPaths([paths[13]]);
      postRestore.bulk=await until(async()=>(await trace()).slice(beforeProbe).find(row=>row.observation.event==='bulk-progress'&&row.observation.data.progress.totalInputs===1&&row.observation.data.progress.status==='completed'),15000);
      postRestore.selected=await until(async()=>(await trace()).slice(beforeProbe).find(row=>['resource-counters','body-interactive'].includes(row.observation.event)&&(row.observation.data.activeDocumentId??row.observation.data.documentId)===ids[13]&&!!row.observation.data.contentVersion),15000);postRestore.status='complete';
    }catch(error){postRestore.status='timeout';postRestore.error=String(error);}
    const sessionAfter=JSON.parse(await readFile(path.join(dataRoot,'session-v2.json'),'utf8'));
    const orderPreserved=JSON.stringify(sessionAfter.order)===JSON.stringify(saved.order)&&sessionAfter.documents.length===10000;
    return{ready,endpoint,postRestore,orderPreserved,functionalFailure:postRestore.status!=='complete'?'postrestore native OS-open was not consumed/selected':!orderPreserved?'10000 metadata/order not preserved':null,appReadyObserved:(await trace()).some(row=>row.observation.event==='app-ready'),resourceCounterObserved:(await trace()).some(row=>row.observation.event==='resource-counters'),entries:paths.length,fixtureState:phase.endsWith('stress-missing')?'10%-missing':'present',unverified:['physical-scroll-to-end/region-keyboard/cross-group/move/pin/remove/UI-cancel/normal-quit/full-stress-acceptance','visible-first-paint-while-console-loginwindow'],initial};});
 }
}catch(error){
 const actualConsole=JSON.parse(await command(helper,[installed,'--state'])),rows=await trace(),file='setup-failed-trace.jsonl';await writeFile(path.join(out,file),rows.map(row=>JSON.stringify(row)).join('\n')+'\n',{flag:'wx'});
 const attempt={attemptId:randomUUID(),label:'driver-setup-or-orchestration',startedAt:executionStartedAt,finishedAt:new Date().toISOString(),status:String(error).includes('timeout')?'timeout':'failed',error:String(error),candidateSha256:candidate.executableSha256,consoleOnFailure:actualConsole,environment:actualConsole.frontmostBundleIdentifier==='com.apple.loginwindow'?'environment-blocked-loginwindow':'see actual console',trace:{path:file,sha256:hash(await readFile(path.join(out,file)))}};
 attempts.push(attempt);await attemptsRaw.write(JSON.stringify({type:'attempt-finished',...attempt})+'\n');await attemptsRaw.sync();await writeFile(path.join(out,'attempts.json'),JSON.stringify(attempts,null,2)+'\n');
}finally{const powerAssertionEnded=await releasePowerAssertion();await writeFile(path.join(out,'power-assertion-ended.json'),JSON.stringify(powerAssertionEnded,null,2)+'\n',{flag:'wx'});sampling=false;await resourceTask;await attemptsRaw.sync();await attemptsRaw.close();await resourceRaw.sync();await resourceRaw.close();try{await stop();}catch{/* Retain original attempts. */}await writeFile(path.join(out,'resources.json'),JSON.stringify(resources,null,2)+'\n',{flag:'wx'});await writeFile(path.join(out,'commands.json'),JSON.stringify(commandLog,null,2)+'\n',{flag:'wx'});await writeFile(path.join(out,'result.json'),JSON.stringify({phase,count,requestedMode,timingOnly,environmentBlocked,candidateReceipt:path.resolve(receiptPath),candidateReceiptSha256:hash(await readFile(receiptPath)),powerAssertion,idleSleepGuard:guardVisible?'process-scoped caffeinate -d -i for visible measurement only; no unlock/input/global power-setting change':'process-scoped caffeinate -i; no display unlock/input/global setting change',consoleState,driverInputs,fixtureManifestSha256:fixture?hash(await readFile(path.join(out,'fixture-manifest.json'))):null,environmentSha256:hash(await readFile(path.join(out,'environment.json'))),observerMode:'enabled; hashing+two visibleframes+IPC included;allresource samples at1s throughoutactions,errorsretained',attempts:attempts.map(({trace,...attempt})=>({...attempt,trace})),scope:'actual isolated release/real LaunchServices+FS actions; no AX/test input bridge; attribution and full matrix require review',resources:'raw complete coalition snapshots; unknown membership never dropped',processTraces,highestVerdict:'requires-evidence-review',finishedAt:new Date().toISOString()},null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({out,attempts:attempts.length,failed:attempts.filter(attempt=>attempt.status!=='complete').length}));}

if(attempts.some(attempt=>attempt.status!=='complete'))process.exitCode=1;
}finally{const released=await driverLock.release();await writeFile(path.join(out,'driver-lock-released.json'),JSON.stringify({recordedAt:new Date().toISOString(),...released})+'\n',{flag:'wx'});}
