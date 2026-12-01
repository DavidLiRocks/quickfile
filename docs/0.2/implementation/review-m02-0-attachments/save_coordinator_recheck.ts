import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { BufferStore, EDITOR_LIMITS } from '../../../../src/editor/buffers.ts';
import { SaveCoordinator } from '../../../../src/app/save-coordinator.ts';
import type { SaveBeginRequest, SaveResult, TextReadLease } from '../../../../src/native/text-client.ts';

const paths = ['src/app/save-coordinator.ts', 'tests/save/coordinator.test.ts', 'src/editor/buffers.ts', 'src/native/text-client.ts'];
const before = new Map(paths.map(path => [path, readFileSync(new URL(`../../../../${path}`, import.meta.url))]));
for (const [path, data] of before) console.log(`${path} sha256=${createHash('sha256').update(data).digest('hex')}`);
const bytes = (text: string) => new TextEncoder().encode(text);
const identity = (request: SaveBeginRequest) => ({ documentId: request.documentId, saveOperationId: request.saveOperationId });
const committed = (request: SaveBeginRequest): SaveResult => ({ ...identity(request), status: 'committed',
  bufferRevision: request.bufferRevision, baseVersion: `saved-${request.saveOperationId}`, sha256: request.sha256, durabilityWarning: null });
