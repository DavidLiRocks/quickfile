import { readFile, writeFile, mkdir, stat, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { auditRelease as auditOffline } from '../acceptance/audit-release.mjs';
import { inspectPdfWorkerDistribution, literalAssetReferences, inspectAppBundle, runtimeProbeMarkers } from './audit-release.mjs';
import { repo, json, sha256, aggregate, filesUnder, sameSet, safeRelative } from './common.mjs';

const [receiptPath, outputPath] = process.argv.slice(2);
if (!receiptPath || !outputPath) throw new Error('Usage: node audit-candidate-details.mjs BUILD_RECEIPT OUT_JSON');
const receipt = await json(receiptPath), directory = path.dirname(path.resolve(receiptPath)), dist = path.join(directory, 'dist');
const manifest = await json(path.join(dist, 'offline-assets.json')), graph = await json(path.join(dist, '.vite/manifest.json'));
const notices = await json(path.join(dist, 'third-party-notices.json')), checks = [];
async function check(id, action) {
  try { const detail = await action(); checks.push({ id, status: detail.status ?? 'passed', detail }); }
  catch (cause) { checks.push({ id, status: 'failed', detail: String(cause.message ?? cause) }); }
}
await check('candidate-hashes', async () => {
  const hashes = {
    executableSha256: sha256(await readFile(path.join(receipt.app, 'Contents/MacOS/quickfile'))),
    installerSha256: sha256(await readFile(receipt.installer)),
    frontendManifestSha256: sha256(await readFile(path.join(dist, 'offline-assets.json'))),
  };
  for (const [key, value] of Object.entries(hashes)) if (receipt[key] !== value) throw new Error('CANDIDATE_HASH_MISMATCH:' + key);
  return { ...hashes, receiptSha256: sha256(await readFile(receiptPath)), sourceFingerprint: receipt.sourceFingerprint };
});
await check('full-offline-file-and-vite-graph-integrity', async () => {
  await filesUnder(dist);
  return await auditOffline(dist, path.join(repo, 'package-lock.json'));
});
await check('all-notice-body-gaps', async () => {
  const empty = notices.filter(item => !item.licenses?.some(license => typeof license.text === 'string' && license.text.trim()));
  const mandatory = empty.filter(item => item.ecosystem === 'cargo' || Object.hasOwn(manifest.dependencies, item.package));
  return { status: mandatory.length ? 'failed' : 'passed', mandatoryEmpty: mandatory.map(item => ({ package: item.package, version: item.version, ecosystem: item.ecosystem ?? 'npm', license: item.license })),
    otherEmpty: empty.filter(item => !mandatory.includes(item)).map(item => ({ package: item.package, version: item.version, ecosystem: item.ecosystem ?? 'npm', license: item.license, status: 'unverified', meaning: 'metadata-only notice; actual inclusion/obligations require source/distribution evidence, do not assume shipped or exempt' })),
    meaning: 'full text absent in the delivered central notice, not replaced by MIT/ISC/SPDX identifier; exact upstream provenance/remediation is root-owned' };
});
await check('exact-22-supplement-license-lock-and-commit-binding', async () => {
  const fallbackRoot = path.join(repo, 'scripts/license-fallbacks'), lock = await json(path.join(repo, 'package-lock.json'));
  const npm = await json(path.join(fallbackRoot, 'npm/manifest.json')), cargo = await json(path.join(fallbackRoot, 'cargo/manifest.json'));
  const supplements = [...(Array.isArray(npm) ? npm : npm.notices), ...(Array.isArray(cargo) ? cargo : cargo.notices)], result = [];
  if (supplements.length !== 22) throw new Error('EXPECTED_22_LICENSE_SUPPLEMENTS');
  const registryRoot = path.join(homedir(), '.cargo/registry/src'), registries = await readdir(registryRoot);
  for (const item of supplements) {
    const shipped = notices.find(notice => notice.package === item.package && notice.version === item.version && (notice.ecosystem ?? 'npm') === item.ecosystem);
    if (!shipped) throw new Error('SUPPLEMENT_NOT_SHIPPED:' + item.package);
    let lockedCommit = null;
    if (item.ecosystem === 'npm') {
      if (lock.packages['node_modules/' + item.package]?.integrity !== item.packageIntegrity) throw new Error('SUPPLEMENT_NPM_INTEGRITY:' + item.package);
    } else {
      for (const registry of registries) {
        try { lockedCommit = (await json(path.join(registryRoot, registry, item.package + '-' + item.version, '.cargo_vcs_info.json'))).git.sha1; break; }
        catch { /* Try other local registry roots; no network or Cargo build. */ }
      }
      if (!lockedCommit || item.sourceCommit !== lockedCommit) throw new Error('SUPPLEMENT_CARGO_VCS:' + item.package);
    }
    const files = [];
    for (const file of item.files) {
      const bytes = await readFile(safeRelative(fallbackRoot, file.path)), license = shipped.licenses.find(license => license.name === file.name);
      if (sha256(bytes) !== file.sha256 || !license?.text || !bytes.equals(Buffer.from(license.text)) || license.sha256 !== file.sha256
        || license.source !== (file.sourceUrl ?? item.sourceUrl) || license.sourceCommit !== (file.sourceCommit ?? item.sourceCommit)) throw new Error('SUPPLEMENT_SHIPPED_TEXT_OR_PROVENANCE:' + item.package + ':' + file.name);
      files.push({ name: file.name, bytes: bytes.length, sha256: file.sha256, source: license.source, sourceCommit: license.sourceCommit });
    }
    result.push({ package: item.package, version: item.version, ecosystem: item.ecosystem, packageIntegrity: item.packageIntegrity ?? null, sourceCommit: item.sourceCommit, lockedCargoVcsCommit: lockedCommit, files });
  }
  const proofPath = path.join(repo, 'test-results/0.2-validation/license-supplement-checks.json'), proof = await json(proofPath);
  const frozen = await json(path.join(directory, 'source-inputs.json')), known = new Map(frozen.files.map(item => [item.path, item.sha256]));
  for (const [name, digest] of Object.entries(proof.inputs)) if (known.get(name) !== digest) throw new Error('NEGATIVE_LICENSE_TEST_WRONG_SOURCE:' + name);
  if (proof.results.some(item => item.passed !== true)) throw new Error('NEGATIVE_LICENSE_TEST_FAILED');
  return { supplements: result, negativeTestRecord: { path: proofPath, sha256: sha256(await readFile(proofPath)), results: proof.results },
    scope: 'independent exact shipped/vendored text, npm lock integrity, actual local Cargo VCS and source-input binding; root negative tests are separately attributed; no source generation/network' };
});
await check('viz-graphviz-expat-backend-provenance-and-copying-texts', async () => {
  const provenancePath = path.join(repo, 'node_modules/@viz-js/viz/lib/provenance.json'), bytes = await readFile(provenancePath), original = JSON.parse(bytes);
  const binding = await json(path.join(repo, 'scripts/license-fallbacks/npm/viz/backend-provenance.json'));
  if (binding.provenanceSha256 !== sha256(bytes)) throw new Error('VIZ_PROVENANCE_HASH');
  const backend = await readFile(path.join(repo, 'node_modules/@viz-js/viz/lib/backend.js'));
  if (!original.subject.some(item => item.name === 'backend.js' && item.digest.sha256 === sha256(backend))) throw new Error('VIZ_BACKEND_BYTES');
  const verificationPath = path.join(repo, 'scripts/license-fallbacks/npm/viz/source-verification.json'), verified = await json(verificationPath);
  const installed = notices.find(item => item.package === '@viz-js/viz' && item.version === binding.version), records = [];
  for (const [name, version] of [['graphviz', '16.1.0'], ['expat', '2.8.5']]) {
    const dependency = original.predicate.buildDefinition.resolvedDependencies.find(item => item.uri.includes(name + '-' + version + '.tar.gz'));
    const proof = verified.checks.find(item => item.name === name), license = installed?.licenses.find(item => item.name === (name === 'graphviz' ? 'Graphviz 16.1.0 COPYING' : 'Expat 2.8.5 COPYING'));
    if (!dependency || !binding.dependencies.some(item => item.uri === dependency.uri && item.digest.sha256 === dependency.digest.sha256) || !proof?.exactLicenseMatch
      || proof.archiveSha256 !== dependency.digest.sha256 || !license?.text || sha256(license.text) !== proof.licenseSha256) throw new Error('VIZ_BACKEND_LICENSE_PROVENANCE:' + name);
    records.push({ name, version, uri: dependency.uri, archiveSha256: proof.archiveSha256, licenseSha256: proof.licenseSha256, licenseBytes: Buffer.byteLength(license.text) });
  }
  return { package: binding.package, version: binding.version, provenanceSha256: binding.provenanceSha256, backendSha256: sha256(backend), records,
    verificationRecord: { path: verificationPath, sha256: sha256(await readFile(verificationPath)) }, scope: 'root archive download/extraction record bound to actual locked backend provenance and actual shipped COPYING bytes; M4B did not redownload the upstream archives' };
});
await check('prettier-embedded-notice-and-acorn-dynamic-chunk', async () => {
  const item = notices.find(notice => notice.package === 'prettier' && notice.version === manifest.dependencies.prettier);
  if (!item) throw new Error('MISSING_PRETTIER_NOTICE');
  const licenses = [];
  for (const name of ['LICENSE', 'THIRD-PARTY-NOTICES.md']) {
    const license = item.licenses.find(row => row.name === name);
    const original = await readFile(path.join(repo, 'node_modules/prettier', name));
    if (!license?.text || !original.equals(Buffer.from(license.text))) throw new Error('PRETTIER_NOTICE_TEXT_MISMATCH:' + name);
    licenses.push({ name, bytes: original.length, sha256: sha256(original) });
  }
  const embedded = item.licenses.find(row => row.name === 'THIRD-PARTY-NOTICES.md').text;
  if (!/\bacorn\b/.test(embedded) || !/acorn-jsx/.test(embedded)) throw new Error('PRETTIER_ACORN_NOTICE_MISSING');
  const acornEntry = Object.entries(graph).find(([, value]) => value.src === 'node_modules/prettier/plugins/acorn.mjs');
  if (!acornEntry?.[1].isDynamicEntry) throw new Error('ACORN_DYNAMIC_CHUNK_MISSING');
  const [key, acorn] = acornEntry, asset = manifest.assets.find(row => row.path === acorn.file);
  if (!asset || sha256(await readFile(safeRelative(dist, asset.path))) !== asset.sha256) throw new Error('ACORN_ASSET_HASH');
  const parent = Object.entries(graph).find(([, value]) => /format\.worker/.test(value.file) && value.dynamicImports?.includes(key));
  if (!parent) throw new Error('ACORN_NOT_IN_FORMAT_WORKER_GRAPH');
  return { package: item.package, version: item.version, licenses, formatWorker: parent[1].file,
    acorn: { graphKey: key, source: acorn.src, path: asset.path, bytes: asset.bytes, sha256: asset.sha256 }, meaning: 'actual candidate dynamic dependency and exact shipped embedded notice, not runtime formatter success' };
});
await check('go-runtime-notices-and-python-go-offline-wasm', async () => {
  const runtime = notices.find(item => item.package === '@wasm-fmt/gofmt embedded runtime'), licenses = [];
  for (const name of ['Go-LICENSE', 'TinyGo-LICENSE', 'LLVM-LICENSE']) {
    const license = runtime?.licenses.find(item => item.name === name);
    if (!license?.text || sha256(license.text) !== license.sha256) throw new Error('GO_NOTICE_HASH:' + name);
    licenses.push({ name, sha256: license.sha256, bytes: Buffer.byteLength(license.text) });
  }
  if (!sameSet(manifest.languageAssets.map(item => item.language), ['python', 'go'])) throw new Error('PYTHON_GO_MATRIX');
  const paths = { python: 'node_modules/@astral-sh/ruff-wasm-web/ruff_wasm_bg.wasm', go: 'node_modules/@wasm-fmt/gofmt/gofmt.wasm' };
  for (const asset of manifest.languageAssets) {
    const bytes = await readFile(safeRelative(dist, asset.path)), original = await readFile(path.join(repo, paths[asset.language]));
    if (sha256(bytes) !== asset.sha256 || !bytes.equals(original) || bytes.length !== asset.bytes) throw new Error('LOCKED_WASM_BYTES:' + asset.language);
  }
  return { licenses, languageAssets: manifest.languageAssets };
});
await check('pdf-worker-distribution', () => inspectPdfWorkerDistribution(dist, manifest));
await check('external-workers-literal-references-and-probe-exclusion', async () => {
  const known = new Set(manifest.assets.map(item => item.path)), references = [], markers = [], workers = manifest.assets.filter(item => /(?:dot|format|html|markdown)\.worker.*\.js$/.test(item.path));
  if (workers.length !== 4) throw new Error('FOUR_EXTERNAL_WORKER_ASSETS_REQUIRED');
  for (const asset of manifest.assets.filter(item => /\.(?:m?js|css|html)$/.test(item.path))) {
    const source = await readFile(safeRelative(dist, asset.path), 'utf8');
    for (const marker of runtimeProbeMarkers(source)) markers.push({ path: asset.path, ...marker });
    for (const relative of literalAssetReferences(asset.path, source)) {
      if (!known.has(relative)) throw new Error('MISSING_LITERAL_REFERENCE:' + asset.path + ':' + relative);
      references.push({ from: asset.path, to: relative });
    }
  }
  return { status: markers.length ? 'failed' : 'passed', markers, workers: workers.map(item => ({ path: item.path, sha256: item.sha256 })), references, meaning: 'full primary-audit marker set applied even after earlier failures; a marker hit is not proof that the corresponding native command/driver is enabled; no dynamic execution/network observation' };
});
await check('root-dmg-contents-and-isolated-install-copy-evidence', async () => {
  const recordPath = path.join(directory, 'installation-evidence.json'), record = await json(recordPath);
  if (record.executableSha256 !== receipt.executableSha256 || record.installerSha256 !== receipt.installerSha256 || path.resolve(record.buildReceipt) !== path.resolve(receiptPath) || record.mountMode !== 'readonly') throw new Error('INSTALL_EVIDENCE_WRONG_CANDIDATE');
  const original = await inspectAppBundle(receipt.app), installed = await inspectAppBundle(record.installedApp);
  const rows = inventory => inventory.entries.map(({ path: name, bytes, sha256: digest, link }) => link === undefined ? { path: name, bytes, sha256: digest } : { path: name, link });
  if (JSON.stringify(rows(original)) !== JSON.stringify(rows(installed)) || JSON.stringify(rows(original)) !== JSON.stringify(record.comparedFiles)) throw new Error('INSTALLED_COPY_INVENTORY_MISMATCH');
  return { recordPath, recordSha256: sha256(await readFile(recordPath)), record, installedInventory: rows(installed),
    provenance: 'root performed actual readonly mount, compared DMG contents and copied to isolated install; M4B independently reread report binding + complete actual installed copy hashes; M4B did not mount or launch the app' };
});
await check('root-static-budget-current-candidate-binding', async () => {
  const budgetFile = path.join(repo, 'test-results/budget.json'), budget = await json(budgetFile);
  if (budget.lockSha256 !== receipt.packageLockSha256 || path.resolve(budget.installer.path) !== path.resolve(receipt.installer) || budget.installer.bytes !== (await stat(receipt.installer)).size) throw new Error('BUDGET_WRONG_CANDIDATE');
  const assetNames = manifest.assets.map(item => item.path);
  if (!sameSet(budget.files.map(item => item.path), assetNames)) throw new Error('BUDGET_ASSET_INVENTORY');
  for (const row of budget.files) {
    const bytes = await readFile(safeRelative(dist, row.path));
    if (bytes.length !== row.bytes || gzipSync(bytes, { level: 9 }).length !== row.gzipBytes) throw new Error('BUDGET_INPUT_MISMATCH:' + row.path);
  }
  const facts = {};
  for (const key of ['shell', 'diagrams', 'installer']) {
    const item = budget[key];
    if (item.pass !== true || (key === 'installer' ? item.bytes : item.gzipBytes) > item.budgetBytes) throw new Error('STATIC_BUDGET_FAILED:' + key);
    facts[key] = key === 'installer' ? { bytes: item.bytes, budgetBytes: item.budgetBytes, status: 'passed' } : { gzipBytes: item.gzipBytes, budgetBytes: item.budgetBytes, status: 'passed' };
  }
  return { budgetFile, budgetSha256: sha256(await readFile(budgetFile)), facts, scope: 'existing root budget report + candidate file/hash/gzip binding only; no P95/RSS/cold-start/runtime or dependency delta verdict' };
});
checks.push({ id: 'runtime-embedded-resources-performance-and-distribution-trust', status: 'unverified', detail: 'External dist versus embedded Tauri resources, actual candidate runtime/IPC/ports/network/Finder/IME/fullscreen/save, P95/RSS and Developer ID/notarization remain outside this read-only inspection. No historical native pass is inherited.' });
const report = { schemaVersion: 1, checkedAt: new Date().toISOString(), candidate: { sourceFingerprint: receipt.sourceFingerprint, executableSha256: receipt.executableSha256, installerSha256: receipt.installerSha256, frontendManifestSha256: receipt.frontendManifestSha256 },
  scope: 'same-candidate read-only static supplement; all checks collected even after missing license text; not final AC acceptance', status: aggregate(checks), checks, finalAcStatus: 'unverified' };
await mkdir(path.dirname(path.resolve(outputPath)), { recursive: true }); await writeFile(outputPath, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ status: report.status, sourceFingerprint: receipt.sourceFingerprint, checks: checks.map(item => ({ id: item.id, status: item.status, detail: item.status === 'failed' ? item.detail : undefined })) }, null, 2));
process.exitCode = report.status === 'failed' ? 1 : report.status === 'unverified' ? 2 : 0;
