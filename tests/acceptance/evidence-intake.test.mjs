import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { classifyCase, intakeNative } from './evidence-intake.mjs';
const item = { title: 'N01 AC-02 identity', ac: ['AC-02'], runId: 'R', executableSha256: 'E', phase: 'md', result: 'case-pass' };
const environment = { runId: 'R', executableSha256: 'E', phase: 'md' };
const witness = { runId: 'R', executableSha256: 'E', native: true, preflight: false, visibility: 'visible', focused: true, url: 'tauri://localhost' };
test('intake: empty tauri product pathname is accepted without promoting incomplete phase to full AC', () => {
  const report = classifyCase(item, environment, witness);
  assert.equal(report.validation, 'valid-case-witness-phase-incomplete-or-failed');
  assert.equal(report.fullAcVerdict, 'pending-complete-scenario-review');
});
test('intake: missing/stale environment witnesses invalidate apparent case passes', () => {
  assert.equal(classifyCase(item, environment, null).validation, 'unusable-witness');
  assert.equal(classifyCase(item, environment, { ...witness, runId: 'old' }).validation, 'unusable-witness');
  assert.equal(classifyCase({ ...item, runId: null }, environment, witness).validation, 'unusable-witness');
});
test('intake: wrong executable/entry/visibility cannot satisfy actual product evidence', () => {
  for (const override of [{ executableSha256: 'other' }, { url: 'tauri://localhost/scripts/preflight.html' }, { url: 'http://localhost/index.html' }, { visibility: 'hidden' }, { focused: false }]) {
    assert.equal(classifyCase(item, environment, { ...witness, ...override }).validation, 'unusable-witness');
  }
});
test('intake: complete phase witness preserves a failed assertion and never creates an AC pass', () => {
  const marker = { runId: 'R', phase: 'md', result: 'phase-pass' };
  const report = classifyCase({ ...item, result: 'case-fail' }, environment, witness, marker);
  assert.equal(report.observedResult, 'case-fail'); assert.match(report.fullAcVerdict, /pending/);
  assert.equal(classifyCase(item, environment, witness, { ...marker, runId: 'old' }).phaseValidated, false);
});
test('intake: later partial reruns preserve genuine historical witnesses and keep distinct run failures', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'quickfile-evidence-intake-')); t.after(() => rm(root, { recursive: true, force: true }));
  const results = path.join(root, 'results'), output = path.join(root, 'owned/intake.json'); await mkdir(results);
  const put = (name, row) => writeFile(path.join(results, name), JSON.stringify(row));
  await put('environment-md.json', environment); await put('webview-md.json', witness);
  await put('md-N01.json', item); await put('phase-md.json', { runId: 'R', phase: 'md', result: 'phase-pass' });
  const first = await intakeNative(results, output); assert.equal(first.cases[0].phaseValidated, true);
  await put('environment-md.json', { ...environment, runId: 'R2' }); await put('webview-md.json', { ...witness, runId: 'R2' });
  const intermediate = await intakeNative(results, output);
  assert.equal(intermediate.cases.find(row => row.runId === 'R').phaseValidated, true, 'Replaced witness must not erase archived historical proof');
  const archived = name => readFile(path.join(root, 'owned/native-runs/R', name), 'utf8').then(JSON.parse);
  assert.deepEqual(await archived('environment-md.json'), environment, 'Raw environment must still belong to R, not the next R2 invocation');
  assert.deepEqual(await archived('webview-md.json'), witness, 'Raw WebView proof must not be replaced by R2');
  assert.equal((await archived('phase-md.json')).runId, 'R');
  await put('md-N01.json', { ...item, runId: 'R2', result: 'case-fail', actual: 'New run failed' });
  const second = await intakeNative(results, output); assert.equal(second.cases.length, 2);
  assert.equal(second.cases.find(row => row.runId === 'R2').observedResult, 'case-fail');
  assert.equal(second.cases.find(row => row.runId === 'R2').phaseValidated, false);
});
