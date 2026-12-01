// CUA owns every UI action. This file only prepares jobs and records externally observed intervals.
import { readFile, mkdir, writeFile, appendFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { release, version, cpus, totalmem, hostname } from 'node:os';
import path from 'node:path';
import { budgets, timingDuration } from './model.mjs';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const [mode, receiptFile, manifestFile, app, output, observationFile] = process.argv.slice(2);
if (!output || !['prepare', 'record'].includes(mode)) throw new Error('Usage: release-series.mjs prepare|record receipt.json manifest.json app.app output-dir [CUA-observation.json]');
const receipt = JSON.parse(await readFile(receiptFile, 'utf8')), fixtureBytes = await readFile(manifestFile), manifest = JSON.parse(fixtureBytes);
if (receipt.buildMode !== 'release' || !Array.isArray(receipt.features) || receipt.features.some(feature => /native-test|wdio/i.test(feature))) throw new Error('Verified production release receipt required');
if (hash(await readFile(path.join(app, 'Contents/MacOS/fast-file'))) !== receipt.executableSha256) throw new Error('Release executable hash mismatch');
const buildFingerprint = hash(JSON.stringify(receipt)), fixtureManifestSha256 = hash(fixtureBytes);
await mkdir(output, { recursive: true });
if (mode === 'prepare') {
  const executionId = randomUUID(), environment = { host: hostname(), osRelease: release(), osVersion: version(), cpu: cpus()[0]?.model, memory: totalmem(), arch: process.arch };
  const environmentFingerprint = hash(JSON.stringify(environment));
  const inputs = { markdown: 'MD-A', pdf: 'PDF-A', html: 'HTML-A', 'diagram-mermaid': 'FIRST-mermaid', 'diagram-dot': 'FIRST-dot', 'diagram-flow': 'FIRST-flow', 'diagram-sequence': 'FIRST-sequence' };
  const jobs = Object.keys(budgets).flatMap(metric => Array.from({ length: 20 }, (_, i) => ({ metric, sample: i + 1, status: 'unexecuted', actualNs: null, executionId, environmentFingerprint,
    inputPath: inputs[metric] ? manifest.files[inputs[metric]] : null,
    startEvent: metric === 'startup' ? 'external-launch-requested' : budgets[metric].start, endEvent: metric === 'startup' ? 'shell-observed-ready' : budgets[metric].end,
    clockBasis: 'external-monotonic-upper-bound', timingBound: metric === 'startup' ? 'upper-bound-CUA-launch-through-ready' : 'upper-bound-CUA-command-and-observation-roundtrips',
    UIExecutor: 'root CUA only', temperature: 'process-cold/OS-cache-not-reset', process: 'fresh actual production app; quit before next sample; OS caches not cleared',
    requiredObservation: metric.startsWith('diagram-') ? 'Expected fixture heading + decoded visible diagram and product ready status' : metric === 'pdf' ? 'First page visibly painted + selectable text present' : metric === 'html' ? 'Static body visible with local CSS/image/font; READY timeout is failure' : metric === 'markdown' ? 'Both read-only panes and expected heading visible, scrolling responds' : 'Empty shell Open button enabled and usable',
  })));
  await writeFile(path.join(output, 'cua-jobs.json'), JSON.stringify({ receipt, executionId, environment, environmentFingerprint, buildFingerprint, fixtureManifestSha256, jobs,
    rssJobs: ['empty', 'mixed-20 ×3 rounds', 'mixed-20-with-10-diagrams ×3 rounds'],
    clockProcedure: 'Root CUA uses one JS context and performance.now() before getApp/launch (startup) or final Open action, and after actual visible completion. Convert ms to string ns consistently. process-watcher supplies separate kernel birth/coalition identity; UTC is association only, never a timing subtraction. All CUA/tool roundtrip overhead remains in the upper bound.',
    measurementFeasibility: 'CUA cadence/observation resolution must be established in allocated native window. No test-feature substitution if timing is too coarse.' }, null, 2));
} else {
  if (!observationFile) throw new Error('Actual CUA observation receipt required');
  const input = JSON.parse(await readFile(observationFile, 'utf8'));
  for (const observation of Array.isArray(input) ? input : [input]) {
    if (observation.UIExecutor !== 'root CUA' || !observation.cuaEvidence?.length || !observation.readinessConfirmed) throw new Error('Actual CUA action/completion evidence required');
    if (observation.processAssociation?.executableSha256 !== receipt.executableSha256) throw new Error('Watcher/receipt executable mismatch');
    const row = { ...observation, buildMode: 'release', features: receipt.features, buildFingerprint, fixtureManifestSha256,
      observer: 'root-CUA single-context external monotonic brackets',
      timingBound: observation.metric === 'startup' && observation.clockBasis === 'external-monotonic-upper-bound' ? 'upper-bound-CUA-launch-through-ready' : 'upper-bound-CUA-command-and-observation-roundtrips' };
    timingDuration(row); await appendFile(path.join(output, 'timings.jsonl'), JSON.stringify(row) + '\n');
  }
}
console.log(`Non-UI ${mode} complete; no application launched or UI interaction performed.`);
