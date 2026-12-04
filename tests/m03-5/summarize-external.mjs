import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const [directory,output]=process.argv.slice(2);if(!directory||!output)throw Error('summarize-external.mjs COMPLETED_GROUP NEW_REPORT');
const bytes=await readFile(path.join(directory,'result.json')),result=JSON.parse(bytes),candidateBytes=await readFile(result.candidateReceipt);
if(hash(candidateBytes)!==result.candidateReceiptSha256)throw Error('Candidate receipt changed');
const candidate=JSON.parse(candidateBytes),attempts=[];
for(const attempt of result.attempts){
 if(attempt.candidateSha256!==candidate.executableSha256)throw Error('Mixed candidate');
 const traceBytes=await readFile(path.join(directory,attempt.trace.path));if(hash(traceBytes)!==attempt.trace.sha256)throw Error('Trace changed');
 const trace=traceBytes.toString().split('\n').filter(Boolean).map(line=>JSON.parse(line));
 let previous=-1;for(const row of trace){if(row.sequence<=previous)throw Error('Trace order invalid');previous=row.sequence;}
 const end=attempt.endpoint?.observation?.data;
 const formalPaint=!!end&&end.visible===true&&end.focused===true&&end.readable===true&&end.interactive===true&&end.placeholder===false&&(end.kind!=='pdf'||end.painted===true);
 attempts.push({...attempt,traceEvents:trace.length,endpointHasPhysicalVisibleProof:formalPaint});
}
const complete=attempts.filter(attempt=>attempt.status==='complete'),values=complete.map(attempt=>attempt.durationMs).filter(Number.isFinite).sort((a,b)=>a-b);
const median=values.length?(values[Math.floor((values.length-1)/2)]+values[Math.ceil((values.length-1)/2)])/2:null;
const resourcesBytes=await readFile(path.join(directory,'resources.jsonl')),resources=resourcesBytes.toString().split('\n').filter(Boolean).map(line=>JSON.parse(line));
const errors=resources.filter(row=>row.error||row.result?.memberReadErrors||row.fdError||!row.fdSetStable);
const report={layer:'actual isolated installed release; exact identity/config differences retained in candidate',phase:result.phase,candidate:{sourceFingerprint:candidate.sourceFingerprint,executableSha256:candidate.executableSha256,receiptSha256:result.candidateReceiptSha256},inputs:{resultSha256:hash(bytes),resourcesSha256:hash(resourcesBytes),driverInputs:result.driverInputs,fixtureManifestSha256:result.fixtureManifestSha256},attemptCounts:{total:attempts.length,complete:complete.length,failed:attempts.filter(x=>x.status==='failed').length,timeout:attempts.filter(x=>x.status==='timeout').length,cancelled:attempts.filter(x=>x.status==='cancelled').length,incomplete:attempts.filter(x=>!['complete','failed','timeout','cancelled'].includes(x.status)).length},successfulTimingDiagnostic:{samples:values.length,medianMs:median,p95Ms:values.length>=20?values[Math.ceil(values.length*.95)-1]:null,maxMs:values.length?values.at(-1):null,rule:'nearest rank; do not erase failed attempts or pool format/cache/entry groups'},rawResourceDiagnostic:{samples:resources.length,errorOrUnverifiedSamples:errors.length,peakBytes:Math.max(0,...resources.map(row=>row.result?.rssBytes??0)),stableBytes:null,ownership:'unverified; complete coalition rows retained, explicit exclusive role proof and continuous trusted windows required'},scope:'This report recomputes trace binding and descriptive statistics only. Cold process/format/version/interaction/full-matrix meaning still requires evidence review. No resource stability or whole-stage acceptance inferred.',highestVerdict:'requires-evidence-review',attempts};
await writeFile(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({output,counts:report.attemptCounts,timing:report.successfulTimingDiagnostic}));
