import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { TextSession } from '../../../../../src/app/text-session';
import type { DocumentBinding, TextNativeClient, SaveBeginRequest } from '../../../../../src/native/text-client';
import type { DocumentEntry } from '../../../../../src/domain/document';
import { entry, deferred } from '../../../../../tests/domain/helpers';

const bytes = (text: string) => new TextEncoder().encode(text);
const digest = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');
const base = new URL('./', import.meta.url), root = new URL('../../../../../', base);
const sources = ['src/app/text-session.ts', 'src/app/save-coordinator.ts', 'src/editor/buffers.ts', 'src/native/text-client.ts'];
const fingerprints = async () => Object.fromEntries(await Promise.all(sources.map(async name => [name, digest(await readFile(new URL(name, root)))])));
function harness() {
  const entries = new Map<string, DocumentEntry>([['doc', { ...entry('doc'), kind: 'text', language: null, registrationId: 'A' }]]);
  const baselines = new Map<string, { binding: DocumentBinding; bytes: Uint8Array }>();
  const attempts = new Map<string, { request: SaveBeginRequest; bytes: Uint8Array }>();
  let disk = bytes('before\r\n中文'), next = 0, mode: 'committed-lost' | 'unexecuted' | 'normal' = 'committed-lost';
  let held: { started: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> } | undefined;
  let spoofDigest: string | undefined, releaseFailure = false;
  const calls: Array<Record<string, unknown>> = [], outcomes: Array<Record<string, unknown>> = [], diagnostics: unknown[] = [];
  const current = (binding: DocumentBinding) => assert.equal(binding.registrationId, entries.get(binding.documentId)?.registrationId, 'native current owner required');
  const identity = (request: SaveBeginRequest) => ({ documentId: request.documentId, saveOperationId: request.saveOperationId });
  const client = {
    async readTextSnapshot(binding: DocumentBinding, generation: number) {
      current(binding); const body = disk.slice(), baseVersion = 'read-' + ++next;
      baselines.set(baseVersion, { binding: { ...binding }, bytes: body }); calls.push({ method: 'read', binding: { ...binding }, baseVersion });
      const wait = held; held = undefined;
      if (wait) { wait.started.resolve(); await wait.release.promise; }
      return { bytes: body, lease: { documentId: binding.documentId, generation, readToken: 'read-token', baseVersion, sizeBytes: body.length, writable: true,
        disk: { size: body.length, modifiedNs: '100', sha256: spoofDigest ?? digest(body) } } };
    },
    async transferBaseline(binding: DocumentBinding, previous: string, token: string) {
      current(binding); const baseline = baselines.get(token); assert.ok(baseline, 'existing native token required');
      assert.equal(baseline.binding.registrationId, previous); baseline.binding = { ...binding }; calls.push({ method: 'transfer', binding, previous, token });
    },
    async releaseBaseline(binding: DocumentBinding, token: string) {
      calls.push({ method: 'release', binding, token }); if (releaseFailure) throw new Error('release ACK failed');
      if (baselines.get(token)?.binding.registrationId === binding.registrationId) baselines.delete(token);
    },
    async beginSave(request: SaveBeginRequest) {
      current(request); assert.equal(baselines.get(request.baseVersion)?.binding.registrationId, request.registrationId);
      attempts.set(request.saveOperationId, { request, bytes: new Uint8Array() }); calls.push({ method: 'begin', request });
      return { ...identity(request), status: 'pending', saveToken: request.saveOperationId, receivedBytes: 0 };
    },
    async writeSaveChunk(token: string, offset: number, body: Uint8Array) {
      const attempt = attempts.get(token)!; assert.equal(offset, attempt.bytes.length);
      attempt.bytes = new Uint8Array([...attempt.bytes, ...body]);
      return { ...identity(attempt.request), status: 'pending', saveToken: token, receivedBytes: attempt.bytes.length };
    },
    async commitSave(token: string) {
      const attempt = attempts.get(token)!;
      if (mode === 'unexecuted') throw new Error('native commit not executed');
      disk = attempt.bytes.slice(); baselines.delete(attempt.request.baseVersion);
      const committedBase = 'committed-' + ++next;
      baselines.set(committedBase, { binding: { documentId: 'doc', registrationId: attempt.request.registrationId }, bytes: disk.slice() });
      if (mode === 'committed-lost') throw new Error('committed reply lost and result evicted');
      return { ...identity(attempt.request), status: 'committed', bufferRevision: attempt.request.bufferRevision, baseVersion: committedBase, sha256: attempt.request.sha256, durabilityWarning: null };
    },
    async querySave(binding: DocumentBinding, operationId: string) { return { documentId: binding.documentId, saveOperationId: operationId, status: 'unknown' }; },
    async abortSave(token: string) { return { ...identity(attempts.get(token)!.request), status: 'aborted' }; },
  };
  const session = new TextSession({ client: client as unknown as TextNativeClient, entryFor: id => entries.get(id),
    onOutcome: outcome => { outcomes.push({ ...outcome }); }, diagnose: error => { diagnostics.push(error); } });
  return { session, calls, baselines, attempts, outcomes, diagnostics,
    async open() { await session.ensure(entries.get('doc')!, 1); },
    register(owner: string) { entries.set('doc', { ...entries.get('doc')!, registrationId: owner }); return entries.get('doc')!; },
    holdRead() { const gate = { started: deferred(), release: deferred() }; held = gate; return gate; },
    mode(value: typeof mode) { mode = value; }, setDisk(value: Uint8Array) { disk = value.slice(); },
    spoof(value: string) { spoofDigest = value; }, failRelease() { releaseFailure = true; },
    projection() { const value = session.buffers.get('doc'); return { text: value.state.doc.toString(), revision: value.revision, dirty: value.dirty, baseVersion: value.baseVersion, reserved: session.buffers.hasPendingSave('doc') }; },
  };
}
const cases: Record<string, () => Promise<unknown>> = {
  async 'verification-owner-B-then-register-C-and-double-confirm' () {
    const h = harness(); await h.open();
    h.session.buffers.apply('doc', { changes: { from: 0, insert: 'saved ' } });
    assert.equal((await h.session.save('doc')).status, 'uncertain');
    h.session.buffers.apply('doc', { changes: { from: 0, insert: 'newer ' } }); const draft = h.projection();
    h.register('B'); const hold = h.holdRead(); const first = h.session.confirmSaveByDisk('doc', 8);
    await hold.started.promise;
    const adoption = h.session.adopt(h.register('C')), second = h.session.confirmSaveByDisk('doc', 9);
    hold.release.resolve(); const result = await first; await adoption; assert.equal(await second, null);
    await h.session.flushOwnership();
    assert.equal(result?.status, 'committed'); const after = h.projection();
    assert.equal(after.text, draft.text); assert.equal(after.revision, draft.revision); assert.equal(after.dirty, true); assert.equal(after.reserved, false);
    assert.equal(h.calls.filter(call => call.method === 'read').length, 2);
    const owner = h.baselines.get(after.baseVersion)!; assert.equal(owner.binding.registrationId, 'C');
    h.mode('normal'); assert.equal((await h.session.save('doc')).status, 'committed');
    const request = h.calls.filter(call => call.method === 'begin').at(-1)!.request as SaveBeginRequest;
    assert.equal(request.registrationId, 'C'); assert.equal(request.baseVersion, after.baseVersion);
    return { draft, after, calls: h.calls };
  },
  async 'cancel-while-authorized-verification-read-is-in-flight' () {
    const h = harness(); await h.open(); h.mode('unexecuted');
    h.session.buffers.apply('doc', { changes: { from: 0, insert: 'draft ' } }); await h.session.save('doc');
    const attempt = [...h.attempts.values()][0]; h.setDisk(attempt.bytes); const before = h.projection();
    const hold = h.holdRead(), confirmation = h.session.confirmSaveByDisk('doc'); await hold.started.promise;
    assert.equal((await h.session.cancelSave('doc'))?.status, 'aborted');
    hold.release.resolve(); assert.equal(await confirmation, null); await h.session.flushOwnership();
    const after = h.projection(); assert.equal(after.text, before.text); assert.equal(after.baseVersion, before.baseVersion); assert.equal(after.dirty, true); assert.equal(after.reserved, false);
    assert.equal(h.outcomes.filter(outcome => outcome.status === 'committed').length, 0);
    assert.equal([...h.baselines.keys()].length, 1); return { before, after, calls: h.calls, outcomes: h.outcomes };
  },
  async 'same-size-different-bytes-despite-matching-advertised-digest' () {
    const h = harness(); await h.open(); h.mode('unexecuted');
    h.session.buffers.apply('doc', { changes: { from: 0, insert: 'draft ' } }); await h.session.save('doc');
    const attempt = [...h.attempts.values()][0], different = attempt.bytes.slice(); different[0] ^= 1;
    h.setDisk(different); h.spoof(attempt.request.sha256); const before = h.projection();
    assert.equal((await h.session.confirmSaveByDisk('doc'))?.status, 'uncertain'); await h.session.flushOwnership();
    const after = h.projection(); assert.deepEqual(after, before); assert.equal(h.outcomes.filter(outcome => outcome.status === 'committed').length, 0);
    assert.equal([...h.baselines.keys()].length, 1); return { before, after, calls: h.calls };
  },
  async 'confirmed-ACK-survives-old-baseline-cleanup-failure' () {
    const h = harness(); await h.open(); h.session.buffers.apply('doc', { changes: { from: 0, insert: 'draft ' } }); await h.session.save('doc');
    h.failRelease(); const confirmed = await h.session.confirmSaveByDisk('doc'); await h.session.flushOwnership();
    assert.equal(confirmed?.status, 'committed'); assert.equal(h.projection().reserved, false); assert.equal(h.projection().dirty, false);
    assert.equal(h.diagnostics.length, 1); assert.ok(h.baselines.has(h.projection().baseVersion));
    return { after: h.projection(), calls: h.calls, diagnostics: h.diagnostics };
  },
};
const before = await fingerprints(), results: unknown[] = [];
let failed = false;
for (const [name, execute] of Object.entries(cases)) {
  try { const detail = await execute(); results.push({ name, status: 'passed', detail }); console.log(name, 'passed'); }
  catch (cause) { failed = true; results.push({ name, status: 'failed', error: String(cause) }); console.log(name, String(cause)); }
}
const after = await fingerprints(), changed = Object.keys(before).filter(name => before[name] !== after[name]);
await writeFile(new URL('disk-confirm-result.json', base), JSON.stringify({ executedAt: new Date().toISOString(), scope: 'independent real TextSession/SaveCoordinator/BufferStore; controlled ownership-aware native client; not actual file IPC', before, after, changed, results }, null, 2) + '\n');
if (failed || changed.length) process.exitCode = 1;
