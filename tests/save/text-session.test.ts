import { describe, expect, it, vi } from 'vitest';
import { LeaveCoordinator } from '../../src/app/leave-coordinator';
import { TextSession } from '../../src/app/text-session';
import type { DocumentEntry } from '../../src/domain/document';
import type { DocumentBinding, SaveBeginRequest, SaveResult, TextNativeClient, TextReadLease } from '../../src/native/text-client';
import { entry, deferred, ticks } from '../domain/helpers';

const bytes = (text: string) => new TextEncoder().encode(text);
function committedReceipt(request: SaveBeginRequest, baseVersion: string): SaveResult {
  return { status: 'committed', documentId: request.documentId, saveOperationId: request.saveOperationId,
    bufferRevision: request.bufferRevision, baseVersion, sha256: request.sha256, durabilityWarning: null };
}

function setup() {
  const entries = new Map<string, DocumentEntry>();
  for (const id of ['a', 'b', 'c', 'd', 'e']) entries.set(id, { ...entry(id), kind: 'text', language: null, registrationId: `owner-${id}` });
  let read = 0;
  const requests = new Map<string, SaveBeginRequest>();
  const client = {
    readTextSnapshot: vi.fn(async (binding: DocumentBinding, generation: number): Promise<{ bytes: Uint8Array; lease: TextReadLease }> => ({
      bytes: bytes('disk\r\n文'), lease: { documentId: binding.documentId, generation, readToken: 'read',
        sizeBytes: 9, writable: true, baseVersion: `base-${++read}`, disk: { size: 9, modifiedNs: '1', sha256: '0'.repeat(64) } },
    })),
    transferBaseline: vi.fn(async () => {}), releaseBaseline: vi.fn(async () => {}),
    beginSave: vi.fn(async (request: SaveBeginRequest): Promise<SaveResult> => {
      requests.set(request.saveOperationId, request);
      return { status: 'pending', documentId: request.documentId, saveOperationId: request.saveOperationId,
        saveToken: request.saveOperationId, receivedBytes: 0 };
    }),
    writeSaveChunk: vi.fn(async (token: string, offset: number, body: Uint8Array): Promise<SaveResult> => ({
      status: 'pending', documentId: requests.get(token)!.documentId, saveOperationId: token,
      saveToken: token, receivedBytes: offset + body.length,
    })),
    commitSave: vi.fn(async (token: string) => committedReceipt(requests.get(token)!, 'committed-base')),
    querySave: vi.fn(), abortSave: vi.fn(),
  };
  const diagnose = vi.fn(), outcomes = vi.fn();
  const session = new TextSession({ client: client as unknown as TextNativeClient,
    entryFor: id => entries.get(id), diagnose, onOutcome: outcomes });
  const ensure = (id = 'a') => session.ensure(entries.get(id)!, 1);
  return { session, client, entries, ensure, diagnose, outcomes };
}

function leaveWithSession(session: TextSession) {
  const reconcile = vi.spyOn(session, 'reconcile');
  const decide = vi.fn(async () => 'discard' as const);
  const commit = vi.fn(() => true as const);
  const leave = new LeaveCoordinator({
    buffers: session.buffers,
    saves: { reconcile: id => session.reconcile(id), save: id => session.save(id), end: id => session.cancelSave(id) },
    decide, commit, onClosed: previous => session.closed(previous),
  });
  const close = (intentId: string) => leave.run({ intentId, kind: 'close-window', targetDocumentIds: ['a'] });
  return { close, reload: () => leave.confirmReloadDiscard('a'), reconcile, decide, commit };
}

function stoppingReceipt(status: 'failed' | 'aborted' | 'conflict', operationId: string): SaveResult {
  const identity = { documentId: 'a', saveOperationId: operationId };
  if (status === 'failed') return { ...identity, status, error: {
    code: 'SAVE_REPLACE_FAILED', scope: 'document', messageKey: 'error.save_replace_failed', retryable: true, operationId,
  } };
  if (status === 'conflict') return { ...identity, status, conflictToken: 'external',
    disk: { size: 5, modifiedNs: '2', sha256: 'a'.repeat(64) } };
  return { ...identity, status };
}

