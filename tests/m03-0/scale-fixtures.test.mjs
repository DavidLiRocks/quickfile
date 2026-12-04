import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { scaleManifest, templates, sha256, materializeScale, verifyScale } from './scale-fixtures.mjs';
const frozen = JSON.parse(await readFile(new URL('./fixtures/scale-catalog.json', import.meta.url), 'utf8'));
test('fixed seed / full manifests / 13 formats / 100:900 and 1000:9000 order are reproducible', () => {
  for (const count of [20,1000,10000]) {
    const manifest = scaleManifest(count);
    assert.equal(manifest.manifestSha256, frozen.groups.find(x => x.id === manifest.id).manifestSha256);
    assert.equal(manifest.entries.length, count); assert.equal(new Set(manifest.entries.map(x => x.path)).size, count);
    assert.equal(manifest.entries.filter(x => x.group === 'pinned').length, count / 10);
    assert.equal(new Set(manifest.entries.map(x => x.template)).size, 13);
  }
  const data = templates();
  for (const [kind, bytes] of Object.entries(data)) {
    assert.equal(sha256(bytes), frozen.templates[kind].sha256);
    if (!['pdf','markdown-10-diagrams'].includes(kind)) assert.equal(bytes.length, 102400);
  }
  assert.equal(data.markdown.toString().split('\n').length, 1000);
  assert.doesNotThrow(() => JSON.parse(data.json.toString()));
});
test('restricted generator creates and verifies actual SCALE-20, missing paths, and ten-diagram variant only in temp', async t => {
  for (const variant of [{}, { missing: true }, { tenDiagrams: true }]) {
    const receipt = await materializeScale(20, variant); t.after(() => rm(receipt.root, { recursive: true, force: true }));
    assert.ok(!receipt.root.startsWith(process.cwd()));
    const result = await verifyScale(receipt); assert.equal(result.verified, variant.missing ? 18 : 20); assert.equal(result.missing, variant.missing ? 2 : 0);
  }
  assert.throws(() => scaleManifest(10001));
});
