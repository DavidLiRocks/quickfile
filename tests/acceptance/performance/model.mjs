import assert from 'node:assert/strict';

export const budgets = {
  startup: { ms: 2000, start: 'native-process-start', end: 'shell-interactive', freshProcess: true },
  markdown: { ms: 1000, start: 'open-requested', end: 'content-interactive' },
  html: { ms: 1000, start: 'open-requested', end: 'content-interactive' },
  pdf: { ms: 2000, start: 'open-requested', end: 'first-page-ready' },
  'diagram-mermaid': { ms: 2000, start: 'diagram-requested', end: 'diagram-visible', freshProcess: true },
  'diagram-dot': { ms: 2000, start: 'diagram-requested', end: 'diagram-visible', freshProcess: true },
  'diagram-flow': { ms: 2000, start: 'diagram-requested', end: 'diagram-visible', freshProcess: true },
  'diagram-sequence': { ms: 2000, start: 'diagram-requested', end: 'diagram-visible', freshProcess: true },
};
export function nearestRank(values, quantile = .95) {
  assert.ok(values.length && values.every(v => Number.isFinite(v) && v >= 0), 'Nonempty finite nonnegative samples required');
  assert.ok(quantile > 0 && quantile <= 1);
  return [...values].sort((a, b) => a - b)[Math.ceil(values.length * quantile) - 1];
}
function requiredString(value, label) { assert.ok(typeof value === 'string' && value.length > 0, label); }
export function timingDuration(record) {
  const rule = budgets[record.metric]; assert.ok(rule, 'Unknown metric');
  assert.equal(record.status, 'complete', 'Failed/missing samples cannot disappear from P95');
  const externalStartup = record.metric === 'startup' && record.clockBasis === 'external-monotonic-upper-bound';
  assert.equal(record.start.event, externalStartup ? 'external-launch-requested' : rule.start);
  assert.equal(record.end.event, externalStartup ? 'shell-observed-ready' : rule.end);
  requiredString(record.start.clock, 'Clock identity required');
  assert.equal(record.start.clock, record.end.clock, 'Cross-clock subtraction forbidden');
  if (externalStartup) {
    assert.equal(record.timingBound, 'upper-bound-CUA-launch-through-ready');
    assert.equal(record.launchEnclosed, true, 'External interval must enclose actual process launch and observed readiness');
    assert.equal(record.processAssociation?.mode, 'ordered-fresh-full-path-and-UTC-bracket');
    requiredString(record.processAssociation?.kernelBirthNs, 'Kernel process birth evidence required');
  } else if (record.metric === 'startup') assert.equal(record.clockBasis, 'native-monotonic', 'Startup requires native-clock interval or a separately labelled external upper bound');
  assert.match(record.start.ns, /^\d+$/); assert.match(record.end.ns, /^\d+$/);
  const duration = BigInt(record.end.ns) - BigInt(record.start.ns); assert.ok(duration >= 0n && duration <= BigInt(Number.MAX_SAFE_INTEGER));
  requiredString(record.buildFingerprint, 'Build fingerprint required');
  requiredString(record.fixtureManifestSha256, 'Fixture hash required');
  requiredString(record.environmentFingerprint, 'Environment identity required; do not pool machines');
  requiredString(record.processEpoch, 'Process-instance identity required');
  requiredString(record.observer, 'Readiness observer and its method required');
  requiredString(record.temperature, 'Cache/process temperature label required');
  assert.ok(['release', 'release-test-feature'].includes(record.buildMode), 'Debug timings are not release budget samples');
  assert.ok(Array.isArray(record.features));
  if (record.buildMode === 'release') assert.ok(!record.features.includes('native-test'), 'Test feature cannot be relabelled release');
  if (record.buildMode === 'release-test-feature') assert.ok(record.features.includes('native-test'));
  assert.ok(Number.isInteger(record.sample) && record.sample >= 1 && record.sample <= 20);
  if (record.metric.startsWith('diagram-')) assert.equal(record.includesEngineInitialization, true, 'First-diagram interval must include engine initialization');
  return Number(duration) / 1e6;
}
export function summarizeTimings(records) {
  const groups = new Map();
  for (const record of records) {
    const durationMs = timingDuration(record);
    const key = JSON.stringify([record.metric, record.buildFingerprint, record.buildMode, record.fixtureManifestSha256, record.environmentFingerprint, record.temperature, record.observer, record.clockBasis, record.timingBound ?? 'exact']);
    const rows = groups.get(key) ?? []; rows.push({ record, durationMs }); groups.set(key, rows);
  }
  const measured = [];
  for (const rows of groups.values()) {
    const first = rows[0].record, rule = budgets[first.metric], numbers = rows.map(row => row.record.sample);
    assert.equal(new Set(numbers).size, rows.length, 'Duplicate sample index');
    const complete = rows.length === 20 && [...numbers].sort((a, b) => a - b).every((n, i) => n === i + 1);
    if (rule.freshProcess) assert.equal(new Set(rows.map(row => row.record.processEpoch)).size, rows.length, 'Each cold-start/first-engine sample needs a fresh process');
    const values = rows.map(row => row.durationMs), p95Ms = complete ? nearestRank(values) : null;
    measured.push({ metric: first.metric, buildFingerprint: first.buildFingerprint, buildMode: first.buildMode, count: rows.length,
      rawMs: values, p95Ms, maxMs: Math.max(...values), budgetMs: rule.ms,
      budgetVerdict: !complete ? 'incomplete-20-samples' : first.buildMode !== 'release' ? 'diagnostic-only-test-feature' : first.timingBound ? p95Ms <= rule.ms ? 'within-budget-conservative-upper-bound' : 'upper-bound-over-budget-needs-exact-interval-review' : p95Ms <= rule.ms ? 'within-budget' : 'over-budget',
      observer: first.observer, timingBound: first.timingBound ?? 'exact', temperature: first.temperature, fixtureManifestSha256: first.fixtureManifestSha256, environmentFingerprint: first.environmentFingerprint });
  }
  return { measured, unmeasured: Object.keys(budgets).filter(metric => !measured.some(row => row.metric === metric)), fullAcVerdict: 'pending-functional-installation-and-all-required-measurements' };
}
/** ps RSS is KiB. Preserve process birth identity; PID alone is unsafe after reuse. */
export function parseProcessTable(text) {
  return text.trim().split('\n').filter(Boolean).map(line => {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+((?:\S+\s+){4}\S+)\s+(.+)$/);
    assert.ok(match, `Unexpected ps row: ${line}`);
    return { pid: Number(match[1]), ppid: Number(match[2]), rssBytes: Number(match[3]) * 1024, started: match[4].replace(/\s+/g, ' '), command: match[5] };
  });
}
export function attributeRss(processes, ownership) {
  const wanted = new Map();
  for (const member of ownership.exclusive) {
    requiredString(member.started, 'Process birth identity required'); requiredString(member.proof, 'Exclusive-ownership proof required');
    requiredString(member.command, 'Process command identity required');
    assert.ok(!wanted.has(member.pid), 'Duplicate owned PID'); wanted.set(member.pid, member);
  }
  const shared = new Set((ownership.shared ?? []).map(item => item.pid));
  if (ownership.complete) requiredString(ownership.evidence, 'Complete ownership attribution needs a verification record');
  for (const pid of wanted.keys()) assert.ok(!shared.has(pid), 'A shared process cannot be charged as exclusive');
  const included = [], missing = [], reused = [];
  for (const [pid, member] of wanted) {
    const actual = processes.find(row => row.pid === pid);
    if (!actual) { missing.push(pid); continue; }
    if (actual.started !== member.started || actual.command !== member.command) { reused.push(pid); continue; }
    included.push({ ...actual, role: member.role, proof: member.proof });
  }
  assert.ok(wanted.has(ownership.rootPid), 'Application root PID must be included');
  // Unrelated WebKit helpers must never be silently attributed to this application.
  const unassignedWebKit = processes.filter(row => /WebKit|WebContent|WebProcess/i.test(row.command) && !wanted.has(row.pid) && !shared.has(row.pid));
  return { rssBytes: included.reduce((sum, row) => sum + row.rssBytes, 0), included, missing, reused, unassignedWebKit,
    ownershipComplete: ownership.complete === true && missing.length === 0 && reused.length === 0,
    ownershipEvidence: ownership.evidence ?? null };
}
export function summarizeRss(records) {
  const runFields = ['executionId', 'environmentFingerprint', 'fixtureManifestSha256', 'rootPid', 'rootStartNs', 'resourceCoalition', 'processEpoch'];
  const missingIdentity = row => runFields.filter(key => key === 'rootPid'
    ? !Number.isInteger(row[key]) || row[key] <= 0
    : typeof row[key] !== 'string' || !row[key].length || (['rootStartNs', 'resourceCoalition'].includes(key) && !/^[1-9]\d*$/.test(row[key])));
  const groupKey = row => [row.buildFingerprint, row.buildMode, row.scenario, ...runFields.map(key => row[key] ?? null)];
  for (const row of records) {
    assert.ok(Number.isFinite(row.rssBytes) && row.rssBytes >= 0); requiredString(row.buildFingerprint, 'RSS build fingerprint required');
    assert.ok(['release', 'release-test-feature'].includes(row.buildMode));
  }
  const phases = [];
  const keys = new Set(records.map(row => JSON.stringify([...groupKey(row), row.phase])));
  for (const key of keys) {
    const rows = records.filter(row => JSON.stringify([...groupKey(row), row.phase]) === key);
    const first = rows[0], { buildFingerprint, buildMode, scenario, phase } = first;
    const missing = [...new Set(rows.flatMap(missingIdentity))];
    const identity = Object.fromEntries(runFields.map(name => [name, first[name] ?? null]));
    const stable = rows.filter(row => row.settledMs >= 5000 && row.ownershipComplete);
    const stableBytes = !missing.length && stable.length >= 3 && rows.every(row => row.ownershipComplete) ? nearestRank(stable.map(row => row.rssBytes), .5) : null;
    const budgetBytes = (scenario === 'empty' ? 120 : 300) * 1024 * 1024;
    phases.push({ buildFingerprint, buildMode, scenario, ...identity, missingIdentity: missing, phase, samples: rows.length, stableSamples: stable.length,
      stableBytes, observedPeakBytes: Math.max(...rows.map(row => row.rssBytes)), budgetBytes,
      budgetVerdict: missing.length ? 'pending-run-identity' : buildMode !== 'release' ? 'diagnostic-only-test-feature' : stableBytes === null ? 'pending-ownership-or-5s-settle' : stableBytes <= budgetBytes ? 'within-budget' : 'over-budget' });
  }
  const loops = [];
  for (const key of new Set(records.filter(row => row.scenario !== 'empty').map(row => JSON.stringify(groupKey(row))))) {
    const relevant = records.filter(row => JSON.stringify(groupKey(row)) === key);
    const first = relevant[0], { buildFingerprint, buildMode, scenario } = first;
    const identity = Object.fromEntries(runFields.map(name => [name, first[name] ?? null]));
    const rounds = ['round-1', 'round-2', 'round-3'].map(phase => phases.find(row => JSON.stringify(groupKey(row)) === key && row.phase === phase));
    const complete = rounds.every(row => row?.stableBytes !== null && row?.stableBytes !== undefined);
    const anchors = relevant.filter(row => /^round-/.test(row.phase));
    const sameAnchor = new Set(anchors.map(row => row.activeDocumentId)).size === 1 && anchors.every(row => row.activeDocumentId);
    const runComplete = complete && sameAnchor && relevant.every(row => !missingIdentity(row).length);
    loops.push({ buildFingerprint, buildMode, scenario, ...identity, complete: runComplete, sameAnchor,
      stableBytes: rounds.map(row => row?.stableBytes ?? null),
      deltaBytes: runComplete ? [rounds[1].stableBytes - rounds[0].stableBytes, rounds[2].stableBytes - rounds[1].stableBytes] : null,
      verdict: 'review-required-no-spec-defined-automatic-leak-tolerance' });
  }
  return { phases, loops, fullAcVerdict: 'pending-process-ownership-renderer-counters-and-trend-review' };
}
export function measurementPlan() {
  return { schemaVersion: 1, status: 'prepared-not-executed', metrics: Object.entries(budgets).map(([metric, rule]) => ({ metric, samples: Array.from({ length: 20 }, (_, i) => ({ sample: i + 1, status: 'unexecuted', actualNs: null })), ...rule })),
    memory: { scenarios: ['empty', 'mixed-20', 'mixed-20-with-10-diagrams'], cycles: 3, returnToSameActiveDocument: true, settleMs: 5000, sampleIntervalMs: 250, include: 'app + proven-exclusive WebView/worker RSS', leakVerdict: 'review actual trend; no invented numeric tolerance' },
    releaseBoundary: 'Final budgets use production release without native-test/WDIO; optimized test-feature builds are diagnostic only',
    installer: { architecture: 'arm64', compressedBudgetBytes: 25 * 1024 * 1024, actualBytes: null, sha256: null },
    pendingConnections: ['Production UserTiming readiness markers (no new permissions)', 'Native-clock startup interval/handshake', 'Proof of exclusive WebKit/helper process ownership', 'Final release build receipt and installer'] };
}