async function savingDuringTransfer() {
  const h = setup();
  await h.ensure();
  const flow = leaveWithSession(h.session), transfer = deferred<void>(), receipt = deferred<SaveResult>();
  h.client.transferBaseline.mockReturnValueOnce(transfer.promise);
  h.client.commitSave.mockReturnValueOnce(receipt.promise);
  h.entries.set('a', { ...h.entries.get('a')!, registrationId: 'new-owner' });
  h.session.buffers.apply('a', { changes: { from: 0, insert: 'draft ' } });
  const saving = h.session.save('a');
  await vi.waitFor(() => expect(h.client.transferBaseline).toHaveBeenCalledOnce());
  expect(h.session.saves.isSaving('a')).toBe(false);
  return { ...h, flow, transfer, receipt, saving };
}

describe('leave waiting for a real text save', () => {
  describe.each(['close', 'reload'] as const)('%s', action => {
    it.each(['failed', 'aborted', 'conflict'] as const)('blocks on %s, then allows an independent request', async status => {
      const h = setup(); await h.ensure();
      const flow = leaveWithSession(h.session), receipt = deferred<SaveResult>();
      h.client.commitSave.mockReturnValueOnce(receipt.promise);
      h.session.buffers.apply('a', { changes: { from: 0, insert: 'draft ' } });
      const saving = h.session.save('a');
      await vi.waitFor(() => expect(h.client.commitSave).toHaveBeenCalledTimes(1));
      const leaving = action === 'close' ? flow.close('first') : flow.reload();
      await vi.waitFor(() => expect(flow.reconcile).toHaveBeenCalledWith('a'));
      expect(h.session.buffers.hasPendingSave('a')).toBe(true);
      expect(h.session.buffers.undo('a').accepted).toBe(true);
      expect(h.session.buffers.get('a').dirty).toBe(false);
      const [operationId] = h.client.commitSave.mock.calls[0];
      const result = stoppingReceipt(status, operationId);
      receipt.resolve(result);
      await expect(saving).resolves.toEqual(result);
      if (action === 'close') {
        await expect(leaving).resolves.toMatchObject({ status: 'blocked', reason: 'SAVE_FAILED', documentId: 'a', cause: result });
      } else await expect(leaving).resolves.toBeNull();
      expect(flow.commit).not.toHaveBeenCalled();
      expect(flow.decide).not.toHaveBeenCalled();
      expect(h.session.buffers.redo('a').accepted).toBe(true);
      expect(h.session.buffers.get('a').state.doc.toString()).toBe('draft disk\n文');
      h.session.buffers.undo('a');
      if (action === 'close') await expect(flow.close('independent')).resolves.toMatchObject({ status: 'completed' });
      else await expect(flow.reload()).resolves.toMatchObject({ documentId: 'a', baseVersion: 'base-1' });
      expect(h.client.querySave).not.toHaveBeenCalled();
    });

    it.each(['failed', 'aborted', 'conflict'] as const)('keeps the first queued save receipt on %s when the second is clean', async status => {
      const h = await savingDuringTransfer();
      const second = h.session.save('a');
      const leaving = action === 'close' ? h.flow.close('first') : h.flow.reload();
      await vi.waitFor(() => expect(h.flow.reconcile).toHaveBeenCalledWith('a'));
      h.transfer.resolve();
      await vi.waitFor(() => expect(h.client.commitSave).toHaveBeenCalledOnce());
      expect(h.session.buffers.undo('a').accepted).toBe(true);
      expect(h.session.buffers.get('a').dirty).toBe(false);

      const [operationId] = h.client.commitSave.mock.calls[0];
      const result = stoppingReceipt(status, operationId);
      h.receipt.resolve(result);
      await expect(h.saving).resolves.toEqual(result);
      await expect(second).resolves.toEqual({ documentId: 'a', status: 'clean' });
      if (action === 'close') {
        await expect(leaving).resolves.toMatchObject({ status: 'blocked', reason: 'SAVE_FAILED', documentId: 'a', cause: result });
      } else await expect(leaving).resolves.toBeNull();
      expect(h.flow.commit).not.toHaveBeenCalled();
      expect(h.flow.decide).not.toHaveBeenCalled();
      expect(h.client.beginSave).toHaveBeenCalledOnce();
      expect(h.session.buffers.redo('a').accepted).toBe(true);
      expect(h.session.buffers.get('a').state.doc.toString()).toBe('draft disk\n文');
      h.session.buffers.undo('a');
      if (action === 'close') await expect(h.flow.close('independent')).resolves.toMatchObject({ status: 'completed' });
      else await expect(h.flow.reload()).resolves.toMatchObject({ documentId: 'a', baseVersion: 'base-1' });
      expect(h.client.querySave).not.toHaveBeenCalled();
    });

    it('continues after both queued saves commit in order', async () => {
      const h = await savingDuringTransfer();
      const nextReceipt = deferred<SaveResult>();
      h.client.commitSave.mockReturnValueOnce(nextReceipt.promise);
      const second = h.session.save('a');
      const leaving = action === 'close' ? h.flow.close('queued-saves') : h.flow.reload();
      const finished = vi.fn();
      void leaving.then(finished, finished);
      await vi.waitFor(() => expect(h.flow.reconcile).toHaveBeenCalledWith('a'));
      h.transfer.resolve();
      await vi.waitFor(() => expect(h.client.commitSave).toHaveBeenCalledOnce());
      h.session.buffers.apply('a', { changes: { from: 0, insert: 'newer ' } });
      h.receipt.resolve(committedReceipt(h.client.beginSave.mock.calls[0][0], 'saved-first'));
      await expect(h.saving).resolves.toMatchObject({ status: 'committed', baseVersion: 'saved-first' });

      await vi.waitFor(() => expect(h.client.commitSave).toHaveBeenCalledTimes(2));
      const nextRequest = h.client.beginSave.mock.calls[1][0];
      expect(nextRequest.baseVersion).toBe('saved-first');
      expect(h.client.writeSaveChunk.mock.calls.map(([, , body]) => body)).toEqual([
        bytes('draft disk\r\n文'), bytes('newer draft disk\r\n文'),
      ]);
      expect(finished).not.toHaveBeenCalled();
      nextReceipt.resolve(committedReceipt(nextRequest, 'saved-second'));
      await expect(second).resolves.toMatchObject({ status: 'committed', baseVersion: 'saved-second' });
      if (action === 'close') await expect(leaving).resolves.toMatchObject({ status: 'completed' });
      else await expect(leaving).resolves.toMatchObject({ documentId: 'a', baseVersion: 'saved-second' });
      expect(h.flow.decide).not.toHaveBeenCalled();
      expect(h.client.querySave).not.toHaveBeenCalled();
    });
  });

  it('waits for a save already queued behind registration transfer', async () => {
    const h = await savingDuringTransfer();
    const closing = h.flow.close('queued-save');
    await vi.waitFor(() => expect(h.flow.reconcile).toHaveBeenCalledWith('a'));
    h.transfer.resolve();
    await vi.waitFor(() => expect(h.client.commitSave).toHaveBeenCalledTimes(1));
    h.session.buffers.undo('a');
    const [operationId] = h.client.commitSave.mock.calls[0];
    const result = stoppingReceipt('failed', operationId);
    h.receipt.resolve(result);
    await expect(h.saving).resolves.toEqual(result);
    await expect(closing).resolves.toMatchObject({ status: 'blocked', reason: 'SAVE_FAILED', cause: result });
    expect(h.session.buffers.redo('a').accepted).toBe(true);
  });

  it('waits only for the remaining save when close starts after the first settles', async () => {
    const h = await savingDuringTransfer();
    const nextReceipt = deferred<SaveResult>();
    h.client.commitSave.mockReturnValueOnce(nextReceipt.promise);
    const second = h.session.save('a');
    h.transfer.resolve();
    await vi.waitFor(() => expect(h.client.commitSave).toHaveBeenCalledOnce());
    const [operationId] = h.client.commitSave.mock.calls[0];
    h.receipt.resolve(stoppingReceipt('failed', operationId));
    await expect(h.saving).resolves.toMatchObject({ status: 'failed' });
    await vi.waitFor(() => expect(h.client.commitSave).toHaveBeenCalledTimes(2));

    const closing = h.flow.close('second-save');
    await vi.waitFor(() => expect(h.flow.reconcile).toHaveBeenCalledWith('a'));
    expect(h.flow.commit).not.toHaveBeenCalled();
    nextReceipt.resolve(committedReceipt(h.client.beginSave.mock.calls[1][0], 'saved-second'));
    await expect(second).resolves.toMatchObject({ status: 'committed' });
    await expect(closing).resolves.toMatchObject({ status: 'completed' });
    expect(h.flow.decide).not.toHaveBeenCalled();
  });
});

