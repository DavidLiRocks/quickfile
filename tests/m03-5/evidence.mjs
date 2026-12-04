import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { open, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

export const sha256 = value => createHash('sha256').update(value).digest('hex');
export const isSha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export function required(value, label) { assert.ok(typeof value === 'string' && value.length > 0, label); }
export function ns(value) { assert.ok(typeof value === 'string' && /^\d{1,24}$/.test(value), 'nanoseconds must be a decimal string'); return BigInt(value); }
export function median(values) { const sorted = [...values].sort((a, b) => a - b); return sorted.length ? (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.ceil((sorted.length - 1) / 2)]) / 2 : null; }
export function p95(values) { return values.length ? [...values].sort((a, b) => a - b)[Math.ceil(values.length * .95) - 1] : null; }
export async function descriptor(file, role, base) {
  const bytes = await readFile(file);
  return { role, path: path.relative(base, file), bytes: bytes.length, sha256: sha256(bytes) };
}
export async function readJsonl(file) {
  const data = await readFile(file, 'utf8');
  return data.split('\n').filter(line => line.trim()).map((line, index) => {
    try { return JSON.parse(line); } catch { throw new Error(`Invalid JSONL at ${file}:${index + 1}; original file retained`); }
  });
}
export async function verifyReferences(references, root) {
  const base = await realpath(root);
  assert.ok(Array.isArray(references) && references.length > 0);
  for (const reference of references) {
    required(reference.path, 'reference path'); assert.ok(isSha(reference.sha256));
    assert.ok(!path.isAbsolute(reference.path));
    const file = await realpath(path.resolve(base, reference.path));
    const relative = path.relative(base, file);
    assert.ok(relative && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep), 'evidence escapes root');
    assert.equal(sha256(await readFile(file)), reference.sha256, `evidence changed: ${reference.path}`);
  }
}
/** Each event is fsynced before a caller may start/finish an operation. A killed
 * runner leaves a started event which the audit reports as an incomplete attempt. */
export async function journal(file) {
  const handle = await open(file, 'wx');
  return { async append(row) { await handle.writeFile(JSON.stringify(row) + '\n'); await handle.sync(); }, close: () => handle.close() };
}

/** Receipt paths are relative to an explicitly selected evidence root. Neither
 * fixture text nor receipt fields are interpreted as commands or module paths. */
export async function verifyReceipt(receipt, root) {
  assert.equal(receipt.schemaVersion, 1);
  for (const field of ['candidateId', 'executionId']) required(receipt[field], field);
  for (const field of ['sourceFingerprint', 'executableSha256', 'fixtureManifestSha256', 'environmentFingerprint']) assert.ok(isSha(receipt[field]), field);
  assert.ok(['synthetic-tool-test', 'browser-diagnostic', 'native-diagnostic', 'installed-wk'].includes(receipt.provenance));
  assert.ok(['release', 'release-test-feature', 'tool-test'].includes(receipt.buildMode));
  assert.ok(Array.isArray(receipt.features));
  if (receipt.provenance === 'installed-wk') {
    assert.equal(receipt.buildMode, 'release');
    assert.ok(!receipt.features.some(value => /native-test|acceptance|preflight|wdio/i.test(value)), 'test features are diagnostic');
  }
  assert.ok(Array.isArray(receipt.inputs) && receipt.inputs.length > 0);
  const base = await realpath(root), seen = new Set();
  for (const input of receipt.inputs) {
    required(input.role, 'input role'); required(input.path, 'input path');
    assert.ok(!path.isAbsolute(input.path), 'input paths must be relative');
    const resolved = await realpath(path.resolve(base, input.path));
    const relative = path.relative(base, resolved);
    assert.ok(relative && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep), 'input escapes evidence root');
    assert.ok(!seen.has(resolved), 'duplicate input'); seen.add(resolved);
    assert.ok(isSha(input.sha256) && Number.isSafeInteger(input.bytes) && input.bytes >= 0);
    assert.ok((await stat(resolved)).isFile());
    const bytes = await readFile(resolved);
    assert.equal(bytes.length, input.bytes, `changed size: ${input.path}`);
    assert.equal(sha256(bytes), input.sha256, `changed SHA: ${input.path}`);
  }
  const sources = receipt.inputs.filter(input => input.role === 'source').map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })).sort((a, b) => a.path.localeCompare(b.path, 'en'));
  assert.ok(sources.length > 0, 'source inventory required');
  assert.equal(sha256(JSON.stringify(sources)), receipt.sourceFingerprint, 'source inventory fingerprint');
  for (const [role, field] of [['executable', 'executableSha256'], ['fixture-manifest', 'fixtureManifestSha256'], ['environment', 'environmentFingerprint']]) {
    const rows = receipt.inputs.filter(input => input.role === role);
    assert.equal(rows.length, 1, `exactly one ${role}`); assert.equal(rows[0].sha256, receipt[field]);
  }
  if (receipt.provenance === 'installed-wk') {
    for (const role of ['build-receipt', 'installation-receipt', 'release-differences']) assert.ok(receipt.inputs.some(input => input.role === role), `missing ${role}`);
    // Hash presence proves binding only. Installation/signing trust is audited separately.
  }
  return { ...receipt, receiptSha256: sha256(JSON.stringify(receipt)), bindingStatus: 'bytes-verified-not-installation-or-performance-acceptance' };
}
