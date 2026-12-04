import test from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile, symlink } from 'node:fs/promises';
import path from 'node:path';
import { diskReceipt } from './test-fixtures.mjs';
import { verifyReceipt, verifyReferences } from './evidence.mjs';

test('binding re-reads every source, binary, fixture and environment byte', async () => {
  const fixture = await diskReceipt();
  try {
    assert.match((await verifyReceipt(fixture.receipt, fixture.root)).bindingStatus, /^bytes-verified/);
    await writeFile(path.join(fixture.root, 'fixture.txt'), 'changed');
    await assert.rejects(verifyReceipt(fixture.receipt, fixture.root), /changed/);
  } finally { await rm(fixture.root, { recursive: true, force: true }); }
});
test('missing release/installation receipts and native-test features cannot become installed evidence', async () => {
  const fixture = await diskReceipt();
  try {
    const receipt = { ...fixture.receipt, provenance: 'installed-wk', buildMode: 'release' };
    await assert.rejects(verifyReceipt(receipt, fixture.root), /build-receipt/);
    await assert.rejects(verifyReceipt({ ...receipt, features: ['native-test'] }, fixture.root), /diagnostic/);
  } finally { await rm(fixture.root, { recursive: true, force: true }); }
});
test('symlink/parent traversal evidence is rejected', async () => {
  const first = await diskReceipt(), second = await diskReceipt();
  try {
    await symlink(path.join(second.root, 'fixture.txt'), path.join(first.root, 'escape.txt'));
    const ref = { path: 'escape.txt', sha256: second.receipt.inputs.find(row => row.role === 'fixture').sha256 };
    await assert.rejects(verifyReferences([ref], first.root), /escapes/);
  } finally { await rm(first.root, { recursive: true, force: true }); await rm(second.root, { recursive: true, force: true }); }
});
