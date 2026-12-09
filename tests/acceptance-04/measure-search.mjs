import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, readFile, readlink, realpath, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { nearestRank } from '../acceptance/performance/model.mjs';
import { sha256 } from '../m03-0/scale-fixtures.mjs';
import { readSearchFixture, verifySearchFiles } from './search-fixtures.mjs';
import { installedSearchPlans } from './installed-search-plans.mjs';

const directory = import.meta.dirname;
const app = '/Applications/QuickFile.app';
const executable = path.join(app, 'Contents/MacOS/quickfile');
const sessionFile = path.join(homedir(), 'Library/Application Support/dev.quickfile.reader/session-v2.json');
const run = (tool, args) => execFileSync(tool, args, { encoding: 'utf8' }).trim();
const environment = JSON.parse(run(process.execPath, [path.join(directory, 'guest.mjs'), 'check']));
environment.build = run('/usr/bin/sw_vers', ['-buildVersion']);
environment.cpu = run('/usr/sbin/sysctl', ['-n', 'machdep.cpu.brand_string']);
environment.memoryBytes = Number(run('/usr/sbin/sysctl', ['-n', 'hw.memsize']));

const [installationFile, manifestFile, planFile, output, countText = '20'] = process.argv.slice(2);
const inspect = installationFile === 'inspect';
const compile = installationFile === 'compile';
const control = ['focus', 'quit'].includes(installationFile);
const count = Number(countText);
assert(inspect || compile || control || (installationFile && manifestFile && planFile && output && Number.isInteger(count) && count >= 1 && count <= 100),
  'measure-search.mjs compile | focus | inspect | quit | INSTALLATION_EVIDENCE SEARCH_MANIFEST PLAN OUTPUT [COUNT]');
const budgets = { 'input-feedback': 100, 'clear-feedback': 100, 'first-path': 500, 'first-text': 800,
  'text-complete': 2000, 'first-pdf': null, complete: null };
