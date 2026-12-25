// Count one observation per cycle and action. Warm cycles in a single process
// are correlated and cannot certify an installed build's P95.
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const mib = bytes => bytes / 1048576;
const round = value => Math.round(value * 100) / 100;
const lines = file => readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
export function distribution(samples) {
  const values = samples.filter(Number.isFinite).sort((a, b) => a - b);
  const n = values.length;
  if (!n) return { n };
  const median = (values[Math.floor((n - 1) / 2)] + values[Math.floor(n / 2)]) / 2;
  return { n, median: round(median), p95: round(values[Math.ceil(n * 0.95) - 1]), max: round(values[n - 1]) };
}
export function memorySeries(samples, actions) {
  const complete = samples.filter(row => row.members && row.observerSeparateCoalition &&
    !row.memberReadErrors && row.members.some(m => m.pid === row.rootPid));
  const size = (row, match = () => true) =>
    mib(row.members.filter(match).reduce((total, member) => total + member.physFootprintBytes, 0));
  const points = [];
  const firstStable = actions.find(a => a.stage === 'stable');
  let baseline;
  for (const action of actions.filter(a => ['stable', 'idle'].includes(a.stage))) {
    // Last 800 ms of an explicit rest. Retain short and partial windows.
    const window = complete.filter(s => {
      const age = Number(BigInt(action.machAbsoluteNs) - BigInt(s.observedAtNs)) / 1e6;
      return age >= 0 && age <= 800;
    });
    const group = distribution(window.map(row => size(row)));
    const series = match => {
      const values = window.filter(row => row.members.some(match)).map(row => size(row, match));
      return values.length >= 3 ? distribution(values).median : null;
    };
    const point = { stage: action.stage, cycle: action.cycle, seconds: action.seconds,
      samples: group.n, cacheMiB: round(mib(action.cacheBytes ?? 0)) };
    if (group.n >= 3) {
      if (action === firstStable) baseline = group.median;
      Object.assign(point, { groupMiB: group.median, deltaMiB: baseline === undefined ? null : round(group.median - baseline),
        mainMiB: series(m => m.pid === window[0].rootPid),
        webMiB: series(m => m.command.includes('WebContent')), gpuMiB: series(m => m.command.includes('GPU')) });
    }
    points.push(point);
  }
  const stable = points.filter(point => point.stage === 'stable');
  return { attempted: samples.length, readable: complete.length, peakMiB: distribution(complete.map(r => size(r))).max,
    mainDescriptors: distribution(complete.map(r => r.mainDescriptors)),
    stableMiB: distribution(stable.map(p => p.groupMiB)), points };
}
// WebKit can suspend animation entirely while occluded. Bound the estimate
// to the workload, excluding setup and the deliberate idle measurements.
export function visibleWorkload(events) {
  let start, previous, visibleMs = 0, hidden = 0, gaps = 0;
  for (const event of events) {
    const data = event.observation.data;
    const at = Number(BigInt(event.machAbsoluteNs) / 1000000n);
    if (data.stage === 'pinned') start = at;
    if (start === undefined || data.visible === undefined) continue;
    const visible = data.visible === 'visible' || data.visible === true;
    if (!visible) hidden++;
    if (previous) {
      const delta = at - previous.at;
      if (delta > 2000) gaps++;
      else if (previous.visible && visible && delta > 0) visibleMs += delta;
    }
    if (data.stage === 'end') return { elapsedMs: at - start, visibleMs, hidden, gaps };
    previous = { at, visible };
  }
  return null;
}
function trial(dir) {
  if (!existsSync(path.join(dir, 'actions.jsonl'))) return null;
  const actions = lines(path.join(dir, 'actions.jsonl'));
  const rows = name => actions.filter(row => row.stage === name);
  const metric = (records, field) => distribution(records.map(row => row[field]));
  const memory = path.join(dir, 'memory.jsonl');
  const events = path.join(dir, 'events.jsonl');
  const active = rows('search'), cancels = rows('cancel');
  const written = new Map(rows('written').map(row => [row.revision, row.writtenNs]));
  const refresh = rows('updated').filter(row => written.has(row.revision)).map(row =>
    Number(BigInt(row.nodeNs) - BigInt(written.get(row.revision))) / 1e6);
  return {
    ended: rows('end').at(-1), restored: rows('restored').at(-1), exit: rows('exit').at(-1), failures: rows('failure'),
    visibility: existsSync(events) ? visibleWorkload(lines(events)) : null,
    stale: Math.max(0, ...actions.map(action => action.stale ?? 0)),
    searchMs: Object.fromEntries(['pathFeedback', 'sourceFeedback', 'clearFeedback', 'firstPath', 'firstSource', 'pdfMs', 'textMs', 'total']
      .map(field => [field, metric(active, field)])),
    changeMs: metric(cancels.filter(r => !r.clear), 'ms'), clearMs: metric(cancels.filter(r => r.clear), 'ms'),
    cancelFeedbackMs: metric(cancels, 'feedback'),
    observedRefreshMs: distribution(refresh),
    switchesMs: distribution(rows('switch').map(row => row.ms)),
    memory: existsSync(memory) ? memorySeries(lines(memory), actions) : null,
  };
}
export function report(root) {
  const attempts = lines(path.join(root, 'trials.jsonl'));
  return { scope: 'Instrumented macOS diagnostic. Per-process warm cycles.', attempts: attempts.length,
    successful: attempts.filter(a => a.ok).length,
    trials: attempts.map(a => {
      const dir = path.join(root, String(a.i)), reopen = path.join(dir, 'reopen');
      return { ...a, main: trial(dir), reopen: existsSync(reopen) ? trial(reopen) : undefined };
    }) };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(report(process.argv[2]), null, 2));
}
