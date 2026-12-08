import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { sha256 } from '../m03-0/scale-fixtures.mjs';
import { verifySearchFiles } from './search-fixtures.mjs';

test('search fixture preflight hashes actual bytes even when the file size has not changed', async () => {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'qf040-fixture-test-'));
  const file = path.join(root, 'sample.txt'), bytes = Buffer.alloc(16 * 1024, 'a');
  const fixture = { root, entries: [{ id: 'sample', path: 'sample.txt', kind: 'text', bytes: bytes.length, sha256: sha256(bytes) }], unlisted: [] };
  try {
    await writeFile(file, bytes);
    assert.deepEqual(await verifySearchFiles(fixture), { verifiedFiles: 1, verifiedUnlisted: 0 });
    bytes[0] = 98;
    await writeFile(file, bytes);
    await assert.rejects(verifySearchFiles(fixture), { name: 'AssertionError', message: /sample/ });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