const driverSource = path.join(directory, 'SearchObserver.swift');
const driver = path.resolve(directory, '../../test-results/0.4-validation/search-observer');
if (compile) {
  await mkdir(path.dirname(driver), { recursive: true });
  run('/usr/bin/xcrun', ['swiftc', '-O', driverSource, '-o', driver]);
  console.log(driver);
} else if (inspect) {
  const { stdout } = observe(driver, ['inspect'], 30_000);
  console.log(stdout);
} else if (control) {
  execFileSync(driver, [installationFile], { timeout: 40_000, stdio: 'inherit' });
} else {
  const report = { ac: 'AC040-18', status: 'unverified', layer: 'installed-release-external-AX-upper-bound', environment,
    clock: 'DispatchTime uptime nanoseconds, before posting event through AX observation', groups: [], attempts: [],
    liveLibrary: { status: 'unverified', scope: 'AX snapshots cover the selected endpoints. Persistent session comparison does not read the entire live virtualized list.' },
    independentEvidence: ['actual full result IDs and order', 'IME and switching response', 'native cancel and resource lifetimes'] };
  try {
    const installationBytes = await readFile(installationFile);
    const candidate = JSON.parse(installationBytes);
    const fixture = await readSearchFixture(manifestFile);
    const planBytes = await readFile(planFile);
    const plan = JSON.parse(planBytes);
    const testCase = fixture.cases.find(row => row.id === plan.scenario);
    assert(testCase && /^[0-9a-f]{64}$/.test(candidate.sourceFingerprint ?? '') && candidate.layer === 'published-dmg-static-baseline',
      'Expected an identified release candidate and a known fixture scenario');
    assert(typeof plan.cacheState === 'string' && plan.cacheState.trim(), 'Record file/process cache state');
    if (plan.profile === 'installed-english') {
      assert.deepEqual(plan, installedSearchPlans(fixture).find(row => row.scenario === plan.scenario),
        'Installed AX plan does not match the verified fixture');
      report.liveLibrary.scope = 'Installed AX reads sidebar control/target rows and a terminal count. Full live path inventory and order are unverified.';
      report.independentEvidence = {
        status: 'not-collected-by-AX-run',
        native: ['path/grep and PDF lease timing', 'text-queue completion', 'cancel and process resources'],
        webkit: ['full projected result IDs and order', 'IME, document switch and interference tests'],
      };
    }
    const metrics = plan.endpoints.map(({ metric }) => metric);
    assert(metrics.length && new Set(metrics).size === metrics.length && metrics.every(metric => Object.hasOwn(budgets, metric) && !metric.endsWith('feedback')));
    assert(Number.isInteger(plan.timeoutMs) && plan.timeoutMs >= 500 && plan.timeoutMs <= 30_000);
    report.candidate = { app, version: candidate.version, sourceFingerprint: candidate.sourceFingerprint,
      executableSha256: candidate.executableSha256, installationEvidenceSha256: sha256(installationBytes) };
    report.fixture = { id: fixture.id, manifestSha256: fixture.manifestSha256, root: fixture.root, scenario: testCase.id, expectedIds: testCase.matches,
      cacheEffect: 'All fixture bytes read before sampling. OS page cache can be warm.' };
    report.plan = plan;
    report.planSha256 = sha256(planBytes);
    report.observerExecutableSha256 = sha256(await readFile(driver));
    report.fixture.filesBefore = await verifySearchFiles(fixture);
    report.fixture.sessionBefore = await readFixtureSession(fixture);
    report.candidate.processBefore = await verifyRunningCandidate(driver, candidate);
    const { pid, launchEpoch } = report.candidate.processBefore;
    report.startedAt = new Date().toISOString();
    const observation = observe(driver, ['-', testCase.query, String(count), String(pid), launchEpoch, String(testCase.matches.length)],
      (2 * plan.timeoutMs + 1000) * count, planBytes);
    report.driverStatus = observation.status;
    report.driverSignal = observation.signal;
    report.driverError = observation.stderr.trim();
    const observations = observation.stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    report.attempts = observations.filter(row => !row.event);
    report.axFrames = observations.filter(row => row.event);
    report.candidate.processAfter = await verifyRunningCandidate(driver, candidate);
    assert.deepEqual(report.candidate.processAfter, report.candidate.processBefore, 'Measured process or mapped executable changed');
    report.fixture.sessionAfter = await readFixtureSession(fixture);
    assert.deepEqual(report.fixture.sessionAfter, report.fixture.sessionBefore, 'Persisted fixture inventory, order or active document changed');
    report.fixture.filesAfter = await verifySearchFiles(fixture);
    report.groups = ['input-feedback', ...metrics, 'clear-feedback'].map(metric => summarize(metric, report.attempts, fixture.mode));
    if (observation.status !== 0 || report.groups.some(group => group.completed !== count)) process.exitCode = 1;
  } catch (error) {
    report.unverifiedReason = error.message;
    process.exitCode = 2;
  }
  await writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ output, status: report.status, scenario: report.fixture?.scenario, groups: report.groups, reason: report.unverifiedReason }));
}

function observe(driver, args, timeout, input) {
  const observation = spawnSync(driver, args, { encoding: 'utf8', input, timeout, maxBuffer: 32 * 1024 * 1024 });
  if (inspect && observation.status !== 0) throw new Error(observation.stderr || String(observation.error));
  return { ...observation, stdout: observation.stdout ?? '',
    stderr: [observation.stderr, observation.error?.message].filter(Boolean).join('\n') };
}

