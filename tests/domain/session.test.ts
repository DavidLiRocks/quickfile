import { afterEach, describe, expect, it, vi } from 'vitest';
import { reduceDocumentState as reduce } from '../../src/app/document-store';
import { defaultViewState } from '../../src/domain/document';
import { ReaderFailure } from '../../src/domain/errors';
import { SessionCoordinator, type SessionWriter } from '../../src/session/coordinator';
import { parseSessionJson, parseSessionSnapshot, type SessionSnapshot } from '../../src/session/schema';
import { restoreDocumentState, sessionContent } from '../../src/session/snapshot';
import { deferred, register, ticks } from './helpers';

function snapshot(revision = 0): SessionSnapshot {
  return parseSessionSnapshot({ ...sessionContent(register(['A', 'B'])), revision });
}

function raw(): Record<string, any> {
  return JSON.parse(JSON.stringify(snapshot()));
}

describe('session schema and reference restoration', () => {
  it('round-trips only metadata with distinct kinds, without body, path, tokens, errors or collapsed outline', () => {
    let state = register(['A']);
    state = reduce(state, { type: 'OUTLINE_COLLAPSED', documentId: 'A', ids: new Set(['private-heading']) });
    state = reduce(state, { type: 'REGISTER_BATCH', at: 20, batch: { failures: [], successes: [
      { inputIndex: 0, document: { id: 'PDF', kind: 'pdf', fileRef: 'r-pdf', displayName: 'p.pdf', displayPath: '/private/p.pdf' } },
      { inputIndex: 1, document: { id: 'HTML', kind: 'html', fileRef: 'r-html', displayName: 'h.html', displayPath: '/private/h.html' } },
    ] } });
    const saved = parseSessionSnapshot({ ...sessionContent(state), revision: 12 });
    expect(parseSessionJson(JSON.stringify(saved))).toEqual(saved);
    expect(saved.documents.map(doc => doc.viewState.kind)).toEqual(['markdown', 'pdf', 'html']);
    expect(JSON.stringify(saved)).not.toMatch(/displayPath|private-heading|lastError|readToken|collapsedOutline/);
    expect(Object.isFrozen(saved.documents[0].viewState)).toBe(true);
  });

  it.each([
    ['unknown schema', (data: any) => { data.schemaVersion = 9; }, 'SESSION_VERSION'],
    ['NaN', (data: any) => { data.documents[0].viewState.splitRatio = NaN; }, 'SESSION_CORRUPT'],
    ['Infinity', (data: any) => { data.layout.windowHeight = Infinity; }, 'SESSION_CORRUPT'],
    ['duplicate ID', (data: any) => { data.documents.push(data.documents[0]); }, 'SESSION_CORRUPT'],
    ['unknown kind', (data: any) => { data.documents[0].kind = 'docx'; }, 'SESSION_CORRUPT'],
    ['invalid active', (data: any) => { data.activeDocumentId = 'missing'; }, 'SESSION_CORRUPT'],
    ['missing active', (data: any) => { data.activeDocumentId = null; }, 'SESSION_CORRUPT'],
    ['body injection', (data: any) => { data.documents[0].body = 'untrusted body'; }, 'SESSION_CORRUPT'],
    ['path injection', (data: any) => { data.documents[0].path = '/etc/passwd'; }, 'SESSION_CORRUPT'],
    ['mismatched view', (data: any) => { data.documents[0].viewState = defaultViewState('pdf'); }, 'SESSION_CORRUPT'],
    ['fractional revision', (data: any) => { data.revision = 0.5; }, 'SESSION_CORRUPT'],
    ['unsafe order', (data: any) => { data.documents[0].lastActivatedOrder = Number.MAX_SAFE_INTEGER + 1; }, 'SESSION_CORRUPT'],
  ])('rejects %s deterministically', (_label, mutate, code) => {
    const data = raw(); mutate(data);
    try { parseSessionSnapshot(data); throw new Error('Expected validation failure'); }
    catch (cause) {
      expect(cause).toBeInstanceOf(ReaderFailure);
      expect((cause as ReaderFailure).error.code).toBe(code);
    }
  });

  it('rejects damaged/partial JSON without attempting to replace or back up native files', () => {
    expect(() => parseSessionJson('{"schemaVersion":1,')).toThrow(ReaderFailure);
    expect(() => parseSessionJson('null')).toThrow(ReaderFailure);
  });

  it('clamps finite ratios and dimensions while preserving independent markdown panes', () => {
    const data = raw();
    Object.assign(data.documents[0].viewState, { sourceLine: 90_000, sourceLineRatio: -1,
      sourceX: 33, previewX: 44, driver: 'preview', syncEnabled: false, splitRatio: 3 });
    data.documents[0].viewState.preview = { id: 'heading', ratio: 2, fallbackRatio: -1 };
    Object.assign(data.layout, { windowWidth: 12, windowHeight: -4 });
    const result = parseSessionSnapshot(data);
    expect(result.documents[0].viewState).toMatchObject({ sourceLine: 49_999, sourceLineRatio: 0,
      sourceX: 33, previewX: 44, driver: 'preview', syncEnabled: false, splitRatio: 1,
      preview: { id: 'heading', ratio: 1, fallbackRatio: 0 } });
    expect(result.layout).toMatchObject({ windowWidth: 800, windowHeight: 560 });
  });

  it('clamps PDF pages, zoom and within-page position at capacity', () => {
    const data = raw();
    data.documents[0].kind = 'pdf';
    data.documents[0].viewState = { kind: 'pdf', page: 1001, pageRatio: 3, zoom: { mode: 'fixed', value: 20 } };
    expect(parseSessionSnapshot(data).documents[0].viewState).toEqual({
      kind: 'pdf', page: 1000, pageRatio: 1, zoom: { mode: 'fixed', value: 2 },
    });
  });

  it('assigns deterministic pin order for early v1 records using timestamp and ID', () => {
    const data = raw();
    data.schemaVersion = 1;
    delete data.order;
    delete data.layout.sidebarWidth; delete data.layout.outlineWidth;
    delete data.layout.sidebarAutoExpand; delete data.layout.outlineAuto;
    for (const doc of data.documents) {
      doc.pinnedAt = 10; delete doc.pinOrder;
      for (const key of ['language', 'group', 'addedAt', 'addedSequence', 'groupJoinedAt']) delete doc[key];
      for (const key of ['mode', 'wrap', 'codePreviewFormatting', 'zoomPercent']) delete doc.viewState[key];
    }
    data.documents.reverse();
    const result = parseSessionSnapshot(data);
    expect(result.documents.map(doc => [doc.id, doc.pinOrder])).toEqual([['B', 2], ['A', 1]]);
  });

  it('reissues references, retains missing entries, and restores only the active item on request', () => {
    const saved = snapshot();
    const restored = restoreDocumentState(saved, [{ id: 'B', fileRef: 'fresh-B', displayName: 'B.md', displayPath: '/restored/B.md' }]);
    expect(restored.activeDocumentId).toBe('B');
    expect(restored.documents[0]).toMatchObject({ fileRef: null, status: 'error', lastError: { code: 'FILE_NOT_FOUND' } });
    expect(restored.documents[1]).toMatchObject({ fileRef: 'fresh-B', status: 'idle' });
    const loading = reduce(restored, { type: 'RELOAD', documentId: 'B' });
    expect(loading.documents.filter(doc => doc.status === 'loading').map(doc => doc.id)).toEqual(['B']);
    expect(loading.documents.map(doc => doc.lastActivatedOrder)).toEqual(saved.documents.map(doc => doc.lastActivatedOrder));
  });
});

