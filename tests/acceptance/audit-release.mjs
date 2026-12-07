import { readFile, readdir, realpath, lstat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { htmlEntries } from '../../scripts/budget-graph.mjs';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function safeRelative(name) {
  return typeof name === 'string' && name.length > 0 && !name.includes('\\') && !name.includes('\0')
    && !path.posix.isAbsolute(name) && name.split('/').every(part => part && part !== '.' && part !== '..');
}
/** Static build evidence only. No network/installation/permission/size-performance verdict. */
export async function auditRelease(dist, lockFile) {
  const root = await realpath(dist), manifest = JSON.parse(await readFile(path.join(root, 'offline-assets.json'), 'utf8'));
  if (manifest.lockSha256 !== hash(await readFile(lockFile))) throw new Error('LOCK_MISMATCH');
  if (!Array.isArray(manifest.assets) || !manifest.assets.length) throw new Error('EMPTY_MANIFEST');
  const entries = new Map();
  for (const asset of manifest.assets) {
    if (!safeRelative(asset.path)) throw new Error('INVALID_ASSET_PATH');
    if (entries.has(asset.path)) throw new Error('DUPLICATE_ASSET');
    if (asset.path === 'runtime/html-bridge.js' || /(^|\/)(samples|tests|scripts)(\/|$)|preflight|fixture/i.test(asset.path) || asset.purpose === 'preflight fixture' || asset.required !== true) throw new Error(`TEST_ASSET:${asset.path}`);
    const file = path.join(root, asset.path);
    if (!(await realpath(file)).startsWith(root + path.sep)) throw new Error('ASSET_SYMLINK_ESCAPE');
    const bytes = await readFile(file);
    if (bytes.length !== asset.bytes || hash(bytes) !== asset.sha256) throw new Error(`ASSET_HASH:${asset.path}`);
    entries.set(asset.path, asset);
  }
  async function walk(dir, prefix = '') {
    for (const name of await readdir(dir)) {
      const relative = prefix + name, full = path.join(dir, name), item = await lstat(full);
      if (item.isDirectory()) await walk(full, relative + '/');
      else if (relative !== 'offline-assets.json' && !entries.has(relative)) throw new Error(`UNLISTED_ASSET:${relative}`);
    }
  }
  await walk(root);
  if (!entries.has('index.html')) throw new Error('PRODUCT_HTML_MISSING');
  const graph = JSON.parse(await readFile(path.join(root, '.vite/manifest.json'), 'utf8'));
  try {
    htmlEntries(await readFile(path.join(root, 'index.html'), 'utf8'), graph);
  } catch (cause) {
    throw new Error('PRODUCT_ENTRY_MISSING', { cause });
  }
  for (const [key, item] of Object.entries(graph)) {
    if (/preflight|(^|\/)tests\//i.test(key)) throw new Error(`TEST_ENTRY:${key}`);
    for (const file of [item.file, ...(item.css ?? []), ...(item.assets ?? [])]) if (!entries.has(file)) throw new Error(`MISSING_CHUNK:${file}`);
    for (const key of [...(item.imports ?? []), ...(item.dynamicImports ?? [])]) if (!graph[key]) throw new Error(`MISSING_GRAPH_KEY:${key}`);
  }
  for (const category of ['pdf/cmaps/', 'pdf/standard_fonts/', 'pdf/wasm/', 'runtime/diagram-runner.js', 'runtime/html-product-bridge.js', 'third-party-notices.json']) {
    const present = category.endsWith('/') ? [...entries.keys()].some(name => name.startsWith(category)) : entries.has(category);
    if (!present) throw new Error(`MISSING_CATEGORY:${category}`);
  }
  return { layer: 'static release-candidate distribution', result: 'static-check-pass', assets: entries.size,
    lockSha256: manifest.lockSha256, pending: ['actual bundled resources', 'test feature/plugin/command exclusion in final executable', 'listening ports', 'installed offline run/network observation', '20 samples/P95/RSS', 'compressed arm64 installer'] };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dist = process.argv[2]; if (!dist) throw new Error('Usage: node tests/acceptance/audit-release.mjs /absolute/candidate/dist [package-lock.json]');
  console.log(JSON.stringify(await auditRelease(dist, process.argv[3] ?? 'package-lock.json'), null, 2));
}
