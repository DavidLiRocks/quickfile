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
// Fix the windows before dropping invalid measurements. A missing first
// observation must not silently move the comparison to a later cycle.
function viewportTrends(stable, sameWebProcess) {
  const groups = new Map(), span = 15;
  for (const point of stable) {
    if (!(point.width > 0 && point.height > 0)) continue;
    const key = point.width + 'x' + point.height;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(point);
  }
  return Array.from(groups.values(), rows => {
    const { width, height } = rows[0];
    const result = { width, height, windows: rows.length, span };
    if (rows.length < 2 * span) return { ...result, metrics: null };
    const compare = field => {
      const measure = window => distribution(window.map(p => p.visible && p.samples >= 3 ? p[field] : null));
      const first = measure(rows.slice(0, span)), last = measure(rows.slice(-span));
      const valid = first.n === span && last.n === span && (field !== 'webMiB' || sameWebProcess);
      return { first, last, delta: valid ? round(last.median - first.median) : null };
    };
    const metrics = ['groupMiB', 'mainMiB', 'webMiB', 'gpuMiB', 'cacheMiB'];
    return { ...result, metrics: Object.fromEntries(metrics.map(field => [field, compare(field)])) };
  });
}
export function memorySeries(samples, actions) {
  const complete = samples.filter(row => row.members && row.observerSeparateCoalition &&
    !row.memberReadErrors && row.members.some(m => m.pid === row.rootPid));
  const size = (row, match = () => true) =>
    mib(row.members.filter(match).reduce((total, member) => total + member.physFootprintBytes, 0));
  const web = member => member.command.includes('WebContent');
  const identities = new Set();
  let single = 0;
  for (const row of complete) {
    const members = row.members.filter(web);
    if (members.length !== 1 || !members[0].pid || !members[0].startNs) continue;
    single++;
    identities.add(members[0].pid + ':' + members[0].startNs);
  }
  const comparable = single === complete.length && identities.size === 1;
  const points = [];
  const firstStable = actions.find(a => a.stage === 'stable');
  let baseline, webBaseline;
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
      width: action.width, height: action.height, visible: action.visible === 'visible' || action.visible === true,
      samples: group.n, cacheMiB: Number.isFinite(action.cacheBytes) ? round(mib(action.cacheBytes)) : null };
    if (group.n >= 3) {
      const webMiB = series(web);
      if (action === firstStable) { baseline = group.median; webBaseline = webMiB; }
      Object.assign(point, { groupMiB: group.median, deltaMiB: baseline === undefined ? null : round(group.median - baseline),
        mainMiB: series(m => m.pid === window[0].rootPid),
        webMiB, webDeltaMiB: comparable && Number.isFinite(webBaseline) ? round(webMiB - webBaseline) : null,
        gpuMiB: series(m => m.command.includes('GPU')) });
    }
    points.push(point);
  }
  const stable = points.filter(point => point.stage === 'stable');
  return { attempted: samples.length, readable: complete.length, peakMiB: distribution(complete.map(r => size(r))).max,
    mainDescriptors: distribution(complete.map(r => r.mainDescriptors)),
    webCoverage: { single, identities: identities.size, comparable },
    byViewport: viewportTrends(stable, comparable),
    stableMiB: distribution(stable.map(p => p.groupMiB)), points };
}

