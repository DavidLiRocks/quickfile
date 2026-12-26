import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distribution, foregroundWorkload, heartbeatIntervals, memorySeries, visibleWorkload } from './report.mjs';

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

function runData() {
  const actions = [], samples = [];
  for (let i = 0; i < 63; i++) {
    const idle = i >= 61, wide = i % 2 && !idle;
    actions.push({ stage: idle ? 'idle' : 'stable', cycle: i + 1, seconds: idle ? (i - 60) * 30 : undefined,
      width: wide ? 1180 : 800, height: wide ? 800 : 560, visible: 'visible',
      machAbsoluteNs: String((i * 2000 + 500) * 1e6) });
    for (let j = 0; j < 3; j++) {
      samples.push({ observerSeparateCoalition: true, rootPid: 22, observedAtNs: String((i * 2000 + j * 200) * 1e6),
        members: [{ pid: 22, physFootprintBytes: (100 - i) * 1048576, command: 'Test' },
          { pid: 23, startNs: '100', physFootprintBytes: (200 + 2 * i + (wide ? 90 : 0)) * 1048576, command: 'WebContent' }] });
    }
  }
  return { samples, actions };
}
test('compares disjoint stable windows per viewport and separates web and group idle deltas', () => {
  const { samples, actions } = runData();
  const { byViewport, points, webCoverage } = memorySeries(samples, actions);
  assert.deepEqual(webCoverage, { single: 189, identities: 1, comparable: true });
  assert.deepEqual(byViewport.map(v => [v.width, v.windows, v.metrics.webMiB.delta, v.metrics.groupMiB.delta]),
    [[800, 31, 64, 32], [1180, 30, 60, 30]]);
  assert.equal(byViewport[0].metrics.cacheMiB.delta, null);
  assert.deepEqual(points.slice(-2).map(p => [p.seconds, p.deltaMiB, p.webDeltaMiB]), [[30, 61, 122], [60, 62, 124]]);
});
test('does not backfill a hidden or short window and does not compare across a WebContent restart', () => {
  const { samples, actions } = runData();
  actions[0].visible = 'hidden';
  actions[1].height = 600;
  samples[6].memberReadErrors = 1;
  const { byViewport } = memorySeries(samples, actions);
  assert.equal(byViewport[0].metrics.groupMiB.first.n, 13);
  assert.equal(byViewport[0].metrics.groupMiB.delta, null);
  assert.equal(byViewport[1].metrics, null);
  assert.equal(byViewport[2].metrics, null);
  const restart = runData();
  for (const row of restart.samples.slice(90)) row.members[1].startNs = '101';
  const changed = memorySeries(restart.samples, restart.actions);
  assert.equal(changed.webCoverage.identities, 2);
  assert.equal(changed.points.at(-1).webDeltaMiB, null);
  assert.equal(changed.byViewport[0].metrics.webMiB.delta, null);
  assert.equal(changed.byViewport[0].metrics.groupMiB.delta, 32);
});
test('distinguishes setup, workload and idle gaps without reusing an earlier worst delay', () => {
  const mark = (stage, at, gaps, worst) => ({ stage, at, gaps, worst });
  const intervals = heartbeatIntervals([mark('ready', 0, 0, 50), mark('pinned', 1, 1, 222),
    mark('cycle', 2, 1, 222), mark('end', 3, 1, 222), mark('idle', 4, 2, 222), mark('idle', 5, 12, 1097),
    mark('done', 6, 0, 50)]);
  assert.deepEqual(intervals.map(r => [r.stage, r.added, r.newWorstMs]), [
    ['ready', null, null], ['pinned', 1, 222], ['end', 0, null],
    ['idle', 1, null], ['idle', 10, 1097], ['done', null, null],
  ]);
});

const observation = (ms, stage, visible = true, focused = true) => ({
  machAbsoluteNs: String(ms * 1e6), observation: { data: { stage, visible, focused } },
});
test('keeps a single foreground span separate from cumulative visible time', () => {
  const events = [observation(0, 'ready', false), observation(50, 'pinned', 'visible'), observation(550),
    observation(900, 'cycle', true, false), observation(1100), observation(1900, 'end'), observation(2500, 'idle', false)];
  assert.equal(visibleWorkload(events).visibleMs, 1850);
  assert.deepEqual(foregroundWorkload(events), { ended: true, elapsedMs: 1850, longestMs: 800,
    hidden: 0, unfocused: 1, unknown: 0, gaps: 0, continuousMs: null });
  assert.equal(foregroundWorkload(events.slice(1, 3)).ended, false);
  assert.equal(foregroundWorkload(events.slice(1, 3)).longestMs, 500);
  assert.equal(foregroundWorkload(events.slice(1, 3)).continuousMs, null);
  assert.equal(foregroundWorkload(events.slice(2)), null);
});
test('bounds foreground evidence at hidden, missing, regressing or widely separated samples', () => {
  const missing = observation(1400); delete missing.observation.data.focused;
  const events = [observation(0, 'pinned'), observation(500), observation(800, undefined, false), observation(1000),
    missing, observation(1600), observation(3700), observation(4600), observation(4500), observation(4900, 'end')];
  assert.deepEqual(foregroundWorkload(events), { ended: true, elapsedMs: 4900, longestMs: 900,
    hidden: 1, unfocused: 0, unknown: 1, gaps: 2, continuousMs: null });
  const ok = [observation(20, 'pinned'), { machAbsoluteNs: '80000000', observation: { data: { stage: 'switch' } } },
    observation(2020, 'cycle'), observation(3200, 'end')];
  assert.equal(foregroundWorkload(ok).continuousMs, 3180);
  assert.equal(foregroundWorkload([...ok.slice(0, 2), ...ok]).continuousMs, null);
  const late = { ...observation(2020, 'end'), machAbsoluteNs: '2020000001' };
  assert.equal(foregroundWorkload([ok[0], late]).continuousMs, null);
});
