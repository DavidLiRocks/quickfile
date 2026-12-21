import { describe, expect, it } from 'vitest';
import { createDocumentState, DocumentStore, documentGroups, reduceDocumentState as reduce } from '../../src/app/document-store';
import { defaultViewState } from '../../src/domain/document';
import { readerError } from '../../src/domain/errors';
import { register, registration } from './helpers';

describe('DocumentStore identity and ordering', () => {
  it('uses native identity, preserves input order despite completion order, and ignores empty batches', () => {
    const empty = createDocumentState();
    expect(reduce(empty, { type: 'REGISTER_BATCH', at: 1, batch: { successes: [], failures: [] } })).toBe(empty);
    const state = reduce(empty, { type: 'REGISTER_BATCH', at: 2, batch: { failures: [], successes: [
      { inputIndex: 2, document: registration('C') }, { inputIndex: 0, document: registration('A') },
      { inputIndex: 1, document: registration('B') }, { inputIndex: 3, document: registration('A') },
    ] } });
    expect(state.documents.map(doc => doc.id)).toEqual(['A', 'B', 'C']);
    expect(state.activeDocumentId).toBe('A');
    expect(documentGroups(state).recent.map(doc => doc.id)).toEqual(['A', 'B', 'C']);
    expect(state.documents.find(doc => doc.id === 'B')!.lastActivatedAt).toBe(0);
  });

  it('deduplicates only native IDs and preserves pin/view/collapse state on reopen', () => {
    let state = register(['A', 'B']);
    state = reduce(state, { type: 'ACTIVATE', documentId: 'A', at: 5 });
    const view = { ...defaultViewState('markdown'), sourceLine: 42 } as const;
    state = reduce(state, { type: 'VIEW_CHANGED', documentId: 'A', generation: state.generation, viewState: view });
    state = reduce(state, { type: 'TOGGLE_PIN', documentId: 'A', at: 8 });
    state = reduce(state, { type: 'OUTLINE_COLLAPSED', documentId: 'A', ids: new Set(['h1']) });
    const old = state;
    state = register(['A'], state);
    expect(state.documents).toHaveLength(2);
    expect(state.documents[0]).toMatchObject({ pinnedAt: 8, viewState: { sourceLine: 42 } });
    expect([...state.documents[0].collapsedOutlineIds]).toEqual(['h1']);
    expect(old.documents[0].status).toBe('loading');
    expect(Object.isFrozen(state.documents[0].viewState)).toBe(true);
    expect('add' in state.documents[0].collapsedOutlineIds).toBe(false);
  });

  it('keeps pin order stable with equal/rolled-back clocks and puts repin at the end', () => {
    let state = register(['A', 'B', 'C']);
    state = reduce(state, { type: 'TOGGLE_PIN', documentId: 'A', at: 10 });
    state = reduce(state, { type: 'TOGGLE_PIN', documentId: 'B', at: 10 });
    state = reduce(state, { type: 'ACTIVATE', documentId: 'A', at: 0 });
    expect(documentGroups(state).pinned.map(doc => doc.id)).toEqual(['A', 'B']);
    state = reduce(state, { type: 'TOGGLE_PIN', documentId: 'A', at: 0 });
    state = reduce(state, { type: 'TOGGLE_PIN', documentId: 'A', at: 0 });
    expect(documentGroups(state).pinned.map(doc => doc.id)).toEqual(['B', 'A']);
  });

  it('closes nonactive without disrupting a pending reader, falls back by MRU regardless of pin, then empties', () => {
    let state = register(['A', 'B', 'C', 'D']);
    state = reduce(state, { type: 'TOGGLE_PIN', documentId: 'A', at: 5 });
    state = reduce(state, { type: 'ACTIVATE', documentId: 'B', at: 1 });
    const generation = state.generation;
    state = reduce(state, { type: 'CLOSE', documentId: 'C', at: 2 });
    expect(state.generation).toBe(generation);
    expect(state.activeDocumentId).toBe('B');
    state = reduce(state, { type: 'CLOSE', documentId: 'B', at: 2 });
    expect(state.activeDocumentId).toBe('D');
    state = reduce(state, { type: 'CLOSE', documentId: 'A', at: 2 });
    state = reduce(state, { type: 'CLOSE', documentId: 'D', at: 2 });
    expect(state).toMatchObject({ documents: [], activeDocumentId: null, pending: null });
    state = register(['A'], state);
    expect(state.documents[0].pinnedAt).toBeNull();
  });

  it('discards old successes, old errors and old positions, including same-ID reloads', () => {
    let state = register(['A']);
    const oldGeneration = state.generation;
    state = reduce(state, { type: 'LOAD_READY', documentId: 'A', generation: oldGeneration });
    state = reduce(state, { type: 'RELOAD', documentId: 'A' });
    expect(state.documents[0].status).toBe('ready');
    for (const type of ['LOAD_READY', 'LOAD_FAILED'] as const) {
      expect(reduce(state, { type, documentId: 'A', generation: oldGeneration, error: readerError('OLD', 'old') })).toBe(state);
    }
    expect(reduce(state, { type: 'VIEW_CHANGED', documentId: 'A', generation: oldGeneration, viewState: defaultViewState('markdown') })).toBe(state);
    state = reduce(state, { type: 'LOAD_FAILED', documentId: 'A', generation: state.generation, error: readerError('FAIL', 'reload') });
    expect(state.documents[0]).toMatchObject({ status: 'ready', lastError: null, reloadError: { code: 'FAIL' } });
    state = reduce(state, { type: 'RELOAD', documentId: 'A' });
    state = reduce(state, { type: 'LOAD_READY', documentId: 'A', generation: state.generation });
    expect(state.documents[0].reloadError).toBeNull();
    state = reduce(state, { type: 'CLOSE', documentId: 'A', at: 5 });
    expect(reduce(state, { type: 'LOAD_FAILED', documentId: 'A', generation: oldGeneration, error: readerError('OLD', 'old') })).toBe(state);
  });

  it('retains a failed active registration without switching back', () => {
    let state = register(['A', 'B']);
    state = reduce(state, { type: 'LOAD_FAILED', documentId: 'B', generation: state.generation, error: readerError('FORMAT_INVALID', 'read') });
    expect(state.activeDocumentId).toBe('B');
    expect(state.documents[1].status).toBe('error');
  });

  it('recovers only the current preview and preserves a separate missing-file warning', () => {
    let state = register(['A']);
    const stamp = { documentId: 'A', generation: state.generation };
    state = reduce(state, { type: 'LOAD_FAILED', ...stamp, error: readerError('FORMAT_INVALID', 'preview') });
    state = reduce(state, { type: 'FILE_AVAILABILITY', documentId: 'A', missing: true });
    expect(reduce(state, { type: 'LOAD_READY', documentId: 'A', generation: stamp.generation - 1 })).toBe(state);
    state = reduce(state, { type: 'LOAD_READY', ...stamp });
    expect(state.documents[0]).toMatchObject({ status: 'ready', lastError: null, fileMissing: true });
    expect(reduce(state, { type: 'LOAD_READY', ...stamp })).toBe(state);
  });

  it('merges reselected identities while retaining the existing target view and position', () => {
    let state = register(['source', 'target']);
    state = reduce(state, { type: 'TOGGLE_PIN', documentId: 'source', at: 20 });
    state = reduce(state, { type: 'TOGGLE_PIN', documentId: 'target', at: 10 });
    state = reduce(state, { type: 'ACTIVATE', documentId: 'source', at: 30 });
    const oldGeneration = state.generation;
    state = reduce(state, { type: 'VIEW_CHANGED', documentId: 'source', generation: oldGeneration,
      viewState: { ...defaultViewState('markdown'), sourceLine: 70 } });
    state = reduce(state, { type: 'RESELECT_MERGE', sourceId: 'source', document: registration('target'), at: 40 });
    expect(state.documents).toHaveLength(1);
    expect(state.documents[0]).toMatchObject({ id: 'target', pinnedAt: 10, pinOrder: 2, viewState: { sourceLine: 0 } });
    expect(state.activeDocumentId).toBe('target');
    expect(state.generation).toBeGreaterThan(oldGeneration);
    expect(reduce(state, { type: 'LOAD_READY', documentId: 'source', generation: oldGeneration })).toBe(state);
  });

  it('resets view state on a cross-format rebind and preserves pin', () => {
    let state = register(['source']);
    state = reduce(state, { type: 'TOGGLE_PIN', documentId: 'source', at: 5 });
    state = reduce(state, { type: 'RESELECT_MERGE', sourceId: 'source', document: registration('new-pdf', 'pdf'), at: 10 });
    expect(state.documents[0]).toMatchObject({ id: 'new-pdf', kind: 'pdf', pinnedAt: 5, viewState: defaultViewState('pdf') });
  });

  it('supports 20 references with exactly one loading item and notifies only for changed state', () => {
    const store = new DocumentStore(register(Array.from({ length: 20 }, (_, i) => String(i))));
    expect(store.getSnapshot().documents.filter(doc => doc.status === 'loading')).toHaveLength(1);
    const observed: string[] = [];
    const unsubscribe = store.subscribe((state) => { observed.push(state.activeDocumentId!); });
    store.dispatch({ type: 'ACTIVATE', documentId: 'missing', at: 0 });
    store.dispatch({ type: 'ACTIVATE', documentId: '0', at: 0 });
    unsubscribe();
    store.dispatch({ type: 'ACTIVATE', documentId: '1', at: 0 });
    expect(observed).toEqual(['0']);
  });

  it('repairs a restored missing reference on duplicate registration while retaining view and pin', () => {
    let state = register(['A']);
    state = reduce(state, { type: 'TOGGLE_PIN', documentId: 'A', at: 4 });
    state = createDocumentState([{ ...state.documents[0], fileRef: null,
      viewState: { ...defaultViewState('markdown'), sourceLine: 32 },
      lastError: readerError('FILE_NOT_FOUND', 'restore') }], 'A');
    state = reduce(state, { type: 'REGISTER_BATCH', at: 5, batch: { failures: [], successes: [
      { inputIndex: 0, document: { ...registration('A'), fileRef: 'fresh-ref' } },
    ] } });
    expect(state.documents).toHaveLength(1);
    expect(state.documents[0]).toMatchObject({ fileRef: 'fresh-ref', pinnedAt: 4,
      lastError: null, status: 'loading', viewState: { sourceLine: 32 } });
  });
});
