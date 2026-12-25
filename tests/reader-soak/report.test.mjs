import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distribution, memorySeries, visibleWorkload } from './report.mjs';

test('reports nearest-rank P95 and excludes missing values from valid timings', () => {
  assert.deepEqual(distribution([null, ...Array.from({ length: 20 }, (_, i) => 20 - i)]),
    { n: 20, median: 10.5, p95: 19, max: 20 });
});
test('excludes setup, idle, hidden intervals and long gaps from observed visible time', () => {
  const event = (ms, visible, stage) => ({ machAbsoluteNs: String(ms * 1e6), observation: { data: { visible, stage } } });
  const events = [event(0, true), event(900, 'visible', 'pinned'), event(1800, true), event(2400, 'hidden'),
    event(2800, false), event(3500, true), event(6300, true), event(7100, 'visible', 'end'), event(7600, true)];
  assert.equal(visibleWorkload(events.slice(0, 5)), null);
  assert.deepEqual(visibleWorkload(events), { elapsedMs: 6200, visibleMs: 1700, hidden: 2, gaps: 1 });
});
test('keeps partial windows unverified and measures idle deltas from a fixed warm baseline', () => {
  const samples = [0, 1, 2].flatMap(k => [0, 1, 2].map(i => ({
    observerSeparateCoalition: true, rootPid: 22, memberReadErrors: k === 1 && i === 0 ? 1 : 0,
    observedAtNs: String((2000 * k + 200 * i) * 1e6),
    members: [{ pid: 22, physFootprintBytes: (50 + k + i) * 1048576, command: 'Test' }],
  })));
  const series = memorySeries(samples, [0, 1, 2].map(k => ({
    stage: k === 2 ? 'idle' : 'stable', machAbsoluteNs: String((2000 * k + 500) * 1e6),
  })));
  assert.equal(series.readable, 8);
  assert.equal(series.peakMiB, 54);
  assert.deepEqual(series.points.map(p => p.deltaMiB), [0, undefined, 2]);
});

test('never substitutes a later baseline or treats missing WebKit members as zero', () => {
  const samples = [0, 1, 2].map(i => ({
    observerSeparateCoalition: true, rootPid: 22, observedAtNs: String((2000 + 200 * i) * 1e6),
    members: [{ pid: 22, physFootprintBytes: 40 * 1048576, command: 'Test' }],
  }));
  const { points } = memorySeries(samples, [
    { stage: 'stable', machAbsoluteNs: '500000000' },
    { stage: 'stable', machAbsoluteNs: '2500000000' },
  ]);
  assert.equal(points[0].samples, 0);
  assert.equal(points[1].groupMiB, 40);
  assert.equal(points[1].deltaMiB, null);
  assert.equal(points[1].webMiB, null);
  assert.equal(points[1].gpuMiB, null);
});
