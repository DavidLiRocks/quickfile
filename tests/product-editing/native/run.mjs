import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const root = path.resolve(import.meta.dirname, '../../..');
const temporary = await mkdtemp(path.join(os.tmpdir(), 'quickfile-m2d-product-'));
const target = '/tmp/quickfile-m2d-target', appName = 'QuickFile M2D Product Probe';
const frontend = path.join(temporary, 'web'), installed = path.join(temporary, appName + '.app');
const evidence = process.env.QUICKFILE_M2D_EVIDENCE_DIR ? path.resolve(process.env.QUICKFILE_M2D_EVIDENCE_DIR) : path.join(root, 'tests/product-editing/native/evidence'); await mkdir(evidence, { recursive: true });
const env = { ...process.env, CARGO_TARGET_DIR: target, PATH: `${os.homedir()}/.cargo/bin:${process.env.PATH}` };
const logs = [];
async function command(cmd, args, timeout, record = true) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: root, env, timeout, stdio: ['ignore', 'pipe', 'pipe'] }); let stdout = '', stderr = '';
    child.stdout.on('data', value => stdout += value); child.stderr.on('data', value => stderr += value);
    child.on('error', reject); child.on('exit', code => { if (record) logs.push({ cmd, args, code, stdout, stderr }); if (code === 0) resolve(stdout); else reject(new Error(`${cmd} exit ${code}: ${stderr.slice(-8000)}`)); });
  });
}
async function poll(action, timeout = 60000) {
  const started = Date.now(); let cause;
  while (Date.now() - started < timeout) { try { const value = await action(); if (value) return value; } catch (error) { if (error?.name === 'ProductProbeFailed') throw error; cause = error; } await new Promise(resolve => setTimeout(resolve, 100)); }
  throw new Error('Poll timed out: ' + (cause ?? ''));
}
const result = { temporary, target, bundleId: 'dev.quickfile.m2d-product-probe.p' + Date.now(), nativeFeatures: 'default only',
  scope: 'isolated scheduling frontend importing real AppController and full product modules, unchanged default handler/capability',
  unverified: ['physical IME', 'physical native menu/keys', 'Finder manual selection/default association', 'normal final installed entry'], startedAt: new Date().toISOString() };
const sourceFiles = ['src/app/controller.ts', 'src/ui/document-dialogs.ts', 'src/app/text-session.ts', 'src/app/product-reader.ts', 'src/app/editing-runtime.ts', 'src-tauri/src/main.rs', 'package.json', 'src-tauri/Cargo.toml'];
const sourceHashes = async () => Object.fromEntries(await Promise.all(sourceFiles.map(async file => [file, createHash('sha256').update(await readFile(path.join(root, file))).digest('hex')])));
result.sourcesBefore = await sourceHashes();
let pid, executable;
try {
  await command(path.join(root, 'node_modules/.bin/vite'), ['build', '--config', 'tests/product-editing/native/vite.config.ts', '--outDir', frontend]);
  const config = path.join(temporary, 'tauri.conf.json');
  await writeFile(config, JSON.stringify({ productName: appName, identifier: result.bundleId, build: { beforeBuildCommand: '', frontendDist: frontend }, bundle: { targets: ['app'] } }));
  await command(path.join(root, 'node_modules/.bin/tauri'), ['build', '--debug', '--bundles', 'app', '--config', config]);
  await command('/usr/bin/ditto', [path.join(target, 'debug/bundle/macos', appName + '.app'), installed]);
  executable = await realpath(path.join(installed, 'Contents/MacOS/quickfile'));
  result.executableSha256 = createHash('sha256').update(await readFile(executable)).digest('hex');
  const plist = JSON.parse(await command('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(installed, 'Contents/Info.plist')]));
  result.bundleVersion = plist.CFBundleShortVersionString;
  assert.equal(result.bundleVersion, JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version);
  const source = path.join(temporary, 'source.md'), report = path.join(temporary, 'probe-result.json');
  await writeFile(source, '\ufeff# Native\r\n\nbody\rfinal'); await writeFile(report, '{}');
  await command('/usr/bin/open', ['-n', '--stderr', path.join(evidence, 'stderr.log'), '-a', installed, source, report]);
  pid = await poll(async () => {
    const rows = (await command('/bin/ps', ['-axo', 'pid=,command='], undefined, false)).split('\n').map(row => row.trim().match(/^(\d+)\s+(.*)$/));
    return Number(rows.find(row => row && row[2] === executable)?.[1]) || false;
  });
  const phase = async stage => poll(async () => { const value = JSON.parse(await readFile(report, 'utf8')); if (value.stage === 'failed') { const failure = new Error(JSON.stringify(value)); failure.name = 'ProductProbeFailed'; throw failure; } return (value.stage === stage || value.timeline?.some(entry => entry.stage === stage)) && value; });
  await phase('ready-repeat'); await command('/usr/bin/open', ['-a', installed, source]);
  await phase('ready-external');
  assert.deepEqual(await readFile(source), Buffer.from('\ufeff# Native\r\n\nbody\rfinal\n尾'));
  result.exactBomMixedEolSave = 'passed';
  await writeFile(source, '# External\r\nchanged'); await command('/usr/bin/open', ['-a', installed, source]);
  await phase('ready-reload'); result.overwriteBytes = (await readFile(source)).toString(); assert.match(result.overwriteBytes, /second/);
  await writeFile(source, '# Reloaded\r\nnew'); await command('/usr/bin/open', ['-a', installed, source]);
  await phase('ready-fullscreen');
  await command('/usr/bin/open', ['-a', installed]);
  try { await command('/usr/bin/osascript', ['-e', `tell application "${installed}" to activate`], 5000); } catch (error) { result.foregroundAppleEvent = String(error); }
  await phase('ready-window-close');
  try { await command('/usr/bin/osascript', ['-e', `tell application "${installed}" to quit`], 10000); } catch (error) { result.quitAppleEvent = String(error); }
  await phase('ready-hung-window-close');
  try { await command('/usr/bin/osascript', ['-e', `tell application "${installed}" to quit`], 10000); } catch (error) { result.hungQuitAppleEvent = String(error); }
  result.runtime = await phase('passed');
  assert.deepEqual(await readFile(source), Buffer.from('# Reloaded\r\nnew')); result.cancelDidNotSave = 'passed';
  try { await command('/usr/bin/osascript', ['-e', `tell application "${installed}" to quit`], 10000); } catch (error) { result.finalQuitAppleEvent = String(error); }
  await poll(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, 15000);
  pid = undefined; result.nativeFinishCloseExit = 'passed';
  result.sourcesAfter = await sourceHashes(); assert.deepEqual(result.sourcesAfter, result.sourcesBefore); result.status = 'passed';
} catch (cause) { result.status = 'failed'; result.error = String(cause); process.exitCode = 1; }
finally {
  if (pid) { try { const current = (await command('/bin/ps', ['-p', String(pid), '-o', 'command='], undefined, false)).trim(); if (current === executable) process.kill(pid, 'SIGTERM'); } catch { /* Only the exact isolated owned process is terminated. */ } }
  await writeFile(path.join(evidence, 'build.json'), JSON.stringify(logs, null, 2)); await writeFile(path.join(evidence, 'result.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
}
