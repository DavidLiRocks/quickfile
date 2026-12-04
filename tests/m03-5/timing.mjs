import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { required, ns, median, p95, isSha } from './evidence.mjs';

// Every sub-scenario has a fixed budget. Additional endpoints are reported apart.
export const timingRules = Object.freeze({
  'PERF03-01': { budgetMs: 2000, end: 'shell-interactive' },
  'PERF03-02': { budgetMs: 3000, end: 'session-list-and-body-interactive' },
  'PERF03-03': { budgetMs: 5000, end: 'batch-list-interactive' },
  'PERF03-03-progress': { budgetMs: 500, end: 'batch-progress-visible' },
  'PERF03-03-response': { budgetMs: 100, end: 'control-feedback-visible' },
  'PERF03-04': { budgetMs: 100, end: 'selection-visible' },
  'PERF03-05-frame': { budgetMs: 32, end: 'frame-presented' },
  'PERF03-06': { budgetMs: 1000, end: 'body-interactive' },
  'PERF03-07': { budgetMs: 2000, end: 'pdf-first-page-painted' },
  'PERF03-08': { budgetMs: 500, end: 'body-interactive' },
  'PERF03-09-body': { budgetMs: 1000, end: 'body-interactive' },
  'PERF03-09-diagram': { budgetMs: 2000, end: 'diagram-visible' },
  'PERF03-10': { budgetMs: 3000, end: 'body-interactive' },
  'PERF03-10-response': { budgetMs: 100, end: 'control-feedback-visible' },
  'PERF03-11-edit': { budgetMs: 500, end: 'body-interactive' },
  'PERF03-11-update': { budgetMs: 1000, end: 'body-interactive' },
});
const dimensions = ['metric', 'format', 'dataset', 'entry', 'temperature', 'cache', 'engineState', 'mode', 'fixtureId', 'fixtureSha256', 'endpointId'];
const identities = ['candidateId', 'sourceFingerprint', 'executableSha256', 'fixtureManifestSha256', 'environmentFingerprint', 'executionId', 'provenance', 'buildMode', 'receiptSha256'];

export function checkScenario(scenario) {
  assert.ok(timingRules[scenario.metric], 'unknown metric');
  for (const key of dimensions) required(scenario[key], key);
  assert.ok(isSha(scenario.fixtureSha256));
  assert.ok(['preview', 'split', 'source', 'shell', 'list'].includes(scenario.mode));
}
export function checkEndpoint(row) {
  const rule = timingRules[row.metric], end = row.observation;
  assert.equal(end.event, rule.end);
  assert.equal(end.documentId, row.expected.documentId, 'target document');
  assert.equal(end.contentVersion, row.expected.contentVersion, 'target version');
  assert.equal(end.fixtureSha256, row.fixtureSha256, 'target bytes');
  assert.equal(end.endpointId, row.endpointId, 'individual diagram/page/endpoint');
  assert.equal(end.visible, true); assert.equal(end.targetConfirmed, true);
  assert.ok(Array.isArray(end.evidence) && end.evidence.length > 0, 'actual content/visual evidence required');
  for (const ref of end.evidence) { required(ref.path, 'evidence path'); assert.ok(isSha(ref.sha256)); }
  if (/body|pdf|session-list/.test(rule.end)) { assert.equal(end.readable, true); assert.equal(end.interactive, true); assert.equal(end.placeholder, false); }
  if (/pdf|diagram/.test(rule.end)) assert.equal(end.painted, true);
  if (rule.end === 'diagram-visible') assert.equal(end.sourceFallback, false);
  assert.equal(end.visibilityState, 'visible'); assert.equal(end.focused, true);
}
export function duration(row) {
  const { start, end, timingKind } = row.interval;
  assert.ok(['same-monotonic', 'external-monotonic-upper-bound'].includes(timingKind), 'cross-process intervals require an enclosing same-clock observation');
  required(start.clock, 'clock identity'); assert.equal(start.clock, end.clock, 'cross-clock subtraction forbidden');
  const elapsed = ns(end.ns) - ns(start.ns); assert.ok(elapsed >= 0n && elapsed <= BigInt(Number.MAX_SAFE_INTEGER));
  const expectedStart = row.metric === 'PERF03-01' ? 'process-start' : row.metric === 'PERF03-11-update' ? 'last-stable-external-write' : 'intent-received';
  if (timingKind === 'external-monotonic-upper-bound') {
    assert.equal(start.event, 'external-before-action'); assert.equal(end.event, 'external-after-observed-endpoint');
    assert.equal(row.interval.actionEnclosed, true); assert.equal(row.interval.observerOverheadIncluded, true);
  } else { assert.equal(start.event, expectedStart); assert.equal(end.event, timingRules[row.metric].end); }
  // Cold process and engine initialization cannot be inferred from a sample label.
  if (row.metric === 'PERF03-01' || row.temperature === 'cold-process') { required(row.processEpoch ?? row.observation?.processEpoch, 'fresh process birth identity'); assert.equal(row.freshProcessConfirmed ?? row.observation?.freshProcessConfirmed, true); }
  if (row.engineState === 'first-load') assert.equal(row.includesEngineInitialization ?? row.observation?.includesEngineInitialization, true);
  return Number(elapsed) / 1e6;
}

