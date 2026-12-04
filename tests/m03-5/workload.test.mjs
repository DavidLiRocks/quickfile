import test from 'node:test';
import assert from 'node:assert/strict';
import { auditWorkload, mixedActions, stressActions } from './workload.mjs';
import { hash } from './test-fixtures.mjs';
import { coalition, review, receipt } from './test-fixtures.mjs';
import { auditResources, ownership } from './resources.mjs';
import { readFileSync } from 'node:fs';
const common = { receiptSha256: hash, clock: 'synthetic-clock' };
const evidence = [{ path: 'synthetic-evidence.txt', sha256: hash }];
function load(kind, kinds) {
  return [{ event: 'workload-started', ...common, kind, dataset: kind.startsWith('stress-') ? 'SCALE-10000' : 'SCALE-1000', fileState: kind.endsWith('missing') ? 'contains-missing' : 'all-present', ns: '0' },
    ...kinds.map((action, index) => ({ event: 'workload-action', ...common, kind: action, actionId: `action-${index}`, status: 'complete', targetConfirmed: true, evidence, startedNs: String((index * 2 + 1) * 1000000), endedNs: String((index * 2 + 2) * 1000000) })),
    { event: 'workload-finished', ...common, ns: '1800000000000', contentConsistent: true, orderPreserved: true, draftsProtected: true, normalExit: true, restartRestored: true, dataLoss: false, crashed: false, cancellationReleased: true, evidence }];
}
test('30min of idle time has no mixed-load evidence', () => {
  const report = auditWorkload(load('mixed-30min', []));
  assert.equal(report.elapsedMs, 1800000); assert.equal(report.coverageVerdict, 'unverified'); assert.ok(report.problems.includes('missing draft-edit'));
});
test('all mixed actions cover the workload but cannot assert installed performance or no leaks', () => {
  const report = auditWorkload(load('mixed-30min', mixedActions));
  assert.equal(report.coverageVerdict, 'coverage-complete-requires-evidence-review'); assert.match(report.productVerdict, /^unverified/);
});
test('short run and failed/timeout action remain unverified', () => {
  const rows = load('mixed-30min', mixedActions); rows.at(-1).ns = '30000000000'; rows[2].status = 'timeout';
  const report = auditWorkload(rows); assert.equal(report.attempts.length, 8); assert.ok(report.problems.includes('failed/timeout actions')); assert.ok(report.problems.includes('less than 30 minutes'));
});
test('10000 missing and existing files are separate requirements', () => {
  const present = auditWorkload(load('stress-10000-present', stressActions)); assert.equal(present.coverageVerdict, 'coverage-complete-requires-evidence-review');
  const missing = load('stress-10000-missing', stressActions); missing[0].fileState = 'all-present';
  assert.equal(auditWorkload(missing).coverageVerdict, 'unverified');
});
function leakFixture() {
  const documents = Array.from({ length: 20 }, (_, i) => `doc-${i}`);
  const rows = load('leak-cycle', []); Object.assign(rows[0], { documents, anchorDocumentId: 'doc-0' });
  let index = 0; const resourceReports = {};
  function resource(round) {
    const path=`resource-${round}.jsonl`, phase=`round-${round}`;
    const samples=[5000,5250,5500].map((ms,sequence)=>({event:'resource-sample',sequence,receiptSha256:hash,status:'observed',observerStartNs:String(ms*1e6),observerEndNs:String((ms+1)*1e6),phaseObservedStartNs:'0',settledMs:ms,elapsedMs:ms,observerCostMs:1,
      phase:{dataset:'SCALE-1000',phase,changeId:phase,stage:'settled',activeDocumentId:'doc-0',contentVersion:'v1'},snapshot:coalition(),review:review(),attribution:ownership(coalition(),review()),fd:[],counters:null}));
    resourceReports[`${path}:${hash}`]=auditResources([{event:'resource-run-started',binding:receipt,durationMs:10000,intervalMs:250},...samples,{event:'resource-run-finished',status:'completed',elapsedMs:10000}]);
    return {resource:{path,sha256:hash,windowId:0},stableResourcePhase:phase,contentVersion:'v1',evidence};
  }
  for (let round = 1; round <= 5; round++) {
    for (const [slot, documentId] of documents.entries()) rows.splice(-1, 0, { event: 'workload-action', ...common, actionId: `switch-${index}`, kind: 'round-switch', round, slot, documentId, status: 'complete', targetConfirmed: true, evidence, startedNs: String(++index * 2000000), endedNs: String(index * 2000000 + 1) });
    rows.splice(-1, 0, { event: 'round-settled', ...common, round, documentId: 'doc-0',ns:String(index*2000000+2),...resource(round) });
  }
  for (let slot = 0; slot < 100; slot++) rows.splice(-1, 0, { event: 'workload-action', ...common, actionId: `rapid-${index}`, kind: 'rapid-switch', slot, status: 'complete', targetConfirmed: true, evidence, startedNs: String(++index * 2000000), endedNs: String(index * 2000000 + 1) });
  Object.assign(rows.at(-1),{anchorDocumentId:'doc-0',...resource('final')});
  return {rows,resourceReports};
}
test('five sequential anchored rounds plus 100 switches require actual stable resource windows', () => {
  const {rows,resourceReports}=leakFixture();
  assert.equal(auditWorkload(rows,{resourceReports}).coverageVerdict, 'coverage-complete-requires-evidence-review');
  assert.equal(auditWorkload(rows).coverageVerdict,'unverified');
  rows.splice(-2, 1); assert.equal(auditWorkload(rows,{resourceReports}).coverageVerdict, 'unverified');
});
test('RV03-M5-003 exact reviewer input is rejected; malformed anchors cannot count as coverage',()=>{
  const original=JSON.parse(readFileSync(new URL('../fixtures/performance/counterexamples.json', import.meta.url),'utf8'));
  assert.throws(()=>auditWorkload(original.workloadInput),/clock/);
  for(const mutate of [
    rows=>{rows.find(row=>row.event==='round-settled').stableResourcePhase='';},
    rows=>{rows.find(row=>row.event==='round-settled').resource.windowId=100;},
    rows=>{rows.find(row=>row.event==='round-settled').ns='0';},
    rows=>{rows.filter(row=>row.kind==='round-switch').forEach(row=>{row.round=6-row.round;});},
    rows=>{rows.find(row=>row.event==='round-settled').evidence=[];},
  ]) {
    const {rows,resourceReports}=leakFixture();mutate(rows);
    let accepted=false;try{accepted=auditWorkload(rows,{resourceReports}).coverageVerdict==='coverage-complete-requires-evidence-review';}catch{ /* A structurally rejected anchor cannot produce coverage. */ }
    assert.equal(accepted,false);
  }
});
test('cross-candidate/clock action and duplicate action identity are rejected', () => {
  for (const field of ['receiptSha256', 'clock', 'actionId']) {
    const rows = load('mixed-30min', mixedActions); rows[2][field] = field === 'actionId' ? rows[1].actionId : 'different';
    assert.throws(() => auditWorkload(rows));
  }
});
