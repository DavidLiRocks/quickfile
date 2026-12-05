import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { promisify } from 'node:util';
import { report, reportScripts } from '../report.ts';

assert.equal(process.platform, 'darwin', 'The native acceptance probe requires macOS');
const root = path.resolve(import.meta.dirname, '../../..');
const resultsDir = path.join(root, 'test-results/local-html');
await mkdir(resultsDir, { recursive: true });
const evidence = await mkdtemp(path.join(resultsDir, 'native-'));
const scratch = path.join(evidence, 'scratch');
const frontend = path.join(scratch, 'web');
const target = path.resolve(root, process.env.CARGO_TARGET_DIR ?? '.cache/local-html-target');
const suffix = `${Date.now()}-${process.pid}`;
const name = `QuickFile HTML Probe ${suffix}`;
const identifier = `dev.quickfile.html-probe.p${suffix}`;
const bundle = path.join(target, 'debug/bundle/macos', `${name}.app`);
const installed = path.join(scratch, `${name}.app`);
const executable = path.join(installed, 'Contents/MacOS/quickfile');
const tmp = path.join(scratch, 'tmp');
const env = { ...process.env, CARGO_TARGET_DIR: target, TMPDIR: tmp, PATH: `${os.homedir()}/.cargo/bin:${process.env.PATH}` };
const execute = promisify(execFile);
const logs = [];
const result = { status: 'started', stage: 'build-frontend', scope: 'macOS WKWebView, isolated bundle, product Tauri protocol and controller', macOS: os.release(), bundleId: identifier };
let server, launchAttempted;

async function command(file, args, timeout = 180000, log = true) {
  try {
    const { stdout, stderr } = await execute(file, args, { cwd: root, env, timeout, maxBuffer: 16 * 1024 * 1024 });
    if (log) logs.push({ file, args, code: 0, stdout, stderr });
    return stdout;
  } catch (error) {
    logs.push({ file, args, code: error.code, stdout: error.stdout, stderr: error.stderr });
    throw error;
  }
}

async function waitFor(label, read, timeout = 90000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await read();
    if (value) return value;
    await pause(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function ownedPid() {
  const rows = await command('/bin/ps', ['-axo', 'pid=,command='], 5000, false);
  return Number(rows.split('\n').map(row => row.trim().match(/^(\d+)\s+(.*)$/)).find(row => row?.[2] === executable)?.[1]);
}

try {
  await mkdir(tmp, { recursive: true });
  await command('/usr/bin/sw_vers', ['-productVersion']).then(version => { result.macOS = version.trim(); });
  await command(path.join(root, 'node_modules/.bin/vite'), ['build', '--config', 'tests/local-html/native/vite.config.ts', '--outDir', frontend]);
  result.stage = 'build-native';
  const config = path.join(scratch, 'tauri.conf.json');
  await writeFile(config, JSON.stringify({
    productName: name,
    identifier,
    build: { beforeBuildCommand: '', frontendDist: frontend },
    bundle: { targets: ['app'], fileAssociations: [], macOS: { files: { 'PlugIns/QuickFileQuickLook.appex': null } } },
  }));
  await command(path.join(root, 'node_modules/.bin/tauri'), ['build', '--debug', '--bundles', 'app', '--config', config], 600000);
  await command('/usr/bin/ditto', [bundle, installed]);
  result.executableSha256 = createHash('sha256').update(await readFile(executable)).digest('hex');

  result.stage = 'start-loopback-canary';
  const requests = [];
  server = createServer((request, response) => {
    requests.push(request.url);
    response.end('Native HTML loopback canary');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const canary = `http://127.0.0.1:${server.address().port}`;
  const positive = await fetch(`${canary}/positive-control`);
  assert.equal(await positive.text(), 'Native HTML loopback canary');
  assert.deepEqual(requests, ['/positive-control']);

  result.stage = 'open-synthetic-report';
  const fixture = path.join(scratch, 'input');
  await mkdir(path.join(fixture, 'assets'), { recursive: true });
  const reportPath = path.join(fixture, 'report.html');
  const otherPath = path.join(scratch, 'other.html');
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="green"/></svg>';
  const probe = await readFile(path.join(import.meta.dirname, 'report-probe.js'), 'utf8');
  const source = report.replace('</body>', '<script defer src="./assets/native-probe.js"></script></body>');
  await Promise.all([
    writeFile(reportPath, source),
    writeFile(otherPath, '<!doctype html><h1>Other report</h1>'),
    writeFile(path.join(fixture, 'assets/local.svg'), svg),
    writeFile(path.join(scratch, 'outside.svg'), svg),
    writeFile(path.join(fixture, 'assets/native-probe.js'), `const canary = ${JSON.stringify(canary)};\n${probe}`),
    ...Object.entries(reportScripts).map(([file, body]) => writeFile(path.join(fixture, file), body)),
  ]);
  await symlink(path.join(scratch, 'outside.svg'), path.join(fixture, 'assets/outside.svg'));
  // The product reporter opens this unique result path through the same LaunchServices event.
  const reportFile = path.join(evidence, 'preview-report.json');
  await writeFile(reportFile, '{}');
  launchAttempted = true;
  await command('/usr/bin/open', ['-n', '--stderr', path.join(evidence, 'stderr.log'), '-a', installed, reportPath, otherPath, reportFile]);

  result.stage = 'exercise-wkwebview';
  result.runtime = await waitFor('WKWebView checks', async () => {
    const value = JSON.parse(await readFile(reportFile, 'utf8'));
    return ['passed', 'failed'].includes(value.status) && value;
  });
  result.requests = requests;
  assert.equal(result.runtime.status, 'passed', result.runtime.error);
  assert.deepEqual(requests, ['/positive-control'], 'The preview made a loopback request or navigation');
  assert.equal(await readFile(reportPath, 'utf8'), source, 'The synthetic report was modified');
  result.status = 'passed';
  result.stage = 'complete';
} catch (error) {
  result.status = 'failed';
  result.error = String(error);
} finally {
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  try {
    if (launchAttempted) {
      const pid = await ownedPid();
      if (pid) {
        process.kill(pid, 'SIGTERM');
        await waitFor('probe process to exit', async () => !await ownedPid(), 15000);
      }
      await Promise.all([
        path.join(os.homedir(), 'Library', 'Application Support', identifier),
        path.join(os.homedir(), 'Library', 'WebKit', identifier),
        path.join(os.homedir(), 'Library', 'Caches', identifier),
      ].map(directory => rm(directory, { recursive: true, force: true })));
    }
    await Promise.all([bundle, scratch].map(directory => rm(directory, { recursive: true, force: true })));
  } catch (error) {
    result.status = 'failed';
    result.cleanupError = String(error);
  }
  await writeFile(path.join(evidence, 'build.json'), JSON.stringify(logs, null, 2));
  await writeFile(path.join(evidence, 'result.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== 'passed') process.exitCode = 1;
}