const pending = (request: SaveBeginRequest): SaveResult => ({ ...identity(request), status: 'pending', saveToken: `token-${request.saveOperationId}`, receivedBytes: 0 });
const unknown = (request: SaveBeginRequest): SaveResult => ({ ...identity(request), status: 'unknown' });
function deferred<T>() { let resolve!: (value: T) => void, reject!: (cause: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
async function ticks() { for (let i = 0; i < 30; i++) await Promise.resolve(); }
function harness(options: { bindingFor?: (id: string) => { documentId: string; registrationId: string }; operationId?: () => string;
  hash?: (value: Uint8Array) => Promise<string> } = {}) {
  const buffers = new BufferStore({ ...EDITOR_LIMITS, dirtyBytes: 10 });
  buffers.open({ documentId: 'a', bytes: bytes('old'), writable: true, baseVersion: 'initial' });
  const requests: SaveBeginRequest[] = [], byToken = new Map<string, SaveBeginRequest>();
  const calls = { begin: 0, query: 0, abort: 0, ack: 0 };
  const originalAck = buffers.acknowledgeSaved.bind(buffers);
  buffers.acknowledgeSaved = (snapshot, version) => { calls.ack++; originalAck(snapshot, version); };
  const client = {
    async beginSave(request: SaveBeginRequest): Promise<SaveResult> { calls.begin++; requests.push(request); byToken.set(`token-${request.saveOperationId}`, request); return pending(request); },
    async writeSaveChunk(token: string, offset: number, content: Uint8Array): Promise<SaveResult> { return { ...pending(byToken.get(token)!), receivedBytes: offset + content.length }; },
    async commitSave(token: string): Promise<SaveResult> { return committed(byToken.get(token)!); },
    async abortSave(token: string): Promise<SaveResult> { calls.abort++; return { ...identity(byToken.get(token)!), status: 'aborted' }; },
    async querySave(): Promise<SaveResult> { calls.query++; return unknown(requests[0]); },
  };
  let sequence = 0;
  const coordinator = new SaveCoordinator({ buffers, client, requestTimeoutMs: 1000,
    bindingFor: options.bindingFor ?? (documentId => ({ documentId, registrationId: 'owner' })),
    operationId: options.operationId ?? (() => `op-${++sequence}`), hash: options.hash });
  const edit = (text: string) => buffers.apply('a', { changes: { from: 0, to: buffers.get('a').state.doc.length, insert: text } });
  edit('draft');
  const makeUnknown = async () => { client.commitSave = async () => { throw new Error('lost commit'); };
    assert.equal((await coordinator.save('a')).status, 'uncertain'); assert.equal(coordinator.hasUncertainResult('a'), true); };
  return { buffers, calls, client, coordinator, requests, byToken, edit, makeUnknown };
}

// Original RV02-SAVE-001: coalescing must mean exactly one query and one ACK.
{
  const h = harness(); await h.makeUnknown();
  const reply = deferred<SaveResult>(); let queries = 0;
  h.client.querySave = () => { queries++; return reply.promise; };
  const one = h.coordinator.reconcile('a'), two = h.coordinator.reconcile('a'); await ticks();
  assert.equal(queries, 1); reply.resolve(committed(h.requests[0]));
  assert.equal((await one)?.status, 'committed'); assert.equal((await two)?.status, 'committed');
  assert.equal(h.calls.ack, 1); assert.equal(h.coordinator.hasUncertainResult('a'), false);
  h.client.commitSave = async token => committed(h.byToken.get(token)!);
  h.edit('next'); assert.equal((await h.coordinator.save('a')).status, 'committed');
  assert.equal(h.calls.begin, 2); assert.equal(h.calls.ack, 2);
  console.log('PASS RV02-SAVE-001: concurrent reconcile coalesces; ACK once; next save works.');
}

// Confirmed abort releases the old actor even if its query is still pending.
// Old replies/errors must neither resurrect unresolved nor erase a NEW live job.
for (const lateKind of ['pending', 'unknown', 'committed', 'error'] as const) {
  const h = harness(); await h.makeUnknown();
  const old = h.requests[0], stale = deferred<SaveResult>();
  h.client.querySave = () => stale.promise;
  const querying = h.coordinator.reconcile('a'); await ticks();
  const cancelling = h.coordinator.cancel('a'), cancellingTwice = h.coordinator.cancel('a');
  assert.equal((await cancelling)?.status, 'aborted'); assert.equal((await cancellingTwice)?.status, 'aborted');
  assert.equal(h.calls.abort, 1); assert.equal(h.coordinator.isSaving('a'), false);
  const newCommit = deferred<SaveResult>(), newCommitEntered = deferred<void>();
  h.client.commitSave = async () => { newCommitEntered.resolve(); return newCommit.promise; };
  h.edit('newest'); const newSaving = h.coordinator.save('a'); await newCommitEntered.promise;
  assert.equal(h.coordinator.isSaving('a'), true); assert.equal(h.calls.begin, 2);
  if (lateKind === 'error') stale.reject(new Error('late disconnected query'));
  else stale.resolve(lateKind === 'pending' ? pending(old) : lateKind === 'unknown' ? unknown(old) : committed(old));
  assert.equal((await querying)?.status, 'aborted');
  assert.equal(h.coordinator.hasUncertainResult('a'), false); assert.equal(h.coordinator.isSaving('a'), true);
  assert.equal(h.calls.ack, 0); assert.equal(h.buffers.get('a').baseVersion, 'initial');
  newCommit.resolve(committed(h.requests[1]));
  assert.equal((await newSaving).status, 'committed'); assert.equal(h.calls.ack, 1);
  assert.equal(h.buffers.get('a').baseVersion, 'saved-op-2'); assert.equal(h.buffers.get('a').state.doc.toString(), 'newest');
  assert.equal(h.coordinator.isSaving('a'), false);
  console.log(`PASS RV02-SAVE-001: aborted attempt ignores late ${lateKind} while new save stays active.`);
}

// Query may confirm commit while a cancellation request is still on the wire.
for (const lateKind of ['pending', 'unknown', 'committed', 'error'] as const) {
  const h = harness(); await h.makeUnknown();
  const old = h.requests[0], queryReply = deferred<SaveResult>(), abortReply = deferred<SaveResult>();
  h.client.querySave = () => queryReply.promise;
  h.client.abortSave = async () => { h.calls.abort++; return abortReply.promise; };
  const querying = h.coordinator.reconcile('a'); await ticks();
  const cancelling = h.coordinator.cancel('a'); await ticks();
  queryReply.resolve(committed(old)); assert.equal((await querying)?.status, 'committed');
  assert.equal(h.calls.ack, 1); assert.equal(h.buffers.get('a').dirty, false);
  if (lateKind === 'error') abortReply.reject(new Error('late lost abort'));
  else abortReply.resolve(lateKind === 'pending' ? pending(old) : lateKind === 'unknown' ? unknown(old) : committed(old));
  assert.equal((await cancelling)?.status, 'committed');
  assert.equal(h.calls.ack, 1); assert.equal(h.coordinator.hasUncertainResult('a'), false);
  console.log(`PASS RV02-SAVE-001: committed attempt ignores late cancellation ${lateKind}; no repeat ACK.`);
}

// Disk confirmation cannot bypass active query or cancellation; it can resolve
// a later, idle unknown using the exact authorized bytes.
{
  const h = harness(); await h.makeUnknown(); const reply = deferred<SaveResult>();
  h.client.querySave = () => reply.promise;
  const querying = h.coordinator.reconcile('a'); await ticks();
  const lease: TextReadLease = { documentId: 'a', readToken: 'fresh-authorized-read', generation: 2, sizeBytes: 5, writable: true,
    baseVersion: 'disk-read', disk: { size: 5, modifiedNs: '2', sha256: h.requests[0].sha256 } };
  assert.equal(h.coordinator.confirmByDisk('a', { lease, bytes: bytes('draft') })?.status, 'uncertain');
  assert.equal(h.buffers.get('a').baseVersion, 'initial'); assert.equal(h.calls.ack, 0);
  reply.resolve(unknown(h.requests[0])); assert.equal((await querying)?.status, 'uncertain');
  assert.equal(h.buffers.releaseClean('a'), false);
  assert.equal(h.coordinator.confirmByDisk('a', { lease, bytes: bytes('other') })?.status, 'uncertain');
  assert.equal(h.coordinator.confirmByDisk('a', { lease, bytes: bytes('draft') })?.status, 'committed');
  assert.equal(h.calls.ack, 1); assert.equal(h.coordinator.hasUncertainResult('a'), false);
  console.log('PASS RV02-SAVE-001: active query excludes disk confirmation; idle byte-exact confirmation works.');
}

// Original RV02-SAVE-002 and related failure/early-cancel paths.
for (const failure of ['operationId', 'bindingFor', 'hash'] as const) {
  const h = harness(failure === 'operationId' ? { operationId() { throw new Error('id unavailable'); } }
    : failure === 'bindingFor' ? { bindingFor() { throw new Error('binding unavailable'); } }
    : { hash: async () => { throw new Error('hash unavailable'); } });
  const result = await h.coordinator.save('a');
  assert.equal(result.status, 'failed'); assert.equal(result.status === 'failed' && result.error.code, 'SAVE_PREPARE_FAILED');
  assert.equal(h.calls.begin, 0); assert.equal(h.coordinator.isSaving('a'), false); assert.equal(h.coordinator.hasUncertainResult('a'), false);
  assert.equal(h.buffers.get('a').state.doc.toString(), 'draft');
  h.buffers.undo('a'); assert.equal(h.buffers.dirtyBudgetBytes, 0); assert.equal(h.buffers.releaseClean('a'), true);
  console.log(`PASS RV02-SAVE-002: ${failure} failure returns controlled result without reservation leak.`);
}
{
  const hash = deferred<string>(), entered = deferred<void>();
  const h = harness({ hash: async () => { entered.resolve(); return hash.promise; } });
  const saving = h.coordinator.save('a'); await entered.promise;
  const cancelling = h.coordinator.cancel('a'); hash.resolve('a'.repeat(64));
  assert.equal((await saving).status, 'aborted'); assert.equal((await cancelling)?.status, 'aborted'); assert.equal(h.calls.begin, 0);
  h.buffers.undo('a'); assert.equal(h.buffers.dirtyBudgetBytes, 0); assert.equal(h.buffers.releaseClean('a'), true);
  console.log('PASS RV02-SAVE-002: cancellation during asynchronous prepare releases capture and starts no native IO.');
}
for (const [path, data] of before) assert.deepEqual(readFileSync(new URL(`../../../../${path}`, import.meta.url)), data, `Source changed during recheck: ${path}`);
console.log('Independent corrected-expectation recheck passed; all source fingerprints unchanged.');
