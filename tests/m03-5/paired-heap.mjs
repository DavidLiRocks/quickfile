// Two bounded WebKit heap enumerations outside every control/R30 window.
import {spawn} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
export const HEAP_LIMITS=Object.freeze({calls:2,seconds:15,bytes:4*1024*1024});
const stamp=x=>{if(typeof x!=='string'||!/^\d+$/.test(x))throw Error('Invalid Mach stamp');return BigInt(x);};
export function validateHeapSnapshot(s,expected){
 const a=s.first,b=s.second,end=stamp(s.readCompleteMachNs),start=stamp(s.readStartMachNs),body=s.body?.observation.data,c=s.counter?.observation.data;
 const set=r=>JSON.stringify(r.members.map(m=>[m.pid,m.startNs]).sort());
 if(end<start||a.clock!=='mach-absolute'||b.clock!=='mach-absolute'||a.rootPid!==s.rootPid||b.rootPid!==s.rootPid||a.rootStartNs!==b.rootStartNs||a.resourceCoalition!==b.resourceCoalition||!a.observerSeparateCoalition||!b.observerSeparateCoalition||a.memberReadErrors||b.memberReadErrors||set(a)!==set(b)||!a.members.some(m=>m.pid===s.rootPid&&m.command===s.rootExe))throw Error('Heap root/birth/coalition/member identity changed');
 const wc=a.members.filter(m=>/\/com\.apple\.WebKit\.WebContent$/.test(m.command));
 if(wc.length!==1)throw Error('Heap requires one WebContent');
 if(!body||!c||!body.registrationId||!body.contentVersion||!Number.isSafeInteger(body.bufferRevision)||body.kind!=='markdown'||!body.visible||!body.focused||!body.readable||!body.interactive||body.placeholder||!c.visible||!c.focused||c.activeDocumentId!==body.documentId||c.contentVersion!==body.contentVersion||s.body.clockId!==s.counter.clockId||!s.body.clockId?.startsWith('quickfile-bulk-monotonic:'))throw Error('Heap current body/counter context unavailable');
 // A counter later than the initial coalition read is valid if received by
 // completion of the entire snapshot. Actual future receipts remain invalid.
 if(stamp(s.body.machAbsoluteNs)>end||stamp(s.counter.machAbsoluteNs)>end||end-stamp(s.counter.machAbsoluteNs)>2500000000n)throw Error('Heap receipt outside completed-read envelope');
 if(s.nativeState.frontmostBundleIdentifier!==s.identifier||s.nativeState.ownedApplications.length!==1||!s.nativeState.ownedApplications.some(app=>app.pid===s.rootPid&&app.active&&!app.hidden))throw Error('Heap native focus/visibility lost');
 const bound={rootPid:s.rootPid,rootStartNs:a.rootStartNs,coalition:a.resourceCoalition,wcPid:wc[0].pid,wcStartNs:wc[0].startNs,clockId:s.body.clockId,contextKey:JSON.stringify([body.documentId,body.registrationId,body.contentVersion,body.bufferRevision,body.bodySha256])};
 if(expected&&JSON.stringify(bound)!==JSON.stringify(expected))throw Error('Paired heap identity/context changed');
 return bound;
}
export function pairedHeap({out,readSnapshot,children,signal}){
 let calls=0,bound,activeWindow=null;
 const write=(name,value)=>writeFile(path.join(out,name),typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});
 return {get activeWindow(){return activeWindow;},async take(label){
  if((calls===0&&label!=='before')||(calls===1&&label!=='after')||calls>=HEAP_LIMITS.calls)throw Error('Only one ordered heap pair allowed');
  if(signal.aborted)throw signal.reason;calls++;activeWindow=`heap-${label}`;
  const began=new Date().toISOString();let pre,post,record,error;
  try{
   pre=await readSnapshot();await write(`heap-${label}-before.json`,{expectedBound:bound,snapshot:pre});bound=validateHeapSnapshot(pre,bound);
   record=await new Promise(resolve=>{
    const child=spawn('/usr/bin/heap',['-zones','-sortBySize',String(bound.wcPid)],{stdio:['ignore','pipe','pipe']});children.add(child);
    let size=0,timedOut=false,outputLimit=false,aborted=false,killTimer,settled=false;const stdout=[],stderr=[];
    const stop=()=>{child.kill('SIGTERM');killTimer??=setTimeout(()=>child.kill('SIGKILL'),500);};
    const abort=()=>{aborted=true;stop();};signal.addEventListener('abort',abort,{once:true});
    const timer=setTimeout(()=>{timedOut=true;stop();},HEAP_LIMITS.seconds*1000-500);
    const append=(dest,bytes)=>{const part=bytes.subarray(0,Math.max(0,HEAP_LIMITS.bytes-size));dest.push(part);size+=part.length;if(part.length<bytes.length){outputLimit=true;stop();}};
    child.stdout.on('data',b=>append(stdout,b));child.stderr.on('data',b=>append(stderr,b));
    const done=(code,exitSignal,spawnError)=>{if(settled)return;settled=true;clearTimeout(timer);clearTimeout(killTimer);signal.removeEventListener('abort',abort);children.delete(child);resolve({binary:'/usr/bin/heap',args:['-zones','-sortBySize',String(bound.wcPid)],pid:child.pid,code,signal:exitSignal,spawnError,timedOut,outputLimit,aborted,stdout:Buffer.concat(stdout),stderr:Buffer.concat(stderr),ended:new Date().toISOString()});};
    child.once('error',e=>done(null,null,String(e)));child.once('close',(code,exitSignal)=>done(code,exitSignal));if(signal.aborted)abort();
   });
   const hash=b=>createHash('sha256').update(b).digest('hex');
   await write(`heap-${label}-stdout.txt`,record.stdout);await write(`heap-${label}-stderr.txt`,record.stderr);
   const stdout={file:`heap-${label}-stdout.txt`,bytes:record.stdout.length,sha256:hash(record.stdout)},stderr={file:`heap-${label}-stderr.txt`,bytes:record.stderr.length,sha256:hash(record.stderr)};
   record={...record,stdout,stderr,began,limits:HEAP_LIMITS,layer:'instrumented diagnostic;not ordinaryPERF/RSS acceptance'};
   await write(`heap-${label}-result.json`,record);
   if(signal.aborted)throw signal.reason;
   post=await readSnapshot();await write(`heap-${label}-after.json`,{bound,snapshot:post});validateHeapSnapshot(post,bound);
   if(record.code!==0||record.timedOut||record.outputLimit||record.aborted)throw Error('Bounded heap enumeration failed;no retry/tool escalation');
   return record;
  }catch(cause){error=String(cause.stack??cause);throw cause;}
  finally{await write(`heap-${label}-window.json`,{began,ended:new Date().toISOString(),bound,error,preReadStartMachNs:pre?.readStartMachNs,postReadCompleteMachNs:post?.readCompleteMachNs,nonAtomic:true,toolSuspensionMayAffectLaterMemory:true});activeWindow=null;}
 }};
}
