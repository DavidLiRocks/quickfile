import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { journal, median, ns, required, sha256, verifyReceipt, verifyReferences } from './evidence.mjs';
const execute = promisify(execFile);
export const rssBudgets = Object.freeze({ empty: 120 * 1048576, 'SCALE-20': 300 * 1048576, 'SCALE-1000': 450 * 1048576 });
export const resourceCounters = ['fd', 'dom', 'blob', 'worker', 'listener', 'frame', 'activePreview', 'activeWatch'];
const epoch = member => `${member.pid}:${member.startNs}`;

/** Explicit review must enumerate the exact, exclusive set observed now.
 * Process trees, a root PID and a generic boolean are insufficient. Unknown or
 * changed members keep all measurements, but lose the ownership verdict. */
export function ownership(snapshot, review) {
  const problems = [];
  const fail = text => problems.push(text);
  if (!snapshot || !Array.isArray(snapshot.members)) return { complete: false, problems: ['no coalition snapshot'] };
  if (!snapshot.ownershipComplete || !snapshot.observerSeparateCoalition || snapshot.memberReadErrors !== 0) fail('helper isolation/read coverage incomplete');
  if (!review || review.inventoryComplete !== true || !Array.isArray(review.members)) return { complete: false, problems: [...problems, 'exclusive inventory review absent'] };
  for (const key of ['rootPid', 'rootStartNs', 'resourceCoalition']) if (snapshot[key] !== review[key]) fail(`review identity differs: ${key}`);
  if (!Array.isArray(review.evidence) || !review.evidence.length) fail('inventory evidence absent');
  const expected = new Map();
  for (const member of review.members) {
    if (expected.has(epoch(member))) fail('duplicate reviewed process');
    expected.set(epoch(member), member);
    if (member.exclusive !== true || !member.proof || !['main', 'webcontent', 'gpu', 'worker', 'other'].includes(member.role)) fail('unproven role/ownership');
  }
  const seen = new Set();
  let sum = 0;
  for (const member of snapshot.members) {
    if (seen.has(epoch(member))) fail('duplicate observed process'); seen.add(epoch(member));
    const reviewed = expected.get(epoch(member));
    if (!reviewed || reviewed.command !== member.command) fail(`unreviewed/reused member: ${epoch(member)}`);
    if (!Number.isSafeInteger(member.rssBytes) || member.rssBytes < 0) fail('invalid member RSS'); else sum += member.rssBytes;
  }
  if (seen.size !== expected.size || [...expected.keys()].some(key => !seen.has(key))) fail('reviewed members missing');
  if (sum !== snapshot.rssBytes) fail('RSS total differs from complete member sum');
  const root = review.members.find(member => member.pid === snapshot.rootPid && member.startNs === snapshot.rootStartNs);
  if (root?.role !== 'main') fail('root main role absent');
  for (const role of ['webcontent', 'gpu']) if (!review.members.some(member => member.role === role)) fail(`missing ${role} role`);
  if (!review.members.some(member => member.role === 'worker') && !(review.workers?.scope === 'inside-reviewed-webcontent' && review.workers.evidence?.length)) fail('worker attribution absent');
  return { complete: problems.length === 0, problems, reviewedMembers: review.members };
}
export function countFds(output, pid) {
  const lines = output.trim().split('\n');
  assert.ok(lines.includes(`p${pid}`), 'lsof did not identify requested PID');
  return lines.filter(line => /^f\d/.test(line)).length;
}
export async function snapshot(helper, pid, reviewed = false) {
  const args = [String(pid), ...(reviewed ? ['--confirm-coalition-isolation'] : [])];
  const { stdout } = await execute(helper, args, { timeout: 5000, maxBuffer: 16 * 1024 * 1024 });
  const result = JSON.parse(stdout);
  assert.equal(result.rootPid, pid); ns(result.rootStartNs); ns(result.observedAtNs);
  assert.ok(Array.isArray(result.members));
  return result;
}
export function checkCounters(value, binding, phase) {
  assert.equal(value.receiptSha256, binding.receiptSha256);
  for (const key of ['activeDocumentId', 'contentVersion', 'changeId']) assert.equal(value[key], phase[key], `counter target differs: ${key}`);
  required(value.observationId, 'counter observation identity'); required(value.observerMethod, 'counter observer method');
  assert.ok(['browser-diagnostic', 'native-test-diagnostic', 'installed-wk-external-observer'].includes(value.provenance));
  for (const key of resourceCounters.filter(key => key !== 'fd')) assert.ok(Number.isSafeInteger(value.counts?.[key]) && value.counts[key] >= 0, `missing/invalid counter: ${key}`);
  assert.ok(Array.isArray(value.evidence) && value.evidence.length > 0);
  return { ...value, timingRelationship: 'unsynchronised-sidecar; no cross-clock interval or RSS ownership inferred', verdict: 'counter-observation-only-requires-instrumentation-and-trend-review' };
}

