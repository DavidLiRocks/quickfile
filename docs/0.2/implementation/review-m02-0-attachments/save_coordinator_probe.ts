import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { BufferStore, EDITOR_LIMITS } from '../../../../src/editor/buffers.ts';
import { SaveCoordinator } from '../../../../src/app/save-coordinator.ts';
import type { SaveBeginRequest, SaveResult, TextReadLease } from '../../../../src/native/text-client.ts';

const paths = ['src/app/save-coordinator.ts', 'src/editor/buffers.ts', 'src/native/text-client.ts', 'tests/save/coordinator.test.ts'];
const before = new Map(paths.map(path => [path, readFileSync(new URL(`../../../../${path}`, import.meta.url))]));
for (const [path, data] of before) console.log(`${path} sha256=${createHash('sha256').update(data).digest('hex')}`);
const bytes = (text: string) => new TextEncoder().encode(text);
const id = (request: SaveBeginRequest) => ({ documentId: request.documentId, saveOperationId: request.saveOperationId });
const committed = (request: SaveBeginRequest): SaveResult => ({ ...id(request), status: 'committed', bufferRevision: request.bufferRevision,
  baseVersion: `committed-${request.saveOperationId}`, sha256: request.sha256, durabilityWarning: null });
const unknown = (request: SaveBeginRequest): SaveResult => ({ ...id(request), status: 'unknown' });
const pending = (request: SaveBeginRequest, receivedBytes = 0): SaveResult => ({ ...id(request), status: 'pending', saveToken: `token-${request.saveOperationId}`, receivedBytes });
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
async function ticks() { for (let i = 0; i < 30; i++) await Promise.resolve(); }
function harness(extra: { operationId?: () => string; onOutcome?: (outcome: unknown) => void; timeout?: number } = {}) {
  const buffers = new BufferStore({ ...EDITOR_LIMITS, dirtyBytes: 10 });
  buffers.open({ documentId: 'a', bytes: bytes('old'), writable: true, baseVersion: 'initial' });
  const requests: SaveBeginRequest[] = [];
  const byToken = new Map<string, SaveBeginRequest>();
  const client = {
    async beginSave(request: SaveBeginRequest): Promise<SaveResult> { requests.push(request); byToken.set(`token-${request.saveOperationId}`, request); return pending(request); },
    async writeSaveChunk(token: string, offset: number, content: Uint8Array): Promise<SaveResult> { return pending(byToken.get(token)!, offset + content.length); },
    async commitSave(token: string): Promise<SaveResult> { return committed(byToken.get(token)!); },
    async abortSave(token: string): Promise<SaveResult> { return { ...id(byToken.get(token)!), status: 'aborted' }; },
    async querySave(): Promise<SaveResult> { return unknown(requests[0]); },
  };
  let sequence = 0;
  const coordinator = new SaveCoordinator({ buffers, client, bindingFor: documentId => ({ documentId, registrationId: 'owner' }),
    operationId: extra.operationId ?? (() => `op-${++sequence}`), onOutcome: extra.onOutcome, requestTimeoutMs: extra.timeout ?? 1000 });
  const edit = (text: string) => buffers.apply('a', { changes: { from: 0, to: buffers.get('a').state.doc.length, insert: text } });
  edit('draft');
  return { buffers, client, coordinator, requests, byToken, edit };
}

