// Read-only import of root-owned execution files. Never launches an application.
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export function classifyCase(item, environment, witness, phaseMarker = null) {
  const problems = [];
  if (!item.runId || item.runId !== environment?.runId || item.runId !== witness?.runId) problems.push('missing-or-mismatched-run-id');
  if (!item.executableSha256 || item.executableSha256 !== environment?.executableSha256 || item.executableSha256 !== witness?.executableSha256) problems.push('missing-or-mismatched-executable');
  if (item.phase !== environment?.phase) problems.push('mismatched-phase');
  if (!witness?.native || witness.preflight || witness.visibility !== 'visible' || witness.focused !== true) problems.push('invalid-environment-witness');
  try {
    const url = new URL(witness?.url);
    if (url.protocol !== 'tauri:' || url.hostname !== 'localhost' || !['/', '/index.html'].includes(url.pathname || '/')) problems.push('wrong-product-entry');
  } catch { problems.push('unparseable-product-url'); }
  if (!/^N\d\d\b/.test(item.title ?? '') || !['case-pass', 'case-fail'].includes(item.result)) problems.push('invalid-case-result');
  const valid = problems.length === 0;
  const phaseValidated = valid && item.result === 'case-pass' && phaseMarker?.runId === item.runId && phaseMarker.phase === item.phase && phaseMarker.result === 'phase-pass';
  return { title: item.title ?? null, caseId: /^N\d\d/.exec(item.title ?? '')?.[0] ?? null,
    ac: item.ac ?? [], runId: item.runId ?? null, phase: item.phase ?? null,
    executableSha256: item.executableSha256 ?? null, executedAt: item.executedAt ?? null,
    observedResult: item.result ?? null, actual: item.actual ?? null,
    validation: valid ? phaseValidated ? 'valid-case-and-complete-phase-witness' : 'valid-case-witness-phase-incomplete-or-failed' : 'unusable-witness',
    problems, phaseValidated, fullAcVerdict: 'pending-complete-scenario-review', visibilityAtEnd: item.visibilityAtEnd ?? null };
}
export async function intakeNative(results, output) {
  const phases = ['md', 'formats', 'diagrams', 'boundaries', 'theme', 'appearance', 'reading', 'extensions', 'limits', 'recovery-create', 'recovery-restore', 'session-create', 'session-restore', 'session-corrupt'];
  const names = await readdir(results), imported = [], environments = [], ignored = [];
  const archive = path.join(path.dirname(output), 'native-runs'); await mkdir(archive, { recursive: true });
  for (const phase of phases) {
    const readOptional = async name => { try { return JSON.parse(await readFile(path.join(results, name), 'utf8')); } catch { return null; } };
    const environment = await readOptional(`environment-${phase}.json`), witness = await readOptional(`webview-${phase}.json`), marker = await readOptional(`phase-${phase}.json`);
    if (!environment) continue;
    environments.push({ phase, runId: environment.runId ?? null, application: environment.application, executableSha256: environment.executableSha256,
      fixtureManifestSha256: environment.fixtureManifestSha256, startedAt: environment.startedAt, phaseMarker: marker });
    const phaseFiles = names.filter(name => name.endsWith('.json') && (name.startsWith(`${phase}-N`) || name.startsWith('N')));
    for (const name of phaseFiles) {
      const bytes = await readFile(path.join(results, name)); let item;
      try { item = JSON.parse(bytes); } catch { ignored.push({ file: name, reason: 'invalid-json' }); continue; }
      if (item.phase !== phase) continue;
      const record = classifyCase(item, environment, witness, marker);
      record.source = path.join(results, name); record.sourceSha256 = hash(bytes);
      imported.push(record);
      // Preserve each invocation before root's next rerun overwrites same phase/case filenames.
      if (item.runId && /^[a-zA-Z0-9-]{1,80}$/.test(item.runId)) {
        const runDir = path.join(archive, item.runId); await mkdir(runDir, { recursive: true });
        await writeFile(path.join(runDir, name), bytes);
        // During a partial rerun, old case files can remain beside the next
        // invocation's environment. Never replace the old run's raw proof with
        // another run's witness, even though the summary retains its verdict.
        const sameInvocation = value => value?.runId === item.runId && value.executableSha256 === item.executableSha256;
        if (sameInvocation(environment) && environment.phase === phase) {
          await writeFile(path.join(runDir, `environment-${phase}.json`), JSON.stringify(environment, null, 2) + '\n');
        }
        if (sameInvocation(witness)) await writeFile(path.join(runDir, `webview-${phase}.json`), JSON.stringify(witness, null, 2) + '\n');
        if (marker?.runId === item.runId && marker.phase === phase) {
          await writeFile(path.join(runDir, `phase-${phase}.json`), JSON.stringify(marker, null, 2) + '\n');
        }
      }
    }
  }
  // Merge previously imported runs by source bytes so a later version/build does
  // not erase its failed or superseded predecessor.
  let prior = null; try { prior = JSON.parse(await readFile(output, 'utf8')); } catch { /* First import. */ }
  const history = new Map((prior?.cases ?? []).map(row => [row.sourceSha256, row]));
  const strength = row => row?.phaseValidated ? 2 : row?.validation?.startsWith('valid-case') ? 1 : 0;
  for (const row of imported) {
    const previous = history.get(row.sourceSha256);
    // A later partial rerun may leave old case files beside the new witness.
    // Keep the original archived witness classification instead of invalidating
    // a genuine historical run because its same-directory witness was replaced.
    if (!previous || strength(row) >= strength(previous)) history.set(row.sourceSha256, row);
  }
  const report = { recordedAt: new Date().toISOString(), executor: 'root; this intake performs no GUI/driver/build actions', resultsDirectory: results,
    priorResultsDirectories: [...new Set([...(prior?.priorResultsDirectories ?? []), prior?.resultsDirectory].filter(Boolean))],
    environments: [...new Map([...(prior?.environments ?? []), ...environments].map(row => [row.runId ?? `${row.phase}:no-run`, row])).values()],
    cases: [...history.values()], ignored, interpretation: 'A valid case witness proves its named assertions only; failed/incomplete phase, environmental contamination, semantic-observation limitations and later source changes remain separate. No automatic full AC pass.' };
  await writeFile(output, JSON.stringify(report, null, 2) + '\n'); return report;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [results, output = fileURLToPath(new URL('evidence/native-intake.json', import.meta.url))] = process.argv.slice(2);
  if (!results) throw new Error('Usage: evidence-intake.mjs root-results-dir [owned-output.json]');
  const report = await intakeNative(results, output);
  console.log(JSON.stringify({ cases: report.cases.map(row => ({ id: row.caseId, phase: row.phase, result: row.observedResult, validation: row.validation })), fullAcVerdict: 'not-promoted' }, null, 2));
}