/** The driver is an explicitly imported caller module, never selected by a
 * fixture/receipt. It must return a genuine native/visual observation. This
 * wrapper records a conservative external interval including observation cost.
 * Timeout abort requests cancellation; it does not claim work has stopped. */
export async function collectAttempt({ receipt, scenario, expected, independenceId, driver, sink, timeoutMs = 30000, signal }) {
  checkScenario(scenario); required(independenceId, 'independenceId');
  assert.ok(Number.isSafeInteger(timeoutMs) && timeoutMs > 0);
  required(expected.documentId, 'expected document'); required(expected.contentVersion, 'expected version');
  const attemptId = randomUUID(), clock = `node-hrtime:${process.pid}:${receipt.executionId}`;
  const base = { ...Object.fromEntries(identities.map(key => [key, receipt[key]])), ...scenario, expected, independenceId, attemptId };
  await sink.append({ event: 'attempt-started', ...base, recordedAt: new Date().toISOString() });
  const controller = new AbortController(); let timer, onAbort;
  const start = { clock, ns: process.hrtime.bigint().toString(), event: 'external-before-action' };
  let status = 'complete', observation = null, error = null;
  const stop = new Promise((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(Object.assign(new Error('observation timed out; product completion unknown'), { attemptStatus: 'timeout' })); }, timeoutMs);
    onAbort = () => { controller.abort(); reject(Object.assign(new Error('cancelled; product cancellation requires separate confirmation'), { attemptStatus: 'cancelled' })); };
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
  try {
    observation = await Promise.race([Promise.resolve().then(() => { signal?.throwIfAborted(); return driver({ scenario, expected, signal: controller.signal, attemptId }); }), stop]);
    checkEndpoint({ ...base, observation });
  } catch (cause) { status = ['timeout', 'cancelled'].includes(cause?.attemptStatus) ? cause.attemptStatus : signal?.aborted ? 'cancelled' : 'failed'; error = { name: cause?.name ?? 'ThrownValue', message: cause?.message ?? String(cause) }; }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); }
  const end = { clock, ns: process.hrtime.bigint().toString(), event: 'external-after-observed-endpoint' };
  const row = { event: 'attempt-finished', ...base, status, observation, error,
    interval: { start, end, timingKind: 'external-monotonic-upper-bound', actionEnclosed: true, observerOverheadIncluded: true } };
  await sink.append(row);
  return row;
}

export function auditAttempts(events) {
  const started = new Map(), finished = new Map(), groups = new Map();
  for (const event of events) {
    assert.ok(['attempt-started', 'attempt-finished'].includes(event.event));
    checkScenario(event);
    for (const key of [...identities, 'independenceId', 'attemptId']) required(event[key], key);
    const target = event.event === 'attempt-started' ? started : finished;
    assert.ok(!target.has(event.attemptId), 'duplicate journal event'); target.set(event.attemptId, event);
  }
  for (const id of finished.keys()) assert.ok(started.has(id), 'finish without durable start');
  for (const [id, begin] of started) {
    const row = finished.get(id) ?? { ...begin, status: 'incomplete' };
    for (const key of [...identities, ...dimensions, 'independenceId']) assert.equal(row[key], begin[key], `attempt identity changed: ${key}`);
    assert.deepEqual(row.expected, begin.expected);
    assert.ok(['complete', 'failed', 'timeout', 'cancelled', 'incomplete'].includes(row.status));
    const key = JSON.stringify([...identities, ...dimensions].map(key => row[key]));
    if (!groups.has(key)) groups.set(key, []);
    const rows = groups.get(key);
    assert.ok(!rows.some(other => other.independenceId === row.independenceId), 'dependent/reused sample');
    rows.push(row);
  }
  return [...groups.values()].map(rows => {
    const first = rows[0], valid = rows.filter(row => row.status === 'complete');
    const epochs = valid.filter(row => row.metric === 'PERF03-01' || row.temperature === 'cold-process').map(row => row.processEpoch ?? row.observation?.processEpoch);
    assert.equal(new Set(epochs).size, epochs.length, 'cold samples must use independent processes');
    const values = valid.map(row => { checkEndpoint(row); return duration(row); });
    const counts = Object.fromEntries(['complete', 'failed', 'timeout', 'cancelled', 'incomplete'].map(status => [status, rows.filter(row => row.status === status).length]));
    const enough = values.length >= 20, failed = counts.failed + counts.timeout, rule = timingRules[first.metric];
    const exactOnly = valid.every(row => row.interval.timingKind === 'same-monotonic');
    let verdict = failed ? 'failed' : counts.incomplete || !enough ? 'unverified' : 'requires-endpoint-and-binding-review';
    if (!failed && !counts.incomplete && enough && p95(values) > rule.budgetMs) verdict = exactOnly ? 'failed' : 'unverified-upper-bound-over-budget';
    if (first.provenance !== 'installed-wk' || first.buildMode !== 'release') verdict = failed ? 'failed-diagnostic' : 'unverified-diagnostic-only';
    return { identity: Object.fromEntries([...identities, ...dimensions].map(key => [key, first[key]])), counts, rawMs: values,
      medianMs: enough ? median(values) : null, p95Ms: enough ? p95(values) : null, maxMs: values.length ? Math.max(...values) : null,
      budgetMs: rule.budgetMs, verdict, attempts: rows, cancellationVerdict: counts.cancelled ? 'separate-cancel-response-and-release-evidence-required' : 'not-exercised' };
  });
}