// The driver samples a cumulative counter and a lifetime maximum. An unchanged
// maximum says nothing about the length of a newly observed gap.
export function heartbeatIntervals(actions) {
  const intervals = [];
  let previous;
  for (const { stage, cycle, seconds, visible, at, gaps, worst } of actions) {
    if (!Number.isSafeInteger(gaps) || !Number.isFinite(worst)) continue;
    const valid = previous && at >= previous.at && gaps >= previous.gaps && worst >= previous.worst;
    const added = valid ? gaps - previous.gaps : null;
    if (added !== 0 || ['pinned', 'end', 'idle', 'done'].includes(stage)) {
      intervals.push({ stage, cycle, seconds, visible, at, gaps, worst, added,
        from: previous?.at, newWorstMs: added > 0 && worst > previous.worst ? worst : null });
    }
    previous = { at, gaps, worst };
  }
  return intervals;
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
// A visible but unfocused window does not establish uninterrupted foreground
// time. Preserve the longest observed span even when the run never reached end.
export function foregroundWorkload(events) {
  const ms = ns => Number(ns / 1000000n);
  let start, previous, span = 0n, longest = 0n, hidden = 0, unfocused = 0, unknown = 0, gaps = 0;
  for (const { observation: { data }, machAbsoluteNs } of events) {
    const at = BigInt(machAbsoluteNs);
    if (start === undefined) {
      if (data.stage !== 'pinned') continue;
      start = at;
    } else if (data.stage === 'pinned') {
      // Do not bridge two workloads, even if no end marker was recorded.
      gaps++;
      previous = undefined;
    }
    const ended = data.stage === 'end';
    if (!ended && data.stage !== 'pinned' && data.visible === undefined && data.focused === undefined) continue;
    const visible = data.visible === true || data.visible === 'visible';
    const active = visible && data.focused === true;
    if (data.visible === false || data.visible === 'hidden') hidden++;
    else if (data.focused === false) unfocused++;
    else if (!active) unknown++;
    const delta = previous ? at - previous.at : 0n;
    const gap = delta < 0n || delta > 2000000000n;
    if (gap) gaps++;
    span = previous?.active && active && !gap ? span + delta : 0n;
    if (span > longest) longest = span;
    previous = { at, active };
    if (ended) return { ended, elapsedMs: ms(at - start), longestMs: ms(longest), hidden, unfocused, unknown, gaps,
      continuousMs: hidden || unfocused || unknown || gaps ? null : ms(span) };
  }
  if (start === undefined) return null;
  return { ended: false, elapsedMs: ms(previous.at - start), longestMs: ms(longest), hidden, unfocused, unknown, gaps, continuousMs: null };
}

function trial(dir) {
  if (!existsSync(path.join(dir, 'actions.jsonl'))) return null;
  const actions = lines(path.join(dir, 'actions.jsonl'));
  const rows = name => actions.filter(row => row.stage === name);
  const metric = (records, field) => distribution(records.map(row => row[field]));
  const memory = path.join(dir, 'memory.jsonl');
  const events = path.join(dir, 'events.jsonl');
  const observations = existsSync(events) ? lines(events) : [];
  const active = rows('search'), cancels = rows('cancel'), switches = rows('switch');
  const slowest = switches.reduce((max, row) => Number.isFinite(row.ms) && (!max || row.ms > max.ms) ? row : max, null);
  const written = new Map(rows('written').map(row => [row.revision, row.writtenNs]));
  const refresh = rows('updated').filter(row => written.has(row.revision)).map(row =>
    Number(BigInt(row.nodeNs) - BigInt(written.get(row.revision))) / 1e6);
  return {
    ended: rows('end').at(-1), restored: rows('restored').at(-1), exit: rows('exit').at(-1), failures: rows('failure'),
    visibility: visibleWorkload(observations), foreground: foregroundWorkload(observations),
    stale: Math.max(0, ...actions.map(action => action.stale ?? 0)),
    searchMs: Object.fromEntries(['pathFeedback', 'sourceFeedback', 'clearFeedback', 'firstPath', 'firstSource', 'pdfMs', 'textMs', 'total']
      .map(field => [field, metric(active, field)])),
    changeMs: metric(cancels.filter(r => !r.clear), 'ms'), clearMs: metric(cancels.filter(r => r.clear), 'ms'),
    cancelFeedbackMs: metric(cancels, 'feedback'),
    observedRefreshMs: distribution(refresh),
    switchesMs: metric(switches, 'ms'),
    slowestSwitch: slowest && { cycle: slowest.cycle, target: slowest.n, ms: slowest.ms },
    heartbeat: heartbeatIntervals(actions),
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