/** External read-only collection. Does not launch apps, switch documents, write
 * the phase sidecar, or infer that a 30-minute product workload occurred. */
export async function watchResources({ receipt, evidenceRoot, helper, pid, phaseFile, output, durationMs = 1800000, intervalMs = 1000, reviewFile, counterFile, signal }) {
  const binding = await verifyReceipt(receipt, evidenceRoot);
  const observer = receipt.inputs.find(input => input.role === 'observer');
  assert.ok(observer, 'hash-bound external observer required');
  assert.equal(await realpath(helper), await realpath(path.resolve(evidenceRoot, observer.path)), 'observer path differs from receipt');
  assert.ok(Number.isInteger(pid) && pid > 0);
  assert.ok(Number.isSafeInteger(durationMs) && durationMs > 0 && durationMs <= 12 * 3600000);
  assert.ok(Number.isSafeInteger(intervalMs) && intervalMs >= 250 && intervalMs <= 10000);
  const sink = await journal(output), start = process.hrtime.bigint();
  let phaseToken = '', phaseStart = start, fixedEpoch, fixedCommand, sequence = 0, status = 'completed';
  await sink.append({ event: 'resource-run-started', binding, intervalMs, durationMs, clock: `node-hrtime:${process.pid}`, startedNs: start.toString() });
  try {
    while (Number(process.hrtime.bigint() - start) / 1e6 < durationMs && !signal?.aborted) {
      const tick = process.hrtime.bigint();
      let row;
      try {
        const phaseBytes = await readFile(phaseFile), phase = JSON.parse(phaseBytes);
        assert.equal(phase.receiptSha256, binding.receiptSha256, 'phase candidate binding');
        for (const key of ['phase', 'changeId', 'dataset', 'activeDocumentId', 'contentVersion']) required(phase[key], key);
        assert.ok(['action', 'settled'].includes(phase.stage));
        const token = JSON.stringify([phase.phase, phase.changeId, phase.stage, phase.dataset, phase.activeDocumentId, phase.contentVersion]);
        if (token !== phaseToken) { phaseToken = token; phaseStart = tick; }
        const reviewBytes = reviewFile ? await readFile(reviewFile) : null, review = reviewBytes ? JSON.parse(reviewBytes) : null;
        if (review) {
          await verifyReferences(review.evidence, evidenceRoot);
          if (review.workers?.scope === 'inside-reviewed-webcontent') await verifyReferences(review.workers.evidence, evidenceRoot);
        }
        const measured = await snapshot(helper, pid, !!review), actualEpoch = `${measured.rootPid}:${measured.rootStartNs}:${measured.resourceCoalition}`;
        const root = measured.members.find(member => member.pid === pid && member.startNs === measured.rootStartNs);
        assert.ok(root && root.command !== 'unavailable', 'root executable identity missing');
        if (!fixedEpoch) {
          assert.equal(sha256(await readFile(root.command)), binding.executableSha256, 'measured root executable differs from candidate');
          fixedEpoch = actualEpoch; fixedCommand = root.command;
        }
        assert.equal(actualEpoch, fixedEpoch, 'root PID/birth/coalition changed');
        assert.equal(root.command, fixedCommand, 'root executable changed');
        const attribution = ownership(measured, review), fd = [];
        for (const member of measured.members) {
          if (!attribution.complete && member.pid !== pid) { fd.push({ pid: member.pid, startNs: member.startNs, count: null, status: 'unverified-ownership' }); continue; }
          try {
            const { stdout } = await execute('/usr/sbin/lsof', ['-nP', '-a', '-p', String(member.pid), '-Fpf'], { timeout: 5000, maxBuffer: 8 * 1024 * 1024 });
            fd.push({ pid: member.pid, startNs: member.startNs, count: countFds(stdout, member.pid), status: 'observed-awaiting-birth-recheck' });
          } catch (error) { fd.push({ pid: member.pid, startNs: member.startNs, count: null, status: 'unverified', error: error.message }); }
        }
        const recheck = await snapshot(helper, pid, !!review);
        const sameProcesses = measured.rootStartNs === recheck.rootStartNs && measured.resourceCoalition === recheck.resourceCoalition
          && JSON.stringify(measured.members.map(epoch).sort()) === JSON.stringify(recheck.members.map(epoch).sort());
        for (const item of fd) if (item.count !== null) item.status = sameProcesses ? 'observed-birth-bracketed' : 'unverified-process-set-changed';
        // A sidecar is separately sourced diagnostic evidence, never a guessed
        // zero or a substitute for native process memory attribution.
        let counters = null, countersError = null;
        if (counterFile) {
          try {
            counters = checkCounters(JSON.parse(await readFile(counterFile, 'utf8')), binding, phase);
            await verifyReferences(counters.evidence, evidenceRoot);
          } catch (error) { countersError = error.message; }
        }
        row = { event: 'resource-sample', status: 'observed', phase, phaseSha256: sha256(phaseBytes),
          reviewSha256: reviewBytes ? sha256(reviewBytes) : null, review, snapshot: measured, attribution,
          fd, counters, countersError, countersVerdict: counters ? counters.verdict : 'unverified-product-counter-bridge-not-connected',
          phaseObservedStartNs: phaseStart.toString(),
          settledMs: phase.stage === 'settled' ? Number(tick - phaseStart) / 1e6 : 0 };
      } catch (error) { row = { event: 'resource-sample', status: 'error', error: { name: error.name, message: error.message } }; }
      const finish = process.hrtime.bigint();
      await sink.append({ ...row, sequence: sequence++, receiptSha256: binding.receiptSha256, observerStartNs: tick.toString(), observerEndNs: finish.toString(), elapsedMs: Number(finish - start) / 1e6, observerCostMs: Number(finish - tick) / 1e6 });
      const wait = Math.max(0, Math.min(intervalMs - Number(process.hrtime.bigint() - tick) / 1e6, durationMs - Number(process.hrtime.bigint() - start) / 1e6));
      if (wait > 0) await delay(wait, undefined, { signal }).catch(error => { if (error.name !== 'AbortError') throw error; });
    }
    if (signal?.aborted) status = 'cancelled';
    // Detect edits during collection rather than silently retaining stale hashes.
    await verifyReceipt(receipt, evidenceRoot);
  } catch (error) { status = 'failed'; await sink.append({ event: 'resource-run-error', error: error.message }); }
  finally {
    await sink.append({ event: 'resource-run-finished', status, samples: sequence, elapsedMs: Number(process.hrtime.bigint() - start) / 1e6 });
    await sink.close();
  }
  return { status, samples: sequence, output, productVerdict: 'unverified' };
}

