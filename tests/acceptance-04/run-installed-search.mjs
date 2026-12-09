import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { sha256 } from '../m03-0/scale-fixtures.mjs';
import { installedSearchPlans } from './installed-search-plans.mjs';
import { readSearchFixture } from './search-fixtures.mjs';

const [evidenceFile, mode, output, countText = '20'] = process.argv.slice(2);
const count = Number(countText);
assert(evidenceFile && ['text', 'mixed'].includes(mode) && output && (count === 1 || count === 20),
  'run-installed-search.mjs INSTALLATION_EVIDENCE text|mixed OUTPUT_DIRECTORY [20|1]');
const directory = import.meta.dirname;
const app = '/Applications/QuickFile.app';
const executable = path.join(app, 'Contents/MacOS/quickfile');
const session = path.join(homedir(), 'Library/Application Support/dev.quickfile.reader/session-v2.json');
const run = (bin, args) => execFileSync(bin, args, { encoding: 'utf8', timeout: 90_000, maxBuffer: 8 * 1024 * 1024 }).trim();
const node = (script, ...args) => run(process.execPath, [path.join(directory, script), ...args]);
const readSession = async () => JSON.parse(await readFile(session, 'utf8').catch(error => {
  if (error.code === 'ENOENT') return '{"documents":[]}';
  throw error;
}));

const environment = JSON.parse(node('guest.mjs', 'check'));
assert.equal(await realpath(app), app);
const installation = JSON.parse(await readFile(evidenceFile, 'utf8'));
assert(installation.layer === 'published-dmg-static-baseline' && /^[0-9a-f]{64}$/.test(installation.sourceFingerprint ?? ''),
  'Expected static release installation evidence from the installed candidate');
run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
assert.equal(sha256(await readFile(executable)), installation.executableSha256, 'Installed executable does not match evidence');
assert(!run('/bin/ps', ['-axo', 'comm=']).split('\n').some(line => line.trim() === executable), 'Quit QuickFile before preparing a search library');
assert.deepEqual((await readSession()).documents, [], 'Use a fresh guest user/session for each library');
await mkdir(path.dirname(path.resolve(output)), { recursive: true });
await mkdir(output);
const write = (file, value) => writeFile(path.join(output, file), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
const summary = { mode, environment, workflowSha: process.env.GITHUB_SHA ?? null, candidate: installation.sourceFingerprint,
  sampleTarget: count, status: 'incomplete', cases: [] };
let generatedRoot;
try {
  const generated = JSON.parse(node('search-fixtures.mjs', 'generate', mode));
  generatedRoot = generated.root;
  const manifestFile = path.join(generated.root, 'manifest.json');
  const fixture = await readSearchFixture(manifestFile);
  await write('fixture.json', fixture);
  node('measure-search.mjs', 'compile');
  await write('open.json', JSON.parse(node('guest.mjs', 'open', manifestFile)));
  const files = new Set(fixture.entries.map(entry => path.join(fixture.root, entry.path)));
  const deadline = Date.now() + 90_000;
  let saved = false;
  do {
    const documents = (await readSession()).documents;
    assert(documents.every(doc => files.has(doc.path)), 'Guest session contains documents outside the search fixture');
    saved = documents.length === files.size && new Set(documents.map(doc => doc.path)).size === files.size;
    if (!saved) await delay(500);
  } while (!saved && Date.now() < deadline);
  assert(saved, 'QuickFile did not persist the complete synthetic library after Launch Services registration');
  node('measure-search.mjs', 'quit');
  await write('pin.json', JSON.parse(node('guest.mjs', 'pin', manifestFile)));
  run('/usr/bin/open', ['-a', app]);

  // The first registration and restore may show a window before it accepts commands.
  const focusDeadline = Date.now() + 45_000;
  for (;;) {
    try {
      node('measure-search.mjs', 'focus');
      break;
    } catch (error) {
      if (Date.now() >= focusDeadline) throw error;
      await delay(500);
    }
  }
  await write('initial-ax.json', JSON.parse(node('measure-search.mjs', 'inspect')));
  for (const plan of installedSearchPlans(fixture)) {
    const planFile = path.join(output, `${plan.scenario}.plan.json`);
    await write(`${plan.scenario}.plan.json`, plan);
    const measure = async (samples, suffix = '') => {
      const reportFile = path.join(output, `${plan.scenario}${suffix}.json`);
      const result = spawnSync(process.execPath, [path.join(directory, 'measure-search.mjs'), evidenceFile, manifestFile,
        planFile, reportFile, String(samples)], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
      const report = await readFile(reportFile, 'utf8').then(JSON.parse, () => null);
      return { file: path.basename(reportFile), exit: result.status, stderr: result.stderr?.trim() || result.error?.message,
        driverError: report?.driverError, reason: report?.unverifiedReason, groups: report?.groups ?? [] };
    };
    const pilot = await measure(1, '.pilot');
    const measured = count === 20 && pilot.exit === 0 ? await measure(count) : null;
    summary.cases.push({ scenario: plan.scenario, pilot, measured });
    console.log(JSON.stringify({ scenario: plan.scenario, pilot: pilot.exit, measurement: measured?.exit ?? null }));
  }
  if (summary.cases.every(row => row.pilot.exit === 0 && (count === 1 || row.measured?.exit === 0))) {
    summary.status = count === 20 ? 'AX-samples-collected' : 'pilot-collected';
  }
} catch (error) {
  summary.error = error.stderr?.trim() || error.message;
} finally {
  summary.fixtureRoot = generatedRoot;
  await write('summary.json', summary);
  if (summary.status === 'incomplete') process.exitCode = 1;
  console.log(JSON.stringify({ summary: path.join(output, 'summary.json'), status: summary.status, error: summary.error }));
}
