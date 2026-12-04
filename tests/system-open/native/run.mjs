import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, realpath, copyFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const root = path.resolve(import.meta.dirname, '../../..');
const temporary = await mkdtemp(path.join(os.tmpdir(), 'qf-cold-open-')), target = '/tmp/quickfile-m2d-target';
const frontend = path.join(temporary, 'web'), name = 'QuickFile Cold Open Probe', installed = path.join(temporary, name + '.app');
const evidence = path.join(root, 'test-results/cold-open/native-' + Date.now()); await mkdir(evidence, { recursive: true });
const env = { ...process.env, CARGO_TARGET_DIR: target, PATH: `${os.homedir()}/.cargo/bin:${process.env.PATH}` };
const logs = [], result = { status: 'started', scope: 'two default-feature app launches with real LaunchServices files, same app session and native registration; isolated scheduling frontend', temporary, runs: [] };
async function command(command, args, timeout = 180000) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, env, timeout, stdio: ['ignore', 'pipe', 'pipe'] }); let stdout = '', stderr = '';
    child.stdout.on('data', bytes => stdout += bytes); child.stderr.on('data', bytes => stderr += bytes);
    child.on('error', reject); child.on('exit', code => { logs.push({ command, args, code, stdout, stderr }); if (code === 0) resolve(stdout); else reject(new Error(command + ' exit ' + code + ': ' + stderr.slice(-3000))); });
  });
}
async function poll(read, timeout = 60000) {
  const start = Date.now(); while (Date.now() - start < timeout) { const value = await read(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 100)); } throw new Error('Native poll timed out');
}
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
let pid, executable;
try {
  await command(path.join(root, 'node_modules/.bin/vite'), ['build', '--config', 'tests/system-open/native/vite.config.ts', '--outDir', frontend]);
  const config = path.join(temporary, 'tauri.conf.json'); result.bundleId = 'dev.quickfile.cold-open.p' + Date.now();
  await writeFile(config, JSON.stringify({ productName: name, identifier: result.bundleId, build: { beforeBuildCommand: '', frontendDist: frontend }, bundle: { targets: ['app'] } }));
  await command(path.join(root, 'node_modules/.bin/tauri'), ['build', '--debug', '--bundles', 'app', '--config', config]);
  await command('/usr/bin/ditto', [path.join(target, 'debug/bundle/macos', name + '.app'), installed]); executable = await realpath(path.join(installed, 'Contents/MacOS/quickfile'));
  const linkNavigation = process.env.QUICKFILE_LINK_NAVIGATION === '1';
  const sourceName = linkNavigation ? 'docs/specs/0.2/README.md' : 'source.md';
  const samples = { 'source.html': '<h1>Cold HTML</h1><p>Actual preview</p>', [sourceName]: linkNavigation ? await readFile(path.join(root, 'docs/specs/0.2/README.md'), 'utf8') : '# Cold Markdown\n\nActual preview', 'source.txt': 'Cold text', 'source.json': '{"cold":true}' };
  const targetName = 'docs/0.2/implementation/execution.md';
  const targetBody = linkNavigation ? await readFile(path.join(root, targetName), 'utf8') : undefined;
  if (linkNavigation) { await mkdir(path.dirname(path.join(temporary, targetName)), { recursive: true }); await writeFile(path.join(temporary, targetName), targetBody); }
  for (const [name, body] of Object.entries(samples)) { await mkdir(path.dirname(path.join(temporary, name)), { recursive: true }); await writeFile(path.join(temporary, name), body); }
  result.parentLinkNavigation = linkNavigation;
  const report = path.join(temporary, 'cold-open-report.json');
  for (let round = 0; round < 2; round++) {
    await writeFile(report, '{}');
    const launched = { round, expectedRestored: round === 1 }; result.runs.push(launched);
    await command('/usr/bin/open', ['-n', '--stderr', path.join(evidence, `stderr-${round}.log`), '-a', installed, ...Object.keys(samples).map(name => path.join(temporary, name)), report]);
    pid = await poll(async () => Number((await command('/bin/ps', ['-axo', 'pid=,command='])).split('\n').map(row => row.trim().match(/^(\d+)\s+(.*)$/)).find(row => row && row[2] === executable)?.[1]) || false);
    launched.pid = pid;
    await command('/usr/bin/open', ['-a', installed]);
    try { await command('/usr/bin/osascript', ['-e', `tell application "${installed}" to activate`], 5000); } catch (cause) { launched.activation = String(cause); }
    const stage = expected => poll(async () => { const current = JSON.parse(await readFile(report, 'utf8')); if (current.stage === 'failed') throw new Error(JSON.stringify(current)); return current.stage === expected && current; });
    await stage('warm-ready'); await command('/usr/bin/open', ['-a', installed, path.join(temporary, 'source.html')]);
    launched.runtime = await stage('passed'); assert.equal(launched.runtime.restored, launched.expectedRestored);
    try { await command('/usr/bin/osascript', ['-e', `tell application "${installed}" to quit`], 10000); } catch (cause) { launched.quitAppleEvent = String(cause); }
    await poll(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, 15000); pid = undefined;
    const session = path.join(os.homedir(), 'Library/Application Support', result.bundleId, 'session-v2.json');
    await copyFile(session, path.join(evidence, `session-${round}.json`)); await copyFile(report, path.join(evidence, `runtime-${round}.json`));
    for (const [name, body] of Object.entries(samples)) assert.equal(sha(await readFile(path.join(temporary, name))), sha(body));
    if (linkNavigation) {
      assert.equal(sha(await readFile(path.join(temporary, targetName))), sha(targetBody));
      assert.equal(sha(await readFile(path.join(root, 'docs/specs/0.2/README.md'))), sha(samples[sourceName]));
      assert.equal(sha(await readFile(path.join(root, targetName))), sha(targetBody));
    }
  }
  result.status = 'passed';
} catch (cause) { result.status = 'failed'; result.error = String(cause); process.exitCode = 1; }
finally {
  try { result.lastRuntime = JSON.parse(await readFile(path.join(temporary, 'cold-open-report.json'), 'utf8')); } catch { /* Preserve build/launch failures without inventing runtime progress. */ }
  if (pid) { try { if ((await command('/bin/ps', ['-p', String(pid), '-o', 'command='])).trim() === executable) process.kill(pid, 'SIGTERM'); } catch { /* Only the isolated owned process is cleaned up. */ } }
  await writeFile(path.join(evidence, 'build.json'), JSON.stringify(logs, null, 2)); await writeFile(path.join(evidence, 'result.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify({ evidence, ...result }, null, 2));
}
