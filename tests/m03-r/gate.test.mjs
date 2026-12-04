import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { verifyOriginals, sha256 } from './fixtures.mjs';
test('original gate rejects byte tampering and cannot be bypassed by rewriting the manifest', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'quickfile-preview-integrity-'));
  const directory = path.join(root, 'tests/fixtures/preview-regressions');
  await cp('tests/fixtures/preview-regressions', directory, { recursive: true });
  const initial = await verifyOriginals(root); assert.equal(initial.fixtures.length, 3);
  const fixture = initial.fixtures[0], file = path.join(directory, fixture.file), bytes = await readFile(file);
  bytes[10] ^= 1; await writeFile(file, bytes);
  await assert.rejects(verifyOriginals(root), /PREVIEW_FIXTURE_BYTES/);
  const manifestPath = path.join(directory, 'manifest.json'), manifest = JSON.parse(await readFile(manifestPath));
  manifest.fixtures[0].sha256 = sha256(bytes); await writeFile(manifestPath, JSON.stringify(manifest));
  await assert.rejects(verifyOriginals(root), /PREVIEW_FIXTURE_IDENTITY/);
});
test('all executed legacy tests, fixtures and new inputs are frozen and mutation-sensitive', async () => {
  const { previewInputInventory, verifyPreviewInputs } = await import('./fixtures.mjs');
  const rows = await previewInputInventory(), root = await mkdtemp(path.join(os.tmpdir(), 'quickfile-preview-inputs-'));
  const { mkdir } = await import('node:fs/promises');
  for (const row of rows) { const file = path.join(root,row.path); await mkdir(path.dirname(file),{recursive:true}); await cp(row.path,file); }
  await verifyPreviewInputs(rows,root);
  for (const file of ['tests/html/parser.test.ts','tests/unit/mermaid-policy.test.ts','tests/m03-0/preview-baseline.test.ts','tests/fixtures/preview-regressions/manifest.json','scripts/release.mjs']) {
    assert.ok(rows.some(row=>row.path===file), `missing executed input ${file}`);
    const target=path.join(root,file), original=await readFile(target);
    await writeFile(target,Buffer.concat([original,Buffer.from('\nthrow new Error("changed after receipt");\n')]));
    await assert.rejects(verifyPreviewInputs(rows,root),/PREVIEW_INPUT_INVENTORY_CHANGED/);await writeFile(target,original);
  }
  await writeFile(path.join(root,'src/new-after-test.ts'),'export const untested = true;');
  await assert.rejects(verifyPreviewInputs(rows,root),/PREVIEW_INPUT_INVENTORY_CHANGED/);
});