export function auditResources(events) {
  const starts = events.filter(row => row.event === 'resource-run-started'), finishes = events.filter(row => row.event === 'resource-run-finished');
  assert.equal(starts.length, 1); assert.ok(finishes.length <= 1);
  const begin = starts[0], rows = events.filter(row => row.event === 'resource-sample');
  const phases = []; const interruptions = [];
  let previous, maxGapMs = 0, current, lastKey, resetAt = null, windowId = 0;
  const gapLimitMs = (begin.intervalMs ?? 1000) * 2;
  for (const row of rows) {
    assert.equal(row.receiptSha256, begin.binding.receiptSha256);
    assert.equal(row.sequence, previous ? previous.sequence + 1 : 0);
    if (previous) {
      const gap = Number(ns(row.observerStartNs) - ns(previous.observerStartNs)) / 1e6; assert.ok(gap >= 0); maxGapMs = Math.max(maxGapMs, gap);
      if (gap > gapLimitMs) { current = null; resetAt = ns(row.observerStartNs); interruptions.push({ sequence: row.sequence, reason: 'sampling-gap', gapMs: gap }); }
    }
    previous = row;
    if (row.status !== 'observed') { current = null; resetAt = ns(row.observerStartNs); interruptions.push({ sequence: row.sequence, reason: 'collector-error' }); continue; }
    assert.deepEqual(row.attribution, ownership(row.snapshot, row.review), 'attribution must reproduce from raw set and review');
    const settledMs = row.phase.stage === 'settled' ? Number(ns(row.observerStartNs) - ns(row.phaseObservedStartNs)) / 1e6 : 0;
    assert.ok(settledMs >= 0); assert.equal(row.settledMs, settledMs, 'settle duration must reproduce from collector clock');
    const key = JSON.stringify([row.phase.dataset, row.phase.phase, row.phase.changeId, row.phase.activeDocumentId, row.phase.contentVersion, row.phase.stage, row.phaseObservedStartNs]);
    if (key !== lastKey) { current = null; lastKey = key; }
    if (!current) {
      const trustedStart = resetAt === null ? ns(row.phaseObservedStartNs) : ns(row.observerStartNs);
      current = { id: windowId++, trustedStartNs: trustedStart.toString(), rows: [] }; phases.push(current);
    }
    current.rows.push(row);
    if (!row.attribution.complete) { interruptions.push({ sequence: row.sequence, reason: 'ownership-unverified' }); current = null; resetAt = ns(row.observerStartNs); }
  }
  const summaries = phases.map(window => {
    const group = window.rows;
    const first = group[0], stable = group.filter(row => row.phase.stage === 'settled' && row.settledMs >= 5000
      && Number(ns(row.observerStartNs) - ns(window.trustedStartNs)) / 1e6 >= 5000 && row.attribution.complete);
    const complete = stable.length >= 3 && group.every(row => row.attribution.complete);
    const stableBytes = complete ? median(stable.map(row => row.snapshot.rssBytes)) : null, budgetBytes = rssBudgets[first.phase.dataset] ?? null;
    return { ...first.phase, windowId: window.id, trustedStartNs: window.trustedStartNs,
      firstSequence: group[0].sequence, lastSequence: group.at(-1).sequence,
      samples: group.length, stableSamples: stable.length, stableBytes, budgetBytes,
      sampledPeakBytes: Math.max(...group.map(row => row.snapshot.rssBytes)),
      budgetVerdict: stableBytes === null || budgetBytes === null ? 'unverified' : stableBytes > budgetBytes ? 'failed' : 'requires-ownership-and-installation-review',
      fd: group.map(row => ({ elapsedMs: row.elapsedMs, members: row.fd })),
      counters: group.map(row => ({ elapsedMs: row.elapsedMs, observation: row.counters, error: row.countersError ?? null })),
      resourcesVerdict: 'unverified-product-counters-and-trend-review-required' };
  });
  return { binding: begin.binding, requestedMs: begin.durationMs, elapsedMs: finishes[0]?.elapsedMs ?? null,
    runStatus: finishes[0]?.status ?? 'incomplete', errors: rows.filter(row => row.status === 'error'), maxGapMs,
    observerCostMs: rows.map(row => row.observerCostMs), phases: summaries, interruptions, gapLimitMs,
    workloadVerdict: 'unverified-duration-alone-does-not-prove-product-load',
    peakScope: 'sampled windows only; all gaps and observer costs retained', productVerdict: 'unverified' };
}
