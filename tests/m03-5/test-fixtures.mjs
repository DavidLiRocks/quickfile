import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { descriptor, sha256 } from './evidence.mjs';
export const hash = 'a'.repeat(64);
export const scenario = { metric: 'PERF03-06', format: 'markdown', dataset: 'SCALE-1000', entry: 'picker', temperature: 'warm-process', cache: 'miss', engineState: 'loaded', mode: 'preview', fixtureId: 'fixture-1', fixtureSha256: hash, endpointId: 'body' };
export const receipt = { candidateId: 'synthetic-candidate', sourceFingerprint: hash, executableSha256: hash, fixtureManifestSha256: hash, environmentFingerprint: hash, executionId: 'synthetic-execution', provenance: 'synthetic-tool-test', buildMode: 'tool-test', receiptSha256: hash };
export const expected = { documentId: 'doc-1', contentVersion: 'revision-1' };
export function endpoint(overrides = {}) { return { event: 'body-interactive', ...expected, fixtureSha256: hash, endpointId: 'body', visible: true, targetConfirmed: true, evidence: [{ path: 'evidence.txt', sha256: hash }], readable: true, interactive: true, placeholder: false, visibilityState: 'visible', focused: true, ...overrides }; }
export function attempt(index, overrides = {}) {
  const common = { ...receipt, ...scenario, expected, independenceId: `independent-${index}`, attemptId: `attempt-${index}`, ...overrides };
  return [{ event: 'attempt-started', ...common }, { event: 'attempt-finished', ...common, status: 'complete', observation: endpoint(), interval: { start: { ns: '100000000', clock: 'test-monotonic', event: 'intent-received' }, end: { ns: String(100000000 + index * 1000000), clock: 'test-monotonic', event: 'body-interactive' }, timingKind: 'same-monotonic' }, ...overrides }];
}
export async function diskReceipt() {
  const root = await mkdtemp(path.join(tmpdir(), 'quickfile-m03-5-tool-'));
  const inputs = [];
  for (const [file, role] of [['source.txt', 'source'], ['fixture.txt', 'fixture'], ['manifest.json', 'fixture-manifest'], ['binary.txt', 'executable'], ['environment.json', 'environment']]) {
    const full = path.join(root, file); await writeFile(full, `synthetic-${role}`); inputs.push(await descriptor(full, role, root));
  }
  const source = inputs.filter(row => row.role === 'source').map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 }));
  return { root, receipt: { schemaVersion: 1, ...receipt, features: [], sourceFingerprint: sha256(JSON.stringify(source)), executableSha256: inputs.find(row => row.role === 'executable').sha256,
    fixtureManifestSha256: inputs.find(row => row.role === 'fixture-manifest').sha256, environmentFingerprint: inputs.find(row => row.role === 'environment').sha256, inputs } };
}
export function coalition() {
  const members = [1, 2, 3].map(pid => ({ pid, startNs: String(pid * 100), rssBytes: 50 * 1048576, command: `/synthetic/${pid}` }));
  return { rootPid: 1, rootStartNs: '100', resourceCoalition: '500', observedAtNs: '1000', ownershipComplete: true, observerSeparateCoalition: true, memberReadErrors: 0, members, rssBytes: 150 * 1048576 };
}
export function review() {
  const snapshot = coalition();
  return { rootPid: 1, rootStartNs: '100', resourceCoalition: '500', inventoryComplete: true, evidence: [{ path: 'review.txt', sha256: hash }], workers: { scope: 'inside-reviewed-webcontent', evidence: [{ path: 'review.txt', sha256: hash }] },
    members: snapshot.members.map((row, index) => ({ ...row, role: ['main', 'webcontent', 'gpu'][index], exclusive: true, proof: 'synthetic-test-proof' })) };
}
