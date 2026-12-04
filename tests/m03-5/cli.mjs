import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { journal, readJsonl, verifyReceipt, verifyReferences } from './evidence.mjs';
import { auditAttempts, collectAttempt } from './timing.mjs';
import { auditResources, watchResources } from './resources.mjs';
import { auditWorkload } from './workload.mjs';

const [mode, receiptFile, evidenceRoot, input, output, ...rest] = process.argv.slice(2);
if (!output || !['audit-timing', 'audit-resources', 'audit-workload', 'observe-endpoint', 'watch-resources'].includes(mode)) throw new Error('cli.mjs audit-timing|audit-resources|audit-workload|observe-endpoint|watch-resources receipt.json evidence-root input.json[l] output.json[l] [arguments; see README]');
const receipt = JSON.parse(await readFile(receiptFile, 'utf8')), binding = await verifyReceipt(receipt, evidenceRoot);
const controller = new AbortController();
const abort = () => controller.abort();
process.on('SIGINT', abort); process.on('SIGTERM', abort);
try {
  if (mode === 'watch-resources') {
    // input is the phase sidecar; all executable paths are explicit CLI args.
    const [helper, pid, durationSeconds = '1800', intervalMs = '1000', reviewArgument, counterFile] = rest;
    const reviewFile = reviewArgument === '-' ? undefined : reviewArgument;
    const observer = receipt.inputs.find(row => row.role === 'observer');
    assert.ok(observer, 'hash-bound observer binary required');
    await verifyReferences([{ path: observer.path, sha256: observer.sha256 }], evidenceRoot);
    const { realpath } = await import('node:fs/promises'); const { default: path } = await import('node:path');
    assert.equal(await realpath(helper), await realpath(path.resolve(evidenceRoot, observer.path)));
    console.log(JSON.stringify(await watchResources({ receipt, evidenceRoot, helper, pid: Number(pid), phaseFile: input, output,
      durationMs: Number(durationSeconds) * 1000, intervalMs: Number(intervalMs), reviewFile, counterFile, signal: controller.signal })));
  } else if (mode === 'observe-endpoint') {
    const config = JSON.parse(await readFile(input, 'utf8')), [observationFile] = rest;
    assert.ok(observationFile, 'external observation sidecar path required');
    assert.ok(receipt.inputs.some(row => row.role === 'fixture' && row.sha256 === config.scenario.fixtureSha256), 'scenario fixture must be hash-bound');
    const sink = await journal(output);
    try {
      const observedSink = { append: async row => { await sink.append(row); if (row.event === 'attempt-started') console.log(JSON.stringify({ attemptId: row.attemptId, status: 'durably-started-ready-for-external-action', output })); } };
      await collectAttempt({ receipt: binding, scenario: config.scenario, expected: config.expected, independenceId: config.independenceId,
        timeoutMs: config.timeoutMs, sink: observedSink, signal: controller.signal,
        driver: async ({ attemptId, signal }) => {
          while (!signal.aborted) {
            try {
              const observation = JSON.parse(await readFile(observationFile, 'utf8'));
              if (observation.attemptId === attemptId) { await verifyReferences(observation.evidence, evidenceRoot); return observation; }
            } catch (error) { if (error.code !== 'ENOENT') throw error; }
            await delay(25, undefined, { signal });
          }
          signal.throwIfAborted();
        } });
      await verifyReceipt(receipt, evidenceRoot);
    } finally { await sink.close(); }
  } else {
    const events = await readJsonl(input);
    let report;
    if (mode === 'audit-timing') {
      for (const row of events) {
        for (const key of ['candidateId', 'sourceFingerprint', 'executableSha256', 'fixtureManifestSha256', 'environmentFingerprint', 'executionId', 'provenance', 'buildMode', 'receiptSha256']) assert.equal(row[key], binding[key], `binding mismatch: ${key}`);
        assert.ok(receipt.inputs.some(input => input.role === 'fixture' && input.sha256 === row.fixtureSha256), 'fixture not bound');
        if (row.status === 'complete') await verifyReferences(row.observation.evidence, evidenceRoot);
      }
      report = { groups: auditAttempts(events), productVerdict: 'unverified-requires-final-candidate-and-endpoint-review' };
    } else if (mode === 'audit-resources') {
      assert.equal(events[0]?.binding?.receiptSha256, binding.receiptSha256);
      for (const row of events) if (row.review) {
        await verifyReferences(row.review.evidence, evidenceRoot);
        if (row.review.workers?.scope === 'inside-reviewed-webcontent') await verifyReferences(row.review.workers.evidence, evidenceRoot);
      }
      for (const row of events) if (row.counters) await verifyReferences(row.counters.evidence, evidenceRoot);
      report = auditResources(events);
    } else {
      const resourceReports = {};
      for (const row of events) {
        assert.equal(row.receiptSha256, binding.receiptSha256);
        if (row.evidence) await verifyReferences(row.evidence, evidenceRoot);
        if (row.resource) {
          await verifyReferences([row.resource], evidenceRoot);
          const { default: path } = await import('node:path');
          const resourceEvents = await readJsonl(path.resolve(evidenceRoot, row.resource.path));
          for (const sample of resourceEvents) if (sample.review) {
            await verifyReferences(sample.review.evidence, evidenceRoot);
            if (sample.review.workers?.scope === 'inside-reviewed-webcontent') await verifyReferences(sample.review.workers.evidence, evidenceRoot);
          }
          const report = auditResources(resourceEvents);
          resourceReports[`${row.resource.path}:${row.resource.sha256}`] = report;
        }
      }
      report = auditWorkload(events, { resourceReports });
    }
    await writeFile(output, JSON.stringify({ binding, input, ...report }, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ output, productVerdict: report.productVerdict }));
  }
} finally { process.removeListener('SIGINT', abort); process.removeListener('SIGTERM', abort); }
