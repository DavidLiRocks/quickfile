// Mutates only newly generated acceptance files. Never edits the app session.
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, realpath, lstat, unlink, rename, chmod, open } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export async function createRecoveryInputs() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'fast-file-recovery-'))), files = {};
  for (const name of ['healthy', 'deleted', 'moved', 'revoked']) {
    const bytes = Buffer.from(`# Recovery ${name}\n\n` + Array.from({ length: 100 }, (_, i) => `Controlled ${name} paragraph ${i}.\n\n`).join(''));
    const file = path.join(root, `${name}.md`); await writeFile(file, bytes, { mode: 0o600 });
    files[name] = { file, sha256: hash(bytes), bytes: bytes.length };
  }
  const marker = { kind: 'fast-file-acceptance-recovery-inputs', root, files };
  await writeFile(path.join(root, 'controlled-inputs.json'), JSON.stringify(marker, null, 2));
  return marker;
}
export async function mutateRecoveryInputs(results, operation) {
  assert.ok(['mutate', 'restore-inputs'].includes(operation));
  const processes = await promisify(execFile)('/bin/ps', ['-axo', 'comm=']);
  assert.ok(!processes.stdout.split('\n').some(line => line.includes('/Fast File Acceptance.app/Contents/MacOS/fast-file')), 'Stop acceptance app before mutating restart inputs');
  const state = JSON.parse(await readFile(path.join(results, 'recovery-expected.json'), 'utf8'));
  const inputs = state.inputs, root = await realpath(inputs.root), temp = await realpath(tmpdir());
  assert.equal(path.dirname(root), temp); assert.match(path.basename(root), /^fast-file-recovery-/);
  const marker = JSON.parse(await readFile(path.join(root, 'controlled-inputs.json'), 'utf8'));
  assert.deepEqual(marker, inputs); assert.equal(marker.kind, 'fast-file-acceptance-recovery-inputs');
  for (const name of ['healthy', 'deleted', 'moved', 'revoked']) assert.equal(inputs.files[name].file, path.join(root, `${name}.md`));
  if (operation === 'mutate') {
    for (const item of Object.values(inputs.files)) {
      assert.equal((await lstat(item.file)).isSymbolicLink(), false);
      assert.equal(hash(await readFile(item.file)), item.sha256, 'Controlled input changed before restart mutation');
    }
    await unlink(inputs.files.deleted.file);
    await rename(inputs.files.moved.file, `${inputs.files.moved.file}.relocated`);
    await chmod(inputs.files.revoked.file, 0);
    let permissionDenied = false;
    try { const handle = await open(inputs.files.revoked.file, 'r'); await handle.close(); }
    catch (cause) { if (['EACCES', 'EPERM'].includes(cause.code)) permissionDenied = true; else throw cause; }
    assert.equal(permissionDenied, true, 'Current user must actually be denied the controlled revoked file');
    const receipt = { kind: inputs.kind, root, operation, at: new Date().toISOString(), deleted: inputs.files.deleted.file,
      moved: { from: inputs.files.moved.file, to: `${inputs.files.moved.file}.relocated` }, revoked: { file: inputs.files.revoked.file, mode: '000', actualOpenDenied: permissionDenied } };
    await writeFile(path.join(results, 'recovery-mutation.json'), JSON.stringify(receipt, null, 2)); return receipt;
  }
  // Preserve evidence and directory; restore only our original input paths/modes.
  await chmod(inputs.files.revoked.file, 0o600);
  await rename(`${inputs.files.moved.file}.relocated`, inputs.files.moved.file);
  const deletedBytes = Buffer.from(`# Recovery deleted\n\n` + Array.from({ length: 100 }, (_, i) => `Controlled deleted paragraph ${i}.\n\n`).join(''));
  assert.equal(hash(deletedBytes), inputs.files.deleted.sha256);
  await writeFile(inputs.files.deleted.file, deletedBytes, { mode: 0o600 });
  return { operation, root, originalPathsRestored: true };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [operation, results] = process.argv.slice(2);
  if (!results) throw new Error('Usage: recovery-inputs.mjs mutate|restore-inputs same-results-directory');
  console.log(JSON.stringify(await mutateRecoveryInputs(results, operation)));
}
