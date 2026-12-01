import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { TextSession } from '../../../../src/app/text-session.ts';
import type { DocumentEntry } from '../../../../src/domain/document.ts';
import type { DocumentBinding, TextNativeClient } from '../../../../src/native/text-client.ts';

const paths = ['src/app/text-session.ts', 'tests/save/text-session.test.ts', 'src/editor/buffers.ts', 'src/app/save-coordinator.ts', 'src/native/text-client.ts', 'src-tauri/src/text_read.rs'];
const before = new Map(paths.map(path => [path, readFileSync(new URL(`../../../../${path}`, import.meta.url))]));
for (const [path, data] of before) console.log(`${path} sha256=${createHash('sha256').update(data).digest('hex')}`);
const bytes = (text: string) => new TextEncoder().encode(text);
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; }
function setup() {
  const entries = new Map<string, DocumentEntry>();
  for (const id of ['a', 'b', 'c', 'd', 'e']) entries.set(id, { id, registrationId: `r1-${id}`, kind: 'text', language: null,
    fileRef: `ref-${id}`, displayName: `${id}.txt`, displayPath: `/review/${id}.txt` } as DocumentEntry);
  const bases = new Map<string, { id: string; owner: string }>();
  const calls = { read: [] as string[], transfer: [] as unknown[], release: [] as unknown[] };
  const diagnoses: unknown[] = [];
  let sequence = 0;
  const validate = (binding: DocumentBinding) => {
    if (entries.get(binding.documentId)?.registrationId !== binding.registrationId) throw new Error('REGISTRATION_EXPIRED');
  };
  const client = {
    async readTextSnapshot(binding: DocumentBinding, generation: number) {
      validate(binding); const baseVersion = `base-${++sequence}`;
      bases.set(baseVersion, { id: binding.documentId, owner: binding.registrationId }); calls.read.push(baseVersion);
      const content = bytes('old\r\n文');
      return { bytes: content, lease: { ...binding, documentId: binding.documentId, generation, readToken: 'read',
        sizeBytes: content.length, writable: true, baseVersion, disk: { size: content.length, modifiedNs: '1', sha256: '0'.repeat(64) } } };
    },
    async transferBaseline(binding: DocumentBinding, previous: string, base: string) {
      calls.transfer.push([binding, previous, base]); validate(binding);
      const record = bases.get(base);
      if (!record || record.id !== binding.documentId || record.owner !== previous) throw new Error('BASE_EXPIRED');
      record.owner = binding.registrationId;
    },
    async releaseBaseline(binding: DocumentBinding, base: string) {
      // Current text_read.rs allows the exact original baseline owner to clean
      // it after registration advances; a mismatched/transferred owner is inert.
      calls.release.push([binding, base]);
      const record = bases.get(base); if (!record) return;
      if (record.id !== binding.documentId || record.owner !== binding.registrationId) return;
      bases.delete(base);
    },
  };
  const session = new TextSession({ client: client as unknown as TextNativeClient, entryFor: id => entries.get(id), diagnose: error => diagnoses.push(error) });
  const reRegister = (id = 'a') => { const next = { ...entries.get(id)!, registrationId: `r2-${id}` }; entries.set(id, next); return next; };
  return { session, entries, bases, calls, diagnoses, client, reRegister };
}

