import { describe, expect, it, vi } from 'vitest';
import { BufferStore, EDITOR_LIMITS, type DiskBufferInput } from '../../src/editor/buffers';
import { LeaveCoordinator, type LeaveDecision, type LeaveIntent, type LeaveKind, type LeaveSaveResult } from '../../src/app/leave-coordinator';
import { deferred, ticks } from '../domain/helpers';
const bytes = (value: string) => new TextEncoder().encode(value);
function harness(deferExit?: (finish: () => void) => void) {
  const buffers = new BufferStore({ ...EDITOR_LIMITS, dirtyBytes: 30 });
  const disk = (documentId: string, value = 'disk'): DiskBufferInput => ({ documentId, bytes: bytes(value), writable: true, baseVersion: `base-${value}` });
  for (const id of ['a', 'b']) buffers.open(disk(id, 'old'));
  const edit = (id = 'a', value = 'draft') => buffers.apply(id, { changes: { from: 0, to: buffers.get(id).state.doc.length, insert: value } });
  const decide = vi.fn(async (_request: Parameters<ConstructorParameters<typeof LeaveCoordinator>[0]['decide']>[0]): Promise<LeaveDecision> => 'discard');
  const saves = {
    reconcile: vi.fn(async (_id: string): Promise<LeaveSaveResult | null> => null),
    save: vi.fn(async (id: string): Promise<LeaveSaveResult> => { const snapshot = buffers.captureSave(id); buffers.acknowledgeSaved(snapshot, 'saved'); return { status: 'committed', documentId: id }; }),
    end: vi.fn(async (_id: string): Promise<LeaveSaveResult | null> => null),
  };
  const commit = vi.fn((_intent: LeaveIntent): true => true), prepareReload = vi.fn(async (id: string) => disk(id));
  const beforeCommit = vi.fn(async (_intent: LeaveIntent) => {}), onStopped = vi.fn(), onClosed = vi.fn(), onReplaced = vi.fn(), releasePrepared = vi.fn();
  const coordinator = new LeaveCoordinator({ buffers, saves, decide, commit, prepareReload, beforeCommit, onStopped, onClosed, onReplaced, releasePrepared, deferExit });
  const run = (kind: LeaveKind = 'remove', ids = ['a'], intentId = 'intent') => coordinator.run({ kind, targetDocumentIds: ids, intentId });
  return { buffers, disk, edit, decide, saves, commit, prepareReload, beforeCommit, onStopped, onClosed, onReplaced, releasePrepared, coordinator, run };
}