describe('SessionCoordinator serial revision channel', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('serializes writes while coalescing newer snapshots so older completion cannot overwrite new state', async () => {
    const first = deferred<{ committedRevision: number }>();
    const second = deferred<{ committedRevision: number }>();
    const save = vi.fn<SessionWriter['save']>().mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
    const coordinator = new SessionCoordinator({ writer: { save }, initialRevision: 10 });
    coordinator.update(sessionContent(register(['A'])), 'immediate'); await ticks();
    coordinator.update(sessionContent(register(['A', 'B'])), 'immediate');
    coordinator.update(sessionContent(register(['A', 'B', 'C'])), 'immediate'); await ticks();
    expect(save).toHaveBeenCalledTimes(1);
    expect(coordinator.committedRevision).toBe(10);
    first.resolve({ committedRevision: 11 }); await ticks();
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls.map(([state]) => state.revision)).toEqual([11, 13]);
    expect(save.mock.calls[1][0].documents.map(doc => doc.id)).toEqual(['A', 'B', 'C']);
    const flush = coordinator.flush();
    second.resolve({ committedRevision: 13 }); await flush;
    expect(coordinator.committedRevision).toBe(13);
  });

  it('debounces view updates for 500ms and immediate metadata changes include latest positions', async () => {
    vi.useFakeTimers();
    const save = vi.fn<SessionWriter['save']>(async state => ({ committedRevision: state.revision }));
    const coordinator = new SessionCoordinator({ writer: { save }, initialRevision: 0 });
    coordinator.update(sessionContent(register(['A'])), 'view');
    await vi.advanceTimersByTimeAsync(499);
    expect(save).not.toHaveBeenCalled();
    coordinator.update(sessionContent(register(['A', 'B'])), 'view');
    await vi.advanceTimersByTimeAsync(499);
    expect(save).not.toHaveBeenCalled();
    coordinator.update(sessionContent(register(['A', 'B', 'C'])), 'immediate');
    await ticks();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0].revision).toBe(3);
    expect(vi.getTimerCount()).toBe(0);
    coordinator.update(sessionContent(register(['A'])), 'view');
    await vi.advanceTimersByTimeAsync(500);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('flush bypasses debounce and drains updates received while another save is pending', async () => {
    vi.useFakeTimers();
    const gate = deferred<{ committedRevision: number }>();
    const save = vi.fn<SessionWriter['save']>().mockImplementationOnce(() => gate.promise)
      .mockImplementation(async state => ({ committedRevision: state.revision }));
    const coordinator = new SessionCoordinator({ writer: { save }, initialRevision: 3 });
    coordinator.update(sessionContent(register(['A'])), 'view');
    const flushA = coordinator.flush(), flushB = coordinator.flush(); await ticks();
    coordinator.update(sessionContent(register(['A', 'B'])), 'view');
    gate.resolve({ committedRevision: 4 });
    await Promise.all([flushA, flushB]);
    expect(save.mock.calls.map(([state]) => state.revision)).toEqual([4, 5]);
    expect(coordinator.committedRevision).toBe(5);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([0, 9])('refuses an out-of-order acknowledgement %s and retries without losing dirty state', async committedRevision => {
    const failures: string[] = [];
    const save = vi.fn<SessionWriter['save']>().mockResolvedValueOnce({ committedRevision })
      .mockImplementation(async state => ({ committedRevision: state.revision }));
    const coordinator = new SessionCoordinator({ writer: { save }, initialRevision: 0, onError: error => failures.push(error.code) });
    coordinator.update(sessionContent(register(['A'])), 'view');
    await expect(coordinator.flush()).rejects.toMatchObject({ error: { code: 'SESSION_REVISION' } });
    expect(coordinator.committedRevision).toBe(0);
    expect(failures).toEqual(['SESSION_REVISION']);
    await coordinator.flush();
    expect(save.mock.calls.map(([state]) => state.revision)).toEqual([1, 1]);
    expect(coordinator.committedRevision).toBe(1);
  });

  it('reports background write failure once, retains latest state, and retries on a subsequent flush', async () => {
    const failures: string[] = [];
    const save = vi.fn<SessionWriter['save']>().mockRejectedValueOnce(new Error('/private/disk'))
      .mockImplementation(async state => ({ committedRevision: state.revision }));
    const coordinator = new SessionCoordinator({ writer: { save }, initialRevision: 5, onError: error => failures.push(error.code) });
    coordinator.update(sessionContent(register(['A'])), 'immediate'); await ticks();
    expect(save).toHaveBeenCalledTimes(1);
    expect(failures).toEqual(['SESSION_WRITE_FAILED']);
    await coordinator.flush();
    expect(coordinator.committedRevision).toBe(6);
  });

  it('retains the newest queued revision when an older write fails', async () => {
    const first = deferred<{ committedRevision: number }>();
    const save = vi.fn<SessionWriter['save']>().mockImplementationOnce(() => first.promise)
      .mockImplementation(async state => ({ committedRevision: state.revision }));
    const coordinator = new SessionCoordinator({ writer: { save }, initialRevision: 0 });
    coordinator.update(sessionContent(register(['A'])), 'immediate'); await ticks();
    coordinator.update(sessionContent(register(['A', 'B'])), 'immediate');
    first.reject(new Error('disk unavailable')); await ticks();
    expect(coordinator.hasPendingChanges).toBe(true);
    expect(coordinator.committedRevision).toBe(0);
    await coordinator.flush();
    expect(save.mock.calls.map(([state]) => state.revision)).toEqual([1, 2]);
    expect(save.mock.calls[1][0].activeDocumentId).toBe('B');
    expect(coordinator.hasPendingChanges).toBe(false);
  });

  it('validates and copies snapshots on enqueue, and rejects revision exhaustion', async () => {
    const save = vi.fn<SessionWriter['save']>(async state => ({ committedRevision: state.revision }));
    const coordinator = new SessionCoordinator({ writer: { save }, initialRevision: 0 });
    const data = raw();
    delete data.revision;
    coordinator.update(data as any, 'view');
    data.documents[0].viewState.sourceLine = 99;
    await coordinator.flush();
    expect(save.mock.calls[0][0].documents[0].viewState).toMatchObject({ sourceLine: 0 });
    const exhausted = new SessionCoordinator({ writer: { save }, initialRevision: Number.MAX_SAFE_INTEGER });
    expect(() => exhausted.update(sessionContent(register(['A'])), 'view')).toThrow(RangeError);
  });
});