// Independent positive checks use real SHA-256, not the unit harness's fake hash.
{
  const h = harness(), waiting = deferred<SaveResult>(); let calls = 0;
  h.client.commitSave = async token => ++calls === 1 ? waiting.promise : committed(h.byToken.get(token)!);
  const task = h.coordinator.save('a');
  while (!calls) await new Promise(resolve => setTimeout(resolve, 1));
  h.edit('latest'); assert.equal(h.coordinator.save('a'), task);
  waiting.resolve(committed(h.requests[0]));
  assert.equal((await task).status, 'committed'); assert.equal(h.requests.length, 2);
  assert.equal(h.requests[1].baseVersion, `committed-${h.requests[0].saveOperationId}`);
  assert.equal(h.buffers.get('a').state.doc.toString(), 'latest'); assert.equal(h.buffers.get('a').dirty, false);
  console.log('PASS: repeated save serializes the new snapshot and advances its baseline.');
}
for (const terminal of ['conflict', 'aborted'] as const) {
  const h = harness();
  h.client.beginSave = async request => {
    h.requests.push(request);
    return terminal === 'conflict' ? { ...id(request), status: 'conflict', conflictToken: 'grant', disk: { size: 3, modifiedNs: '2', sha256: 'external' } }
      : { ...id(request), status: 'aborted' };
  };
  assert.equal((await h.coordinator.save('a')).status, terminal);
  h.buffers.undo('a'); assert.equal(h.buffers.dirtyBudgetBytes, 0); assert.equal(h.buffers.releaseClean('a'), true);
  console.log(`PASS: confirmed ${terminal} releases the capture without discarding text/history.`);
}
{
  const h = harness(); h.client.commitSave = async () => { throw new Error('lost commit'); };
  assert.equal((await h.coordinator.save('a')).status, 'uncertain');
  h.buffers.undo('a'); assert.equal(h.buffers.dirtyBytes, 0); assert.equal(h.buffers.dirtyBudgetBytes, 3);
  h.client.querySave = async () => pending(h.requests[0]);
  assert.equal((await h.coordinator.reconcile('a'))?.status, 'uncertain');
  assert.equal(h.buffers.dirtyBudgetBytes, 3); assert.equal(h.buffers.releaseClean('a'), false);
  h.client.querySave = async () => committed(h.requests[0]);
  assert.equal((await h.coordinator.reconcile('a'))?.status, 'committed');
  assert.equal(h.buffers.get('a').state.doc.toString(), 'old'); assert.equal(h.buffers.get('a').dirty, true);
  console.log('PASS: unknown and pending preserve reservation; later committed result preserves current input.');
}
{
  const h = harness();
  h.client.beginSave = async request => { h.requests.push(request); throw new Error('lost begin'); };
  h.client.querySave = async () => pending(h.requests[0]);
  assert.equal((await h.coordinator.save('a')).status, 'uncertain');
  h.byToken.set(`token-${h.requests[0].saveOperationId}`, h.requests[0]);
  assert.equal((await h.coordinator.cancel('a'))?.status, 'aborted');
  h.buffers.undo('a'); assert.equal(h.buffers.releaseClean('a'), true);
  console.log('PASS: lost begin query recovers token for confirmed cancellation.');
}
{
  const h = harness({ onOutcome() { throw new Error('presentation failed'); } });
  assert.equal((await h.coordinator.save('a')).status, 'committed');
  assert.equal(h.buffers.get('a').dirty, false); assert.equal(h.coordinator.hasUncertainResult('a'), false);
  console.log('PASS: throwing presentation callback does not alter a committed save.');
}
{
  const h = harness(); h.client.commitSave = async () => { throw new Error('lost commit'); }; await h.coordinator.save('a');
  const lease: TextReadLease = { documentId: 'a', readToken: 'authorized-read', generation: 1, sizeBytes: 5, writable: true,
    baseVersion: 'read-base', disk: { size: 5, modifiedNs: '2', sha256: h.requests[0].sha256 } };
  for (const variant of [{ lease, bytes: bytes('other') }, { lease: { ...lease, documentId: 'b' }, bytes: bytes('draft') },
    { lease: { ...lease, disk: { ...lease.disk, sha256: 'wrong' } }, bytes: bytes('draft') }]) {
    assert.equal(h.coordinator.confirmByDisk('a', variant)?.status, 'uncertain');
    assert.equal(h.buffers.get('a').dirty, true);
  }
  assert.equal(h.coordinator.confirmByDisk('a', { lease, bytes: bytes('draft') })?.status, 'committed');
  assert.equal(h.buffers.get('a').dirty, false);
  console.log('PASS: disk confirmation requires matching document, hash and exact bytes.');
}

// RV02-SAVE-001: two real queries may both legitimately confirm the same commit.
{
  const h = harness(); h.client.commitSave = async () => { throw new Error('lost commit'); }; await h.coordinator.save('a');
  const first = deferred<SaveResult>(), second = deferred<SaveResult>(); let count = 0;
  h.client.querySave = () => ++count === 1 ? first.promise : second.promise;
  const one = h.coordinator.reconcile('a'), two = h.coordinator.reconcile('a'); await ticks();
  first.resolve(committed(h.requests[0])); assert.equal((await one)?.status, 'committed');
  assert.equal(h.coordinator.hasUncertainResult('a'), false);
  second.resolve(committed(h.requests[0])); const late = await two;
  assert.equal(late?.status, 'uncertain'); assert.equal(h.coordinator.hasUncertainResult('a'), true);
  h.edit('after'); assert.equal((await h.coordinator.save('a')).status, 'uncertain'); assert.equal(h.requests.length, 1);
  console.log(`RV02-SAVE-001 reproduced: duplicate committed query changes confirmed state back to uncertain; next save blocked; cause=${String(late && 'cause' in late ? late.cause : '')}`);
}
// Same race with a pending query captured before a confirmed abort.
{
  const h = harness(); h.client.commitSave = async () => { throw new Error('lost commit'); }; await h.coordinator.save('a');
  const stale = deferred<SaveResult>(); h.client.querySave = () => stale.promise;
  const query = h.coordinator.reconcile('a');
  assert.equal((await h.coordinator.cancel('a'))?.status, 'aborted');
  stale.resolve(pending(h.requests[0])); assert.equal((await query)?.status, 'uncertain');
  h.buffers.undo('a'); assert.equal(h.buffers.dirtyBudgetBytes, 0);
  assert.equal(h.coordinator.hasUncertainResult('a'), true);
  console.log('RV02-SAVE-001 variant reproduced: late pending query resurrects an aborted attempt whose capture is already released.');
}
// RV02-SAVE-002: synchronous prepare errors after capture are outside the catch.
{
  const h = harness({ operationId() { throw new Error('operation id unavailable'); } });
  await assert.rejects(h.coordinator.save('a'), /operation id unavailable/);
  assert.equal(h.requests.length, 0); assert.equal(h.coordinator.hasUncertainResult('a'), false);
  assert.equal(h.coordinator.isSaving('a'), false); h.buffers.undo('a');
  assert.equal(h.buffers.get('a').dirty, false); assert.equal(h.buffers.dirtyBudgetBytes, 3);
  assert.equal(h.buffers.releaseClean('a'), false);
  console.log('RV02-SAVE-002 reproduced: prepare factory throws after capture; no native write/unresolved job, but reservation leaks and clean buffer cannot release.');
}

for (const [path, data] of before) assert.deepEqual(readFileSync(new URL(`../../../../${path}`, import.meta.url)), data, `Source changed: ${path}`);
console.log('Review probe completed; defects are asserted as observed, source fingerprints unchanged.');
