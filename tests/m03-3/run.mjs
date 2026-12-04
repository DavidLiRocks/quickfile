import { build } from 'vite';
import { mkdtemp, mkdir, readdir, cp, readFile, writeFile, symlink } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
const root = process.cwd(), temporary = await mkdtemp(path.join(os.tmpdir(), 'quickfile-m03-3-'));
const snapshot = path.join(temporary, 'source'), out = path.join(temporary, 'built');
const sha = value => createHash('sha256').update(value).digest('hex');
const reportIndex = process.argv.indexOf('--report');
const report = path.resolve(reportIndex < 0 ? path.join(temporary, 'result.json') : process.argv[reportIndex + 1]);
await mkdir(path.dirname(report), { recursive: true }); await mkdir(snapshot);
const inputs = [];
async function collect(base) {
  for (const entry of (await readdir(path.join(root, base), { withFileTypes: true })).sort((a,b) => a.name.localeCompare(b.name))) {
    const file = path.join(base, entry.name);
    if (entry.isDirectory()) await collect(file);
    else if (entry.isFile()) inputs.push({ path: file, sha256: sha(await readFile(path.join(root, file))) });
  }
}
for (const dir of ['src', 'quicklook', 'tests/m03-3', 'tests/quicklook', 'tests/fixtures/preview-regressions']) await collect(dir);
for (const file of ['package.json', 'package-lock.json', 'scripts/build-quicklook.mjs', 'scripts/quicklook-bundle.mjs', 'src-tauri/icons/icon.icns']) inputs.push({ path: file, sha256: sha(await readFile(file)) });
inputs.sort((a,b)=>a.path.localeCompare(b.path));
for (const row of inputs) { const file = path.join(snapshot, row.path); await mkdir(path.dirname(file), { recursive: true }); await cp(path.join(root, row.path), file); }
await symlink(path.join(root, 'node_modules'), path.join(snapshot, 'node_modules'), 'dir');
const sourceFingerprint = sha(JSON.stringify(inputs)), commands = [], artifacts = [];
await writeFile(report, JSON.stringify({ status: 'running', temporary, sourceFingerprint, inputs }, null, 2));
function run(command, args, env = {}) {
  const row = { command: [command, ...args], cwd: snapshot, startedAt: new Date().toISOString() }; commands.push(row);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: snapshot, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }); let log = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { log += bytes; process.stdout.write(bytes); });
    child.on('error', reject); child.on('close', code => { Object.assign(row, { exitCode: code, log }); if (code === 0) resolve(); else reject(Error(`CHECK_FAILED ${command}`)); });
  });
}
let failure;
try {
  await build({ root: snapshot, configFile: false, publicDir: false, logLevel: 'warn', worker: { format: 'iife' }, build: { outDir: out, target: 'safari16', lib: { entry: path.join(snapshot, 'src/quicklook/main.ts'), name: 'QuickFileQuickLook', formats: ['es'], fileName: () => 'preview.js', cssFileName: 'preview' } } });
  await build({ root: snapshot, configFile: false, publicDir: false, logLevel: 'warn', build: { outDir: path.join(out, 'runtime'), target: 'safari16', lib: { entry: path.join(snapshot, 'src/renderers/diagrams/runner.ts'), name: 'QuickFileDiagramRunner', formats: ['iife'], fileName: () => 'diagram-runner.js' } } });
  const html = (await readFile(path.join(snapshot, 'src/quicklook/index.html'), 'utf8')).replace('<title>', '<link rel="stylesheet" href="./preview.css"><title>').replace('./main.ts', './preview.js');
  await writeFile(path.join(out, 'index.html'), html);
  await build({ root: snapshot, base: './', configFile: false, publicDir: false, logLevel: 'warn', build: { outDir: path.join(out, 'probe'), target: 'safari16', rollupOptions: { input: path.join(snapshot, 'tests/m03-3/lifecycle.html') } } });
  await run('/usr/bin/xcrun', ['swiftc', '-parse-as-library', '-application-extension', '-O', '-target', 'arm64-apple-macosx13.0', '-module-name', 'QuickFileQuickLook', '-framework', 'AppKit', '-framework', 'Quartz', '-framework', 'WebKit', '-Xlinker', '-e', '-Xlinker', '_NSExtensionMain', 'quicklook/PreviewViewController.swift', '-o', path.join(temporary, 'QuickFileQuickLook')]);
  await run('/usr/bin/xcrun', ['swiftc', '-parse-as-library', '-O', '-target', 'arm64-apple-macosx13.0', '-module-name', 'QuickFileQuickLook', '-framework', 'AppKit', '-framework', 'Quartz', '-framework', 'WebKit', 'quicklook/PreviewViewController.swift', 'tests/quicklook/FileTests.swift', '-o', path.join(temporary, 'file-tests')]);
  await run(path.join(temporary, 'file-tests'), []);
  await run(process.execPath, [path.join(snapshot, 'tests/m03-3/browser.mjs')], { QF_QL_OUT: out, QF_QL_REPORT: path.join(temporary, 'browser.json'), QF_QL_SNAPSHOT: snapshot });
} catch (error) { failure = String(error); }
async function inventory(base) {
  for (const entry of (await readdir(base, { withFileTypes: true })).sort((a,b)=>a.name.localeCompare(b.name))) {
    const file = path.join(base, entry.name); if (entry.isDirectory()) await inventory(file); else artifacts.push({ path: path.relative(temporary, file), sha256: sha(await readFile(file)) });
  }
}
await inventory(out);
const changed = [];
for (const row of inputs) if (sha(await readFile(path.join(snapshot, row.path))) !== row.sha256) changed.push(row.path);
if (changed.length) failure = `SNAPSHOT_MUTATED: ${changed.join(',')}`;
const result = { status: failure ? 'failed' : 'passed', failure, temporary, sourceFingerprint, inputs, buildFingerprint: sha(JSON.stringify(artifacts)), artifacts, commands, browserReport: path.join(temporary, 'browser.json'), evidenceLayer: 'isolated built renderer with native bridge substitute + Swift compile/file IO; not Finder', systemQuickLook: 'unverified', finalAcceptance: 'pending controller accepted R015/M1021 and independent review', environment: { node: process.version, platform: process.platform, arch: process.arch }, createdAt: new Date().toISOString() };
await writeFile(report, JSON.stringify(result, null, 2) + '\n'); console.log(`M03-3 result: ${report}`);
if (failure) { console.error(failure); process.exitCode = 1; }
