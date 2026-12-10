import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, realpath, rename, rm, stat, unlink, utimes } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { pdfSample } from '../pdf/samples.ts';
const root = path.resolve(import.meta.dirname, '../..');
const temporary = await mkdtemp(path.join(os.tmpdir(), 'quickfile-m03-2-product-'));
const fixtures = path.join(temporary, '本地 Agent 文件');
const report = path.join(fixtures, 'probe-result.json');
const frontend = path.join(temporary, 'web'), appName = 'QuickFile M03-2 Product Probe';
const target = process.env.QF_M03_2_TARGET ?? path.join(temporary, 'target');
const evidence = process.env.QF_M03_2_EVIDENCE ? path.resolve(process.env.QF_M03_2_EVIDENCE)
  : path.join(root, 'docs/0.3/implementation/m03-2-attachments', new Date().toISOString().replaceAll(':', '-') + '-product');
await mkdir(evidence, { recursive: true });
const env = { ...process.env, PATH: `${os.homedir()}/.cargo/bin:${process.env.PATH}`, CARGO_TARGET_DIR: target, QF_M03_2_CACHE: path.join(temporary, 'vite-cache') };
const logs = [];
async function command(binary, args, { record = true, timeout } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { cwd: root, env, timeout, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', bytes => { stdout += bytes; }); child.stderr.on('data', bytes => { stderr += bytes; });
    child.on('error', reject); child.on('close', code => {
      if (record) logs.push({ binary, args, code, stdout, stderr });
      if (code === 0) resolve(stdout); else reject(new Error(`${binary}: ${code}\n${stderr.slice(-9000)}`));
    });
  });
}
async function poll(action, timeout = 60000) {
  const start = Date.now(); let error, sampled = false;
  while (Date.now()-start < timeout) {
    try { const result = await action(); if (result) return result; }
    catch (cause) { if (cause?.name === 'ProductProbeFailed') throw cause; error = cause; }
    if (!sampled && pid && Date.now()-start > 15000) {
      sampled = true;
      try { await command('/usr/bin/sample', [String(pid), '1', '-file', path.join(evidence, 'wait-stack.txt')], { timeout: 5000 }); } catch { /* Diagnostic only; never changes the result. */ }
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Product timeout: ${error ?? 'no response'}`);
}
const installed = path.join(temporary, appName + '.app'), bundleId = 'dev.quickfile.m03-2-probe.p' + Date.now();
const result = { temporary, target, evidence, bundleId, layer: 'installed-isolated-default-native-services-real-wkwebview-and-product-controller',
  unverified: ['Final production release bundle and its performance P95/RSS', 'Physical keyboard/IME, minimize/sleep, permissions under GUI soft-256', 'Invalid UTF8 filesystem event unsupported by host'], startedAt: new Date().toISOString() };
let pid, executable;
console.log(JSON.stringify({ temporary, target, evidence }));
try {
  await command(path.join(root, 'node_modules/.bin/vite'), ['build', '--config', 'tests/m03-2/native-web/vite.config.ts', '--outDir', frontend]);
  const config = path.join(temporary, 'tauri.conf.json');
  await writeFile(config, JSON.stringify({ productName: appName, identifier: bundleId,
    build: { beforeBuildCommand: '', frontendDist: frontend }, bundle: { targets: ['app'], macOS: { files: null } } }));
  await command(path.join(root, 'node_modules/.bin/tauri'), ['build', '--debug', '--bundles', 'app', '--config', config]);
  await command('/usr/bin/ditto', [path.join(target, 'debug/bundle/macos', appName + '.app'), installed]);
  executable = await realpath(path.join(installed, 'Contents/MacOS/quickfile'));
  result.executableSha256 = createHash('sha256').update(await readFile(executable)).digest('hex');
  await command('/usr/bin/codesign', ['--verify', '--deep', '--strict', installed]);
  await mkdir(fixtures);
  const source = path.join(fixtures, 'source.md'), other = path.join(fixtures, 'other.md');
  const pdf = path.join(fixtures, 'sample.pdf');
  await writeFile(source, '# Original\nbody'); await writeFile(other, '# Other\nbackground'); await writeFile(report, '{}');
  await writeFile(pdf, pdfSample({ pages: 6, outline: true }));
  await command('/usr/bin/open', ['-n', '--stderr', path.join(evidence, 'stderr.log'), '-a', installed, source, other, pdf, report]);
  pid = await poll(async () => {
    const rows = (await command('/bin/ps', ['-axo', 'pid=,command='], { record: false })).split('\n').map(row => row.trim().match(/^(\d+)\s+(.*)$/));
    return Number(rows.find(row => row && row[2] === executable)?.[1]) || false;
  });
  async function phase(stage) { return poll(async () => {
    const data = JSON.parse(await readFile(report, 'utf8'));
    if (data.stage === 'failed') { const error = new Error(JSON.stringify(data)); error.name = 'ProductProbeFailed'; throw error; }
    return (data.stage === stage || data.timeline?.some(row => row.stage === stage)) && data;
  }); }
  await phase('await-clean-write');
  const originalInode = (await stat(source)).ino;
  await writeFile(source, '# Changed\nbody');
  assert.equal((await stat(source)).ino, originalInode);
  await phase('await-metadata-touch'); const now = new Date(); await utimes(source, now, now);
  await phase('await-atomic-replace'); const temp = path.join(fixtures, 'atomic.tmp'); await writeFile(temp, '# Atomic\nbody'); await rename(temp, source);
  assert.notEqual((await stat(source)).ino, originalInode);
  await phase('await-dirty-write'); await writeFile(source, '# Disk dirty\nbody');
  await phase('await-input-race-write'); await writeFile(source, '# Race\nbody');
  await phase('await-delete'); await unlink(source);
  await phase('await-recreate'); await writeFile(source, '# Recreated\nbody');
  await phase('await-inactive-replace'); await writeFile(temp, '# Inactive replacement\nbody'); await rename(temp, source);
  await writeFile(other, '# Other changed\nbackground');
  await phase('await-inactive-dirty-write'); await writeFile(source, '# Inactive dirty disk\nbody');
  await writeFile(other, '# Other changed again\nbackground');
  await phase('await-ime-write'); await writeFile(source, '# After IME\nbody');
  await phase('await-uncertain-write'); await writeFile(source, '# After uncertain\nbody');
  await phase('await-pdf-shrink'); await writeFile(pdf, pdfSample({ pages: 3, outline: true }));
  await phase('await-pdf-invalid'); await writeFile(pdf, '%PDF-1.7\ntruncated invalid data');
  await phase('await-pdf-recover'); await writeFile(pdf, pdfSample({ pages: 4, outline: true }));
  // Retain whole runtime output and exact final bytes. This is correctness,
  // not a 20-sample product auto-update latency measurement.
  result.runtime = await phase('passed'); result.finalSource = (await readFile(source)).toString();
  await writeFile(path.join(evidence, 'runtime.json'), JSON.stringify(result.runtime, null, 2));
  result.status = 'passed';
} catch (cause) {
  result.status = 'failed'; result.error = String(cause); process.exitCode = 1;
  try { result.lastRuntime = JSON.parse(await readFile(report, 'utf8')); } catch { /* Bootstrap may not have registered the report yet. */ }
}
finally {
  if (pid && executable) try {
    const current = (await command('/bin/ps', ['-p', String(pid), '-o', 'command='], { record: false })).trim();
    if (current === executable) process.kill(pid, 'SIGTERM');
  } catch { /* Only the exact test-owned installed process is terminated. */ }
  await writeFile(path.join(evidence, 'build.json'), JSON.stringify(logs, null, 2));
  await writeFile(path.join(evidence, 'result.json'), JSON.stringify(result, null, 2));
  const testData = ['Application Support', 'Caches', 'WebKit'].map(directory => path.join(os.homedir(), 'Library', directory, bundleId));
  await Promise.all([temporary, ...testData].map(directory => rm(directory, { recursive: true, force: true })));
  console.log(JSON.stringify(result, null, 2));
}
