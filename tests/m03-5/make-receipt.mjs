import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { descriptor, sha256, verifyReceipt } from './evidence.mjs';
const [evidenceRoot, configFile, output] = process.argv.slice(2);
if (!output) throw new Error('make-receipt.mjs evidence-root operator-config.json new-receipt.json');
const root = await realpath(evidenceRoot), config = JSON.parse(await readFile(configFile, 'utf8'));
assert.ok(Array.isArray(config.inputs) && config.inputs.length > 0);
const inputs = await Promise.all(config.inputs.map(async input => {
  assert.ok(typeof input.path === 'string' && !path.isAbsolute(input.path));
  const file = await realpath(path.resolve(root, input.path)), relative = path.relative(root, file);
  assert.ok(relative && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep), 'input escapes root');
  return descriptor(file, input.role, root);
}));
const sources = inputs.filter(row => row.role === 'source').map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })).sort((a, b) => a.path.localeCompare(b.path, 'en'));
const receipt = { schemaVersion: 1, candidateId: config.candidateId, executionId: config.executionId ?? randomUUID(), provenance: config.provenance, buildMode: config.buildMode, features: config.features,
  sourceInventoryScope: 'operator-supplied-list; full-production-closure-review-still-required', sourceFingerprint: sha256(JSON.stringify(sources)), inputs };
for (const [role, field] of [['executable', 'executableSha256'], ['fixture-manifest', 'fixtureManifestSha256'], ['environment', 'environmentFingerprint']]) {
  assert.equal(inputs.filter(row => row.role === role).length, 1, `one ${role} required`); receipt[field] = inputs.find(row => row.role === role).sha256;
}
const binding = await verifyReceipt(receipt, root);
await writeFile(output, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ output, receiptSha256: binding.receiptSha256, bindingStatus: binding.bindingStatus }));
