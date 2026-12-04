import assert from 'node:assert/strict';
import { nearestRank } from '../acceptance/performance/model.mjs';
const groupFields = ['metric','format','dataset','entry','temperature','cache','engineState','buildFingerprint','fixtureManifestSha256','environmentFingerprint','executionId','provenance'];
const statuses = ['complete','failed','cancelled','timeout'];
/** 0.3 report boundary: preserve all attempts; never pool differing scenario/build/fixture identities. */
export function summarizeAttempts(attempts) {
  const groups = new Map();
  for (const row of attempts) {
    for (const field of [...groupFields, 'attemptId', 'independenceId']) assert.ok(typeof row[field] === 'string' && row[field].length > 0, `Missing ${field}`);
    assert.ok(statuses.includes(row.status), 'Unknown attempt status / warmups must be separate');
    assert.ok(['synthetic-tool-test','installed-wk','browser-diagnostic'].includes(row.provenance));
    const key = JSON.stringify(groupFields.map(k => row[k]));
    if (!groups.has(key)) groups.set(key, []);
    const group = groups.get(key);
    assert.ok(!group.some(x => x.attemptId === row.attemptId || x.independenceId === row.independenceId), 'Duplicate or dependent sample');
    if (row.status === 'complete') {
      assert.equal(row.start.clock, row.end.clock, 'Cross-clock subtraction forbidden');
      assert.ok(typeof row.start.clock === 'string' && row.start.clock.length);
      assert.ok(Number.isFinite(row.start.ms) && Number.isFinite(row.end.ms) && row.end.ms >= row.start.ms);
      assert.equal(row.targetConfirmed, true, 'Actual target/version/readable content required');
      assert.ok(typeof row.documentId === 'string' && row.documentId.length && typeof row.contentVersion === 'string' && row.contentVersion.length);
    }
    group.push(structuredClone(row));
  }
  return [...groups.values()].map(rows => {
    const values = rows.filter(x => x.status === 'complete').map(x => x.end.ms - x.start.ms).sort((a,b) => a-b);
    const n = values.length, failed = rows.filter(x => x.status === 'failed').length, timeout = rows.filter(x => x.status === 'timeout').length;
    const identity = Object.fromEntries(groupFields.map(k => [k, rows[0][k]]));
    return { ...identity, attempts: rows, successfulSamples: n, failed, timeout, cancelled: rows.filter(x => x.status === 'cancelled').length,
      medianMs: n >= 20 ? (values[Math.floor((n-1)/2)] + values[Math.ceil((n-1)/2)]) / 2 : null,
      p95Ms: n >= 20 ? nearestRank(values) : null, maxMs: n ? values.at(-1) : null,
      functionalVerdict: failed || timeout ? 'failed' : n < 20 ? 'unverified-insufficient-samples' : 'samples-complete-requires-budget-and-endpoint-review',
      productPerformanceVerdict: rows[0].provenance === 'installed-wk' ? 'requires-budget-and-endpoint-review' : 'unverified-diagnostic-only' };
  });
}
