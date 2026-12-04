import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { sha256 } from './evidence.mjs';
import { auditResources } from './resources.mjs';
import { auditWorkload } from './workload.mjs';
import { readJsonl, verifyReferences } from './evidence.mjs';
const original='docs/0.3/implementation/review-m03-5-attachments/first-pass-20261202T082421Z';
const out=path.resolve('docs/0.3/implementation/m03-5-attachments',`${new Date().toISOString().replaceAll(/[:.]/g,'-')}-rv002-003`);
await mkdir(out,{recursive:true});
const input=await readFile(path.join(original,'audit-counterexamples.json')),examples=JSON.parse(input);
const oldResourceFile=path.resolve(original,'source/tests/m03-5/resources.mjs'),oldWorkloadFile=path.resolve(original,'source/tests/m03-5/workload.mjs');
const oldResourceSha=sha256(await readFile(oldResourceFile)),oldWorkloadSha=sha256(await readFile(oldWorkloadFile));
assert.equal(oldResourceSha,'cf7ec9c2d38f77883e51cf9ab192f09fce49a9141fade8765edf14e0291e09af');
assert.equal(oldWorkloadSha,'c4ee58c2ae534972f79e2563077c811d304f5c9ddb285f57bacc29f41b45875c');
const beforeResources=(await import(pathToFileURL(oldResourceFile).href)).auditResources(examples.resourceInput);
const beforeWorkload=(await import(pathToFileURL(oldWorkloadFile).href)).auditWorkload(examples.workloadInput);
assert.equal(beforeResources.phases[0].stableBytes,150*1048576);assert.equal(beforeWorkload.coverageVerdict,'coverage-complete-requires-evidence-review');
const afterResources=auditResources(examples.resourceInput);
assert.equal(afterResources.errors.length,2);assert.ok(afterResources.phases.every(phase=>phase.stableBytes===null));
let afterWorkload;try{afterWorkload=auditWorkload(examples.workloadInput);assert.notEqual(afterWorkload.coverageVerdict,'coverage-complete-requires-evidence-review');}catch(error){afterWorkload={status:'rejected',name:error.name,message:error.message};}
// A genuine positive recovery needs FIVE seconds of uninterrupted observation
// after the error, then three consecutive stable points. Preserve the error.
const sample=examples.resourceInput.find(row=>row.event==='resource-sample'),binding=examples.resourceInput[0].binding;
const makeSample=(ms,sequence)=>({...structuredClone(sample),sequence,observerStartNs:String(ms*1e6),observerEndNs:String((ms+1)*1e6),elapsedMs:ms,settledMs:ms});
const recovery=[structuredClone(examples.resourceInput[0]),makeSample(5000,0),{...makeSample(5250,1),status:'error',error:{message:'retained observer outage'}},...Array.from({length:23},(_,i)=>makeSample(5500+i*250,i+2)),{event:'resource-run-finished',status:'completed',samples:25,elapsedMs:11000}];
const recoveryReport=auditResources(recovery);assert.equal(recoveryReport.errors.length,1);
assert.equal(recoveryReport.phases.filter(row=>row.stableBytes!==null).length,1);assert.equal(recoveryReport.phases.at(-1).stableSamples,3);
await writeFile(path.join(out,'resource-positive-input.jsonl'),recovery.map(row=>JSON.stringify(row)).join('\n')+'\n',{flag:'wx'});
await writeFile(path.join(out,'resource-positive-report.json'),JSON.stringify(recoveryReport,null,2)+'\n',{flag:'wx'});
// Positive five-round evidence refers to actual immutable resource JSONL bytes,
// re-reads them, audits their stable windows and records the final rapid anchor.
const common={receiptSha256:binding.receiptSha256,clock:'synthetic-positive-workload-clock'},documents=Array.from({length:20},(_,i)=>`doc-${i}`),resourceReports={};
const visual=Buffer.from('synthetic tool-proof only; not product screenshot or performance');
await writeFile(path.join(out,'synthetic-proof.txt'),visual,{flag:'wx'});const proof={path:'synthetic-proof.txt',sha256:sha256(visual)};
const workload=[{event:'workload-started',...common,kind:'leak-cycle',dataset:'SCALE-1000',ns:'0',documents,anchorDocumentId:'doc-0'}];
let actionIndex=0;
async function anchor(round) {
  const phase=`round-${round}`,file=`resource-${round}.jsonl`;
  const samples=[5000,5250,5500].map((ms,index)=>{const row=makeSample(ms,index);row.phase={...row.phase,phase,changeId:phase,activeDocumentId:'doc-0',contentVersion:'v1'};row.review.evidence=[proof];row.review.workers.evidence=[proof];row.attribution.reviewedMembers=row.review.members;return row;});
  const events=[{event:'resource-run-started',binding,durationMs:6000,intervalMs:250},...samples,{event:'resource-run-finished',status:'completed',samples:3,elapsedMs:6000}];
  const bytes=Buffer.from(events.map(row=>JSON.stringify(row)).join('\n')+'\n');await writeFile(path.join(out,file),bytes,{flag:'wx'});
  const reference={path:file,sha256:sha256(bytes),windowId:0};await verifyReferences([reference,proof],out);
  resourceReports[`${file}:${reference.sha256}`]=auditResources(await readJsonl(path.join(out,file)));
  return {ns:String(actionIndex*2000000+2),contentVersion:'v1',stableResourcePhase:phase,resource:reference,evidence:[proof]};
}
for(let round=1;round<=5;round++) {
  for(const [slot,documentId] of documents.entries())workload.push({event:'workload-action',...common,kind:'round-switch',round,slot,documentId,actionId:`action-${++actionIndex}`,status:'complete',targetConfirmed:true,evidence:[proof],startedNs:String(actionIndex*2000000),endedNs:String(actionIndex*2000000+1)});
  workload.push({event:'round-settled',...common,round,documentId:'doc-0',...await anchor(round)});
}
for(let slot=0;slot<100;slot++)workload.push({event:'workload-action',...common,kind:'rapid-switch',slot,actionId:`action-${++actionIndex}`,status:'complete',targetConfirmed:true,evidence:[proof],startedNs:String(actionIndex*2000000),endedNs:String(actionIndex*2000000+1)});
workload.push({event:'workload-finished',...common,...await anchor('final'),anchorDocumentId:'doc-0',contentConsistent:true,orderPreserved:true,draftsProtected:true,normalExit:true,restartRestored:true});
const positiveWorkload=auditWorkload(workload,{resourceReports});assert.equal(positiveWorkload.coverageVerdict,'coverage-complete-requires-evidence-review');assert.match(positiveWorkload.productVerdict,/^unverified/);
await writeFile(path.join(out,'workload-positive-input.jsonl'),workload.map(row=>JSON.stringify(row)).join('\n')+'\n',{flag:'wx'});
await writeFile(path.join(out,'workload-positive-report.json'),JSON.stringify(positiveWorkload,null,2)+'\n',{flag:'wx'});
const sources=[];
for(const file of ['tests/m03-5/resources.mjs','tests/m03-5/workload.mjs','tests/m03-5/resources.test.mjs','tests/m03-5/workload.test.mjs','tests/m03-5/replay-review-counterexamples.mjs','tests/m03-5/cli.mjs']) {
  const bytes=await readFile(file);sources.push({path:file,bytes:bytes.length,sha256:sha256(bytes)});
  const destination=path.join(out,'source',file);await mkdir(path.dirname(destination),{recursive:true});await writeFile(destination,bytes,{flag:'wx'});
}
await writeFile(path.join(out,'review-input.json'),input,{flag:'wx'});
const report={scope:'tool counterexample closure only; no product/WK/release pass',reviewInput:path.join(original,'audit-counterexamples.json'),reviewInputSha256:sha256(input),oldResourceSha,oldWorkloadSha,sources,
  RV03_M5_002:{before:beforeResources,after:afterResources,status:'author-fixed-awaiting-independent-recheck'},
  RV03_M5_003:{before:beforeWorkload,after:afterWorkload,status:'author-fixed-awaiting-independent-recheck'},positiveRecoveryReport:'resource-positive-report.json',positiveWorkloadReport:'workload-positive-report.json',productVerdict:'unverified'};
await writeFile(path.join(out,'result.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({out,resources:{oldStable:beforeResources.phases[0].stableBytes,newStable:afterResources.phases.map(phase=>phase.stableBytes),errors:afterResources.errors.length},workload:afterWorkload}));
