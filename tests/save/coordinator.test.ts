import { describe, expect, it, vi } from 'vitest';
import { BufferStore, EDITOR_LIMITS } from '../../src/editor/buffers';
import { SaveCoordinator } from '../../src/app/save-coordinator';
import type { SaveBeginRequest, SaveResult } from '../../src/native/text-client';
import { deferred, ticks } from '../domain/helpers';

const bytes = (value: string) => new TextEncoder().encode(value);
const hash = async (value: Uint8Array) => Array.from(value).join('-');
const identity = (request: SaveBeginRequest) => ({ documentId: request.documentId, saveOperationId: request.saveOperationId });
const committed = (request: SaveBeginRequest): SaveResult => ({ ...identity(request), status: 'committed',
  bufferRevision: request.bufferRevision, baseVersion: `saved-${request.saveOperationId}`, sha256: request.sha256, durabilityWarning: null });

function harness(limits = EDITOR_LIMITS) {
  const buffers = new BufferStore(limits);
  for (const id of ['a', 'b']) buffers.open({ documentId: id, bytes: bytes('old'), writable: true, baseVersion: `base-${id}` });
  const requests: SaveBeginRequest[] = [];
  const byToken = new Map<string, SaveBeginRequest>();
  const client = {
    beginSave: vi.fn(async (request: SaveBeginRequest): Promise<SaveResult> => {
      requests.push(request); const token = `token-${request.saveOperationId}`; byToken.set(token, request);
      return { ...identity(request), status: 'pending', saveToken: token, receivedBytes: 0 };
    }),
    writeSaveChunk: vi.fn(async (token: string, offset: number, content: Uint8Array): Promise<SaveResult> => ({
      ...identity(byToken.get(token)!), status: 'pending', saveToken: token, receivedBytes: offset + content.length,
    })),
    commitSave: vi.fn(async (token: string): Promise<SaveResult> => committed(byToken.get(token)!)),
    abortSave: vi.fn(async (token: string): Promise<SaveResult> => ({ ...identity(byToken.get(token)!), status: 'aborted' })),
    querySave: vi.fn(async (binding: { documentId: string }, saveOperationId: string, _endUnconfirmed?: true): Promise<SaveResult> => ({
      status: 'unknown', documentId: binding.documentId, saveOperationId,
    })),
  };
  const onOutcome = vi.fn();
  let sequence = 0;
  const coordinator = new SaveCoordinator({ buffers, client, onOutcome, hash, operationId: () => `op-${++sequence}`,
    bindingFor: documentId => ({ documentId, registrationId: `owner-${documentId}` }) });
  const edit = (id: string, content: string) => buffers.apply(id, { changes: { from: 0, to: buffers.get(id).state.doc.length, insert: content } });
  return { buffers, requests, byToken, client, onOutcome, coordinator, edit };
}

