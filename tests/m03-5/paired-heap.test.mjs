import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateHeapSnapshot} from './paired-heap.mjs';
function fixture(){
 const coalition={clock:'mach-absolute',rootPid:10,rootStartNs:'1',resourceCoalition:'42',observerSeparateCoalition:true,memberReadErrors:0,observedAtNs:'1000000000',members:[{pid:10,startNs:'1',command:'/test/quickfile'},{pid:11,startNs:'2',command:'/test/com.apple.WebKit.WebContent'}]};
 const body={clockId:'quickfile-bulk-monotonic:test',machAbsoluteNs:'999000000',observation:{data:{documentId:'doc',registrationId:'owner',contentVersion:'publicversion',bufferRevision:0,bodySha256:'sha',kind:'markdown',visible:true,focused:true,readable:true,interactive:true,placeholder:false}}};
 const counter={clockId:body.clockId,machAbsoluteNs:'1007966000',observation:{data:{activeDocumentId:'doc',contentVersion:'publicversion',visible:true,focused:true}}};
 return {rootPid:10,rootExe:'/test/quickfile',identifier:'test',first:structuredClone(coalition),second:structuredClone(coalition),body,counter,readStartMachNs:'1000000000',readCompleteMachNs:'1020000000',nativeState:{frontmostBundleIdentifier:'test',ownedApplications:[{pid:10,active:true,hidden:false}]}};
}
test('late-in-read same-context counter is allowed;actual future and stale counter rejected',()=>{
 const s=fixture();assert.equal(validateHeapSnapshot(s).wcPid,11);
 s.counter.machAbsoluteNs='1020000001';assert.throws(()=>validateHeapSnapshot(s),/completed-read envelope/);
 s.counter.machAbsoluteNs='0';s.readCompleteMachNs='4000000000';assert.throws(()=>validateHeapSnapshot(s),/completed-read envelope/);
});
test('root/WC birth or coalition replacement cannot be paired;multiple WC rejected',()=>{
 const bound=validateHeapSnapshot(fixture());
 for(const change of [s=>{s.first.rootStartNs=s.second.rootStartNs='new';},s=>{s.first.members[1].startNs=s.second.members[1].startNs='new';},s=>{s.first.resourceCoalition=s.second.resourceCoalition='new';}]){const s=fixture();change(s);assert.throws(()=>validateHeapSnapshot(s,bound),/identity/);}
 const s=fixture();s.first.members.push({pid:12,startNs:'3',command:'/test/com.apple.WebKit.WebContent'});s.second=structuredClone(s.first);assert.throws(()=>validateHeapSnapshot(s),/one WebContent/);
});
test('owner/version/current/focus and native clock mismatches fail closed',()=>{
 const bound=validateHeapSnapshot(fixture());
 for(const change of [s=>{s.body.observation.data.registrationId='other';},s=>{s.counter.observation.data.contentVersion='other';},s=>{s.counter.observation.data.activeDocumentId='other';},s=>{s.nativeState.ownedApplications[0].active=false;},s=>{s.counter.clockId='other';}]){const s=fixture();change(s);assert.throws(()=>validateHeapSnapshot(s,bound));}
});
