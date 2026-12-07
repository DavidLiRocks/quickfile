import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { nearestRank } from '../acceptance/performance/model.mjs';
import { sha256 } from '../m03-0/scale-fixtures.mjs';

const directory = import.meta.dirname;
const app = '/Applications/QuickFile.app';
const run = (tool, args) => execFileSync(tool, args, { encoding: 'utf8' }).trim();
const environment = JSON.parse(run(process.execPath, [path.join(directory, 'guest.mjs'), 'check']));
environment.build = run('/usr/bin/sw_vers', ['-buildVersion']);
environment.cpu = run('/usr/sbin/sysctl', ['-n', 'machdep.cpu.brand_string']);
environment.memoryBytes = Number(run('/usr/sbin/sysctl', ['-n', 'hw.memsize']));

const [installationFile, manifestFile, planFile, output, countText = '20'] = process.argv.slice(2);
const inspect = installationFile === 'inspect';
const compile = installationFile === 'compile';
const count = Number(countText);
assert(inspect || compile || (installationFile && manifestFile && planFile && output && Number.isInteger(count) && count >= 1 && count <= 100),
  'measure-search.mjs compile | inspect | INSTALLATION_EVIDENCE SEARCH_MANIFEST PLAN OUTPUT [COUNT]');
const budgets = { 'input-feedback': 100, 'clear-feedback': 100, 'first-path': 500, 'first-text': 800,
  'text-complete': 2000, 'first-pdf': null, complete: null };
const driverSource = path.join(directory, 'SearchObserver.swift');
const driver = path.resolve(directory, '../../test-results/0.4-validation/search-observer');
if (compile) {
  await mkdir(path.dirname(driver), { recursive: true });
  run('/usr/bin/xcrun', ['swiftc', '-O', driverSource, '-o', driver]);
  console.log(driver);
} else if (inspect) {
  const { stdout } = await observe(driver, ['inspect'], 30_000);
  console.log(stdout);
} else {
  const installationBytes = await readFile(installationFile);
  const candidate = JSON.parse(installationBytes);
  const { root, manifestSha256, ...fixture } = JSON.parse(await readFile(manifestFile, 'utf8'));
  assert.equal(sha256(JSON.stringify(fixture)), manifestSha256);
  const planBytes = await readFile(planFile);
  const plan = JSON.parse(planBytes);
  const testCase = fixture.cases.find(row => row.id === plan.scenario);
  assert(testCase && /^[0-9a-f]{64}$/.test(candidate.sourceFingerprint ?? '') && candidate.layer === 'release-package-static',
    'Expected an identified release candidate and a known fixture scenario');
  assert(typeof plan.cacheState === 'string' && plan.cacheState.trim(), 'Record file/process cache state');
  const metrics = plan.endpoints.map(({ metric }) => metric);
  assert(metrics.length && new Set(metrics).size === metrics.length && metrics.every(metric => Object.hasOwn(budgets, metric) && !metric.endsWith('feedback')));
  assert(Number.isInteger(plan.timeoutMs) && plan.timeoutMs >= 500 && plan.timeoutMs <= 30_000);
  const checkCandidate = async () => {
    assert.equal(await realpath(app), app);
    run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
    const rows = candidate.comparedFiles.filter(row => ['Contents/Info.plist', 'Contents/MacOS/quickfile'].includes(row.path)
      || row.path.startsWith('Contents/PlugIns/'));
    assert(rows.length > 2);
    for (const row of rows) assert.equal(sha256(await readFile(path.join(app, row.path))), row.sha256, row.path);
  };
  const observerExecutableSha256 = sha256(await readFile(driver));
  await checkCandidate();
  const startedAt = new Date().toISOString();
  const observation = await observe(driver, [path.resolve(planFile), testCase.query, String(count)], (2 * plan.timeoutMs + 1000) * count);
  const attempts = observation.stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const groups = ['input-feedback', ...metrics, 'clear-feedback'].map(metric => {
    const rows = attempts.filter(row => row.metric === metric);
    const samples = rows.filter(row => row.status === 'complete').map(row => Number(BigInt(row.endNs) - BigInt(row.startNs)) / 1e6);
    const complete = rows.length === count && samples.length === count && new Set(rows.map(row => row.sample)).size === count;
    const p95Ms = samples.length >= 20 ? nearestRank(samples) : null;
    const budgetMs = metric === 'complete' ? fixture.mode.startsWith('mixed') ? 10_000 : fixture.mode === 'text' ? 2000 : null : budgets[metric];
    return { metric, expected: count, observed: rows.length, completed: samples.length, missing: count - rows.length, timedOut: rows.length - samples.length,
      medianMs: samples.length ? nearestRank(samples, .5) : null, p95Ms, maxMs: samples.length ? Math.max(...samples) : null, budgetMs,
      status: !complete || p95Ms === null ? 'incomplete' : budgetMs === null ? 'measured' : p95Ms <= budgetMs ? 'upper-bound-within-budget' : 'needs-exact-interval-review' };
  });
  let installedAfter = 'verified';
  try { await checkCandidate(); } catch (error) { installedAfter = String(error); }
  const report = { ac: 'AC040-18', layer: 'installed-release-external-AX-upper-bound', startedAt, environment,
    candidate: { app, version: candidate.version, sourceFingerprint: candidate.sourceFingerprint,
      executableSha256: candidate.executableSha256, installationEvidenceSha256: sha256(installationBytes), installedAfter },
    fixture: { id: fixture.id, manifestSha256, root, scenario: testCase.id, expectedIds: testCase.matches },
    plan, planSha256: sha256(planBytes), observerExecutableSha256,
    clock: 'DispatchTime uptime nanoseconds, before posting event through AX observation', groups, attempts,
    driverStatus: observation.status, driverSignal: observation.signal, driverError: observation.stderr.trim(),
    independentEvidence: ['actual full result IDs and order', 'IME and switching response', 'native cancel and resource lifetimes'] };
  await writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ output, scenario: testCase.id, groups }));
  if (observation.status !== 0 || installedAfter !== 'verified' || groups.some(group => group.completed !== count)) process.exitCode = 1;
}

function observe(driver, args, timeout) {
  const observation = spawnSync(driver, args, { encoding: 'utf8', timeout, maxBuffer: 32 * 1024 * 1024 });
  if (inspect && observation.status !== 0) throw new Error(observation.stderr || String(observation.error));
  if (observation.error) observation.stderr += String(observation.error);
  return observation;
}
