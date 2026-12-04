import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { summarizeAttempts } from './performance-report.mjs';
const attempt = n => ({ metric: 'PERF03-06', format: 'markdown', dataset: 'SCALE-1000', entry: 'preview', temperature: 'process-cold/OS-cache-uncontrolled', cache: 'miss', engineState: 'first-load', buildFingerprint: 'synthetic-build', fixtureManifestSha256: 'synthetic-fixtures', environmentFingerprint: 'synthetic-environment', executionId: 'synthetic-collector-self-test', provenance: 'synthetic-tool-test', attemptId: `attempt-${n}`, independenceId: `independent-${n}`, status: 'complete', start: { clock: 'synthetic-monotonic', ms: 0 }, end: { clock: 'synthetic-monotonic', ms: n }, targetConfirmed: true, documentId: 'synthetic-document', contentVersion: 'synthetic-version' });
const samples = Array.from({ length: 20 }, (_, i) => attempt(20 - i));
test('20 unsorted synthetic samples use nearest-rank 19th value; archive raw values and diagnostic report', async () => {
  const report = summarizeAttempts(samples); assert.equal(report[0].p95Ms, 19); assert.equal(report[0].medianMs, 10.5); assert.equal(report[0].maxMs, 20);
  assert.equal(report[0].productPerformanceVerdict, 'unverified-diagnostic-only');
  const out = await mkdtemp(path.join(os.tmpdir(), 'quickfile-collector-test-'));
  try {
  await writeFile(path.join(out, 'attempts.jsonl'), samples.map(x => JSON.stringify(x)).join('\n') + '\n', { flag: 'wx' });
  await writeFile(path.join(out, 'report.json'), JSON.stringify({ purpose: 'synthetic-tool-self-test-only', report }, null, 2) + '\n', { flag: 'wx' });
  } finally { await rm(out, { recursive: true, force: true }); }
});
test('19 successes remain unverified; failure/timeout/cancelled attempts remain visible', () => {
  assert.equal(summarizeAttempts(samples.slice(1))[0].p95Ms, null);
  const result = summarizeAttempts([...samples, { ...attempt(21), status: 'failed' }, { ...attempt(22), status: 'timeout' }, { ...attempt(23), status: 'cancelled' }])[0];
  assert.equal(result.attempts.length, 23); assert.equal(result.p95Ms, 19); assert.equal(result.failed, 1); assert.equal(result.timeout, 1); assert.equal(result.cancelled, 1); assert.equal(result.functionalVerdict, 'failed');
});
test('different build/format/dataset/entry/temperature/cache/engine/environment/run/provenance never pool', () => {
  for (const key of ['buildFingerprint','format','dataset','entry','temperature','cache','engineState','fixtureManifestSha256','environmentFingerprint','executionId','provenance']) {
    const rows = structuredClone(samples); rows[19][key] = key === 'provenance' ? 'browser-diagnostic' : 'other';
    assert.ok(summarizeAttempts(rows).every(x => x.p95Ms === null), key);
  }
});
test('duplicate/dependent samples, crossed clocks, missing identity, old target and warmups are rejected', () => {
  assert.throws(() => summarizeAttempts([...samples, samples[0]]), /Duplicate/);
  for (const mutate of [v => v.end.clock = 'native', v => v.targetConfirmed = false, v => delete v.contentVersion, v => v.status = 'warmup', v => delete v.executionId]) { const row = attempt(1); mutate(row); assert.throws(() => summarizeAttempts([row])); }
});