describe('leave coordination over real BufferStore', () => {
  it.each<LeaveKind>(['remove', 'reload', 'quit', 'close-window', 'reselect-merge'])('%s prompts only the dirty set and honours cancel', async kind => {
    const h = harness(); h.edit(); h.decide.mockResolvedValue('cancel');
    expect(await h.run(kind)).toEqual({ status: 'cancelled', intentId: 'intent' });
    expect(h.decide.mock.calls[0][0].dirty.map(d => d.documentId)).toEqual(['a']); expect(h.buffers.get('a').state.doc.toString()).toBe('draft');
    expect(h.buffers.has('b')).toBe(true); expect(h.commit).not.toHaveBeenCalled(); expect(h.prepareReload).not.toHaveBeenCalled(); expect(h.onStopped).toHaveBeenCalledTimes(1);
  });
  it('completes clean removal without a dialog and ordinary switching has no coordinator side effects', async () => {
    const h = harness(); h.edit('b'); expect(await h.run()).toMatchObject({ status: 'completed' });
    expect(h.decide).not.toHaveBeenCalled(); expect(h.buffers.has('a')).toBe(false); expect(h.buffers.get('b').dirty).toBe(true);
  });
  it('removes only explicitly discarded targets during reselect merge; retained target stays dirty', async () => {
    const h = harness(); h.edit('a', 'source'); h.edit('b', 'target'); expect(await h.run('reselect-merge')).toMatchObject({ status: 'completed' });
    expect(h.buffers.has('a')).toBe(false); expect(h.buffers.get('b').state.doc.toString()).toBe('target'); expect(h.buffers.get('b').dirty).toBe(true);
  });
  it('retains the source buffer when the reselect intent changes after an explicit discard', async () => {
    const h = harness();
    h.edit();
    const prepared = deferred<void>();
    h.beforeCommit.mockReturnValueOnce(prepared.promise);
    let current = true;
    const result = h.coordinator.run({ kind: 'reselect-merge', targetDocumentIds: ['a'], intentId: 'reselect' }, () => current);
    await vi.waitFor(() => expect(h.beforeCommit).toHaveBeenCalledOnce());
    current = false;
    prepared.resolve();
    await expect(result).resolves.toMatchObject({ status: 'cancelled' });
    expect(h.commit).not.toHaveBeenCalled();
    expect(h.onClosed).not.toHaveBeenCalled();
    expect(h.buffers.get('a').state.doc.toString()).toBe('draft');
    expect(h.buffers.get('a').dirty).toBe(true);
  });
  it('batch save stops on failure; prior successes remain clean with their history', async () => {
    const h = harness(); h.edit('a', 'A'); h.edit('b', 'B'); h.decide.mockResolvedValue('save');
    const save = h.saves.save.getMockImplementation()!;
    h.saves.save.mockImplementation(async id => id === 'b' ? { status: 'conflict', documentId: id } : save(id));
    expect(await h.run('quit', [])).toMatchObject({ status: 'blocked', reason: 'SAVE_FAILED', documentId: 'b' });
    expect(h.commit).not.toHaveBeenCalled(); expect(h.buffers.list()).toEqual(['a', 'b']); expect(h.buffers.get('a').dirty).toBe(false); expect(h.buffers.get('b').dirty).toBe(true);
    h.buffers.undo('a'); expect(h.buffers.get('a').state.doc.toString()).toBe('old'); expect(h.buffers.get('a').dirty).toBe(true);
  });
  it('rechecks input arriving during save and prompts again without losing successful baselines', async () => {
    const h = harness(), reply = deferred<LeaveSaveResult>(); h.edit(); h.decide.mockResolvedValueOnce('save').mockResolvedValueOnce('cancel');
    let snapshot: ReturnType<BufferStore['captureSave']>; h.saves.save.mockImplementationOnce(() => { snapshot = h.buffers.captureSave('a'); return reply.promise; });
    const task = h.run('quit'); await ticks(); h.edit('a', 'new input'); h.buffers.acknowledgeSaved(snapshot!, 'saved'); reply.resolve({ status: 'committed', documentId: 'a' });
    expect(await task).toMatchObject({ status: 'cancelled' }); expect(h.decide).toHaveBeenCalledTimes(2); expect(h.buffers.get('a')).toMatchObject({ dirty: true, baseVersion: 'saved' }); expect(h.commit).not.toHaveBeenCalled();
  });
  it('invalidates discard when input arrives while the dialog is open', async () => {
    const h = harness(), decision = deferred<LeaveDecision>(); h.edit(); h.decide.mockImplementationOnce(() => decision.promise).mockResolvedValueOnce('cancel');
    const task = h.run(); await ticks(); h.edit('a', 'new text'); decision.resolve('discard'); expect(await task).toMatchObject({ status: 'cancelled' });
    expect(h.decide).toHaveBeenCalledTimes(2); expect(h.buffers.get('a').state.doc.toString()).toBe('new text');
  });
  it('waits an existing save before deciding; confirmed clean avoids prompting', async () => {
    const h = harness(), saved = deferred<LeaveSaveResult>(); h.edit(); const snapshot = h.buffers.captureSave('a');
    h.saves.reconcile.mockImplementationOnce(() => saved.promise); const task = h.run(); await ticks(); expect(h.decide).not.toHaveBeenCalled();
    h.buffers.acknowledgeSaved(snapshot, 'saved'); saved.resolve({ status: 'committed', documentId: 'a' }); expect(await task).toMatchObject({ status: 'completed' }); expect(h.decide).not.toHaveBeenCalled();
  });
  it.each(['failed', 'aborted'])('a %s receipt stops closing even if undo made the buffer clean', async status => {
    const h = harness(), saved = deferred<LeaveSaveResult>();
    h.edit(); const snapshot = h.buffers.captureSave('a');
    h.saves.reconcile.mockImplementationOnce(() => saved.promise);
    const leave = h.run('close-window');
    await vi.waitFor(() => expect(h.saves.reconcile).toHaveBeenCalledWith('a'));
    h.buffers.undo('a');
    expect(h.buffers.get('a').dirty).toBe(false);
    h.buffers.releaseSave(snapshot);
    saved.resolve({ status, documentId: 'a' });
    expect(await leave).toMatchObject({ status: 'blocked', reason: 'SAVE_FAILED', documentId: 'a' });
    expect(h.commit).not.toHaveBeenCalled();
    expect(h.decide).not.toHaveBeenCalled();
    expect(h.buffers.redo('a').accepted).toBe(true);
    expect(h.buffers.get('a').state.doc.toString()).toBe('draft');
  });
  it.each(['failed', 'aborted'])('a %s receipt also stops active-document reload after undo', async status => {
    const h = harness(), saved = deferred<LeaveSaveResult>();
    h.edit(); const snapshot = h.buffers.captureSave('a');
    h.saves.reconcile.mockImplementationOnce(() => saved.promise);
    const reload = h.coordinator.confirmReloadDiscard('a');
    h.buffers.undo('a');
    h.buffers.releaseSave(snapshot);
    saved.resolve({ status, documentId: 'a' });
    await expect(reload).resolves.toBeNull();
    expect(h.buffers.redo('a').accepted).toBe(true);
    expect(h.buffers.get('a').state.doc.toString()).toBe('draft');
  });
  it.each<LeaveKind>(['remove', 'reload', 'quit', 'close-window'])('%s preserves an uncertain draft on cancel and ends it only on explicit discard', async kind => {
    const h = harness(); h.edit(); const snapshot = h.buffers.captureSave('a');
    h.saves.reconcile.mockImplementation(async id => id === 'a' && h.buffers.hasPendingSave(id)
      ? { status: 'uncertain', documentId: id } : null);
    h.decide.mockResolvedValueOnce('cancel');
    expect(await h.run(kind)).toMatchObject({ status: 'cancelled' });
    expect(h.buffers.get('a').dirty).toBe(true); expect(h.buffers.hasPendingSave('a')).toBe(true);
    expect(h.saves.end).not.toHaveBeenCalled();
    h.saves.end.mockImplementationOnce(async id => {
      h.buffers.releaseSave(snapshot); return { status: 'unconfirmed', documentId: id };
    });
    expect(await h.run(kind)).toMatchObject({ status: 'completed' });
    expect(h.decide.mock.calls[1][0].dirty[0].unresolvedSave).toBe(true);
    expect(h.saves.end).toHaveBeenCalledExactlyOnceWith('a');
    if (kind === 'reload') expect(h.buffers.get('a').state.doc.toString()).toBe('disk');
    else expect(h.buffers.has('a')).toBe(false);
  });
  it('requires a fresh discard if ending a save changes the baseline under new edits', async () => {
    const h = harness(); h.edit(); const snapshot = h.buffers.captureSave('a'); h.edit('a', 'new draft');
    h.saves.reconcile.mockResolvedValueOnce({ status: 'unknown', documentId: 'a' });
    h.decide.mockResolvedValueOnce('discard').mockResolvedValueOnce('cancel');
    h.saves.end.mockImplementationOnce(async id => {
      h.buffers.acknowledgeSaved(snapshot, 'saved'); return { status: 'committed', documentId: id };
    });
    expect(await h.run('quit')).toMatchObject({ status: 'cancelled' });
    expect(h.decide).toHaveBeenCalledTimes(2);
    expect(h.buffers.get('a')).toMatchObject({ dirty: true, baseVersion: 'saved' });
    expect(h.buffers.get('a').state.doc.toString()).toBe('new draft');
  });
  it('requires actual reservation resolution even if a save adapter claims success', async () => {
    const h = harness(); h.edit(); const snapshot = h.buffers.captureSave('a'); h.saves.reconcile.mockResolvedValueOnce({ status: 'committed', documentId: 'a' });
    expect(await h.run()).toMatchObject({ status: 'blocked', reason: 'SAVE_UNRESOLVED' }); expect(h.buffers.releaseSave(snapshot)).toBe(true);
  });
  it('reload read/validation failure preserves body, undo, baseline and any previously prepared buffers', async () => {
    const h = harness(); h.edit(); h.edit('b'); h.prepareReload.mockResolvedValueOnce(h.disk('a')).mockRejectedValueOnce(new Error('read failed'));
    expect(await h.run('reload', ['a', 'b'])).toMatchObject({ status: 'blocked' }); expect(h.releasePrepared).toHaveBeenCalledTimes(1);
    expect(h.buffers.get('a')).toMatchObject({ dirty: true, baseVersion: 'base-old' }); expect(h.buffers.get('b').dirty).toBe(true); h.buffers.undo('a'); expect(h.buffers.get('a').state.doc.toString()).toBe('old');
    const invalid = harness(); invalid.edit(); invalid.prepareReload.mockResolvedValueOnce({ ...invalid.disk('a'), bytes: new Uint8Array([255]) });
    expect(await invalid.run('reload')).toMatchObject({ status: 'blocked' }); expect(invalid.buffers.get('a').state.doc.toString()).toBe('draft'); expect(invalid.releasePrepared).toHaveBeenCalledTimes(1);
  });
  it('releases stale prepared reads, re-prompts new input and adopts only a current reload', async () => {
    const h = harness(), read = deferred<DiskBufferInput>(); h.edit(); h.prepareReload.mockImplementationOnce(() => read.promise);
    const task = h.run('reload'); await ticks(); h.edit('a', 'new text'); read.resolve(h.disk('a', 'first'));
    expect(await task).toMatchObject({ status: 'completed' }); expect(h.decide).toHaveBeenCalledTimes(2); expect(h.prepareReload).toHaveBeenCalledTimes(2); expect(h.releasePrepared).toHaveBeenCalledTimes(1);
    expect(h.buffers.get('a')).toMatchObject({ dirty: false, baseVersion: 'base-disk' }); expect(h.buffers.get('a').state.doc.toString()).toBe('disk'); expect(h.onReplaced).toHaveBeenCalledTimes(1); expect(h.buffers.undo('a').accepted).toBe(false);
  });
  it('rechecks after asynchronous commit preparation; new exit documents also need consent', async () => {
    const h = harness(); h.beforeCommit.mockImplementationOnce(async () => { h.buffers.open(h.disk('new')); h.edit('new', 'late'); }); h.decide.mockResolvedValue('cancel');
    expect(await h.run('close-window', [])).toMatchObject({ status: 'cancelled' }); expect(h.decide.mock.calls[0][0].dirty.map(d => d.documentId)).toEqual(['new']); expect(h.commit).not.toHaveBeenCalled();
  });
  it('does not apply an old discard credential to a closed/reopened buffer', async () => {
    const h = harness(); h.edit(); h.beforeCommit.mockImplementationOnce(async () => {
      const grant = h.buffers.captureVersion('a'); h.buffers.close('a', { discard: grant }); h.buffers.open(h.disk('a', 'new')); h.edit('a', 'reopened');
    }); h.decide.mockResolvedValueOnce('discard').mockResolvedValueOnce('cancel');
    expect(await h.run()).toMatchObject({ status: 'cancelled' }); expect(h.buffers.get('a').state.doc.toString()).toBe('reopened'); expect(h.decide).toHaveBeenCalledTimes(2);
  });
  it('coalesces identical intent IDs, rejects parallel destructive intents and resets after cancel/error', async () => {
    const h = harness(), answer = deferred<LeaveDecision>(); h.edit(); h.decide.mockImplementationOnce(() => answer.promise);
    const first = h.run(); expect(h.run()).toBe(first); expect(await h.run('reload', ['a'], 'other')).toMatchObject({ status: 'busy' });
    answer.resolve('cancel'); await first; expect(h.coordinator.isBusy).toBe(false);
    h.decide.mockRejectedValueOnce(new Error('dialog broke')); expect(await h.run()).toMatchObject({ status: 'blocked' }); expect(h.coordinator.isBusy).toBe(false); expect(h.onStopped).toHaveBeenCalledTimes(2);
  });
  it('final handoff failure preserves granted dirty text; final handoff cannot introduce unguarded edits', async () => {
    const h = harness(); h.edit(); h.commit.mockImplementationOnce(() => { expect(h.edit().accepted).toBe(false); expect(() => h.buffers.open(h.disk('late'))).toThrow('LIFECYCLE_BUSY'); throw new Error('gate failed'); });
    expect(await h.run('quit')).toMatchObject({ status: 'blocked' }); expect(h.buffers.get('a').state.doc.toString()).toBe('draft'); expect(h.buffers.get('a').dirty).toBe(true);
    expect(await h.run('quit')).toMatchObject({ status: 'completed' }); expect(h.buffers.list()).toEqual([]);
  });
  it('retains the accepted discard plan while native quit can still fail, then publishes only a confirmed retry', async () => {
    const accepted: Array<() => void> = [];
    const h = harness(finish => accepted.push(finish));
    h.edit();
    const release = h.buffers.freezeMutations();
    expect(await h.run('close-window')).toMatchObject({ status: 'completed' });
    expect(h.buffers.get('a')).toMatchObject({ dirty: true, baseVersion: 'base-old' });
    expect(h.buffers.get('a').state.doc.toString()).toBe('draft');
    expect(h.onClosed).not.toHaveBeenCalled();
    expect(h.buffers.evictClean(2)).toEqual([]);
    // A native refusal discards only the plan. Editing and undo remain available.
    accepted.pop();
    release();
    expect(h.edit('a', 'after rollback').accepted).toBe(true);
    expect(h.buffers.undo('a').accepted).toBe(true);
    expect(h.buffers.get('a').state.doc.toString()).toBe('draft');
    expect(await h.run('close-window', [], 'retry')).toMatchObject({ status: 'completed' });
    expect(h.buffers.list()).toEqual(['a', 'b']);
    accepted[0]();
    expect(h.buffers.list()).toEqual([]);
    expect(h.onClosed).toHaveBeenCalledTimes(2);
  });
  it('a failed asynchronous session preparation never invokes commit and retains the explicitly granted draft', async () => {
    const h = harness(); h.edit(); h.beforeCommit.mockRejectedValueOnce(new Error('session write failed'));
    expect(await h.run('quit')).toMatchObject({ status: 'blocked' }); expect(h.commit).not.toHaveBeenCalled(); expect(h.buffers.get('a').dirty).toBe(true);
    expect(h.onStopped).toHaveBeenCalledTimes(1);
  });
  it('a new save reservation created during preparation blocks the discard without releasing the snapshot', async () => {
    const h = harness(); h.edit(); let snapshot: ReturnType<BufferStore['captureSave']>;
    h.beforeCommit.mockImplementationOnce(async () => { snapshot = h.buffers.captureSave('a'); });
    expect(await h.run()).toMatchObject({ status: 'blocked', reason: 'SAVE_PENDING' }); expect(h.commit).not.toHaveBeenCalled(); expect(h.buffers.hasPendingSave('a')).toBe(true);
    h.buffers.acknowledgeSaved(snapshot!, 'saved'); expect(h.buffers.get('a').dirty).toBe(false);
  });
  it('holds the external freeze through asynchronous finish_close and releases it on failed preparation/cancel', async () => {
    const h = harness(); h.edit(); let release: (() => void) | undefined;
    const finish = deferred<void>();
    h.beforeCommit.mockImplementationOnce(async () => { release = h.buffers.freezeMutations(); await Promise.resolve(); });
    h.commit.mockImplementationOnce(() => { void finish.promise.then(() => release?.()); return true; });
    expect(await h.run('quit')).toMatchObject({ status: 'completed' }); expect(h.buffers.list()).toEqual([]); expect(h.buffers.mutationsFrozen).toBe(true);
    expect(() => h.buffers.open(h.disk('late'))).toThrow('MUTATIONS_FROZEN'); finish.resolve(); await ticks(); expect(h.buffers.mutationsFrozen).toBe(false); expect(() => h.buffers.open(h.disk('later'))).not.toThrow();
    const failed = harness(); failed.edit(); failed.beforeCommit.mockImplementationOnce(async () => { release = failed.buffers.freezeMutations(); throw new Error('session failed'); });
    failed.onStopped.mockImplementation(() => release?.()); expect(await failed.run('close-window')).toMatchObject({ status: 'blocked' });
    expect(failed.buffers.mutationsFrozen).toBe(false); expect(failed.edit('a', 'after cancellation').accepted).toBe(true); expect(failed.commit).not.toHaveBeenCalled();
  });
  it('composition blocks leaving and a failed save does not invoke commit or discard', async () => {
    const h = harness(); h.buffers.beginComposition('a'); expect(await h.run()).toMatchObject({ status: 'blocked', reason: 'COMPOSING' }); h.buffers.endComposition('a');
    h.edit(); h.decide.mockResolvedValue('save'); h.saves.save.mockResolvedValueOnce({ status: 'failed', documentId: 'a' }); expect(await h.run()).toMatchObject({ status: 'blocked', reason: 'SAVE_FAILED' }); expect(h.buffers.get('a').dirty).toBe(true);
  });
});