describe('native text session ownership', () => {
  it('reuses a dirty buffer and transfers its original baseline on repeated registration', async () => {
    const h = setup(); await h.ensure();
    h.session.buffers.apply('a', { changes: { from: 0, insert: 'draft ' } });
    const original = h.session.buffers.get('a');
    const newer = { ...h.entries.get('a')!, registrationId: 'new-owner', fingerprint: { size: 999, modifiedMs: 123 } };
    h.entries.set('a', newer); await h.session.ensure(newer, 2);
    expect(h.client.readTextSnapshot).toHaveBeenCalledTimes(1);
    expect(h.session.buffers.get('a')).toBe(original);
    expect(h.session.buffers.get('a')).toMatchObject({ dirty: true, baseVersion: 'base-1' });
    expect(h.client.transferBaseline).toHaveBeenCalledWith({ documentId: 'a', registrationId: 'new-owner' }, 'owner-a', 'base-1');
  });

  it('does not adopt an ownership transfer that failed', async () => {
    const h = setup(); await h.ensure();
    h.entries.set('a', { ...h.entries.get('a')!, registrationId: 'new-owner' });
    h.client.transferBaseline.mockRejectedValueOnce(new Error('transfer failed'));
    await expect(h.session.adopt(h.entries.get('a')!)).rejects.toThrow('transfer failed');
    await h.session.adopt(h.entries.get('a')!);
    expect(h.client.transferBaseline).toHaveBeenCalledTimes(2);
    expect(h.client.transferBaseline.mock.calls[1]).toEqual([{ documentId: 'a', registrationId: 'new-owner' }, 'owner-a', 'base-1']);
  });

  it('reclaims an invalid disk snapshot without creating a partial buffer', async () => {
    const h = setup();
    h.client.readTextSnapshot.mockImplementationOnce(async (binding, generation) => ({ bytes: new Uint8Array([0xff]),
      lease: { documentId: binding.documentId, generation, readToken: 'read', sizeBytes: 1,
        writable: true, baseVersion: 'bad', disk: { size: 1, modifiedNs: '1', sha256: '0'.repeat(64) } } }));
    await expect(h.ensure()).rejects.toThrow();
    await h.session.flushOwnership();
    expect(h.session.buffers.has('a')).toBe(false);
    expect(h.client.releaseBaseline).toHaveBeenCalledWith({ documentId: 'a', registrationId: 'owner-a' }, 'bad');
  });

  it('rejects a late load after registration changes and releases its retained baseline', async () => {
    const h = setup(), gate = deferred<void>();
    const read = h.client.readTextSnapshot.getMockImplementation()!;
    h.client.readTextSnapshot.mockImplementationOnce(async (binding, generation) => { await gate.promise; return read(binding, generation); });
    const pending = h.ensure(); await ticks();
    h.entries.set('a', { ...h.entries.get('a')!, registrationId: 'new-owner' }); gate.resolve();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await h.session.flushOwnership();
    expect(h.session.buffers.has('a')).toBe(false);
    expect(h.client.releaseBaseline).toHaveBeenCalledTimes(1);
  });

  it('keeps old text during reload preparation and releases only the unused candidate', async () => {
    const h = setup(); await h.ensure();
    h.session.buffers.apply('a', { changes: { from: 0, insert: 'draft ' } });
    const old = h.session.buffers.get('a'), input = await h.session.prepareReload('a', 2);
    expect(h.session.buffers.get('a')).toBe(old);
    h.session.releasePrepared(input); h.session.releasePrepared(input); await h.session.flushOwnership();
    expect(h.client.releaseBaseline.mock.calls).toEqual([[{ documentId: 'a', registrationId: 'owner-a' }, 'base-2']]);
    expect(h.session.buffers.get('a').dirty).toBe(true);
  });

  it('adopts a successfully replaced baseline and releases the prior owner exactly once', async () => {
    const h = setup(); await h.ensure();
    const version = h.session.buffers.captureVersion('a'), input = await h.session.prepareReload('a', 2);
    const candidate = h.session.buffers.prepareFromDisk(input);
    expect(h.session.buffers.replaceFromDisk(candidate, { expected: version }).accepted).toBe(true);
    h.session.replaced(version, input); await h.session.flushOwnership();
    expect(h.client.releaseBaseline.mock.calls).toEqual([[{ documentId: 'a', registrationId: 'owner-a' }, 'base-1']]);
    h.entries.set('a', { ...h.entries.get('a')!, registrationId: 'new-owner' }); await h.session.adopt(h.entries.get('a')!);
    expect(h.client.transferBaseline).toHaveBeenLastCalledWith({ documentId: 'a', registrationId: 'new-owner' }, 'owner-a', 'base-2');
  });

  it('transfers the confirmed saved baseline and sends byte-exact mixed EOL content', async () => {
    const h = setup(); await h.ensure();
    h.session.buffers.apply('a', { changes: { from: 0, insert: 'new ' } });
    expect(await h.session.save('a')).toMatchObject({ status: 'committed' });
    expect(h.client.writeSaveChunk.mock.calls[0][2]).toEqual(bytes('new disk\r\n文'));
    h.entries.set('a', { ...h.entries.get('a')!, registrationId: 'new-owner' }); await h.session.adopt(h.entries.get('a')!);
    expect(h.client.transferBaseline).toHaveBeenLastCalledWith({ documentId: 'a', registrationId: 'new-owner' }, 'owner-a', 'committed-base');
  });

  it('evicts only eligible clean buffers and releases their corresponding native baselines', async () => {
    const h = setup(); for (const id of ['a', 'b', 'c', 'd', 'e']) await h.ensure(id);
    h.session.buffers.apply('a', { changes: { from: 0, insert: 'dirty' } });
    const release = h.session.buffers.retain('b');
    h.session.evictClean(['e'], 0); await h.session.flushOwnership();
    expect(h.session.buffers.list()).toEqual(['a', 'b', 'e']);
    expect(h.client.releaseBaseline.mock.calls).toEqual([
      [{ documentId: 'c', registrationId: 'owner-c' }, 'base-3'], [{ documentId: 'd', registrationId: 'owner-d' }, 'base-4'],
    ]); release();
  });

  it('preserves a buffer whose native ownership transfer has committed but not acknowledged', async () => {
    const h = setup(); await h.ensure();
    const gate = deferred<void>(); h.client.transferBaseline.mockImplementationOnce(() => gate.promise);
    h.entries.set('a', { ...h.entries.get('a')!, registrationId: 'new-owner' });
    const ensuring = h.session.ensure(h.entries.get('a')!, 2); await ticks();
    expect(h.client.transferBaseline).toHaveBeenCalledOnce();
    h.session.evictClean([], 0);
    expect(h.session.buffers.has('a')).toBe(true); expect(h.client.releaseBaseline).not.toHaveBeenCalled();
    gate.resolve(); await ensuring; await h.session.flushOwnership();
    expect(h.session.buffers.has('a')).toBe(true);
    h.session.evictClean([], 0); await h.session.flushOwnership();
    expect(h.client.releaseBaseline.mock.calls).toEqual([[{ documentId: 'a', registrationId: 'new-owner' }, 'base-1']]);
  });

  it('preserves the actual access order while counting clean eviction candidates', async () => {
    const h = setup(); for (const id of ['a', 'b', 'c', 'd', 'e']) await h.ensure(id);
    h.session.buffers.get('a'); h.session.evictClean([], 3); await h.session.flushOwnership();
    expect(h.session.buffers.list()).toEqual(['a', 'd', 'e']);
    expect(h.client.releaseBaseline.mock.calls).toEqual([
      [{ documentId: 'b', registrationId: 'owner-b' }, 'base-2'], [{ documentId: 'c', registrationId: 'owner-c' }, 'base-3'],
    ]);
  });

  it('checks the native receipt before a retry, then transfers and saves newer input', async () => {
    const h = setup(); await h.ensure();
    h.session.buffers.apply('a', { changes: { from: 0, insert: 'saved ' } });
    h.client.commitSave.mockRejectedValueOnce(new Error('lost committed reply'));
    const pending = await h.session.save('a'); expect(pending.status).toBe('uncertain');
    const request = h.client.beginSave.mock.calls[0][0];
    h.session.buffers.apply('a', { changes: { from: 0, insert: 'newer ' } });
    h.entries.set('a', { ...h.entries.get('a')!, registrationId: 'current-reader' });
    h.client.querySave.mockResolvedValueOnce({ status: 'committed', documentId: 'a', saveOperationId: request.saveOperationId,
      bufferRevision: request.bufferRevision, baseVersion: 'verified-base', diskRevision: 'verified-disk', sha256: request.sha256, durabilityWarning: null });
    expect(await h.session.save('a')).toMatchObject({ status: 'committed' });
    expect(h.client.querySave).toHaveBeenLastCalledWith({ documentId: 'a', registrationId: 'owner-a' }, request.saveOperationId);
    expect(h.client.transferBaseline).toHaveBeenCalledExactlyOnceWith({ documentId: 'a', registrationId: 'current-reader' }, 'owner-a', 'verified-base');
    expect(h.client.beginSave.mock.calls[1][0]).toMatchObject({ registrationId: 'current-reader', baseVersion: 'verified-base' });
    expect(h.client.readTextSnapshot).toHaveBeenCalledTimes(1);
    expect(h.session.buffers.get('a')).toMatchObject({ dirty: false, baseVersion: 'committed-base' });
    expect(h.session.buffers.hasPendingSave('a')).toBe(false);
  });

  it.each([false, true])('uses the recovered disk revision after re-registration with later draft=%s', async laterDraft => {
    const h = setup(); await h.ensure();
    h.session.buffers.apply('a', { changes: { from: 0, insert: 'saved ' } });
    h.client.commitSave.mockRejectedValueOnce(new Error('lost committed reply'));
    expect(await h.session.save('a')).toMatchObject({ status: 'uncertain' });
    const request = h.client.beginSave.mock.calls[0][0];
    if (laterDraft) h.session.buffers.apply('a', { changes: { from: 0, insert: 'newer ' } });
    h.entries.set('a', { ...h.entries.get('a')!, registrationId: 'current-reader' });
    h.client.querySave.mockResolvedValueOnce({ status: 'committed', documentId: 'a', saveOperationId: request.saveOperationId,
      bufferRevision: request.bufferRevision, baseVersion: 'verified-base', diskRevision: 'saved-revision', sha256: request.sha256, durabilityWarning: null });

    await expect(h.session.reconcile('a')).resolves.toMatchObject({ status: 'committed', diskRevision: 'saved-revision' });
    const version = h.session.buffers.captureVersion('a');
    const displayed = h.session.displayedDiskRevision('a');
    expect(displayed).toBe('saved-revision');
    expect(h.session.observeUnchangedRevision('a', displayed, 'saved-revision')).toBe(true);
    expect(h.session.buffers.matches(version)).toBe(true);
    expect(h.session.buffers.get('a')).toMatchObject({ dirty: laterDraft, baseVersion: 'verified-base' });
    expect(h.session.buffers.get('a').state.doc.toString()).toBe(laterDraft ? 'newer saved disk\n文' : 'saved disk\n文');
    expect(h.client.readTextSnapshot).toHaveBeenCalledTimes(1);
  });

  it('clears a rolled-back reservation and retries with the original draft and baseline', async () => {
    const h = setup(); await h.ensure(); h.session.buffers.apply('a', { changes: { from: 0, insert: 'draft ' } });
    h.client.commitSave.mockRejectedValueOnce(new Error('lost reply')); await h.session.save('a');
    const request = h.client.beginSave.mock.calls[0][0];
    const operationId = request.saveOperationId;
    h.client.querySave.mockResolvedValueOnce({ status: 'failed', documentId: 'a', saveOperationId: operationId,
      error: { code: 'SAVE_REPLACE_FAILED', messageKey: 'error.save_replace_failed', retryable: true, scope: 'document', operationId } });
    expect(await h.session.reconcile('a')).toMatchObject({ status: 'failed' });
    expect(h.session.buffers.get('a')).toMatchObject({ dirty: true, baseVersion: 'base-1' });
    expect(h.session.buffers.hasPendingSave('a')).toBe(false);
    expect(await h.session.save('a')).toMatchObject({ status: 'committed' });
    expect(h.client.beginSave.mock.calls[1][0]).toMatchObject({ baseVersion: 'base-1', sha256: request.sha256 });
  });

  it('preserves the draft and its reservation if native queries are temporarily unavailable', async () => {
    const h = setup(); await h.ensure(); h.session.buffers.apply('a', { changes: { from: 0, insert: 'draft ' } });
    h.client.commitSave.mockRejectedValueOnce(new Error('lost reply')); await h.session.save('a');
    h.client.querySave.mockRejectedValueOnce(new Error('cannot check the native receipt'));
    await expect(h.session.reconcile('a')).resolves.toMatchObject({ status: 'uncertain' });
    expect(h.session.buffers.hasPendingSave('a')).toBe(true); expect(h.session.buffers.get('a').dirty).toBe(true);
    expect(h.client.releaseBaseline).not.toHaveBeenCalled();
  });

  it('does not query a receipt when no uncertain save exists', async () => {
    const h = setup(); await h.ensure();
    expect(await h.session.reconcile('a')).toBeNull();
    expect(h.client.querySave).not.toHaveBeenCalled();
  });
});