describe('per-document save coordination', () => {
  it('does not write a clean document and saves exact bytes for a dirty one', async () => {
    const h = harness();
    expect(await h.coordinator.save('a')).toEqual({ status: 'clean', documentId: 'a' });
    expect(h.client.beginSave).not.toHaveBeenCalled();
    h.edit('a', '中文\nnext');
    expect(await h.coordinator.save('a')).toMatchObject({ status: 'committed', documentId: 'a' });
    expect(h.client.writeSaveChunk.mock.calls[0][2]).toEqual(bytes('中文\nnext'));
    expect(h.buffers.get('a')).toMatchObject({ dirty: false, baseVersion: 'saved-op-1' });
    expect(h.coordinator.isSaving('a')).toBe(false);
  });

  it('confirms only the captured snapshot when new input arrives while committing', async () => {
    const h = harness(), reply = deferred<SaveResult>();
    h.client.commitSave.mockImplementationOnce(() => reply.promise);
    h.edit('a', 'first'); const task = h.coordinator.save('a'); await ticks();
    expect(h.client.commitSave).toHaveBeenCalledTimes(1);
    h.edit('a', 'new input'); reply.resolve(committed(h.requests[0]));
    expect(await task).toMatchObject({ status: 'committed' });
    expect(h.buffers.get('a').state.doc.toString()).toBe('new input');
    expect(h.buffers.get('a').dirty).toBe(true);
    expect(h.requests).toHaveLength(1);
  });

  it('coalesces repeated save commands into a serial save of the latest dirty snapshot', async () => {
    const h = harness(), reply = deferred<SaveResult>();
    h.client.commitSave.mockImplementationOnce(() => reply.promise);
    h.edit('a', 'first'); const first = h.coordinator.save('a'); await ticks();
    h.edit('a', 'second'); const second = h.coordinator.save('a');
    expect(second).toBe(first); expect(h.requests).toHaveLength(1);
    reply.resolve(committed(h.requests[0]));
    expect(await second).toMatchObject({ status: 'committed', saveOperationId: 'op-2' });
    expect(h.requests[1]).toMatchObject({ baseVersion: 'saved-op-1', sha256: await hash(bytes('second')) });
    expect(h.buffers.get('a').dirty).toBe(false);
  });

  it('keeps another document independent when one save waits', async () => {
    const h = harness(), reply = deferred<SaveResult>();
    h.client.commitSave.mockImplementationOnce(() => reply.promise);
    h.edit('a', 'A'); const pending = h.coordinator.save('a'); await ticks();
    h.edit('b', 'B'); expect(await h.coordinator.save('b')).toMatchObject({ status: 'committed', documentId: 'b' });
    expect(h.buffers.get('a').dirty).toBe(true); expect(h.buffers.get('b').dirty).toBe(false);
    reply.resolve(committed(h.requests[0])); await pending;
  });

  it('preserves source and releases only the capture when native returns a conflict', async () => {
    const h = harness(); h.edit('a', 'draft');
    h.client.beginSave.mockImplementationOnce(async request => {
      h.requests.push(request);
      return { ...identity(request), status: 'conflict', conflictToken: 'grant', disk: { size: 3, modifiedNs: '2', sha256: 'external' } };
    });
    expect(await h.coordinator.save('a')).toMatchObject({ status: 'conflict', conflictToken: 'grant' });
    expect(h.buffers.get('a')).toMatchObject({ dirty: true, baseVersion: 'base-a' });
    h.buffers.undo('a'); expect(h.buffers.releaseClean('a')).toBe(true);
  });

  it('queries after a lost commit reply and accepts the confirmed committed result', async () => {
    const h = harness(); h.edit('a', 'saved');
    h.client.commitSave.mockRejectedValueOnce(new Error('lost reply'));
    h.client.querySave.mockImplementationOnce(async () => committed(h.requests[0]));
    expect(await h.coordinator.save('a')).toMatchObject({ status: 'committed' });
    expect(h.buffers.get('a').dirty).toBe(false);
    expect(h.client.beginSave).toHaveBeenCalledTimes(1);
  });

  it('holds unknown-result reservations and refuses a new write until reconciliation', async () => {
    const h = harness({ ...EDITOR_LIMITS, dirtyBytes: 10 }); h.edit('a', 'saved');
    h.client.commitSave.mockRejectedValueOnce(new Error('lost reply'));
    expect(await h.coordinator.save('a')).toMatchObject({ status: 'uncertain' });
    h.buffers.undo('a'); expect(h.buffers.dirtyBytes).toBe(0); expect(h.buffers.dirtyBudgetBytes).toBe(3);
    expect(h.edit('b', '12345678')).toEqual({ accepted: false, reason: 'DIRTY_LIMIT' });
    expect(await h.coordinator.save('a')).toMatchObject({ status: 'uncertain' });
    expect(h.client.beginSave).toHaveBeenCalledTimes(1);
    h.client.querySave.mockImplementationOnce(async () => committed(h.requests[0]));
    expect(await h.coordinator.reconcile('a')).toMatchObject({ status: 'committed' });
    expect(h.buffers.get('a').dirty).toBe(true); // Current "old" differs from the confirmed "saved".
  });

  it('can cancel a pending result discovered after the begin acknowledgement was lost', async () => {
    const h = harness(); h.edit('a', 'draft');
    h.client.beginSave.mockImplementationOnce(async request => {
      h.requests.push(request); h.byToken.set('retained-token', request); throw new Error('lost begin reply');
    });
    h.client.querySave.mockImplementationOnce(async () => ({ ...identity(h.requests[0]), status: 'pending', saveToken: 'retained-token', receivedBytes: 0 }));
    expect(await h.coordinator.save('a')).toMatchObject({ status: 'uncertain' });
    expect(await h.coordinator.cancel('a')).toMatchObject({ status: 'aborted' });
    expect(h.client.abortSave).toHaveBeenCalledWith('retained-token');
    h.buffers.undo('a'); expect(h.buffers.releaseClean('a')).toBe(true);
  });

  it('does not confirm another document, revision or content digest', async () => {
    const h = harness(); h.edit('a', 'draft');
    h.client.commitSave.mockImplementationOnce(async () => ({ ...committed(h.requests[0]), documentId: 'b' }));
    expect(await h.coordinator.save('a')).toMatchObject({ status: 'uncertain' });
    expect(h.buffers.get('a').dirty).toBe(true); expect(h.coordinator.hasUncertainResult('a')).toBe(true);
  });

  it('accepts a native conflict even when the disk digest matches the draft', async () => {
    const h = harness(); h.edit('a', 'draft'); h.client.commitSave.mockRejectedValueOnce(new Error('lost reply'));
    await h.coordinator.save('a');
    h.client.querySave.mockImplementationOnce(async () => ({ ...identity(h.requests[0]), status: 'conflict',
      conflictToken: 'external', disk: { size: 5, modifiedNs: '2', sha256: h.requests[0].sha256 } }));
    expect(await h.coordinator.reconcile('a')).toMatchObject({ status: 'conflict', conflictToken: 'external' });
    expect(h.buffers.get('a')).toMatchObject({ dirty: true, baseVersion: 'base-a' });
    expect(h.buffers.hasPendingSave('a')).toBe(false);
  });

  it('keeps saved state correct when a presentation callback fails', async () => {
    const h = harness(); h.onOutcome.mockImplementation(() => { throw new Error('render failure'); }); h.edit('a', 'draft');
    expect(await h.coordinator.save('a')).toMatchObject({ status: 'committed' });
    expect(h.buffers.get('a').dirty).toBe(false); expect(h.coordinator.hasUncertainResult('a')).toBe(false);
  });

  it('coalesces simultaneous reconciliation and confirms the same snapshot only once', async () => {
    const h = harness(); h.edit('a', 'draft'); h.client.commitSave.mockRejectedValueOnce(new Error('lost reply'));
    await h.coordinator.save('a'); h.client.querySave.mockClear();
    const reply = deferred<SaveResult>(); h.client.querySave.mockImplementation(() => reply.promise);
    const one = h.coordinator.reconcile('a'), two = h.coordinator.reconcile('a'); await ticks();
    expect(h.client.querySave).toHaveBeenCalledTimes(1);
    reply.resolve(committed(h.requests[0]));
    expect(await one).toMatchObject({ status: 'committed' }); expect(await two).toMatchObject({ status: 'committed' });
    expect(h.coordinator.hasUncertainResult('a')).toBe(false);
    h.edit('a', 'next'); expect(await h.coordinator.save('a')).toMatchObject({ status: 'committed', saveOperationId: 'op-2' });
  });

  it('does not resurrect an aborted attempt when an older pending query arrives', async () => {
    const h = harness(); h.edit('a', 'draft'); h.client.commitSave.mockRejectedValueOnce(new Error('lost reply'));
    await h.coordinator.save('a');
    const stale = deferred<SaveResult>(); h.client.querySave.mockImplementationOnce(() => stale.promise);
    const query = h.coordinator.reconcile('a'); await ticks();
    expect(await h.coordinator.cancel('a')).toMatchObject({ status: 'aborted' });
    expect(h.coordinator.isSaving('a')).toBe(false); expect(h.coordinator.hasUncertainResult('a')).toBe(false);
    // A newer save may already have completed before the old query is delivered.
    expect(await h.coordinator.save('a')).toMatchObject({ status: 'committed', saveOperationId: 'op-2' });
    stale.resolve({ ...identity(h.requests[0]), status: 'pending', saveToken: 'token-op-1', receivedBytes: 0 });
    expect(await query).toMatchObject({ status: 'aborted', saveOperationId: 'op-1' });
    expect(h.coordinator.hasUncertainResult('a')).toBe(false); expect(h.buffers.get('a').baseVersion).toBe('saved-op-2');
  });

  it('does not leak a capture when an operation factory fails before native IO', async () => {
    const h = harness(); h.edit('a', 'draft');
    const coordinator = new SaveCoordinator({ buffers: h.buffers, client: h.client, hash,
      bindingFor: documentId => ({ documentId, registrationId: 'owner' }),
      operationId: () => { throw new Error('unavailable'); } });
    expect(await coordinator.save('a')).toMatchObject({ status: 'failed', error: { code: 'SAVE_PREPARE_FAILED' } });
    expect(h.client.beginSave).not.toHaveBeenCalled();
    h.buffers.undo('a'); expect(h.buffers.dirtyBudgetBytes).toBe(0); expect(h.buffers.releaseClean('a')).toBe(true);
  });

  it('can end an operation by its original binding when the begin token never arrived', async () => {
    const h = harness(); h.edit('a', 'draft'); h.client.beginSave.mockRejectedValueOnce(new Error('lost begin'));
    expect(await h.coordinator.save('a')).toMatchObject({ status: 'uncertain' });
    h.client.querySave.mockImplementationOnce(async (binding, operationId) => ({
      documentId: binding.documentId, saveOperationId: operationId, status: 'unconfirmed',
    }));
    expect(await h.coordinator.cancel('a')).toMatchObject({ status: 'unconfirmed' });
    expect(h.client.querySave).toHaveBeenLastCalledWith({ documentId: 'a', registrationId: 'owner-a' }, 'op-1', true);
    expect(h.buffers.get('a')).toMatchObject({ dirty: true, baseVersion: 'base-a' });
    expect(h.buffers.hasPendingSave('a')).toBe(false);
    expect(await h.coordinator.save('a')).toMatchObject({ status: 'committed', saveOperationId: 'op-2' });
  });

  it('can end an unresolved operation after the save token expires', async () => {
    const h = harness(); h.edit('a', 'draft'); h.client.commitSave.mockRejectedValueOnce(new Error('lost commit'));
    expect(await h.coordinator.save('a')).toMatchObject({ status: 'uncertain' });
    h.client.abortSave.mockRejectedValueOnce(new Error('TOKEN_EXPIRED'));
    h.client.querySave.mockImplementationOnce(async (binding, operationId) => ({
      documentId: binding.documentId, saveOperationId: operationId, status: 'unconfirmed',
    }));
    expect(await h.coordinator.cancel('a')).toMatchObject({ status: 'unconfirmed' });
    expect(h.client.querySave).toHaveBeenLastCalledWith({ documentId: 'a', registrationId: 'owner-a' }, 'op-1', true);
    expect(h.buffers.get('a')).toMatchObject({ dirty: true, baseVersion: 'base-a' });
    expect(h.buffers.hasPendingSave('a')).toBe(false);
  });
});
