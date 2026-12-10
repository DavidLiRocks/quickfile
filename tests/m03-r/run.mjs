import { build } from 'vite';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, cp, mkdir, mkdtemp, readdir, symlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { verifyOriginals, sha256, previewInputInventory, verifyPreviewInputs } from './fixtures.mjs';
import { validateBrowserReport, gateVersion } from './result-contract.mjs';

const root = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const temporary = await mkdtemp(path.join(os.tmpdir(), 'quickfile-preview-regressions-'));
const snapshot = path.join(temporary, 'source'), output = path.join(temporary, 'built');
const reportArg = process.argv.indexOf('--report');
const reportPath = path.resolve(reportArg < 0 ? path.join(temporary, 'result.json') : process.argv[reportArg + 1]);
await mkdir(path.dirname(reportPath), { recursive: true }); await mkdir(snapshot);
await writeFile(reportPath, JSON.stringify({ schemaVersion: 1, status: 'running', scope: 'an incomplete run never passes', temporary, createdAt: new Date().toISOString() }) + '\n');
const executionId = path.basename(temporary), nonce = randomUUID(), originalSet = await verifyOriginals(root);
const sourceInputs = await previewInputInventory(root);
// Every first-party check, its local dependencies and fixture bytes run from
// this frozen graph, including the three legacy unit-test entry points.
for (const row of sourceInputs) { const file = path.join(snapshot, row.path); await mkdir(path.dirname(file), { recursive: true }); await cp(path.join(root, row.path), file); }
await symlink(path.join(root, 'node_modules'), path.join(snapshot, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
await verifyPreviewInputs(sourceInputs, snapshot); await verifyOriginals(snapshot);
const sourceFingerprint = sha256(JSON.stringify(sourceInputs));
const commands = [];
async function run(command, args, env = {}) {
  const item = { command: [command, ...args], cwd: snapshot, startedAt: new Date().toISOString() }; commands.push(item);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: snapshot, env: { ...process.env, ...env }, stdio: ['ignore','pipe','pipe'] });
    let log = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { log += bytes; process.stdout.write(bytes); });
    child.on('error', reject); child.on('close', code => { item.exitCode = code; item.log = log; if (code === 0) resolve(); else reject(Error(`PREVIEW_CHECK_FAILED: ${command} ${args.join(' ')}`)); });
  });
}
async function assetInventory(directory) {
  const rows = [];
  let entries; try { entries = await readdir(directory, { withFileTypes: true }); } catch { return rows; }
  for (const entry of entries.sort((a,b)=>a.name.localeCompare(b.name))) { const file = path.join(directory, entry.name); if (entry.isDirectory()) rows.push(...await assetInventory(file)); else rows.push({ path: path.relative(output, file), sha256: sha256(await readFile(file)) }); }
  return rows;
}
let server, failure, completion, execution, browserReportSha256, assets = [], originalsUnchanged = false;
const browserReport = path.join(temporary, 'playwright.json');
try {
  await run(process.execPath, ['--test', path.join(snapshot, 'tests/m03-r/gate.test.mjs'), path.join(snapshot, 'tests/m03-r/result-contract.test.mjs')]);
  await run(process.execPath, [path.join(snapshot, 'tests/m03-r/native-policy.mjs')]);
  await run(process.execPath, [path.join(snapshot, 'tests/m03-r/unit.mjs')], { QF_PREVIEW_CACHE: path.join(temporary, 'unit-cache') });
  for (const [entry, name, file] of [['src/renderers/diagrams/runner.ts', 'QuickFileDiagramRunner', 'diagram-runner.js'], ['src/renderers/html/product-bridge-runner.ts', 'QuickFileHtmlProductBridge', 'html-product-bridge.js']]) {
    await build({ root: snapshot, configFile: false, publicDir: false, cacheDir: path.join(temporary, 'vite-cache'), logLevel: 'warn', build: { target: 'safari16', outDir: path.join(output, 'runtime'), emptyOutDir: false, lib: { entry: path.join(snapshot, entry), name, formats: ['iife'], fileName: () => file } } });
  }
  await build({ root: snapshot, configFile: false, publicDir: false, cacheDir: path.join(temporary, 'vite-cache'), logLevel: 'warn', define: { __QUICKFILE_ACCEPTANCE__: 'false' }, worker: { format: 'es' }, build: { target: 'safari16', outDir: output, emptyOutDir: false, rollupOptions: { input: path.join(snapshot, 'tests/m03-r/fixture.html') } } });
  assets = await assetInventory(output);
  execution = { executionId, nonce, sourceFingerprint, buildFingerprint: sha256(JSON.stringify(assets)), manifestSha256: originalSet.manifestSha256, startedAt: new Date().toISOString() };
  server = createServer(async (req, res) => {
    try {
      const file = path.resolve(output, '.' + new URL(req.url, 'http://fixture.invalid').pathname);
      if (!file.startsWith(output + path.sep)) throw Error('OUTSIDE');
      const bytes = await readFile(file); res.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' })[path.extname(file)] ?? 'application/octet-stream'); res.end(bytes);
    } catch { res.statusCode = 404; res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  console.log(`Preview regression origin: http://127.0.0.1:${server.address().port}`);
  await run(process.execPath, [path.join(root, 'node_modules/@playwright/test/cli.js'), 'test', '--config', path.join(snapshot, 'tests/m03-r/playwright.config.ts')], {
    QF_PREVIEW_ORIGIN: `http://127.0.0.1:${server.address().port}`, QF_PREVIEW_TEST_OUTPUT: path.join(temporary, 'browser-artifacts'), QF_PREVIEW_TEST_REPORT: browserReport, QF_PREVIEW_EXECUTION: JSON.stringify(execution),
  });
  const rawReport = await readFile(browserReport); browserReportSha256 = sha256(rawReport);
  completion = validateBrowserReport(JSON.parse(rawReport), execution);
  await verifyPreviewInputs(sourceInputs, snapshot);
  if (JSON.stringify(assets) !== JSON.stringify(await assetInventory(output))) throw Error('PREVIEW_BUILD_CHANGED_DURING_TESTS');
} catch (error) { failure = error.message; }
finally { if (server) await new Promise(resolve => server.close(resolve)); }
try {
  const after = await verifyOriginals(root); originalsUnchanged = originalSet.manifestSha256 === after.manifestSha256;
  if (!originalsUnchanged) throw Error('PREVIEW_MANIFEST_CHANGED_DURING_TESTS');
} catch (error) { failure ??= error.message; }
const result = { schemaVersion: 1, gateVersion, executionId, createdAt: new Date().toISOString(), layer: 'built-browser-product-host-and-real-workers-runners', status: failure || !completion ? 'failed' : 'passed', failure, temporary, sourceFingerprint, sourceInputs, buildFingerprint: sha256(JSON.stringify(assets)), assets, execution, completion, browserReportSha256,
  environment: { platform: process.platform, arch: process.arch, osRelease: os.release(), node: process.version, timezone: 'Asia/Shanghai' },
  fixtureManifestSha256: originalSet.manifestSha256, fixtures: originalSet.fixtures.map(fixture => { const row = { ...fixture }; delete row.text; return row; }), originalsUnchanged,
  commands, browserReport, evidence: path.join(temporary, 'browser-artifacts'), installedWK: 'unverified', systemQuickLook: 'unverified', filesystemAutomaticUpdate: 'unverified', performance: 'unverified' };
await writeFile(reportPath, JSON.stringify(result, null, 2) + '\n'); console.log(`Preview regression report: ${reportPath}`);
if (result.status !== 'passed') { console.error(failure ?? 'PREVIEW_EXECUTION_INCOMPLETE'); process.exitCode = 1; }
