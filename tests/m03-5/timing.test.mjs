import test from 'node:test';
import assert from 'node:assert/strict';
import { rm, readFile } from 'node:fs/promises';
import path from 'node:path';
import { auditAttempts, collectAttempt, duration } from './timing.mjs';
import { journal, readJsonl } from './evidence.mjs';
import { attempt, endpoint, receipt, scenario, expected, diskReceipt } from './test-fixtures.mjs';

test('20 independent values use nearest-rank 19 and preserve diagnostic provenance', () => {
  const [report] = auditAttempts(Array.from({ length: 20 }, (_, i) => attempt(i + 1)).flat());
  assert.equal(report.p95Ms, 19); assert.equal(report.medianMs, 10.5); assert.equal(report.maxMs, 20);
  assert.equal(report.verdict, 'unverified-diagnostic-only');
});
test('failed, timeout, cancellation and interrupted attempts remain alongside 20 valid samples', () => {
  const events = Array.from({ length: 20 }, (_, i) => attempt(i + 1)).flat();
  for (const [index, status] of ['failed', 'timeout', 'cancelled'].entries()) events.push(...attempt(21 + index, { status }));
  events.push(attempt(24)[0]);
  const [report] = auditAttempts(events);
  assert.equal(report.attempts.length, 24); assert.equal(report.counts.incomplete, 1);
  assert.equal(report.counts.cancelled, 1); assert.equal(report.verdict, 'failed-diagnostic');
});
test('19 successes cannot produce a percentile; reused independence identity is rejected', () => {
  const events = Array.from({ length: 19 }, (_, i) => attempt(i + 1)).flat();
  assert.equal(auditAttempts(events)[0].p95Ms, null);
  assert.throws(() => auditAttempts([...events, ...attempt(20, { independenceId: 'independent-1' })]), /dependent/);
});
test('dataset, individual report/diagram and mode are never pooled', () => {
  const events = [...attempt(1), ...attempt(2, { dataset: 'SCALE-20' }), ...attempt(3, { mode: 'split' })];
  assert.equal(auditAttempts(events).length, 3);
});
for (const [name, mutate] of [
  ['cross-clock', row => { row.interval.end.clock = 'native-other-clock'; }],
  ['wrong version', row => { row.observation.contentVersion = 'old'; }],
  ['placeholder', row => { row.observation.placeholder = true; }],
  ['invisible', row => { row.observation.visibilityState = 'hidden'; }],
  ['missing evidence', row => { row.observation.evidence = []; }],
  ['wrong bytes', row => { row.observation.fixtureSha256 = 'b'.repeat(64); }],
  ['changed attempt identity', row => { row.fixtureId = 'smaller-replacement'; }],
]) test(`rejects ${name}`, () => { const events = attempt(1); mutate(events[1]); assert.throws(() => auditAttempts(events)); });
test('upper bounds beyond budget do not assert product failure', () => {
  const events = Array.from({ length: 20 }, (_, i) => attempt(i + 1, { provenance: 'installed-wk', buildMode: 'release' })).flat();
  for (const row of events.filter(row => row.event === 'attempt-finished')) row.interval = { timingKind: 'external-monotonic-upper-bound', actionEnclosed: true, observerOverheadIncluded: true, start: { ns: '0', clock: 'external', event: 'external-before-action' }, end: { ns: '2000000000', clock: 'external', event: 'external-after-observed-endpoint' } };
  assert.equal(auditAttempts(events)[0].verdict, 'unverified-upper-bound-over-budget');
});
test('cold process reuse and omitted engine initialization cannot pass', () => {
  const events = [...attempt(1, { temperature: 'cold-process', processEpoch: '1:100', freshProcessConfirmed: true }), ...attempt(2, { temperature: 'cold-process', processEpoch: '1:100', freshProcessConfirmed: true })];
  assert.throws(() => auditAttempts(events), /independent processes/);
  const row = attempt(1, { engineState: 'first-load' })[1]; assert.throws(() => duration(row));
});
test('collector durably starts before driver, retains thrown/timeout/cancel and does not overwrite journals', async () => {
  const fixture = await diskReceipt(), file = path.join(fixture.root, 'attempts.jsonl');
  const sink = await journal(file);
  try {
    const complete = await collectAttempt({ receipt, scenario, expected, independenceId: 'disk-1', sink,
      driver: async () => { const rows = await readJsonl(file); assert.equal(rows[0].event, 'attempt-started'); return endpoint(); } });
    assert.equal(complete.status, 'complete');
    assert.equal((await collectAttempt({ receipt, scenario, expected, independenceId: 'disk-2', sink, driver: () => { throw new Error('native read failed'); } })).status, 'failed');
    assert.equal((await collectAttempt({ receipt, scenario, expected, independenceId: 'disk-3', sink, timeoutMs: 5, driver: () => new Promise(() => {}) })).status, 'timeout');
    const controller = new AbortController(); controller.abort();
    assert.equal((await collectAttempt({ receipt, scenario, expected, independenceId: 'disk-4', sink, signal: controller.signal, driver: () => { throw new Error('must not run'); } })).status, 'cancelled');
    assert.equal(auditAttempts(await readJsonl(file))[0].attempts.length, 4);
    await assert.rejects(journal(file), /EEXIST/);
    assert.match(await readFile(file, 'utf8'), /native read failed/);
  } finally { await sink.close(); await rm(fixture.root, { recursive: true, force: true }); }
});
