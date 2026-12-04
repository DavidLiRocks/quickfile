import assert from 'node:assert/strict';
import { isSha, ns, required } from './evidence.mjs';

export const mixedActions = ['switch', 'search', 'resize', 'draft-edit', 'external-write', 'theme', 'locale', 'diagram-zoom'];
export const stressActions = ['restore', 'scroll-to-end', 'region-keyboard', 'cross-group', 'move', 'pin', 'remove', 'batch-add', 'batch-cancel', 'locate-active', 'external-write', 'exit', 'restart'];

/** Audits actual driver events, not a timer or a pre-filled job plan. Resources
 * and visual artifacts remain separate inputs; passing coverage is never a
 * product or leak verdict. All unsuccessful actions remain in attempts. */
export function auditWorkload(events, { resourceReports = {} } = {}) {
  for (const row of events) assert.ok(['workload-started', 'workload-finished', 'workload-action', 'round-settled'].includes(row.event), 'unknown workload event');
  const starts = events.filter(row => row.event === 'workload-started'), ends = events.filter(row => row.event === 'workload-finished');
  assert.equal(starts.length, 1); assert.ok(ends.length <= 1);
  const begin = starts[0], end = ends[0], attempts = events.filter(row => row.event === 'workload-action');
  assert.equal(events[0], begin, 'start must be first'); if (end) assert.equal(events.at(-1), end, 'finish must be last');
  assert.ok(['leak-cycle', 'mixed-30min', 'stress-10000-present', 'stress-10000-missing'].includes(begin.kind));
  assert.ok(isSha(begin.receiptSha256)); required(begin.clock, 'workload monotonic clock');
  const problems = [], ids = new Set(); let previous = ns(begin.ns);
  const requiredActions = begin.kind.startsWith('stress-') ? stressActions : begin.kind === 'mixed-30min' ? mixedActions : ['round-switch', 'rapid-switch'];
  if (begin.dataset !== (begin.kind.startsWith('stress-') ? 'SCALE-10000' : 'SCALE-1000')) problems.push('incorrect library scale');
  for (const action of attempts) {
    assert.equal(action.receiptSha256, begin.receiptSha256); assert.equal(action.clock, begin.clock);
    required(action.actionId, 'action identity'); assert.ok(!ids.has(action.actionId), 'duplicate action'); ids.add(action.actionId);
    assert.ok(requiredActions.includes(action.kind), 'unexpected action type');
    assert.ok(['complete', 'failed', 'timeout', 'cancelled'].includes(action.status));
    assert.ok(ns(action.startedNs) >= previous && ns(action.endedNs) >= ns(action.startedNs), 'actions must be sequential and monotonic'); previous = ns(action.endedNs);
    if (action.status === 'complete') {
      assert.equal(action.targetConfirmed, true);
      assert.ok(Array.isArray(action.evidence) && action.evidence.length > 0, 'actual operation evidence');
      for (const evidence of action.evidence) { required(evidence.path, 'evidence path'); assert.ok(isSha(evidence.sha256)); }
    }
  }
  if (!end) problems.push('workload interrupted/no final event');
  else {
    assert.equal(end.receiptSha256, begin.receiptSha256); assert.equal(end.clock, begin.clock); assert.ok(ns(end.ns) >= previous);
    for (const flag of ['contentConsistent', 'orderPreserved', 'draftsProtected', 'normalExit', 'restartRestored']) if (end[flag] !== true) problems.push(`unverified ${flag}`);
    assert.ok(Array.isArray(end.evidence) && end.evidence.length > 0, 'exit/restart/draft evidence');
  }
  const complete = attempts.filter(row => row.status === 'complete');
  for (const kind of requiredActions) if (!complete.some(row => row.kind === kind)) problems.push(`missing ${kind}`);
  if (attempts.some(row => row.status === 'failed' || row.status === 'timeout')) problems.push('failed/timeout actions');
  const elapsedMs = end ? Number(ns(end.ns) - ns(begin.ns)) / 1e6 : null;
  if (begin.kind === 'mixed-30min' && (elapsedMs === null || elapsedMs < 1800000)) problems.push('less than 30 minutes');
  const rounds = [];
  if (begin.kind === 'leak-cycle') {
    assert.ok(Array.isArray(begin.documents) && begin.documents.length === 20 && new Set(begin.documents).size === 20, '20 distinct document identities');
    required(begin.anchorDocumentId, 'same anchor document');
    let expectedRound = 1, expectedSlot = 0, rapidSlot = 0, lastTime = ns(begin.ns);
    const resourceWindows = new Set();
    function resourceAnchor(anchor) {
      try {
        required(anchor.stableResourcePhase, 'nonempty stableResourcePhase');
        required(anchor.contentVersion, 'anchor version');
        assert.ok(anchor.evidence?.length, 'anchor visual/content evidence');
        for (const evidence of anchor.evidence) { required(evidence.path, 'evidence path'); assert.ok(isSha(evidence.sha256)); }
        const reference = anchor.resource;
        required(reference?.path, 'resource log reference'); assert.ok(isSha(reference.sha256));
        assert.ok(Number.isSafeInteger(reference.windowId) && reference.windowId >= 0);
        const report = resourceReports[`${reference.path}:${reference.sha256}`];
        assert.ok(report && report.binding?.receiptSha256 === begin.receiptSha256, 'resource bytes must be independently audited');
        const phase = report.phases.find(row => row.windowId === reference.windowId);
        assert.ok(phase && phase.phase === anchor.stableResourcePhase && phase.activeDocumentId === anchor.documentId
          && phase.contentVersion === anchor.contentVersion && phase.stage === 'settled' && phase.dataset === begin.dataset
          && phase.stableSamples >= 3 && phase.stableBytes !== null, 'anchor must reference an actual trusted stable resource window');
        const key = `${reference.path}:${reference.sha256}:${reference.windowId}`;
        assert.ok(!resourceWindows.has(key), 'each round/final anchor requires its own actual resource window'); resourceWindows.add(key);
      } catch (error) { problems.push(`round ${anchor.round ?? 'final'}: ${error.message}`); }
    }
    for (const event of events.slice(1, end ? -1 : undefined)) {
      assert.equal(event.receiptSha256, begin.receiptSha256); assert.equal(event.clock, begin.clock, 'anchor and actions must use workload clock');
      if (event.event === 'workload-action') {
        assert.ok(ns(event.startedNs) >= lastTime); lastTime = ns(event.endedNs);
        if (event.kind === 'round-switch') {
          if (expectedRound > 5 || event.round !== expectedRound || event.slot !== expectedSlot || event.documentId !== begin.documents[expectedSlot]) problems.push('rounds/actions must occur as 1..5 with each anchor after its 20 switches');
          expectedSlot++;
        } else {
          if (expectedRound !== 6 || expectedSlot !== 0 || event.slot !== rapidSlot) problems.push('rapid switches must follow all five anchored rounds in order');
          rapidSlot++;
        }
      } else if (event.event === 'round-settled') {
        assert.ok(ns(event.ns) >= lastTime, 'anchor must follow its actions in the same monotonic domain'); lastTime = ns(event.ns);
        if (event.round !== expectedRound || expectedSlot !== 20 || event.documentId !== begin.anchorDocumentId) problems.push('anchor must follow exactly its round 20 switches and return to same document');
        resourceAnchor(event); expectedRound++; expectedSlot = 0;
      }
    }
    if (expectedRound !== 6 || expectedSlot !== 0 || rapidSlot !== 100) problems.push('incomplete sequential five-round/rapid timeline');
    if (end) { assert.ok(ns(end.ns) >= lastTime); resourceAnchor({ ...end, documentId: end.anchorDocumentId }); }
    for (let round = 1; round <= 5; round++) {
      const rows = complete.filter(row => row.kind === 'round-switch' && row.round === round);
      const coverage = rows.length === 20 && rows.every((row, index) => row.slot === index && row.documentId === begin.documents[index]);
      if (!coverage) problems.push(`round ${round}: 20 ordered switches not proven`);
      const anchors = events.filter(row => row.event === 'round-settled' && row.round === round);
      const anchor = anchors[0]; if (anchors.length !== 1) problems.push(`round ${round}: unique anchor required`);
      if (!anchor || anchor.documentId !== begin.anchorDocumentId || anchor.receiptSha256 !== begin.receiptSha256 || anchor.stableResourcePhase == null) problems.push(`round ${round}: anchor/resource reference absent`);
      rounds.push({ round, count: rows.length, coverage, anchor: anchor ?? null });
    }
    const rapid = complete.filter(row => row.kind === 'rapid-switch');
    if (rapid.length !== 100 || rapid.some((row, index) => row.slot !== index)) problems.push('100 sequential rapid switches not proven');
    if (end?.anchorDocumentId !== begin.anchorDocumentId) problems.push('final anchor differs');
  }
  if (begin.kind.startsWith('stress-')) {
    if (begin.fileState !== (begin.kind.endsWith('missing') ? 'contains-missing' : 'all-present')) problems.push('missing/present fixture identity differs');
    if (end?.dataLoss !== false || end?.crashed !== false || end?.cancellationReleased !== true) problems.push('stress integrity/recovery/cancel not proven');
  }
  return { kind: begin.kind, receiptSha256: begin.receiptSha256, elapsedMs, functionalVerdict: attempts.some(row => row.status === 'failed' || row.status === 'timeout') ? 'failed' : 'requires-content-and-recovery-review', coverageVerdict: problems.length ? 'unverified' : 'coverage-complete-requires-evidence-review',
    problems, counts: Object.fromEntries(requiredActions.map(kind => [kind, complete.filter(row => row.kind === kind).length])), rounds, attempts,
    productVerdict: 'unverified-resource-trends-installed-WK-and-artifacts-still-required' };
}
