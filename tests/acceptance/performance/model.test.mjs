import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, rm } from 'node:fs/promises';
import { nearestRank, timingDuration, summarizeTimings, parseProcessTable, attributeRss, summarizeRss, measurementPlan } from './model.mjs';
import { markdownBenchmark, performanceFixtures } from './fixtures.mjs';
import { measureArtifact } from './artifact.mjs';
import { associate } from './associate.mjs';

// Synthetic values below exercise the measurement tool only, never product evidence.
function sample(sample, metric = 'markdown', buildMode = 'release') {
  const rule = measurementPlan().metrics.find(row => row.metric === metric);
  return { metric, status: 'complete', sample, buildMode, features: buildMode === 'release' ? ['custom-protocol'] : ['custom-protocol', 'native-test'],
    buildFingerprint: 'synthetic-build', fixtureManifestSha256: 'synthetic-fixture', environmentFingerprint: 'synthetic-environment', processEpoch: `process-${sample}`, observer: 'synthetic-observer', temperature: 'process-cold/OS-cache-not-reset',
    start: { event: rule.start, clock: `page-${sample}`, ns: '1000000000000000000' }, end: { event: rule.end, clock: `page-${sample}`, ns: String(1000000000000000000n + BigInt(sample * 1000000)) },
    clockBasis: metric === 'startup' ? 'native-monotonic' : 'webview-monotonic', includesEngineInitialization: true };
}
test('measurement tool: nearest rank uses 19th of 20 unsorted samples, preserving maximum', () => {
  const report = summarizeTimings(Array.from({ length: 20 }, (_, i) => sample(20 - i)));
  assert.equal(report.measured[0].p95Ms, 19); assert.equal(report.measured[0].maxMs, 20);
  assert.equal(nearestRank([0, 3, 2, 1]), 3);
});
test('measurement tool: 19 samples stay incomplete; failed and duplicate samples cannot be discarded', () => {
  assert.equal(summarizeTimings(Array.from({ length: 19 }, (_, i) => sample(i + 1))).measured[0].p95Ms, null);
  assert.throws(() => summarizeTimings([sample(1), sample(1)]), /Duplicate/);
  assert.throws(() => timingDuration({ ...sample(1), status: 'failed' }), /cannot disappear/);
});
test('measurement tool: distinct clocks and uncalibrated startup are rejected', () => {
  const row = sample(1); row.end.clock = 'native'; assert.throws(() => timingDuration(row), /Cross-clock/);
  assert.throws(() => timingDuration({ ...sample(1, 'startup'), clockBasis: 'webview-monotonic' }), /native-clock/);
});
test('measurement tool: test-feature samples cannot pass final release budgets', () => {
  const report = summarizeTimings(Array.from({ length: 20 }, (_, i) => sample(i + 1, 'markdown', 'release-test-feature')));
  assert.equal(report.measured[0].budgetVerdict, 'diagnostic-only-test-feature');
  assert.throws(() => timingDuration({ ...sample(1), features: ['native-test'] }), /cannot be relabelled/);
});
test('measurement tool: first-engine initialization and fresh process identity are mandatory', () => {
  assert.throws(() => timingDuration({ ...sample(1, 'diagram-dot'), includesEngineInitialization: false }), /initialization/);
  assert.throws(() => summarizeTimings([sample(1, 'diagram-dot'), { ...sample(2, 'diagram-dot'), processEpoch: 'process-1' }]), /fresh process/);
});
test('external CUA startup upper-bound stays distinct and cannot misclassify an over-budget upper bound as product failure', () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({ ...sample(i + 1, 'startup'), clockBasis: 'external-monotonic-upper-bound',
    timingBound: 'upper-bound-CUA-launch-through-ready', launchEnclosed: true,
    processAssociation: { mode: 'ordered-fresh-full-path-and-UTC-bracket', kernelBirthNs: String(i + 1) },
    start: { event: 'external-launch-requested', clock: 'one-cua-js-context', ns: '0' }, end: { event: 'shell-observed-ready', clock: 'one-cua-js-context', ns: '2100000000' } }));
  assert.equal(summarizeTimings(rows).measured[0].budgetVerdict, 'upper-bound-over-budget-needs-exact-interval-review');
  assert.throws(() => timingDuration({ ...rows[0], launchEnclosed: false }), /enclose/);
  assert.throws(() => timingDuration({ ...rows[0], processAssociation: null }));
});
test('non-UI watcher association requires exact path, count, sequence and UTC birth brackets', () => {
  const base = Date.parse('2026-11-30T00:00:00Z');
  const observations = [1, 2].map(i => ({ launchSequence: i, executionId: 'E', binaryPath: '/app/executable', launchRequestedUTC: new Date(base + i * 1000).toISOString(), readyObservedUTC: new Date(base + i * 1000 + 500).toISOString() }));
  const records = [1, 2].map(i => ({ type: 'fresh-process-seen', fresh: true, executionId: 'E', binaryPath: '/app/executable', kernelBirthNs: String(i), processEpoch: `P${i}`, birthUTCLowerMs: base + i * 1000 + 10, birthUTCUpperMs: base + i * 1000 + 20 }));
  assert.deepEqual(associate(observations, records).map(row => row.processEpoch), ['P1', 'P2']);
  assert.throws(() => associate(observations, records.slice(1)), /count/);
  assert.throws(() => associate([{ ...observations[0], binaryPath: '/other' }, observations[1]], records));
  assert.throws(() => associate([{ ...observations[0], launchSequence: 2 }, observations[1]], records), /continuous/);
  assert.throws(() => associate([{ ...observations[0], readyObservedUTC: new Date(base).toISOString() }, observations[1]], records));
});
const text = ' 100 1 20000 Mon Nov 30 12:01:00 2026 /tmp/QuickFile.app/Contents/MacOS/quickfile\n 101 100 10000 Mon Nov 30 12:01:01 2026 /System/WebKit WebContent\n 102 1 900000 Mon Nov 30 12:00:00 2026 /System/Shared WebKit\n';
const table = parseProcessTable(text);
const ownership = { rootPid: 100, complete: true, evidence: 'synthetic ownership record', exclusive: table.slice(0, 2).map(row => ({ ...row, role: 'app-exclusive', proof: 'synthetic trace' })), shared: [{ pid: 102, proof: 'synthetic unrelated browser' }] };
test('measurement tool: RSS converts KiB once, deduplicates membership and excludes shared WebKit', () => {
  const result = attributeRss(table, ownership); assert.equal(result.rssBytes, 30000 * 1024); assert.equal(result.ownershipComplete, true);
  assert.throws(() => attributeRss(table, { ...ownership, exclusive: [...ownership.exclusive, ownership.exclusive[0]] }), /Duplicate owned/);
  assert.throws(() => attributeRss(table, { ...ownership, shared: [{ pid: 100 }] }), /shared process/);
});
test('measurement tool: recycled/missing PID and unverified ownership never become complete', () => {
  assert.equal(attributeRss(table.slice(0, 1), ownership).ownershipComplete, false);
  const changed = table.map(row => row.pid === 101 ? { ...row, started: 'new process' } : row);
  assert.deepEqual(attributeRss(changed, ownership).reused, [101]);
  assert.throws(() => attributeRss(table, { ...ownership, evidence: null }), /verification record/);
});
test('measurement tool: three RSS rounds keep raw growth and require same active anchor; no invented leak pass', () => {
  const rows = [1, 2, 3].flatMap(round => Array.from({ length: 3 }, (_, index) => ({ buildFingerprint: 'synthetic', buildMode: 'release', scenario: 'mixed-20', phase: `round-${round}`, activeDocumentId: 'A', rssBytes: (100 + round) * 1024 * 1024 + index, settledMs: 5000, ownershipComplete: true,
    executionId: 'same-run', environmentFingerprint: 'same-machine', fixtureManifestSha256: 'same-fixture', processEpoch: '100:123', rootPid: 100, rootStartNs: '123', resourceCoalition: '900' })));
  const report = summarizeRss(rows); assert.equal(report.loops[0].complete, true); assert.deepEqual(report.loops[0].deltaBytes, [1024 * 1024, 1024 * 1024]);
  assert.match(report.loops[0].verdict, /review-required/);
  rows[8].activeDocumentId = 'B'; assert.equal(summarizeRss(rows).loops[0].complete, false); assert.equal(summarizeRss(rows).loops[0].deltaBytes, null);
  rows[0].ownershipComplete = false; assert.equal(summarizeRss(rows).phases[0].stableBytes, null);
});
test('M7-T01 original cross-machine/process reproduction remains incomplete when execution/fixture identities are absent', () => {
  const rows = [1, 2, 3].flatMap(round => Array.from({ length: 3 }, () => ({
    buildFingerprint: 'same-release', buildMode: 'release', scenario: 'mixed-20', phase: `round-${round}`, activeDocumentId: 'doc-A',
    environmentFingerprint: `machine-${round}`, processEpoch: `process-${round}`, rootPid: 100 + round, rootStartNs: String(round * 100),
    resourceCoalition: String(1000 + round), rssBytes: 100 * 1024 * 1024, settledMs: 5000, ownershipComplete: true,
  })));
  const report = summarizeRss(rows);
  assert.equal(report.loops.length, 3); assert.ok(report.loops.every(row => !row.complete));
  assert.ok(report.phases.every(row => row.budgetVerdict === 'pending-run-identity' && row.stableBytes === null));
});
test('M7-T01 complete identities still split restarted roots, runs, machines and fixtures; partial stable phases cannot pool', () => {
  const base = { buildFingerprint: 'B', buildMode: 'release', scenario: 'mixed-20', executionId: 'R', environmentFingerprint: 'E', fixtureManifestSha256: 'F',
    processEpoch: '10:100', rootPid: 10, rootStartNs: '100', resourceCoalition: '200', activeDocumentId: 'A', settledMs: 5000, ownershipComplete: true, rssBytes: 1 };
  for (const key of ['executionId', 'environmentFingerprint', 'fixtureManifestSha256', 'processEpoch', 'rootPid', 'rootStartNs', 'resourceCoalition']) {
    const rows = [1, 2, 3].flatMap(round => Array.from({ length: 3 }, () => ({ ...base, phase: `round-${round}`, [key]: key === 'rootPid' ? 10 + round : `${round}${base[key]}` })));
    assert.ok(summarizeRss(rows).loops.every(row => !row.complete), `Mixed ${key} cannot form a three-round run`);
  }
  const partial = [1, 2, 3].map(rootPid => ({ ...base, phase: 'round-1', rootPid }));
  assert.ok(summarizeRss(partial).phases.every(row => row.stableSamples === 1 && row.stableBytes === null));
});
test('M7-T01 one root may change exclusive helper membership without invalidating the run identity', () => {
  const rows = [1, 2, 3].flatMap(round => Array.from({ length: 3 }, () => ({ buildFingerprint: 'B', buildMode: 'release', scenario: 'mixed-20',
    executionId: 'R', environmentFingerprint: 'E', fixtureManifestSha256: 'F', processEpoch: '10:100', rootPid: 10, rootStartNs: '100', resourceCoalition: '200',
    phase: `round-${round}`, activeDocumentId: 'A', settledMs: 5000, ownershipComplete: true, rssBytes: 1, members: [{ pid: 1000 + round }] })));
  assert.equal(summarizeRss(rows).loops[0].complete, true);
});
test('measurement tool: zero actual inputs produce no fabricated timing metrics', () => {
  const report = summarizeTimings([]); assert.equal(report.measured.length, 0); assert.equal(report.unmeasured.length, 8);
  assert.equal(measurementPlan().installer.actualBytes, null);
});
test('measurement inputs: exact standard MD/HTML/resource sizes and 20 distinct real identities', async t => {
  assert.equal(markdownBenchmark().length, 102400); assert.equal(markdownBenchmark().toString().split('\n').length, 1000);
  const manifest = await performanceFixtures(); t.after(() => rm(manifest.root, { recursive: true, force: true }));
  assert.equal(manifest.mixed.length, 20); assert.equal(new Set(manifest.mixed).size, 20);
  assert.equal((await readFile(manifest.files['HTML-A'])).length, 512000);
  assert.equal(manifest.entries.find(row => row.id === 'HTML-A').loadedResourceBytes, 2097152);
  assert.equal(manifest.entries.find(row => row.id === 'PDF-A').pages, 200);
  assert.equal(manifest.mixedWithDiagrams.length, 20);
  assert.ok(manifest.entries.filter(row => row.id.startsWith('FIRST-')).every(row => row.modelItems <= 50));
});
test('measurement tool: installer measurement refuses a test-feature/debug receipt before inspecting files', async () => {
  await assert.rejects(measureArtifact({ receipt: { buildMode: 'release-test-feature', features: ['native-test'] } }), /PRODUCTION_RELEASE/);
});
