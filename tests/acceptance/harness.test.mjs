import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, writeFile, mkdir, readFile, realpath, unlink, rename } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { generateFixtures } from './generate-fixtures.mjs';
import { auditRelease } from './audit-release.mjs';
const hash = data => createHash('sha256').update(data).digest('hex');
test('harness: deterministic real files include identity aliases, nested resources and 20 mixed inputs', async () => {
  const fixtures = await generateFixtures();
  assert.equal(fixtures.mixed.length, 20);
  assert.equal(await realpath(fixtures.files['MD-ALIAS']), await realpath(fixtures.files['MD-A']));
  assert.notEqual(await realpath(fixtures.files['MD-B']), await realpath(fixtures.files['MD-A']));
  for (const item of fixtures.manifest.filter(item => item.sha256)) {
    const bytes = await readFile(path.join(fixtures.root, item.path));
    assert.equal(bytes.length, item.bytes); assert.equal(hash(bytes), item.sha256);
  }
  const pdf = await readFile(fixtures.files['PDF-A']);
  assert.ok(pdf.length > 9.5 * 1024 * 1024 && pdf.length < 10.5 * 1024 * 1024);
  assert.ok(pdf.includes(Buffer.from('/Count 200')));
  assert.match(await readFile(fixtures.files['HTML-CSS-NESTED'], 'utf8'), /\.\.\/\.\.\/assets\/local\.ttf/);
});
async function artifact() {
  const dir = await mkdtemp(path.join(tmpdir(), 'quickfile-release-audit-'));
  const lock = path.join(dir, 'lock.json'), dist = path.join(dir, 'dist'); await mkdir(dist);
  await writeFile(lock, '{}');
  const files = { 'index.html': '<div id="app"></div><script type="module" src="/assets/app.js"></script>', 'assets/app.js': '/* product */',
    '.vite/manifest.json': JSON.stringify({ 'index.html': { isEntry: true, file: 'assets/app.js' } }),
    'pdf/cmaps/a.bcmap': 'test', 'pdf/standard_fonts/font.ttf': 'test', 'pdf/wasm/test.wasm': 'test',
    'runtime/diagram-runner.js': 'test', 'runtime/html-product-bridge.js': 'test', 'third-party-notices.json': '{}' };
  const manifest = { lockSha256: hash('{}'), assets: [] };
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dist, name)), { recursive: true }); await writeFile(path.join(dist, name), content);
    manifest.assets.push({ path: name, bytes: Buffer.byteLength(content), sha256: hash(content), required: true, purpose: 'application runtime' });
  }
  const save = () => writeFile(path.join(dist, 'offline-assets.json'), JSON.stringify(manifest));
  await save(); return { dist, lock, manifest, save };
}
test('harness: release audit accepts consistent static input but makes remaining native/installation evidence explicit', async () => {
  const input = await artifact(), result = await auditRelease(input.dist, input.lock);
  assert.equal(result.result, 'static-check-pass'); assert.ok(result.pending.includes('listening ports'));
});
test('harness: tampered runtime bytes are rejected', async () => {
  const input = await artifact(); await writeFile(path.join(input.dist, 'assets/app.js'), 'tampered');
  await assert.rejects(auditRelease(input.dist, input.lock), /ASSET_HASH/);
});
test('harness: test distribution entries are rejected even with matching hashes', async () => {
  const input = await artifact(); input.manifest.assets[0].path = 'scripts/preflight.html'; await input.save();
  await assert.rejects(auditRelease(input.dist, input.lock), /TEST_ASSET/);
});
test('harness: manifest path traversal is rejected before reading outside its root', async () => {
  const input = await artifact(); input.manifest.assets[0].path = '../private.txt'; await input.save();
  await assert.rejects(auditRelease(input.dist, input.lock), /INVALID_ASSET_PATH/);
});
test('harness: files omitted from the offline manifest cannot silently enter the product', async () => {
  const input = await artifact(); await writeFile(path.join(input.dist, 'extra.js'), 'unexpected');
  await assert.rejects(auditRelease(input.dist, input.lock), /UNLISTED_ASSET/);
});
test('M7-T02 actual index.html is required even if the graph retains its entry', async () => {
  const input = await artifact(); await unlink(path.join(input.dist, 'index.html'));
  input.manifest.assets = input.manifest.assets.filter(row => row.path !== 'index.html'); await input.save();
  await assert.rejects(auditRelease(input.dist, input.lock), /PRODUCT_HTML_MISSING/);
});
test('M7-T02 a hash-consistent runner.backup cannot substitute for its exact runtime URL', async () => {
  const input = await artifact(); const entry = input.manifest.assets.find(row => row.path === 'runtime/diagram-runner.js');
  await rename(path.join(input.dist, entry.path), path.join(input.dist, entry.path + '.backup')); entry.path += '.backup'; await input.save();
  await assert.rejects(auditRelease(input.dist, input.lock), /MISSING_CATEGORY:runtime\/diagram-runner\.js$/);
});
test('production audit requires exact product bridge and excludes the legacy preflight bridge', async () => {
  const input = await artifact();
  const entry = input.manifest.assets.find(row => row.path === 'runtime/html-product-bridge.js');
  await rename(path.join(input.dist, entry.path), path.join(input.dist, 'runtime/html-bridge.js')); entry.path = 'runtime/html-bridge.js'; await input.save();
  await assert.rejects(auditRelease(input.dist, input.lock), /TEST_ASSET:runtime\/html-bridge\.js/);
});
