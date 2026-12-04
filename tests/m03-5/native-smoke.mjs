// Read-only native observer exercise against this Node process, never the app.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { descriptor, sha256, readJsonl, verifyReceipt } from './evidence.mjs';
import { watchResources, auditResources } from './resources.mjs';
const out = path.resolve('docs/0.3/implementation/m03-5-attachments', `${new Date().toISOString().replaceAll(/[:.]/g, '-')}-native-observer`);
await mkdir(out, { recursive: true });
const temp = await mkdtemp(path.join(tmpdir(), 'quickfile-m03-5-native-'));
const save = (name, value) => writeFile(path.join(out, name), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
try {
  const source = path.resolve('tests/acceptance/performance/coalition.c'), helper = path.join(temp, 'coalition');
  const args = ['clang', '-std=c11', '-Wall', '-Wextra', '-Werror', source, '-o', helper];
  const compiled = spawnSync('xcrun', args, { encoding: 'utf8' });
  await save('compile.json', { command: ['xcrun', ...args], code: compiled.status, stdout: compiled.stdout, stderr: compiled.stderr, source: await descriptor(source, 'source', '/') });
  if (compiled.status !== 0) throw new Error('observer compilation failed; raw diagnostics retained');
  const self = spawnSync(helper, ['--self'], { encoding: 'utf8' });
  await save('self.json', { command: [helper, '--self'], code: self.status, stdout: self.stdout, stderr: self.stderr });
  if (self.status !== 0) throw new Error('observer self probe failed');
  const fixture = path.join(temp, 'fixture.txt'), manifest = path.join(temp, 'manifest.json'), environment = path.join(out, 'environment.json');
  await writeFile(fixture, 'native observer self smoke; no product workload\n'); await writeFile(manifest, '{}\n');
  await writeFile(environment, JSON.stringify({ platform: process.platform, arch: process.arch, versions: process.versions, provenance: 'native-diagnostic-self-only' }) + '\n', { flag: 'wx' });
  const inputs = await Promise.all([[source, 'source'], [process.execPath, 'executable'], [helper, 'observer'], [fixture, 'fixture'], [manifest, 'fixture-manifest'], [environment, 'environment']].map(([file, role]) => descriptor(file, role, '/')));
  const sources = inputs.filter(row => row.role === 'source').map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 }));
  const receipt = { schemaVersion: 1, candidateId: 'native-observer-self-only', executionId: randomUUID(), provenance: 'native-diagnostic', buildMode: 'tool-test', features: [], inputs,
    sourceFingerprint: sha256(JSON.stringify(sources)), executableSha256: inputs.find(row => row.role === 'executable').sha256,
    fixtureManifestSha256: inputs.find(row => row.role === 'fixture-manifest').sha256, environmentFingerprint: inputs.find(row => row.role === 'environment').sha256 };
  const binding = await verifyReceipt(receipt, '/'); await save('receipt.json', receipt);
  const phaseFile = path.join(temp, 'phase.json');
  await writeFile(phaseFile, JSON.stringify({ receiptSha256: binding.receiptSha256, dataset: 'self-only-no-product', phase: 'self-observer-smoke', changeId: randomUUID(), stage: 'settled', activeDocumentId: 'none-self-process', contentVersion: 'none' }));
  const output = path.join(out, 'resources.jsonl');
  const result = await watchResources({ receipt, evidenceRoot: '/', helper, pid: process.pid, phaseFile, output, durationMs: 750, intervalMs: 250 });
  const report = auditResources(await readJsonl(output));
  await save('report.json', { ...result, ...report, rawSelf: JSON.parse(self.stdout), cleanup: 'owned temporary helper/fixture/phase removed after byte verification; archived receipt is historical, not a live installed binding', scope: 'collector native read-only self exercise; no application opened or measured' });
  if (report.errors.length || report.phases.length === 0 || report.phases.some(row => row.stableBytes !== null)) throw new Error('native collector self exercise failed or falsely attributed ownership');
  console.log(JSON.stringify({ out, samples: result.samples, productVerdict: 'unverified', scope: 'native-observer-self-only' }));
} catch (error) { await save('failure.json', { name: error.name, message: error.message, stack: error.stack, productVerdict: 'unverified', scope: 'observer tool failure only' }); throw error; }
finally { await rm(temp, { recursive: true, force: true }); }
