import {test} from 'node:test';
import assert from 'node:assert/strict';
import {intentEnvelope,freezeControl,classifyRound} from './r30-oracle.mjs';
const clock='quickfile-bulk-monotonic:test';
const envelope=()=>intentEnvelope({lowerMachNs:'100000000000',upperMachNs:'100100000000',nativeStartedNs:'123',nativeObservedNs:'456',nativeClockId:clock,traceClockId:clock});
const row=(seconds,rss=1000)=>({valid:true,contextKey:'owner/version/rev/body',epochKey:'root/allbirths',nativeClockId:clock,readStartMachNs:String(BigInt(Math.round(seconds*1e9))),readCompleteMachNs:String(BigInt(Math.round(seconds*1e9))+10000000n),result:{rssBytes:rss}});
const baseline=()=>freezeControl(Array.from({length:30},(_,i)=>row(i+1)),'fixed');
test('fixed admissible control and conservative native envelope support only limited curve;negative remains negative',()=>{
 const b=baseline(),e=envelope();assert.equal(e.safeStartNs,'128100000000');assert.equal(e.safeEndNs,'130000000000');
 const r=classifyRound([row(128.2),row(128.45),row(128.7)],e,b,'fixed');assert.equal(r.returned,true);assert.equal(r.formalVerdict,'unverified');
 assert.equal(classifyRound([row(128.2,2000),row(128.45,2000),row(128.7,2000)],e,b,'fixed').returned,false);
});
test('missing point, read completion at30.2 and an error separating valid points cannot supplement R30',()=>{
 const b=baseline(),e=envelope();
 for(const rows of [[row(128.2),row(128.45)],[row(128.2),row(128.45),{...row(129.9),readCompleteMachNs:'130200000000'}],[row(128.2),{error:'read failed'},row(128.45),row(128.7)]])assert.equal(classifyRound(rows,e,b,'fixed').returned,null);
});
test('wrong clock, broad envelope and baseline reset are rejected',()=>{
 assert.throws(()=>intentEnvelope({...envelope(),traceClockId:'other'}),/clock mismatch/);
 assert.throws(()=>intentEnvelope({...envelope(),traceClockId:clock,upperMachNs:'100600000000'}),/500ms/);
 assert.throws(()=>classifyRound([],envelope(),baseline(),'replacement'),/cannot be reset/);
 assert.throws(()=>classifyRound([], {...envelope(),nativeClockId:'other'},baseline(),'fixed'),/clock mismatch/);
});
test('drifting controls, missing samples and changed owner/epoch cannot inflate noise',()=>{
 assert.throws(()=>freezeControl(Array.from({length:30},(_,i)=>row(i+1,1000+i*100000)),'drift'),/Control drift/);
 assert.throws(()=>freezeControl(Array.from({length:29},(_,i)=>row(i+1)),'short'),/fixed30/);
 const rows=Array.from({length:30},(_,i)=>row(i+1));rows[14].epochKey='other-helper-birth';assert.throws(()=>freezeControl(rows,'changed'),/identity/);
 assert.throws(()=>freezeControl(Array.from({length:30},(_,i)=>row((i+1)*2)),'gapped'),/gap exceeds/);
 assert.equal(classifyRound([row(128.2),{...row(128.45),contextKey:'newowner'},row(128.7)],envelope(),baseline(),'fixed').returned,null);
});
