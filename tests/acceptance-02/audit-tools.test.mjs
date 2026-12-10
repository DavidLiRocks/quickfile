// Synthetic tool tests only: mock app/DMG/WASM below are deliberately not runnable
// product artifacts and never provide acceptance or performance evidence.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { auditCoverage } from './audit-coverage.mjs';
import { auditCandidate, inspectOffline, inspectAssociations, inspectPermissionSource, inspectAppBundle, literalAssetReferences, inspectPdfWorkerDistribution, runtimeProbeMarkers } from './audit-release.mjs';
import { generateFixtures, verifyFixtures } from './fixtures.mjs';
import { repo, json, sha256, filesUnder } from './common.mjs';

const temporary = path.join(repo, 'tests/acceptance-02/.tmp');
await mkdir(temporary, { recursive: true });
async function scratch(t) {
  const directory = await mkdtemp(path.join(temporary, 'audit-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
async function put(root, name, value) {
  await mkdir(path.dirname(path.join(root, name)), { recursive: true });
  await writeFile(path.join(root, name), typeof value === 'object' && !Buffer.isBuffer(value) ? JSON.stringify(value, null, 2) + '\n' : value);
}
async function syntheticCandidate(t) {
  const root = await scratch(t), dist = path.join(root, 'dist'), app = path.join(root, 'Synthetic-audit-only.app'), dmg = path.join(root, 'Synthetic-audit-only.dmg');
  const dependencies = { '@astral-sh/ruff-wasm-web': '0.17.6', '@wasm-fmt/gofmt': '0.7.3' };
  const lock = { version: '0.3.0', packages: { '': { version: '0.3.0', dependencies }, ...Object.fromEntries(Object.entries(dependencies).map(([name, version]) => [`node_modules/${name}`, { version }])) } };
  await put(root, 'package.json', { version: '0.3.0', dependencies });
  await put(root, 'package-lock.json', lock);
  await put(root, 'src-tauri/Cargo.toml', '[package]\nname = "quickfile"\nversion = "0.3.0"\n');
  await put(root, 'src-tauri/Cargo.lock', '[[package]]\nname = "quickfile"\nversion = "0.3.0"\n');
  const config = await json(path.join(repo, 'src-tauri/tauri.conf.json')); config.version = '0.3.0';
  await put(root, 'src-tauri/tauri.conf.json', config);
  await put(root, 'src-tauri/capabilities/main.json', await json(new URL('./fixtures/main-capability-0.2.json', import.meta.url)));
  await put(root, 'src/domain/file-types.json', await json(path.join(repo, 'src/domain/file-types.json')));
  await put(root, 'src/main.ts', '// synthetic audit input; not product\n');
  await put(root, 'scripts/release.mjs', '// synthetic audit input; not a build\n');
  await put(root, 'scripts/offline-assets.mjs', '// synthetic audit input; not a build\n');
  const sourceFiles = (await filesUnder(root)).map(name => name).sort();
  const sourceRows = await Promise.all(sourceFiles.map(async name => ({ path: name, sha256: sha256(await readFile(path.join(root, name))) })));
  const sourceFingerprint = sha256(JSON.stringify(sourceRows));
  await put(root, 'source-inputs.json', { sha256: sourceFingerprint, files: sourceRows });
  await put(root, 'build.log', 'SYNTHETIC AUDIT UNIT INPUT ONLY\nnpm run tauri -- build --target aarch64-apple-darwin --ci\n');
  const graph = { '_shell.js': { file: 'assets/main.js', dynamicImports: ['lazy'] }, lazy: { file: 'assets/lazy.js' } };
  await put(dist, 'index.html', '<!doctype html><script type="module" src="/assets/main.js"></script>');
  await put(dist, 'assets/main.js', 'import("./lazy.js");new Worker(new URL("./format.worker.js", import.meta.url));');
  await put(dist, 'assets/lazy.js', '// synthetic chunk');
  for (const name of ['format.worker', 'pdf.worker', 'markdown.worker', 'html.worker', 'dot.worker']) await put(dist, `assets/${name}.js`, '// synthetic worker file; no product code');
  for (const name of ['pdf/cmaps/a.bcmap', 'pdf/standard_fonts/a.pfb', 'pdf/wasm/a.wasm', 'runtime/diagram-runner.js', 'runtime/html-product-bridge.js']) await put(dist, name, 'synthetic-audit-only');
  const languageAssets = [];
  for (const [language, name] of Object.entries({ python: '@astral-sh/ruff-wasm-web', go: '@wasm-fmt/gofmt' })) {
    const bytes = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
    await put(dist, `assets/${language}.wasm`, bytes);
    languageAssets.push({ package: name, version: dependencies[name], language, path: `assets/${language}.wasm`, bytes: bytes.length, sha256: sha256(bytes) });
  }
  const notices = Object.entries(dependencies).map(([name, version]) => ({ package: name, version, licenses: [{ name: 'LICENSE', text: 'synthetic license for audit test' }] }));
  notices.push({ package: '@wasm-fmt/gofmt embedded runtime', version: dependencies['@wasm-fmt/gofmt'], licenses: ['Go-LICENSE', 'TinyGo-LICENSE', 'LLVM-LICENSE'].map(name => ({ name, text: name, sha256: sha256(name) })) });
  await put(dist, 'third-party-notices.json', notices); await put(dist, '.vite/manifest.json', graph);
  async function refreshManifest() {
    const assets = await Promise.all((await filesUnder(dist)).filter(name => name !== 'offline-assets.json').map(async name => { const bytes = await readFile(path.join(dist, name)); return { path: name, bytes: bytes.length, sha256: sha256(bytes), required: true, purpose: 'application runtime' }; }));
    await put(dist, 'offline-assets.json', { version: 1, lockSha256: sha256(await readFile(path.join(root, 'package-lock.json'))), dependencies, languageAssets, assets });
  }
  await refreshManifest();
  const executable = Buffer.alloc(64); executable.writeUInt32LE(0xfeedfacf); executable.writeUInt32LE(0x0100000c, 4);
  await put(app, 'Contents/MacOS/quickfile', executable);
  const container = Buffer.alloc(1024); container.write('koly', 512); await writeFile(dmg, container);
  const receipt = { version: '0.3.0', target: 'aarch64-apple-darwin', buildMode: 'release', features: ['default', 'custom-protocol'],
    sourceFingerprint, buildLog: path.join(root, 'build.log'), executableSha256: sha256(executable),
    packageLockSha256: sha256(await readFile(path.join(root, 'package-lock.json'))), cargoLockSha256: sha256(await readFile(path.join(root, 'src-tauri/Cargo.lock'))),
    frontendManifestSha256: sha256(await readFile(path.join(dist, 'offline-assets.json'))), installerSha256: sha256(container), app, installer: dmg,
    syntheticSelfTestOnly: true };
  await put(root, 'build-receipt.json', receipt);
  return { root, dist, app, dmg, receipt: path.join(root, 'build-receipt.json'), receiptValue: receipt, refreshManifest, lockFile: path.join(root, 'package-lock.json') };
}

test('54 AC/254 checkpoints stay unverified; existing tests never promote acceptance', async () => {
  const plan = await json(path.join(repo, 'tests/acceptance-02/coverage-plan.json'));
  const result = await auditCoverage(plan);
  assert.equal(result.status, 'passed'); assert.equal(result.finalAcStatus, 'unverified');
  assert.equal(result.acCount, 54); assert.equal(result.checkpointCount, 254); assert.equal(result.counts.passed, 0);
  const forged = structuredClone(plan); forged.entries[0].status = 'passed';
  assert.match((await auditCoverage(forged)).errors.join(' '), /STATUS_AGGREGATION_MISMATCH/);
});
test('checkpoint outcomes require real candidate/hash/installed evidence, not author/mock records', async () => {
  const plan = await json(path.join(repo, 'tests/acceptance-02/coverage-plan.json'));
  plan.finalCandidate = null; // This case deliberately tests absent candidate authorization/evidence.
  plan.entries[0].checkpoints[0].status = 'passed';
  plan.entries[0].checkpoints[0].evidence = [{ candidate: 'old', level: 'mock', path: 'missing', sha256: 'x' }];
  const result = await auditCoverage(plan);
  assert.equal(result.status, 'failed'); assert.match(result.errors.join(' '), /MISSING_RUNTIME_EVIDENCE.*WRONG_CANDIDATE_OR_LEVEL/);
});
test('candidate static facts stay separate from full AC and reject a forged evidence hash', async t => {
  const plan = await json(path.join(repo, 'tests/acceptance-02/coverage-plan.json'));
  const directory = await scratch(t), evidence = path.join(directory, 'synthetic-static-report.json');
  const candidate = 'a'.repeat(64);
  const report = { syntheticSelfTestOnly: true, candidate: { sourceFingerprint: candidate }, checks: [{ id: 'static-only', status: 'passed' }] };
  await put(directory, 'synthetic-static-report.json', report);
  plan.candidateHistory = [{ sourceFingerprint: candidate }];
  const part = { candidate, status: 'passed', level: 'release-static', scope: 'synthetic hash-validation input only',
    evidence: { path: evidence, sha256: sha256(await readFile(evidence)), checkId: 'static-only' } };
  plan.entries[0].checkpoints[0].candidateParts = [part];
  assert.equal((await auditCoverage(plan)).status, 'passed');
  assert.equal((await auditCoverage(plan)).finalAcStatus, 'unverified');
  part.evidence.sha256 = '0'.repeat(64);
  assert.match((await auditCoverage(plan)).errors.join(' '), /CANDIDATE_PART_HASH_OR_ID_MISMATCH/);
  await rm(evidence);
  assert.match((await auditCoverage(plan)).errors.join(' '), /CANDIDATE_PART_EVIDENCE_MISSING/);
});
test('fixture generation is repeatable, has exact matrix/boundaries, and detects changed bytes', async t => {
  const root = await scratch(t), a = path.join(root, 'a'), b = path.join(root, 'b');
  const first = await generateFixtures(a), second = await generateFixtures(b);
  assert.deepEqual(first, second); assert.equal((await verifyFixtures(a)).status, 'passed');
  await assert.rejects(generateFixtures(a), /EEXIST/);
  assert.equal(first.collections.extensions.length, 31); assert.equal(first.collections.specialNames.length, 4);
  assert.equal(first.entries.find(row => row.path === 'capacity/exact-5MiB.txt').bytes, 5 * 1024 * 1024);
  assert.equal(first.entries.find(row => row.path === 'capacity/exact-50000-lines.txt').lines, 50000);
  const html = await readFile(path.join(a, 'performance/ordinary-100KiB-1000lines.html'), 'utf8');
  assert.equal((html.match(/<p>/g) ?? []).length, 993);
  assert.ok(html.endsWith('</body>\n</html>'));
  assert.ok(html.split('\n').filter(line => line.endsWith('</p>')).every(line => line.length < 200));
  await writeFile(path.join(a, 'save/external-before.txt'), 'ZZZZ\n');
  assert.match((await verifyFixtures(a)).errors.join(' '), /external-before.txt:BYTE_MISMATCH/);
});
test('missing formal artifact inputs are unverified and never launch/build', async () => {
  const report = await auditCandidate();
  assert.equal(report.status, 'unverified'); assert.equal(report.finalAcStatus, 'unverified');
  assert.deepEqual(report.checks.map(check => check.status), ['unverified', 'unverified', 'unverified', 'unverified']);
});
test('offline audit reuses graph hashes and adds language assets/notices/worker-only closure', async t => {
  const candidate = await syntheticCandidate(t);
  const report = await inspectOffline(candidate.dist, candidate.lockFile);
  assert.equal(report.languageAssets.length, 2); assert.equal(report.workers.length, 5);
  await writeFile(path.join(candidate.dist, 'assets/lazy.js'), 'tampered');
  await assert.rejects(inspectOffline(candidate.dist, candidate.lockFile), /ASSET_HASH/);
});
test('worker-only missing WASM cannot hide outside entry graph or be relabeled', async t => {
  const candidate = await syntheticCandidate(t);
  const manifest = await json(path.join(candidate.dist, 'offline-assets.json'));
  manifest.languageAssets = manifest.languageAssets.slice(0, 1);
  await put(candidate.dist, 'offline-assets.json', manifest);
  await assert.rejects(inspectOffline(candidate.dist, candidate.lockFile), /LANGUAGE_ASSETS_PYTHON_GO_REQUIRED/);
});
test('literal closure ignores dynamic SVG templates and generic bases while retaining real worker/WASM paths', () => {
  const body = 'const svg=`<a href="${target}.svg">x</a>`;new URL("./",import.meta.url);new URL("./python.wasm",import.meta.url);import("./chunk.js");';
  assert.deepEqual(literalAssetReferences('assets/main.js', body), ['assets/python.wasm', 'assets/chunk.js']);
});
test('supplement and primary audit share every probe marker, including the legacy samples facade literal', () => {
  const source = 'samples:()=>invoke("preflight_samples");const marker="__QUICKFILE_ACCEPTANCE_PROBE__";';
  assert.deepEqual(runtimeProbeMarkers(source).map(item => item.marker), ['preflight_samples', '__QUICKFILE_ACCEPTANCE_PROBE__']);
});
test('PDF worker may be an exact bundled raw literal; missing or altered worker content still fails', async t => {
  const root = await scratch(t), dist = path.join(root, 'pdf-dist');
  const worker = await readFile(path.join(repo, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs'), 'utf8');
  const pkg = await json(path.join(repo, 'node_modules/pdfjs-dist/package.json'));
  const graph = {
    'src/renderers/pdf/adapter.ts': { file: 'assets/pdf.js', imports: ['_shared'] },
    'src/renderers/pdf/list-search.ts': { file: 'assets/search.js', imports: ['_shared'] },
    _shared: { file: 'assets/shared.js' },
  };
  const manifest = { dependencies: { 'pdfjs-dist': pkg.version }, assets: Object.values(graph).map(({ file }) => ({ path: file })) };
  await put(dist, '.vite/manifest.json', graph);
  for (const file of ['pdf.js', 'search.js']) await put(dist, 'assets/' + file, 'export {};');
  const embedded = 'const locallyBundledWorker=' + JSON.stringify(worker) + ';';
  await put(dist, 'assets/shared.js', embedded);
  const present = await inspectPdfWorkerDistribution(dist, manifest);
  assert.equal(present.mode, 'embedded-raw-source/Blob-module-worker'); assert.equal(present.workerSha256, sha256(worker));
  assert.equal(present.chunk, 'assets/shared.js');
  graph['src/renderers/pdf/list-search.ts'].imports = [];
  graph['src/renderers/pdf/list-search.ts'].dynamicImports = ['_shared'];
  await put(dist, '.vite/manifest.json', graph);
  await assert.rejects(inspectPdfWorkerDistribution(dist, manifest), /PDF_EMBEDDED_WORKER_EXACT_SOURCE_MISSING/);
  await put(dist, 'assets/search.js', embedded);
  await assert.rejects(inspectPdfWorkerDistribution(dist, manifest), /PDF_EMBEDDED_WORKER_EXACT_SOURCE_MISSING/);
  graph['src/renderers/pdf/list-search.ts'].imports = ['_shared'];
  await put(dist, '.vite/manifest.json', graph);
  await put(dist, 'assets/shared.js', 'const locallyBundledWorker="wrong worker source";');
  await assert.rejects(inspectPdfWorkerDistribution(dist, manifest), /PDF_EMBEDDED_WORKER_EXACT_SOURCE_MISSING/);
  await put(dist, '.vite/manifest.json', {});
  await assert.rejects(inspectPdfWorkerDistribution(dist, manifest), /MISSING_PDF_WORKER_STANDALONE_OR_EMBEDDED/);
});
test('notice omission and worker literal reference omission fail even with refreshed file hashes', async t => {
  const candidate = await syntheticCandidate(t);
  const notices = await json(path.join(candidate.dist, 'third-party-notices.json'));
  notices.at(-1).licenses.pop(); await put(candidate.dist, 'third-party-notices.json', notices); await candidate.refreshManifest();
  await assert.rejects(inspectOffline(candidate.dist, candidate.lockFile), /MISSING_GO_NOTICE:LLVM-LICENSE/);
  notices.at(-1).licenses.push({ name: 'LLVM-LICENSE', text: 'LLVM-LICENSE', sha256: sha256('LLVM-LICENSE') });
  await put(candidate.dist, 'third-party-notices.json', notices);
  await put(candidate.dist, 'assets/main.js', 'new Worker(new URL("./missing.worker.js",import.meta.url));'); await candidate.refreshManifest();
  await assert.rejects(inspectOffline(candidate.dist, candidate.lockFile), /MISSING_LITERAL_REFERENCE/);
});
test('31 associations plus two tags preserve exact special-name and Alternate role boundary', async () => {
  const types = await json(path.join(repo, 'src/domain/file-types.json'));
  const plist = { CFBundleDocumentTypes: types.map(type => ({ CFBundleTypeExtensions: type.extensions.concat(type.id === 'text' ? ['gitignore', 'env'] : []), LSHandlerRank: 'Alternate', CFBundleTypeRole: type.kind === 'pdf' ? 'Viewer' : 'Editor' })) };
  assert.equal(inspectAssociations(plist, types).declaredExtensions, 31);
  plist.CFBundleDocumentTypes[0].CFBundleTypeExtensions.push('*');
  assert.throws(() => inspectAssociations(plist, types), /ASSOCIATION_MATRIX_MISMATCH/);
});
test('the shipping macOS config groups .htm and .html under the same HTML association', async () => {
  const { bundle } = await json(path.join(repo, 'src-tauri/tauri.macos.conf.json'));
  const associations = bundle.fileAssociations.filter(entry => entry.ext.includes('htm') || entry.ext.includes('html'));
  assert.equal(associations.length, 1);
  const [html] = associations;
  assert.ok(html.ext.includes('htm'));
  assert.ok(html.ext.includes('html'));
  assert.ok(html.contentTypes.includes('public.html'));
  assert.equal(html.role, 'Editor');
  assert.equal(html.rank, 'Alternate');
});
test('legacy 0.2 permission and CSP expansion is rejected against its frozen capability contract', async () => {
  const capability = await json(new URL('./fixtures/main-capability-0.2.json', import.meta.url)), config = await json(path.join(repo, 'src-tauri/tauri.conf.json'));
  assert.equal(inspectPermissionSource(capability, config).permissions, 37);
  const forged = structuredClone(capability); forged.permissions.push('core:window:default');
  assert.throws(() => inspectPermissionSource(forged, config), /PERMISSION_WIDENED/);
  const unsafe = structuredClone(config); unsafe.app.security.csp += '; connect-src *';
  assert.throws(() => inspectPermissionSource(capability, unsafe), /DUPLICATE_CSP_DIRECTIVE/);
});
test('same receipt hashes are checked but synthetic static inputs never become install/runtime passes', async t => {
  const candidate = await syntheticCandidate(t);
  const report = await auditCandidate(candidate, { root: candidate.root, systemInspection: false });
  assert.equal(report.status, 'unverified'); assert.equal(report.finalAcStatus, 'unverified');
  assert.equal(report.checks.filter(check => check.status === 'failed').length, 0, JSON.stringify(report.checks));
  for (const id of ['receipt', 'candidate-locks-and-versions', 'source-fingerprint', 'release-build-log', 'frontend-receipt', 'offline-assets-and-notices', 'app-executable', 'dmg-receipt', 'minimum-permission-source']) assert.equal(report.checks.find(check => check.id === id).status, 'passed', id);
  await writeFile(path.join(candidate.app, 'Contents/MacOS/quickfile'), 'changed');
  const modified = await auditCandidate(candidate, { root: candidate.root, systemInspection: false });
  assert.equal(modified.status, 'failed'); assert.match(modified.checks.find(check => check.id === 'app-executable').detail, /EXECUTABLE_MISMATCH/);
});
test('bundled sidecar architecture and hidden test assets are audited, not just the main executable', async t => {
  const candidate = await syntheticCandidate(t);
  const x64 = Buffer.alloc(64); x64.writeUInt32LE(0xfeedfacf); x64.writeUInt32LE(0x01000007, 4);
  await put(candidate.app, 'Contents/MacOS/sidecar', x64);
  await assert.rejects(inspectAppBundle(candidate.app), /NON_ARM64_BUNDLED_EXECUTABLE/);
  await rm(path.join(candidate.app, 'Contents/MacOS/sidecar'));
  await put(candidate.app, 'Contents/Resources/native-test/config.json', '{}');
  await assert.rejects(inspectAppBundle(candidate.app), /TEST_FILE_IN_APP/);
});
test('wrong release version/features and new source invalidate a candidate', async t => {
  const candidate = await syntheticCandidate(t);
  candidate.receiptValue.version = '0.1.0'; candidate.receiptValue.features.push('native-test');
  await put(candidate.root, 'build-receipt.json', candidate.receiptValue);
  let report = await auditCandidate(candidate, { root: candidate.root, systemInspection: false });
  assert.equal(report.checks.find(check => check.id === 'receipt').status, 'failed');
  candidate.receiptValue.version = '0.3.0';
  await put(candidate.root, 'build-receipt.json', candidate.receiptValue);
  report = await auditCandidate(candidate, { root: candidate.root, systemInspection: false });
  assert.match(report.checks.find(check => check.id === 'receipt').detail, /DEFAULT_FEATURES_ONLY/);
  await writeFile(path.join(candidate.root, 'src/main.ts'), '// changed input');
  report = await auditCandidate(candidate, { root: candidate.root, systemInspection: false });
  assert.equal(report.checks.find(check => check.id === 'source-fingerprint').status, 'failed');
});