// Ordinary duplicate registration only transfers the original disk baseline.
{
  const h = setup(); await h.session.ensure(h.entries.get('a')!, 1);
  h.session.buffers.apply('a', { changes: { from: 0, insert: 'draft ' } });
  const state = h.session.buffers.get('a').state;
  await h.session.ensure(h.reRegister(), 2);
  assert.equal(h.calls.read.length, 1); assert.equal(h.session.buffers.get('a').state, state);
  assert.equal(h.session.buffers.get('a').baseVersion, 'base-1'); assert.equal(h.bases.get('base-1')?.owner, 'r2-a');
  console.log('PASS: duplicate registration transfers original baseline without refreshing dirty text/history.');
}
// Cancellation without a registration change correctly frees the candidate.
{
  const h = setup(); await h.session.ensure(h.entries.get('a')!, 1);
  const input = await h.session.prepareReload('a', 2);
  h.session.releasePrepared(input); h.session.releasePrepared(input); await h.session.flushOwnership();
  assert.equal(h.bases.has(input.baseVersion), false); assert.equal(h.calls.release.length, 1);
  assert.equal(h.session.buffers.get('a').baseVersion, 'base-1');
  console.log('PASS: unused prepared reload is released once while active baseline stays retained.');
}
// The updated backend permits exact old-owner cleanup; do not report the old
// "latest registration required for release" limitation as a TextSession bug.
{
  const h = setup(); await h.session.ensure(h.entries.get('a')!, 1);
  const input = await h.session.prepareReload('a', 2);
  await h.session.adopt(h.reRegister());
  h.session.releasePrepared(input); await h.session.flushOwnership();
  assert.equal(h.session.buffers.get('a').baseVersion, 'base-1');
  assert.equal(h.bases.has(input.baseVersion), false);
  assert.equal(h.diagnoses.length, 0);
  const releaseCalls = h.calls.release.length;
  h.session.releasePrepared(input); await h.session.flushOwnership(); assert.equal(h.calls.release.length, releaseCalls);
  console.log('PASS: canceled prepared candidate releases under its exact old owner with the updated native contract.');
}
// Same leak on a late initial load whose native retained response arrives after
// the registration changes; updated exact-owner cleanup releases the baseline.
{
  const h = setup(), entered = deferred<void>(), gate = deferred<void>();
  const realRead = h.client.readTextSnapshot;
  h.client.readTextSnapshot = async (binding, generation) => {
    const result = await realRead(binding, generation); entered.resolve(); await gate.promise; return result;
  };
  const loading = h.session.ensure(h.entries.get('a')!, 1); const caught = loading.catch(cause => cause);
  await entered.promise; h.reRegister(); gate.resolve();
  assert.equal((await caught).name, 'AbortError'); await h.session.flushOwnership();
  assert.equal(h.session.buffers.has('a'), false); assert.equal(h.bases.size, 0); assert.equal(h.diagnoses.length, 0);
  console.log('PASS: superseded initial load rejects and releases its retained baseline with current native rules.');
}
// RV02-TEXT-001 corrected expectation: protect an active transfer until acknowledgement.
// Eviction is synchronous and bypasses the lane while ensure waits for that ACK.
{
  const h = setup(); await h.session.ensure(h.entries.get('a')!, 1);
  const transferred = deferred<void>(), acknowledge = deferred<void>();
  const realTransfer = h.client.transferBaseline;
  h.client.transferBaseline = async (binding, previous, base) => { await realTransfer(binding, previous, base); transferred.resolve(); await acknowledge.promise; };
  const ensuring = h.session.ensure(h.reRegister(), 2); await transferred.promise;
  h.session.evictClean([], 0); assert.equal(h.session.buffers.has('a'), true);
  assert.equal(h.calls.release.length, 0);
  acknowledge.resolve(); await ensuring; await h.session.flushOwnership();
  assert.equal(h.session.buffers.has('a'), true);
  assert.deepEqual(h.bases.get('base-1'), { id: 'a', owner: 'r2-a' });
  h.session.evictClean([], 0); await h.session.flushOwnership();
  assert.equal(h.session.buffers.has('a'), false); assert.equal(h.bases.has('base-1'), false);
  assert.deepEqual(h.calls.release, [[{ documentId: 'a', registrationId: 'r2-a' }, 'base-1']]);
  console.log('PASS RV02-TEXT-001: pending transfer stays pinned; ensure retains buffer; later eviction releases new owner exactly once.');
}
// RV02-TEXT-002: counting candidates calls the access-mutating get method and
// overwrites genuine recent-use order with insertion order before LRU eviction.
{
  const h = setup();
  for (const id of ['a', 'b', 'c', 'd', 'e']) await h.session.ensure(h.entries.get(id)!, 1);
  h.session.buffers.get('a'); // A is the most recently accessed; B/C are oldest.
  h.session.evictClean([], 3); await h.session.flushOwnership();
  console.log('LRU actual survivors:', h.session.buffers.list());
  assert.deepEqual(h.session.buffers.list(), ['a', 'd', 'e']);
  assert.deepEqual(h.calls.release, [[{ documentId: 'b', registrationId: 'r1-b' }, 'base-2'], [{ documentId: 'c', registrationId: 'r1-c' }, 'base-3']]);
  console.log('PASS RV02-TEXT-002: real access order preserved without touching get in candidate counting.');
}
// Successful replacement and close remain valid controls under one owner.
{
  const h = setup(); await h.session.ensure(h.entries.get('a')!, 1);
  const previous = h.session.buffers.captureVersion('a'), input = await h.session.prepareReload('a', 2);
  const replacement = h.session.buffers.prepareFromDisk(input);
  assert.equal(h.session.buffers.replaceFromDisk(replacement, { expected: previous }).accepted, true);
  h.session.replaced(previous, input); await h.session.flushOwnership();
  assert.equal(h.bases.has('base-1'), false); assert.equal(h.bases.has('base-2'), true);
  const version = h.session.buffers.captureVersion('a');
  assert.equal(h.session.buffers.close('a', { expected: version }).accepted, true);
  h.session.closed(version); await h.session.flushOwnership(); assert.equal(h.bases.size, 0);
  console.log('PASS: successful reload replaces its baseline; close releases the adopted baseline.');
}
for (const [path, data] of before) assert.deepEqual(readFileSync(new URL(`../../../../${path}`, import.meta.url)), data, `Source changed during probe: ${path}`);
console.log('TextSession corrected-expectation recheck completed; source fingerprints unchanged.');
