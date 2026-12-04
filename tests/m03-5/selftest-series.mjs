// Deterministic synthetic data for auditing the auditor, never product samples.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { descriptor, journal, sha256, verifyReceipt } from './evidence.mjs';
import { attempt, scenario } from './test-fixtures.mjs';
const out = path.resolve('docs/0.3/implementation/m03-5-attachments', `${new Date().toISOString().replaceAll(/[:.]/g, '-')}-synthetic-attempts`);
await mkdir(out, { recursive: true });
for (const file of ['timing.mjs', 'evidence.mjs', 'selftest-series.mjs']) await writeFile(path.join(out, file), await readFile(path.join('tests/m03-5', file)), { flag: 'wx' });
for (const [file, text] of [['fixture.txt', 'synthetic fixture only'], ['executable.txt', 'synthetic executable placeholder: never launch'], ['fixture-manifest.json', '{"provenance":"synthetic-tool-test"}'], ['environment.json', '{"environment":"synthetic"}'], ['evidence.txt', 'synthetic endpoint proof for tool tests; no visual product observation']]) await writeFile(path.join(out, file), text, { flag: 'wx' });
const files = [['timing.mjs', 'source'], ['evidence.mjs', 'source'], ['selftest-series.mjs', 'source'], ['fixture.txt', 'fixture'], ['executable.txt', 'executable'], ['fixture-manifest.json', 'fixture-manifest'], ['environment.json', 'environment']];
const inputs = await Promise.all(files.map(([file, role]) => descriptor(path.join(out, file), role, out)));
const sources = inputs.filter(row => row.role === 'source').map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })).sort((a, b) => a.path.localeCompare(b.path, 'en'));
let receipt = { schemaVersion: 1, candidateId: 'synthetic-only', executionId: `synthetic-${path.basename(out)}`, provenance: 'synthetic-tool-test', buildMode: 'tool-test', features: [], sourceFingerprint: sha256(JSON.stringify(sources)), inputs,
  executableSha256: inputs.find(row => row.role === 'executable').sha256, fixtureManifestSha256: inputs.find(row => row.role === 'fixture-manifest').sha256, environmentFingerprint: inputs.find(row => row.role === 'environment').sha256 };
const receiptFile = path.join(out, 'receipt.json'), configFile = path.join(out, 'receipt-config.json');
await writeFile(configFile, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
const makeArgs = ['tests/m03-5/make-receipt.mjs', out, configFile, receiptFile], made = spawnSync(process.execPath, makeArgs, { encoding: 'utf8' });
await writeFile(path.join(out, 'make-receipt-command.json'), JSON.stringify({ command: [process.execPath, ...makeArgs], code: made.status, stdout: made.stdout, stderr: made.stderr }, null, 2) + '\n', { flag: 'wx' });
assert.equal(made.status, 0, made.stderr); receipt = JSON.parse(await readFile(receiptFile, 'utf8'));
const binding = await verifyReceipt(receipt, out), evidence = await descriptor(path.join(out, 'evidence.txt'), 'visual-synthetic-only', out);
const sink = await journal(path.join(out, 'attempts.jsonl'));
try {
  for (let index = 1; index <= 24; index++) {
    const rows = attempt(index, { ...binding, ...scenario, fixtureSha256: inputs.find(row => row.role === 'fixture').sha256 });
    rows[1].observation.fixtureSha256 = rows[1].fixtureSha256; rows[1].observation.evidence = [evidence];
    if (index > 20) rows[1].status = ['failed', 'timeout', 'cancelled'][index - 21];
    await sink.append(rows[0]); if (index !== 24) await sink.append(rows[1]);
  }
} finally { await sink.close(); }
const output = path.join(out, 'report.json'), args = ['tests/m03-5/cli.mjs', 'audit-timing', receiptFile, out, path.join(out, 'attempts.jsonl'), output];
const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
await writeFile(path.join(out, 'command.json'), JSON.stringify({ command: [process.execPath, ...args], code: result.status, stdout: result.stdout, stderr: result.stderr }, null, 2) + '\n', { flag: 'wx' });
assert.equal(result.status, 0, result.stderr);
const report = JSON.parse(await readFile(output, 'utf8')), group = report.groups[0];
assert.equal(group.p95Ms, 19); assert.equal(group.medianMs, 10.5); assert.equal(group.attempts.length, 24); assert.equal(group.counts.incomplete, 1); assert.equal(group.verdict, 'failed-diagnostic');
console.log(JSON.stringify({ out, attempts: 24, complete: 20, p95Ms: 19, medianMs: 10.5, verdict: 'synthetic-self-test-only-no-product-performance' }));