async function verifyRunningCandidate(driver, candidate) {
  assert.equal(await realpath(app), app);
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
  assert.equal(sha256(await readFile(executable)), candidate.executableSha256);
  const critical = candidate.comparedFiles.filter(row => row.path === 'Contents/Info.plist' || row.path.startsWith('Contents/PlugIns/'));
  assert(critical.some(row => row.path === 'Contents/Info.plist') && critical.some(row => row.path.endsWith('/MacOS/QuickFileQuickLook')));
  for (const row of critical) {
    const file = path.resolve(app, row.path);
    assert(file.startsWith(app + path.sep));
    if ('link' in row) assert.equal(await readlink(file), row.link, row.path);
    else assert.equal(sha256(await readFile(file)), row.sha256, row.path);
  }
  const processIdentity = JSON.parse(run(driver, ['identify']));
  assert.equal(processIdentity.executable, executable);
  assert(Number.isInteger(processIdentity.pid) && processIdentity.pid > 0);
  const physical = await stat(executable, { bigint: true });
  const textObjects = run('/usr/sbin/lsof', ['-nP', '-a', '-p', String(processIdentity.pid), '-d', 'txt', '-FfDin']);
  const matching = textObjects.split('\nftxt\n').slice(1).map(row => row.split('\n')).filter(fields => fields.includes(`n${executable}`));
  assert.equal(matching.length, 1, 'Could not identify the running executable mapping');
  const device = matching[0].find(field => field.startsWith('D'))?.slice(1);
  const inode = matching[0].find(field => field.startsWith('i'))?.slice(1);
  assert(device && inode && BigInt(device) === physical.dev && BigInt(inode) === physical.ino, 'Running executable does not match the verified file on disk');
  return { ...processIdentity, device: String(physical.dev), inode: String(physical.ino) };
}

async function readFixtureSession(fixture) {
  const bytes = await readFile(sessionFile);
  const session = JSON.parse(bytes);
  const byId = new Map(session.documents.map(document => [document.id, document]));
  assert(session.documents.length === fixture.entries.length && byId.size === fixture.entries.length,
    'Persisted document count or IDs differ from search fixture');
  const ordered = [];
  for (const [group, ids] of [['pinned', session.order.pinnedIds], ['reading', session.order.readingIds]]) {
    const actual = ids.map(id => byId.get(id));
    const expected = fixture.entries.filter(entry => entry.group === group).map(entry => path.join(fixture.root, entry.path));
    assert.deepEqual(actual.map(document => document?.path), expected, `Persisted ${group} path order differs from search fixture`);
    assert(actual.every(document => document.group === group), 'Persisted document group differs from search fixture');
    ordered.push(...ids);
  }
  assert.equal(new Set(ordered).size, byId.size);
  assert(byId.has(session.activeDocumentId), 'Persisted active document is outside the search fixture');
  return { status: 'verified-persisted', path: sessionFile, documents: ordered.length,
    inventorySha256: sha256(JSON.stringify(ordered.map(id => [id, byId.get(id).path, byId.get(id).group]))), activeDocumentId: session.activeDocumentId };
}

function summarize(metric, attempts, mode) {
  const rows = attempts.filter(row => row.metric === metric);
  const samples = rows.filter(row => row.status === 'complete').map(row => Number(BigInt(row.endNs) - BigInt(row.startNs)) / 1e6);
  const complete = rows.length === count && samples.length === count && new Set(rows.map(row => row.sample)).size === count;
  const p95Ms = complete && samples.length >= 20 ? nearestRank(samples) : null;
  const budgetMs = metric === 'complete' ? mode.startsWith('mixed') ? 10_000 : mode === 'text' ? 2000 : null : budgets[metric];
  return { metric, expected: count, observed: rows.length, completed: samples.length, missing: count - rows.length,
    timedOut: rows.filter(row => row.status === 'timeout').length, partial: rows.filter(row => row.status === 'partial').length,
    unverified: rows.filter(row => row.status === 'unverified').length,
    medianMs: samples.length ? nearestRank(samples, .5) : null, p95Ms, maxMs: samples.length ? Math.max(...samples) : null, budgetMs,
    status: !complete || p95Ms === null ? 'incomplete' : 'diagnostic', upperBoundWithinBudget: complete && p95Ms !== null && budgetMs !== null ? p95Ms <= budgetMs : null };
}
