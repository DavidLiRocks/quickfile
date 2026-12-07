import { readFile, writeFile, mkdir, realpath, readdir, lstat, readlink } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectQuickLook } from '../../scripts/quicklook-bundle.mjs';
import { eagerFiles } from '../../scripts/budget-graph.mjs';
import { auditRelease as auditExistingOffline } from '../acceptance/audit-release.mjs';
import { repo, json, sha256, sameSet, safeRelative, filesUnder, aggregate } from './common.mjs';

const forbiddenRuntime = /__QUICKFILE_ACCEPTANCE_PROBE__|QUICKFILE_AC46_|AC46_ACCEPTANCE_BUILD_REQUIRED|acceptance-dot-stall|native_test_(?:register|request_close|focus|html_escape)|tauri-plugin-wdio-webdriver|wdio-webdriver|preflight_samples/;
export function runtimeProbeMarkers(source) {
  return [...source.matchAll(new RegExp(forbiddenRuntime.source, 'g'))].map(match => ({ marker: match[0], offset: match.index }));
}
const permissions = [
  'begin-document-read', 'read-document-bytes', 'end-document-read', 'pick-documents', 'claim-drop-batch',
  'reselect-document', 'release-document', 'reveal-document', 'resolve-resource', 'read-resource-bytes', 'create-html-preview', 'close-html-preview', 'restore-session', 'save-session',
  'finish-close', 'restore-window-size', 'register-link', 'issue-link-gesture', 'resolve-document-link', 'open-external-link',
  'begin-text-read', 'retain-text-baseline', 'release-text-baseline', 'transfer-text-baseline', 'open-document-resources',
  'close-document-resources', 'begin-document-save', 'write-document-save-chunk', 'commit-document-save', 'abort-document-save',
  'get-document-save-result', 'list-pending-open-events', 'ack-open-event', 'set-reader-fullscreen', 'get-reader-fullscreen-state',
].map(name => `allow-${name}`).concat(['core:event:allow-listen', 'core:event:allow-unlisten']);
const run = (command, args) => {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  return { command, args, exitCode: result.status, error: result.error?.message ?? null, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
};
const requiredHash = (actual, expected, label) => { if (!/^[0-9a-f]{64}$/.test(expected ?? '') || actual !== expected) throw new Error(label); };
export function literalAssetReferences(name, text) {
  const patterns = /\.html$/.test(name)
    ? [/(?:src|href)=["']([^"']+)["']/g]
    : /\.css$/.test(name) ? [/url\(\s*["']?([^"')\s]+)["']?\s*\)/g]
      : [/new URL\(\s*["']([^"']+)["']/g, /(?:from\s*|import\s*\(\s*)["'](\.{1,2}\/[^"']+)["']/g];
  const references = [];
  for (const pattern of patterns) for (const match of text.matchAll(pattern)) {
    const reference = match[1].split(/[?#]/)[0];
    // Dynamic strings and generic URL bases are not literal asset paths. In
    // particular, bundled SVG template href attributes are not module imports.
    if (!reference || /^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(reference) || /[${}<>]/.test(reference) || /(?:^|\/)\.{0,2}\/$/.test(reference)) continue;
    if (!/\.[a-z0-9]+$/i.test(reference)) continue;
    references.push(reference.startsWith('/') ? reference.slice(1) : path.posix.normalize(path.posix.join(path.posix.dirname(name), reference)));
  }
  return references;
}
export async function inspectPdfWorkerDistribution(dist, manifest, root = repo) {
  const separate = manifest.assets.filter(asset => /pdf\.worker.*\.m?js$/.test(asset.path));
  if (separate.length) return { mode: 'standalone', paths: separate.map(asset => asset.path), scope: 'asset integrity is checked by the shared offline audit' };
  const graph = await json(path.join(dist, '.vite/manifest.json'));
  const adapter = 'src/renderers/pdf/adapter.ts';
  const search = 'src/renderers/pdf/list-search.ts';
  if (!graph[adapter]) throw new Error('MISSING_PDF_WORKER_STANDALONE_OR_EMBEDDED');
  const entries = graph[search] ? [adapter, search] : [adapter];
  const worker = await readFile(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs'), 'utf8');
  const pkg = await json(path.join(root, 'node_modules/pdfjs-dist/package.json'));
  if (pkg.version !== manifest.dependencies['pdfjs-dist']) throw new Error('PDF_WORKER_LOCK_VERSION');
  // The released adapter and list search may share a dependency chunk. Parse
  // each reachable chunk once and compare the decoded literal without eval.
  const { parsers } = await import('prettier/plugins/acorn');
  const known = new Set(manifest.assets.map(asset => asset.path));
  const inspected = new Map();
  const closures = entries.map(entry => eagerFiles([entry], graph));
  for (const file of new Set(closures.flatMap(closure => [...closure]))) {
    if (!known.has(file)) throw new Error('MISSING_PDF_WORKER_STANDALONE_OR_EMBEDDED');
    const source = await readFile(safeRelative(dist, file), 'utf8');
    if (source.length < worker.length) continue;
    const tree = await parsers.acorn.parse(source);
    const stack = [tree];
    while (stack.length) {
      const node = stack.pop();
      if ((node.type === 'Literal' && node.value === worker) ||
          (node.type === 'TemplateLiteral' && node.expressions.length === 0 && node.quasis.map(part => part.value.cooked).join('') === worker)) {
        inspected.set(file, true);
        break;
      }
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) for (const item of value) { if (item?.type) stack.push(item); }
        else if (value?.type) stack.push(value);
      }
    }
  }
  if (closures.some(closure => ![...closure].some(file => inspected.has(file)))) throw new Error('PDF_EMBEDDED_WORKER_EXACT_SOURCE_MISSING');
  return { mode: 'embedded-raw-source/Blob-module-worker', chunk: inspected.keys().next().value, package: 'pdfjs-dist', version: pkg.version,
    workerBytes: Buffer.byteLength(worker), workerSha256: sha256(worker), scope: 'decoded literal exactly matches locked locally installed legacy worker source; runtime Blob lifecycle/isolation remains unverified' };
}
export async function inspectOffline(dist, lockFile) {
  // Keep the original hash/graph/category checks in one implementation.
  const reused = await auditExistingOffline(dist, lockFile);
  const manifest = await json(path.join(dist, 'offline-assets.json'));
  const lock = await json(lockFile), known = new Set(manifest.assets.map(asset => asset.path));
  // Also reject internal symlinks and unusual file types, not just escaping links.
  await filesUnder(dist);
  if (manifest.version !== 1) throw new Error('OFFLINE_MANIFEST_VERSION');
  if (!Array.isArray(manifest.languageAssets) || manifest.languageAssets.length !== 2) throw new Error('LANGUAGE_ASSETS_PYTHON_GO_REQUIRED');
  const expected = { python: '@astral-sh/ruff-wasm-web', go: '@wasm-fmt/gofmt' };
  if (!sameSet(manifest.languageAssets.map(asset => asset.language), Object.keys(expected))) throw new Error('LANGUAGE_ASSET_LANGUAGES');
  for (const asset of manifest.languageAssets) {
    const version = lock.packages[`node_modules/${expected[asset.language]}`]?.version;
    if (asset.package !== expected[asset.language] || asset.version !== version || !known.has(asset.path) || !asset.path.endsWith('.wasm')) throw new Error('LANGUAGE_ASSET_LOCK_OR_PATH');
    const bytes = await readFile(safeRelative(dist, asset.path));
    requiredHash(sha256(bytes), asset.sha256, `LANGUAGE_WASM_HASH:${asset.language}`);
    if (bytes.length !== asset.bytes) throw new Error('LANGUAGE_WASM_SIZE');
    if (!bytes.subarray(0, 4).equals(Buffer.from([0, 97, 115, 109]))) throw new Error('LANGUAGE_WASM_MAGIC');
    const base = manifest.assets.find(item => item.path === asset.path);
    if (base.sha256 !== asset.sha256 || base.bytes !== asset.bytes) throw new Error('LANGUAGE_ASSET_MANIFEST_DRIFT');
  }
  const notices = await json(path.join(dist, 'third-party-notices.json'));
  if (!sameSet(Object.keys(manifest.dependencies ?? {}), Object.keys(lock.packages['']?.dependencies ?? {}))) throw new Error('DEPENDENCY_MANIFEST_INCOMPLETE');
  for (const [name, requirement] of Object.entries(manifest.dependencies ?? {})) {
    const locked = lock.packages[`node_modules/${name}`]?.version;
    if (requirement !== locked) throw new Error(`UNPINNED_DEPENDENCY:${name}`);
    const notice = notices.find(item => item.package === name && item.version === locked);
    if (!notice?.licenses?.some(license => typeof license.text === 'string' && license.text.trim().length)) throw new Error(`MISSING_LOCKED_NOTICE:${name}`);
  }
  const go = notices.find(item => item.package === '@wasm-fmt/gofmt embedded runtime');
  if (go?.version !== lock.packages['node_modules/@wasm-fmt/gofmt']?.version) throw new Error('GO_EMBEDDED_NOTICE_VERSION');
  for (const name of ['Go-LICENSE', 'TinyGo-LICENSE', 'LLVM-LICENSE']) {
    const license = go.licenses?.find(item => item.name === name);
    if (!license?.text) throw new Error(`MISSING_GO_NOTICE:${name}`);
    requiredHash(sha256(license.text), license.sha256, `GO_NOTICE_HASH:${name}`);
  }
  const workers = manifest.assets.filter(asset => /worker.*\.m?js$/.test(asset.path));
  const pdfWorker = await inspectPdfWorkerDistribution(dist, manifest);
  for (const pattern of [/markdown\.worker/, /html\.worker/, /dot\.worker/, /(?:formatter|format)\.worker/]) {
    if (!workers.some(asset => pattern.test(asset.path))) throw new Error(`MISSING_WORKER:${pattern.source}`);
  }
  const references = [];
  for (const asset of manifest.assets.filter(item => /\.(?:m?js|css|html)$/.test(item.path))) {
    const text = await readFile(safeRelative(dist, asset.path), 'utf8');
    if (forbiddenRuntime.test(text)) throw new Error(`TEST_PROBE_IN_FRONTEND:${asset.path}`);
    // Vite graph above covers eager/dynamic chunks. Literal URL references add
    // worker-only assets; runtime construction still needs installed validation.
    for (const relative of literalAssetReferences(asset.path, text)) {
      safeRelative(dist, relative);
      if (!known.has(relative)) throw new Error(`MISSING_LITERAL_REFERENCE:${asset.path}:${relative}`);
      references.push({ from: asset.path, to: relative });
    }
  }
  return { reused, languageAssets: manifest.languageAssets, pdfWorker, workers: workers.map(asset => asset.path), references: references.length,
    notices: notices.length, scope: 'static dist integrity and known graph/literal asset references; no installed/offline network result' };
}
export function inspectAssociations(plist, types) {
  const extensions = types.flatMap(type => type.extensions), names = types.flatMap(type => type.names);
  if (extensions.length !== 31 || !sameSet(names, ['README', 'LICENSE', '.gitignore', '.env'])) throw new Error('TYPE_MATRIX_DRIFT');
  const associations = plist.CFBundleDocumentTypes;
  if (!Array.isArray(associations)) throw new Error('PLIST_DOCUMENT_TYPES_MISSING');
  const actual = associations.flatMap(item => item.CFBundleTypeExtensions ?? []);
  if (!sameSet(actual, extensions.concat(['gitignore', 'env']))) throw new Error('ASSOCIATION_MATRIX_MISMATCH');
  for (const item of associations) {
    if (item.LSHandlerRank !== 'Alternate' || item.CFBundleTypeRole !== (item.CFBundleTypeExtensions.includes('pdf') ? 'Viewer' : 'Editor')) throw new Error('ASSOCIATION_ROLE_OR_RANK');
    if ((item.LSItemContentTypes ?? []).some(type => ['public.data', 'public.item', 'public.content'].includes(type))) throw new Error('BROAD_ASSOCIATION');
    if ((item.CFBundleTypeExtensions ?? []).some(ext => ['*', '', 'README', 'LICENSE'].includes(ext))) throw new Error('BASENAME_ASSOCIATION_WIDENED');
  }
  return { declaredExtensions: 31, extensionTags: actual.length, exactNames: names,
    boundary: 'README/LICENSE have no exact basename LaunchServices association; gitignore/env tags do not expand native acceptance beyond exact .gitignore/.env. Picker/drop routing must be tested separately.' };
}
export function inspectPermissionSource(capability, config) {
  if (!sameSet(capability.permissions ?? [], permissions) || !sameSet(capability.webviews ?? [], ['main']) || capability.windows !== undefined || capability.remote !== undefined || capability.local === false) throw new Error('CAPABILITY_SCOPE_OR_PERMISSION_WIDENED');
  if (config.app?.withGlobalTauri || !sameSet(config.app?.security?.capabilities ?? [], ['main'])) throw new Error('GLOBAL_TAURI_OR_CAPABILITY_CONFIG');
  const csp = config.app.security.csp;
  if (typeof csp !== 'string' || /(?:https?:\/\/|\*)/.test(csp) && !csp.includes('http://ipc.localhost')) throw new Error('CSP_SCOPE_WIDENED');
  const rows = csp.split(';').map(value => value.trim().split(/\s+/)).filter(row => row[0]);
  const directives = Object.fromEntries(rows.map(([key, ...values]) => [key, values]));
  if (rows.length !== Object.keys(directives).length) throw new Error('DUPLICATE_CSP_DIRECTIVE');
  const expected = { 'default-src': ["'self'"], 'script-src': ["'self'", "'wasm-unsafe-eval'"], 'style-src': ["'self'", "'unsafe-inline'", 'blob:'], 'img-src': ["'self'", 'blob:', 'data:'], 'font-src': ["'self'", 'blob:', 'data:'], 'connect-src': ["'self'", 'ipc:', 'http://ipc.localhost'], 'worker-src': ["'self'", 'blob:'], 'frame-src': ["'self'", 'blob:', 'qf-html:', 'http://qf-html.localhost'], 'object-src': ["'none'"], 'base-uri': ["'self'"], 'form-action': ["'none'"] };
  if (!sameSet(Object.keys(directives), Object.keys(expected)) || Object.entries(expected).some(([key, values]) => !sameSet(directives[key] ?? [], values))) throw new Error('PRODUCTION_CSP_CHANGED_REVIEW_REQUIRED');
  return { permissions: permissions.length, webviews: ['main'], scope: 'fingerprinted build input only; effective bundled ACL/IPC denial requires installed test' };
}
export async function inspectAppBundle(app) {
  const root = await realpath(app), entries = [], nativeExecutables = [];
  async function walk(directory, prefix = '') {
    for (const name of (await readdir(directory)).sort()) {
      const relative = prefix + name, file = path.join(directory, name), info = await lstat(file);
      if (/wdio|native-test|preflight|acceptance|(?:^|[/.])probe(?:[/.]|$)/i.test(relative)) throw new Error(`TEST_FILE_IN_APP:${relative}`);
      if (info.isSymbolicLink()) {
        const resolved = await realpath(file);
        if (!resolved.startsWith(root + path.sep)) throw new Error(`APP_SYMLINK_ESCAPE:${relative}`);
        entries.push({ path: relative, link: await readlink(file) });
      } else if (info.isDirectory()) await walk(file, relative + '/');
      else if (info.isFile()) {
        const bytes = await readFile(file);
        if (forbiddenRuntime.test(bytes.toString('latin1'))) throw new Error(`TEST_DRIVER_OR_PROBE_IN_APP:${relative}`);
        const row = { path: relative, bytes: bytes.length, mode: (info.mode & 0o777).toString(8), sha256: sha256(bytes) };
        entries.push(row);
        if (bytes.length >= 8 && bytes.readUInt32LE(0) === 0xfeedfacf) {
          if (bytes.readUInt32LE(4) !== 0x0100000c) throw new Error(`NON_ARM64_BUNDLED_EXECUTABLE:${relative}`);
          nativeExecutables.push(row);
        } else if (/\.(?:dylib|so)$/.test(relative) || info.mode & 0o111 && !/\.(?:sh|js|mjs)$/.test(relative)) throw new Error(`UNESTABLISHED_EXECUTABLE_ARCHITECTURE:${relative}`);
      } else throw new Error(`UNEXPECTED_APP_FILE:${relative}`);
    }
  }
  await walk(root);
  return { files: entries.length, bundleFingerprint: sha256(JSON.stringify(entries)), nativeExecutables, entries,
    scope: 'actual bundle bytes/modes and contained symlink targets; known probe scan; no install or execution' };
}
export async function auditCandidate(input = {}, options = {}) {
  const root = options.root ?? repo, checks = [];
  const add = (id, status, detail) => { checks.push({ id, status, detail }); };
  async function check(id, fn) { try { add(id, 'passed', await fn()); } catch (error) { add(id, 'failed', String(error.message ?? error)); } }
  const missing = ['receipt', 'app', 'dist', 'dmg'].filter(key => !input[key]);
  if (missing.length) {
    for (const key of missing) add(`input-${key}`, 'unverified', 'No actual final release path supplied; no build or product run attempted.');
    return { schemaVersion: 1, auditedAt: new Date().toISOString(), status: 'unverified', scope: 'release static audit only', checks, finalAcStatus: 'unverified' };
  }
  let receipt;
  await check('receipt', async () => {
    receipt = await json(input.receipt);
    if (receipt.version !== '0.3.0' || receipt.buildMode !== 'release' || receipt.target !== 'aarch64-apple-darwin') throw new Error('VERSION_0_3_0_ARM64_RELEASE_REQUIRED');
    if (!Array.isArray(receipt.features) || !receipt.features.includes('custom-protocol') || receipt.features.some(feature => !['default', 'custom-protocol'].includes(feature))) throw new Error('DEFAULT_FEATURES_ONLY');
    if (!/^[0-9a-f]{64}$/.test(receipt.sourceFingerprint ?? '')) throw new Error('SOURCE_FINGERPRINT_REQUIRED');
    return { version: receipt.version, sourceFingerprint: receipt.sourceFingerprint, features: receipt.features };
  });
  if (!receipt) return { schemaVersion: 1, status: 'failed', scope: 'release static audit only', checks, finalAcStatus: 'unverified' };
  const lockFile = path.join(root, 'package-lock.json'), cargoLock = path.join(root, 'src-tauri/Cargo.lock');
  await check('candidate-locks-and-versions', async () => {
    const pkg = await json(path.join(root, 'package.json')), lock = await json(lockFile), config = await json(path.join(root, 'src-tauri/tauri.conf.json'));
    const cargo = await readFile(path.join(root, 'src-tauri/Cargo.toml'), 'utf8');
    const cargoVersion = cargo.match(/\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m)?.[1];
    const cargoLockText = await readFile(cargoLock, 'utf8');
    const cargoLockVersion = cargoLockText.match(/\[\[package\]\]\s*\nname = "quickfile"\s*\nversion = "([^"]+)"/)?.[1];
    if ([pkg.version, config.version, lock.version, lock.packages?.['']?.version, cargoVersion, cargoLockVersion].some(version => version !== '0.3.0')) throw new Error('SOURCE_VERSION_MISMATCH');
    requiredHash(sha256(await readFile(lockFile)), receipt.packageLockSha256, 'RECEIPT_NPM_LOCK_MISMATCH');
    requiredHash(sha256(await readFile(cargoLock)), receipt.cargoLockSha256, 'RECEIPT_CARGO_LOCK_MISMATCH');
    return { version: '0.3.0', lockHashesMatchReceipt: true };
  });
  await check('source-fingerprint', async () => {
    const frozen = await json(path.join(path.dirname(input.receipt), 'source-inputs.json'));
    requiredHash(sha256(JSON.stringify(frozen.files)), frozen.sha256, 'SOURCE_INPUTS_HASH');
    requiredHash(frozen.sha256, receipt.sourceFingerprint, 'RECEIPT_SOURCE_HASH');
    if (!frozen.files.length || new Set(frozen.files.map(row => row.path)).size !== frozen.files.length) throw new Error('INVALID_SOURCE_INPUTS');
    const listed = new Set(frozen.files.map(row => row.path));
    for (const required of ['package.json', 'package-lock.json', 'src-tauri/Cargo.toml', 'src-tauri/Cargo.lock', 'src-tauri/tauri.conf.json', 'src-tauri/capabilities/main.json', 'src/domain/file-types.json', 'src/main.ts', 'scripts/release.mjs', 'scripts/offline-assets.mjs']) if (!listed.has(required)) throw new Error(`MISSING_SOURCE_INPUT:${required}`);
    for (const row of frozen.files) requiredHash(sha256(await readFile(safeRelative(root, row.path))), row.sha256, `CURRENT_SOURCE_CHANGED:${row.path}`);
    return { files: frozen.files.length, sha256: frozen.sha256, scope: 'all receipt-listed sources match current checkout; gitHead is informational' };
  });
  if (root === repo) await check('source-input-inventory', async () => {
    const tracked = run('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard']);
    if (tracked.exitCode !== 0) throw new Error('GIT_INPUT_INVENTORY_UNAVAILABLE');
    const expected = [...new Set(tracked.stdout.split('\0').filter(name => /^(src\/|src-tauri\/|scripts\/|public\/|quicklook\/)|^(index\.html|runner\.html|package(?:-lock)?\.json|rust-toolchain\.toml|vite\.config\.ts|tsconfig\.json)$/.test(name) && !/^src-tauri\/(target|gen|permissions\/autogenerated)\//.test(name)))];
    const frozen = await json(path.join(path.dirname(input.receipt), 'source-inputs.json'));
    if (!sameSet(frozen.files.map(row => row.path), expected)) throw new Error('RECEIPT_SOURCE_INVENTORY_INCOMPLETE_OR_CHANGED');
    return { files: expected.length, scope: 'same release.mjs production input selection, including non-ignored untracked sources' };
  });
  else add('source-input-inventory', 'unverified', 'Audit self-test root; current production Git input inventory not evaluated.');
  await check('release-build-log', async () => {
    if (!receipt.buildLog) throw new Error('BUILD_LOG_REQUIRED');
    const log = await readFile(path.resolve(root, receipt.buildLog), 'utf8');
    if (!/tauri(?: --)? build[^\n]*--target aarch64-apple-darwin[^\n]*--ci/.test(log) || /--features[^\n]*(?:native-test|native-02)|QUICKFILE_ACCEPTANCE_BUILD=1|QUICKFILE_PREFLIGHT=1/.test(log)) throw new Error('PRODUCTION_BUILD_COMMAND_NOT_ESTABLISHED');
    return { path: receipt.buildLog, sha256: sha256(log), limitation: 'log and receipt record build invocation; runtime isolation tested separately' };
  });
  await check('frontend-receipt', async () => {
    requiredHash(sha256(await readFile(path.join(input.dist, 'offline-assets.json'))), receipt.frontendManifestSha256, 'RECEIPT_FRONTEND_MISMATCH');
    return { manifestSha256: receipt.frontendManifestSha256 };
  });
  await check('offline-assets-and-notices', () => inspectOffline(input.dist, lockFile));
  let binary;
  await check('app-executable', async () => {
    binary = await readFile(path.join(input.app, 'Contents/MacOS/quickfile'));
    requiredHash(sha256(binary), receipt.executableSha256, 'RECEIPT_EXECUTABLE_MISMATCH');
    if (binary.length < 32 || binary.readUInt32LE(0) !== 0xfeedfacf || binary.readUInt32LE(4) !== 0x0100000c) throw new Error('THIN_ARM64_MACHO_REQUIRED');
    if (forbiddenRuntime.test(binary.toString('latin1'))) throw new Error('TEST_DRIVER_OR_PROBE_IN_EXECUTABLE');
    return { sha256: sha256(binary), architecture: 'arm64', bytes: binary.length, scanMeaning: 'absence of known strings only; not an IPC denial test' };
  });
  let appInventory;
  await check('app-bundle-inventory', async () => { appInventory = await inspectAppBundle(input.app); return appInventory; });
  if (receipt.quickLook) await check('quicklook-extension', async () => {
    const actual = await inspectQuickLook(input.app, receipt.version);
    if (JSON.stringify(actual) !== JSON.stringify(receipt.quickLook)) throw new Error('QUICKLOOK_RECEIPT_MISMATCH');
    return actual;
  });
  const knownExecutables = ['Contents/MacOS/quickfile', ...(receipt.quickLook ? ['Contents/PlugIns/QuickFileQuickLook.appex/Contents/MacOS/QuickFileQuickLook'] : [])];
  if (appInventory?.nativeExecutables.some(row => !knownExecutables.includes(row.path))) add('additional-native-signing-and-receipt', 'unverified', 'Additional bundled executables inventoried; require per-tool build/license/signature receipt before release.');
  await check('dmg-receipt', async () => {
    const bytes = await readFile(input.dmg);
    requiredHash(sha256(bytes), receipt.installerSha256, 'RECEIPT_DMG_MISMATCH');
    if (!input.dmg.endsWith('.dmg') || bytes.length < 512 || bytes.subarray(-512, -508).toString() !== 'koly') throw new Error('UDIF_DMG_REQUIRED');
    return { sha256: sha256(bytes), bytes: bytes.length, scope: 'UDIF footer/hash; no mount or app-contents comparison' };
  });
  await check('candidate-paths', async () => {
    for (const [key, file] of [['app', input.app], ['installer', input.dmg]]) {
      if (!receipt[key] || await realpath(path.resolve(root, receipt[key])) !== await realpath(file)) throw new Error(`RECEIPT_PATH_MISMATCH:${key}`);
    }
    return 'explicit app/DMG paths resolve to receipt paths';
  });
  await check('minimum-permission-source', async () => inspectPermissionSource(await json(path.join(root, 'src-tauri/capabilities/main.json')), await json(path.join(root, 'src-tauri/tauri.conf.json'))));
  if (process.platform === 'darwin' && options.systemInspection !== false) {
    await check('app-plist-and-associations', async () => {
      const parsed = run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(input.app, 'Contents/Info.plist')]);
      if (parsed.exitCode !== 0) throw new Error(JSON.stringify(parsed));
      const plist = JSON.parse(parsed.stdout), config = await json(path.join(root, 'src-tauri/tauri.conf.json'));
      if (plist.CFBundleShortVersionString !== '0.3.0' || plist.CFBundleVersion !== '0.3.0' || plist.CFBundleIdentifier !== config.identifier || plist.CFBundleExecutable !== 'quickfile') throw new Error('PLIST_ID_VERSION_OR_EXECUTABLE');
      if (plist.LSMinimumSystemVersion !== '13.0' || plist.NSAppleEventsUsageDescription || plist.NSAccessibilityUsageDescription) throw new Error('MIN_OS_OR_PRIVACY_SCOPE_CHANGED');
      return inspectAssociations(plist, await json(path.join(root, 'src/domain/file-types.json')));
    });
    const signature = run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=4', input.app]);
    const description = run('/usr/bin/codesign', ['-d', '--verbose=4', input.app]);
    add('signature-integrity', signature.exitCode === 0 ? 'passed' : 'failed', { verify: signature, description,
      signingKind: /Signature=adhoc/.test(description.stderr) ? 'ad-hoc; no Developer ID distribution identity' : /Authority=Developer ID/.test(description.stderr) ? 'Developer ID observed' : 'unestablished' });
    const stapler = run('/usr/bin/xcrun', ['--find', 'stapler']);
    if (stapler.exitCode === 0) {
      const ticket = run(stapler.stdout.trim(), ['validate', input.app]);
      add('notarization-ticket', ticket.exitCode === 0 ? 'passed' : 'unverified', { ...ticket, meaning: ticket.exitCode === 0 ? 'local stapled ticket validated' : 'no valid stapled ticket established; not proof of online notarization absence', receiptClaim: receipt.notarization ?? null });
    } else add('notarization-ticket', 'unverified', stapler);
    add('gatekeeper-assessment', 'unverified', 'No spctl online assessment performed by static audit; signing/notarization claims require distribution evidence.');
  } else {
    for (const id of ['app-plist-and-associations', 'signature-integrity', 'notarization-ticket', 'gatekeeper-assessment']) add(id, 'unverified', 'macOS system inspection unavailable or explicitly disabled for audit self-tests.');
  }
  add('embedded-dist-and-installer-app-binding', 'unverified', 'Receipt binds supplied source/executable/dist/DMG hashes. Static audit cannot prove embedded Tauri resources equal dist, or app equals contents of unmounted DMG. Root install/contents evidence required.');
  add('installed-runtime-and-performance', 'unverified', 'No app launched; actual default IPC denial, permissions, Finder/Dock/IME/fullscreen/save/offline observation, final P95/RSS/budgets and 54 AC remain unverified.');
  return { schemaVersion: 1, auditedAt: new Date().toISOString(), status: aggregate(checks),
    scope: 'read-only release static audit; does not establish functional acceptance or final publish readiness',
    candidate: { sourceFingerprint: receipt.sourceFingerprint, executableSha256: receipt.executableSha256, installerSha256: receipt.installerSha256 },
    checks, finalAcStatus: 'unverified' };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), input = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i]?.replace(/^--/, '');
    if (!['receipt', 'app', 'dist', 'dmg', 'out'].includes(key) || !args[i + 1]) throw new Error('Usage: audit-release.mjs [--receipt FILE --app APP --dist DIST --dmg DMG] [--out REPORT]');
    input[key] = path.resolve(args[i + 1]);
  }
  const report = await auditCandidate(input);
  if (input.out) { await mkdir(path.dirname(input.out), { recursive: true }); await writeFile(input.out, JSON.stringify(report, null, 2) + '\n'); }
  console.log(JSON.stringify(report, null, 2));
  if (report.status === 'failed') process.exitCode = 1;
  else if (report.status === 'unverified') process.exitCode = 2;
}
