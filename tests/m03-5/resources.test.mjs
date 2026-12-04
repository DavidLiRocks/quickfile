import test from 'node:test';
import assert from 'node:assert/strict';
import { ownership, countFds, auditResources, rssBudgets, checkCounters } from './resources.mjs';
import { coalition, review, receipt } from './test-fixtures.mjs';
import { readFileSync } from 'node:fs';
test('exclusive complete set includes main, WebContent, GPU and in-process worker proof', () => {
  assert.equal(ownership(coalition(), review()).complete, true);
  assert.equal(ownership(coalition(), null).complete, false);
});
for (const [name, mutate] of [
  ['unreviewed GPU/helper', snapshot => { snapshot.members.push({ pid: 4, startNs: '400', rssBytes: 1, command: '/extra' }); }],
  ['PID reuse', snapshot => { snapshot.members[1].startNs = '999'; }],
  ['root reuse', snapshot => { snapshot.rootStartNs = '999'; }],
  ['observer same coalition', snapshot => { snapshot.observerSeparateCoalition = false; }],
  ['RSS sum mismatch', snapshot => { snapshot.rssBytes--; }],
  ['missing member read', snapshot => { snapshot.memberReadErrors = 1; }],
]) test(`ownership fails closed: ${name}`, () => { const snapshot = coalition(); mutate(snapshot); assert.equal(ownership(snapshot, review()).complete, false); });
test('fd counts only numeric descriptors and requires exact queried PID', () => {
  assert.equal(countFds('p123\nfcwd\nftxt\nf0\nf1u\nf22\n', 123), 3);
  assert.throws(() => countFds('p456\nf1\n', 123));
});
function resourceRun(dataset = 'SCALE-1000') {
  const snapshot = coalition(), reviewed = review();
  const samples = [5000, 5250, 5500].map((ms, sequence) => ({ event: 'resource-sample', sequence, receiptSha256: receipt.receiptSha256, status: 'observed', observerStartNs: String(ms * 1e6), observerEndNs: String((ms + 1) * 1e6), elapsedMs: ms, observerCostMs: 1, settledMs: ms, phaseObservedStartNs: '0',
    phase: { dataset, phase: 'baseline', changeId: 'stable-1', stage: 'settled', activeDocumentId: 'same', contentVersion: 'v1' }, snapshot, review: reviewed, attribution: ownership(snapshot, reviewed), fd: [], counters: null }));
  return [{ event: 'resource-run-started', binding: receipt, durationMs: 1800000 }, ...samples, { event: 'resource-run-finished', status: 'completed', elapsedMs: 1800000 }];
}
test('1000 library keeps 450MiB budget and requires 5s/3 samples', () => {
  assert.equal(rssBudgets['SCALE-1000'], 450 * 1048576);
  const report = auditResources(resourceRun()); assert.equal(report.phases[0].stableBytes, 150 * 1048576);
  const rows = resourceRun(); rows.splice(2, 1); rows[2].sequence = 1;
  assert.equal(auditResources(rows).phases[0].stableBytes, null);
});
test('empty 120MiB threshold remains failed and 30min timer alone proves no workload', () => {
  const report = auditResources(resourceRun('empty'));
  assert.equal(report.phases[0].budgetVerdict, 'failed'); assert.match(report.workloadVerdict, /^unverified/);
});
test('interrupted samples and unknown attribution never produce leak/ownership passes', () => {
  const rows = resourceRun(); rows.pop(); rows[2].status = 'error'; rows[2].error = { message: 'helper unavailable' };
  const report = auditResources(rows); assert.equal(report.runStatus, 'incomplete'); assert.equal(report.errors.length, 1); assert.equal(report.phases[0].stableBytes, null);
});
test('forged computed attribution is rejected against original member inventory', () => {
  const rows = resourceRun(); rows[1].attribution.complete = false;
  assert.throws(() => auditResources(rows), /reproduce/);
});
test('forged five-second settling cannot count samples collected immediately after a phase starts', () => {
  const rows = resourceRun(); rows[1].phaseObservedStartNs = rows[1].observerStartNs;
  assert.throws(() => auditResources(rows), /settle duration/);
});
test('counter sidecar is bound to target/version/phase and keeps observer provenance separate', () => {
  const phase = { activeDocumentId: 'doc', contentVersion: 'v1', changeId: 'phase-1' };
  const value = { ...phase, receiptSha256: receipt.receiptSha256, observationId: 'observation-1', observerMethod: 'synthetic-tool-test', provenance: 'browser-diagnostic', counts: { dom: 20, blob: 0, worker: 1, listener: 4, frame: 1, activePreview: 1, activeWatch: 1 }, evidence: [{ path: 'test', sha256: receipt.receiptSha256 }] };
  assert.match(checkCounters(value, receipt, phase).timingRelationship, /no cross-clock/);
  assert.throws(() => checkCounters({ ...value, contentVersion: 'old' }, receipt, phase));
  delete value.counts.blob; assert.throws(() => checkCounters(value, receipt, phase));
});
test('RV03-M5-002 exact reviewer input never combines interrupted valid points',()=>{
  const original=JSON.parse(readFileSync(new URL('../fixtures/performance/counterexamples.json', import.meta.url),'utf8'));
  const report=auditResources(original.resourceInput);
  assert.equal(report.errors.length,2);assert.ok(report.phases.every(row=>row.stableBytes===null));
  assert.equal(report.interruptions.length,2);
});
test('after collector/ownership/gap interruption a fresh continuous 5s plus 3 points is required',()=>{
  for(const kind of ['error','ownership','gap']) {
    const rows=resourceRun(), template=structuredClone(rows[1]);rows.splice(1,3);
    const at=(ms,sequence)=>({...structuredClone(template),sequence,observerStartNs:String(ms*1e6),observerEndNs:String((ms+1)*1e6),elapsedMs:ms,settledMs:ms});
    rows.splice(1,0,at(5000,0),at(5250,1));
    if(kind==='error'){rows[2].status='error';rows[2].error={message:'retained error'};}
    if(kind==='ownership'){rows[2].snapshot.ownershipComplete=false;rows[2].attribution=ownership(rows[2].snapshot,rows[2].review);}
    const resume=kind==='gap'?8000:5500;
    rows.splice(-1,0,...Array.from({length:23},(_,i)=>at(resume+i*250,i+2)));
    const report=auditResources(rows);const stable=report.phases.filter(row=>row.stableBytes!==null);
    assert.equal(stable.length,1);assert.equal(stable[0].stableSamples,3);assert.equal(stable[0].firstSequence,2);
  }
});
