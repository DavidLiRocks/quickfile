import { describe, expect, it } from 'vitest';
import { assertReadingOrder, documentGroups, reduceDocumentState as reduce } from '../../src/app/document-store';
import { defaultViewState } from '../../src/domain/document';
import { readerError } from '../../src/domain/errors';
import { restoreDocumentState, sessionContent } from '../../src/session/snapshot';
import { FILE_TYPES, capabilitiesFor, fileTypeForName, PICKER_EXTENSIONS } from '../../src/domain/file-types';
import { documentKindForName } from '../../src/domain/limits';
import { register, registration } from './helpers';

describe('v2 manifest and explicit order', () => {
  it('classifies every extension and exact filename with correct language and capabilities', () => {
    expect(new Set(PICKER_EXTENSIONS).size).toBe(PICKER_EXTENSIONS.length);
    expect(PICKER_EXTENSIONS).toHaveLength(31);
    for (const type of FILE_TYPES) {
      for (const name of [...type.extensions.flatMap(ext => ['sample.' + ext, 'sample.' + ext.toUpperCase()]), ...type.names]) {
        expect(fileTypeForName(name)).toEqual(type);
        expect(documentKindForName(name)).toBe(type.kind);
      }
      const viewModes = type.kind === 'pdf' ? ['preview'] : type.kind === 'markdown' || type.kind === 'html'
        ? ['preview', 'source', 'split'] : ['source'];
      expect(capabilitiesFor(type.kind, type.language)).toMatchObject({ editable: type.kind !== 'pdf',
        formatSource: type.format, formatPreview: false, viewModes, defaultMode: viewModes[0] });
      const view = defaultViewState(type.kind);
      if (view.kind !== 'pdf') expect(view.mode).toBe(type.defaultMode);
    }
    for (const name of ['a.bin', 'readme', 'LICENSE.old', '.ENV', '.md', '../a.md', 'folder/a.md', 'a.md\0']) {
      expect(fileTypeForName(name)).toBeNull();
    }
    expect(defaultViewState('text')).toMatchObject({ kind: 'text', mode: 'source', wrap: false });
    expect(defaultViewState('code')).toMatchObject({ kind: 'code', mode: 'source', wrap: false, codePreviewFormatting: false });
    expect(() => defaultViewState('future' as never)).toThrow(TypeError);
  });

  it('appends new identities in input order and keeps passive loads, reloads and view changes in place', () => {
    let state = register(['A', 'B', 'C']);
    expect(state.order.readingIds).toEqual(['A', 'B', 'C']);
    const order = state.order;
    state = reduce(state, { type: 'ACTIVATE', documentId: 'C', at: 10000 });
    state = reduce(state, { type: 'LOAD_READY', documentId: 'C', generation: state.generation });
    state = reduce(state, { type: 'RELOAD', documentId: 'C' });
    state = reduce(state, { type: 'VIEW_CHANGED', documentId: 'C', generation: state.generation,
      viewState: { ...defaultViewState('markdown'), mode: 'source', wrap: false } });
    expect(state.order).toBe(order);
    state = register(['D'], state, 0);
    expect(documentGroups(state).reading.map(doc => doc.id)).toEqual(['A', 'B', 'C', 'D']);
  });

  it('moves only the current successful reading identity, preserving pins, view and explicit session order', () => {
    let state = register(['P', 'Q', 'A', 'B']);
    for (const documentId of ['P', 'Q']) state = reduce(state, { type: 'TOGGLE_PIN', documentId, at: 1 });
    const open = (documentId: string) => {
      state = register([documentId], state);
      const stamp = { documentId, generation: state.generation };
      expect(reduce(state, { type: 'PROMOTE_READING', ...stamp })).toBe(state);
      state = reduce(state, { type: 'LOAD_READY', ...stamp });
      const { documents } = state;
      state = reduce(state, { type: 'PROMOTE_READING', ...stamp });
      expect(state.documents).toBe(documents);
      expect(reduce(state, { type: 'PROMOTE_READING', ...stamp })).toBe(state);
    };
    open('A');
    state = reduce(state, { type: 'VIEW_CHANGED', documentId: 'A', generation: state.generation,
      viewState: { ...defaultViewState('markdown'), mode: 'source', sourceLine: 42 } });
    open('B');
    expect(state.order.readingIds).toEqual(['B', 'A']);
    open('A');
    open('Q');
    expect(state.order).toEqual({ pinnedIds: ['P', 'Q'], readingIds: ['A', 'B'] });
    expect(state.documents.filter(doc => doc.id === 'A')).toMatchObject([{ viewState: { sourceLine: 42 } }]);
    state = reduce(state, { type: 'MOVE_DOCUMENT', documentId: 'A', targetGroup: 'reading', beforeId: null, at: 2 });
    const saved = { ...sessionContent(state), revision: 1 };
    state = restoreDocumentState(saved, state.documents);
    expect(state.order).toEqual({ pinnedIds: ['P', 'Q'], readingIds: ['B', 'A'] });
    open('A');
    expect(state.order).toEqual({ pinnedIds: ['P', 'Q'], readingIds: ['A', 'B'] });
  });

  it('rejects failed and superseded promotions, including a slow previous read of the same ID', () => {
    let state = register(['A', 'B']);
    const slow = { type: 'PROMOTE_READING', documentId: 'B', generation: state.generation } as const;
    state = reduce(state, { ...slow, type: 'LOAD_FAILED', error: readerError('FILE_NOT_FOUND', 'test') });
    expect(reduce(state, slow)).toBe(state);
    state = register(['B'], state);
    state = reduce(state, { type: 'LOAD_READY', documentId: 'B', generation: state.generation });
    expect(reduce(state, slow)).toBe(state);
    expect(state.order.readingIds).toEqual(['A', 'B']);
  });

  it('moves both directions using anchors, rejects stale anchors and toggles pin at group edges', () => {
    let state = register(['D', 'C', 'B', 'A']);
    const active = state.activeDocumentId;
    const move = (documentId: string, targetGroup: 'reading' | 'pinned', beforeId: string | null) => {
      state = reduce(state, { type: 'MOVE_DOCUMENT', documentId, targetGroup, beforeId, at: 2 });
      assertReadingOrder(state.documents, state.order);
    };
    move('D', 'reading', 'B'); expect(state.order.readingIds).toEqual(['C', 'D', 'B', 'A']);
    move('A', 'reading', 'C'); expect(state.order.readingIds).toEqual(['A', 'C', 'D', 'B']);
    move('D', 'pinned', null); move('C', 'pinned', 'D');
    expect(state.order).toEqual({ pinnedIds: ['C', 'D'], readingIds: ['A', 'B'] });
    const unchanged = state;
    move('A', 'pinned', 'B'); expect(state).toBe(unchanged);
    move('C', 'pinned', 'C'); expect(state).toBe(unchanged);
    expect(state.activeDocumentId).toBe(active);
    state = reduce(state, { type: 'TOGGLE_PIN', documentId: 'B', at: 3 });
    expect(state.order.pinnedIds).toEqual(['C', 'D', 'B']);
    state = reduce(state, { type: 'TOGGLE_PIN', documentId: 'D', at: 4 });
    expect(state.order).toEqual({ pinnedIds: ['C', 'B'], readingIds: ['D', 'A'] });
  });

  it('advances synchronously across groups and rejects late loads without wrapping', () => {
    let state = register(['C', 'B', 'A']);
    state = reduce(state, { type: 'TOGGLE_PIN', documentId: 'B', at: 1 });
    state = reduce(state, { type: 'ACTIVATE', documentId: 'B', at: 1 });
    const old = state.generation;
    state = reduce(state, { type: 'NAVIGATE_ADJACENT', direction: 'next', at: 2 });
    expect(state.activeDocumentId).toBe('C');
    state = reduce(state, { type: 'NAVIGATE_ADJACENT', direction: 'next', at: 3 });
    expect(state.activeDocumentId).toBe('A');
    expect(reduce(state, { type: 'LOAD_READY', documentId: 'B', generation: old })).toBe(state);
    expect(reduce(state, { type: 'NAVIGATE_ADJACENT', direction: 'next', at: 4 })).toBe(state);
    state = reduce(state, { type: 'NAVIGATE_ADJACENT', direction: 'previous', at: 5 });
    state = reduce(state, { type: 'NAVIGATE_ADJACENT', direction: 'previous', at: 6 });
    expect(state.activeDocumentId).toBe('B');
    expect(reduce(state, { type: 'NAVIGATE_ADJACENT', direction: 'previous', at: 7 })).toBe(state);
  });

  it('refreshes registration ownership without changing disk baseline or existing metadata', () => {
    let state = reduce(register(['A']), { type: 'REGISTER_BATCH', activate: false, at: 1,
      batch: { failures: [], successes: [{ inputIndex: 0, document: { ...registration('B'), registrationId: 'old', fingerprint: { size: 1, modifiedMs: 1 } } }] } });
    const original = state.documents[1];
    state = reduce(state, { type: 'REGISTER_BATCH', activate: false, at: 2,
      batch: { failures: [], successes: [{ inputIndex: 0, document: { ...registration('B'), registrationId: 'new', fingerprint: { size: 99, modifiedMs: 99 } } }] } });
    expect(state.documents[1]).toMatchObject({ registrationId: 'new', fingerprint: original.fingerprint,
      addedAt: original.addedAt, addedSequence: original.addedSequence, groupJoinedAt: original.groupJoinedAt });
    expect(state.order.readingIds).toEqual(['A', 'B']);
  });

  it('reselection into an existing target preserves its group, position, baseline and view', () => {
    let state = register(['source', 'target', 'other']);
    state = reduce(state, { type: 'TOGGLE_PIN', documentId: 'source', at: 1 });
    const target = state.documents[1];
    state = reduce(state, { type: 'RESELECT_MERGE', sourceId: 'source', document: { ...registration('target'), registrationId: 'new' }, at: 2 });
    expect(state.order).toEqual({ pinnedIds: [], readingIds: ['target', 'other'] });
    expect(state.documents.find(doc => doc.id === 'target')).toMatchObject({ group: 'reading', pinnedAt: null,
      viewState: target.viewState, addedAt: target.addedAt, registrationId: 'new' });
  });

  it('reopening a missing entry uses its source slot even if the replacement is already listed', () => {
    let state = register(['source', 'target', 'other']);
    state = reduce(state, { type: 'TOGGLE_PIN', documentId: 'other', at: 1 });
    state = reduce(state, { type: 'TOGGLE_PIN', documentId: 'source', at: 2 });
    const original = state.documents.find(doc => doc.id === 'source')!;
    state = reduce(state, { type: 'RESELECT_MERGE', sourceId: 'source', keepSourcePosition: true, at: 3,
      document: { ...registration('target'), registrationId: 'new', displayName: 'renamed.md', displayPath: '/tmp/renamed.md' } });
    expect(state.order).toEqual({ pinnedIds: ['other', 'target'], readingIds: [] });
    expect(state.documents.find(doc => doc.id === 'target')).toMatchObject({ group: 'pinned', pinnedAt: original.pinnedAt,
      registrationId: 'new', displayName: 'renamed.md', displayPath: '/tmp/renamed.md' });
    expect(state.activeDocumentId).toBe('target');
  });
});
