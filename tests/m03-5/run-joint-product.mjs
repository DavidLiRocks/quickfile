import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, realpath, rename, unlink, utimes, rm } from 'node:fs/promises';
import path from 'node:path';
import os, { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { pdfSample } from '../pdf/samples.ts';
const root = path.resolve(import.meta.dirname, '../..');
const temporary = await mkdtemp(path.join(os.tmpdir(), 'quickfile-m03-5-joint-'));
const frontend = path.join(temporary, 'web'), appName = 'QuickFile M03-5 Joint Probe';
const target = '/private/tmp/quickfile-m03-5-product-target';
const evidence = path.join(root,'docs/0.3/implementation/m03-5-attachments',new Date().toISOString().replaceAll(/[:.]/g,'-')+'-joint-product');
await mkdir(evidence, { recursive: true });
const env = { ...process.env, PATH: `${path.join(homedir(), '.cargo', 'bin')}${path.delimiter}${process.env.PATH ?? ''}`, CARGO_TARGET_DIR: target, QF_M03_5_CACHE: path.join(temporary, 'vite-cache') };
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
const installed = path.join(temporary, appName + '.app'), bundleId = 'dev.quickfile.m03-5-joint.p' + Date.now();
const result = { temporary, target, evidence, bundleId, layer: 'installed-isolated-default-native-services-real-wkwebview-and-product-controller',
  unverified: ['Final production release bundle and its performance P95/RSS', 'Physical keyboard/IME, minimize/sleep, permissions under GUI soft-256', 'Invalid UTF8 filesystem event unsupported by host'], startedAt: new Date().toISOString() };
let pid, executable;
console.log(JSON.stringify({ temporary, target, evidence }));
try {
  await command(path.join(root, 'node_modules/.bin/vite'), ['build', '--config', 'tests/m03-5/joint-web/vite.config.ts', '--outDir', frontend]);
  const config = path.join(temporary, 'tauri.conf.json');
  await writeFile(config, JSON.stringify({ productName: appName, identifier: bundleId,
    build: { beforeBuildCommand: '', frontendDist: frontend }, bundle: { targets: ['app'] } }));
  await command(path.join(root, 'node_modules/.bin/tauri'), ['build', '--debug', '--bundles', 'app', '--config', config]);
  await command('/usr/bin/ditto', [path.join(target, 'debug/bundle/macos', appName + '.app'), installed]);
  executable = await realpath(path.join(installed, 'Contents/MacOS/quickfile'));
  result.executableSha256 = createHash('sha256').update(await readFile(executable)).digest('hex');
  await command('/usr/bin/codesign', ['--verify', '--deep', '--strict', installed]);
  const source = path.join(temporary, 'source.md'), other = path.join(temporary, 'other.md'), report = path.join(temporary, 'probe-result.json'), pdf = path.join(temporary, 'sample.pdf');
  await writeFile(source, '# Original\nbody'); await writeFile(other, '# Other\nbackground'); await writeFile(report, '{}');
  await writeFile(pdf, pdfSample({ pages: 6, outline: true }));
  const unavailableRoot = path.join(temporary, 'unavailable-parent'); await mkdir(unavailableRoot); const unavailablePath = path.join(unavailableRoot, 'unavailable.md'); await writeFile(unavailablePath, '# unavailable fixture');
  const extras=[];for(let index=0;index<995;index++){const file=path.join(temporary,`extra-${index}.md`);await writeFile(file,`# Background ${index}\n`+'actual background fixture\n'.repeat(4100));extras.push(file);}
  const all=[source,other,pdf,report,unavailablePath,...extras];
  await writeFile(path.join(evidence,'fixture-manifest.json'),JSON.stringify(await Promise.all(all.map(async file=>({path:file,bytes:(await readFile(file)).length,sha256:createHash('sha256').update(await readFile(file)).digest('hex')})))));
  await command('/usr/bin/open', ['-n', '--stderr', path.join(evidence, 'stderr.log'), '-a', installed, ...all]);
  pid = await poll(async () => {
    const rows = (await command('/bin/ps', ['-axo', 'pid=,command='], { record: false })).split('\n').map(row => row.trim().match(/^(\d+)\s+(.*)$/));
    return Number(rows.find(row => row && row[2] === executable)?.[1]) || false;
  });
  async function phase(stage) { return poll(async () => {
    const data = JSON.parse(await readFile(report, 'utf8'));
    if (data.stage === 'failed') { const error = new Error(JSON.stringify(data)); error.name = 'ProductProbeFailed'; throw error; }
    return (data.stage === stage || data.timeline?.some(row => row.stage === stage)) && data;
  }); }
  await phase('await-clean-write'); await writeFile(source, '# Changed\nbody');
  await phase('await-metadata-touch'); const now = new Date(); await utimes(source, now, now);
  await phase('await-atomic-replace'); const temp = path.join(temporary, 'atomic.tmp'); await writeFile(temp, '# Atomic\nbody'); await rename(temp, source);
  await phase('await-dirty-bulk');await command('/usr/bin/open',['-a',installed,...all]);
  await phase('await-dirty-write'); await writeFile(source, '# Disk dirty\nbody');
  await phase('await-input-race-write'); await writeFile(source, '# Race\nbody');
  await phase('await-delete'); await unlink(source);
  await phase('await-recreate'); await writeFile(source, '# Recreated\nbody');
  await phase('await-ime-write'); await writeFile(source, '# After IME\nbody');
  await phase('await-uncertain-write'); await writeFile(source, '# After uncertain\nbody');
  await phase('await-owner-fallback-1'); await writeFile(source, '# Owner fallback 1\nbody');
  await phase('await-owner-fallback-2'); await writeFile(source, '# Owner fallback 2\nbody');
  await phase('await-pdf-shrink'); await writeFile(pdf, pdfSample({ pages: 3, outline: true }));
  await phase('await-pdf-invalid'); await writeFile(pdf, '%PDF-1.7\ntruncated invalid data');
  await phase('await-pdf-recover'); await writeFile(pdf, pdfSample({ pages: 4, outline: true }));
  await phase('await-unavailable-parent-remove'); await rm(unavailableRoot, { recursive: true });
  // Retain whole runtime output and exact final bytes. This is correctness,
  // not a 20-sample product auto-update latency measurement.
  result.runtime = await phase('passed'); result.finalSource = (await readFile(source)).toString();
  await writeFile(path.join(evidence, 'runtime.json'), JSON.stringify(result.runtime, null, 2));
  result.status = 'passed';
} catch (cause) {
  result.status = 'failed'; result.error = String(cause); process.exitCode = 1;
  try { result.lastRuntime = JSON.parse(await readFile(path.join(temporary, 'probe-result.json'), 'utf8')); } catch { /* Bootstrap may not have registered the report yet. */ }
}
finally {
  if (pid && executable) try {
    const current = (await command('/bin/ps', ['-p', String(pid), '-o', 'command='], { record: false })).trim();
    if (current === executable) process.kill(pid, 'SIGTERM');
  } catch { /* Only the exact test-owned installed process is terminated. */ }
  await writeFile(path.join(evidence, 'build.json'), JSON.stringify(logs, null, 2));
  await writeFile(path.join(evidence, 'result.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
}
