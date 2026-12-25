import { describe, expect, it } from 'vitest';
import fixture from '../fixtures/session/v1-order.json';
import { reduceDocumentState as reduce } from '../../src/app/document-store';
import { defaultViewState, ZOOM_PERCENTAGES } from '../../src/domain/document';
import { ReaderFailure } from '../../src/domain/errors';
import { migrateSessionV1, parseSessionSnapshot, parseViewState } from '../../src/session/schema';
import { restoreDocumentState, sessionContent } from '../../src/session/snapshot';
import { register, registration } from './helpers';

function legacy(source: unknown) {
  const value = structuredClone(source) as any;
  for (const doc of value.documents) { delete doc.path; doc.fileRef = null; }
  return value;
}
function snapshot() { return { ...sessionContent(register(['A', 'B'])), revision: 1 }; }

it('normalizes historical HTML wrapping while retaining its mode, anchor and split ratio', () => {
  const state = reduce(register([]), { type: 'REGISTER_BATCH', at: 1, batch: { successes: [{ inputIndex: 0, document: registration('html', 'html') }], failures: [] } });
  const saved = { ...sessionContent(state), revision: 1 };
  const view = { ...defaultViewState('html'), mode: 'split' as const, wrap: true, splitRatio: .64, anchor: { id: 'chapter', ratio: .2, fallbackRatio: .7 } };
  const restored = parseSessionSnapshot({ ...saved, documents: saved.documents.map(document => ({ ...document, viewState: view })) });
  expect(restored.documents[0].viewState).toEqual({ ...view, wrap: false });
});

describe('v2 migration and strict session contract', () => {
  const textViews = [defaultViewState('markdown'), defaultViewState('html'), defaultViewState('text'), defaultViewState('code')];
  it.each(textViews)('restores $kind zoom and defaults older sessions to 100%', defaults => {
    const { zoomPercent, ...legacyView } = defaults;
    const kind = defaults.kind;
    expect(zoomPercent).toBe(100);
    expect(parseViewState(legacyView, kind)).toEqual(defaults);
    for (const percent of ZOOM_PERCENTAGES) {
      const view = { ...legacyView, zoomPercent: percent };
      expect(parseViewState(view, kind)).toEqual(view);
    }
    for (const invalid of [null, '125', 0, 101, 201]) {
      expect(() => parseViewState({ ...legacyView, zoomPercent: invalid }, kind)).toThrow(ReaderFailure);
    }
  });

  it.each(['fit-width', 'fit-page'])('preserves PDF %s without accepting a fixed scale', mode => {
    const view = { ...defaultViewState('pdf'), page: 7, zoom: { mode } };
    expect(parseViewState(view, 'pdf')).toEqual(view);
    expect(() => parseViewState({ ...view, zoom: { mode, value: 1 } }, 'pdf')).toThrow();
  });

  it.each(['code', 'text'] as const)('restores legacy %s views in the editor, retaining wrapping and source position', kind => {
    for (const mode of ['preview', 'split']) {
      const view = { ...defaultViewState(kind), mode, driver: 'preview', codePreviewFormatting: true, syncEnabled: true,
        wrap: true, sourceLine: 42, sourceLineRatio: .5, sourceX: 16 };
      expect(parseViewState(view, kind)).toEqual({ ...view, mode: 'source', driver: 'source', codePreviewFormatting: false, syncEnabled: false });
    }
  });

  it('expands once on distinct files, even across restarts and background registrations', () => {
    const first = register(['A', 'A']);
    expect(first.layout).toMatchObject({ sidebarVisible: false, sidebarAutoExpand: true });
    const restored = restoreDocumentState({ ...sessionContent(first), revision: 1 }, []);
    const second = reduce(restored, { type: 'REGISTER_BATCH', activate: false, at: 2,
      batch: { successes: [{ inputIndex: 0, document: registration('B') }], failures: [] } });
    expect(second.layout).toMatchObject({ sidebarVisible: true, sidebarAutoExpand: false });
    const single = reduce(second, { type: 'CLOSE', documentId: 'B', at: 3 });
    expect(single.layout.sidebarVisible).toBe(true);
    const hidden = reduce(single, { type: 'LAYOUT_CHANGED', layout: { ...single.layout, sidebarVisible: false } });
    expect(register(['B'], restoreDocumentState({ ...sessionContent(hidden), revision: 4 }, [])).layout.sidebarVisible).toBe(false);
  });

  it('preserves old sidebar choices and recognizes the old width-based outline default', () => {
    const saved = snapshot();
    const layout = { sidebarVisible: false, outlineVisible: true, sidebarWidth: 228, outlineWidth: 216, windowWidth: 1180, windowHeight: 800 };
    expect(restoreDocumentState({ ...saved, layout }, []).layout).toMatchObject({ sidebarAutoExpand: false, outlineAuto: true });
    expect(restoreDocumentState({ ...saved, layout: { ...layout, windowWidth: 900 } }, []).layout.outlineAuto).toBe(false);
    expect(restoreDocumentState({ ...saved, layout: { ...layout, outlineVisible: false } }, []).layout.outlineAuto).toBe(false);
  });

  it.each(fixture.cases)('preserves legacy visible order: $name', ({ source, expected }) => {
    const migrated = migrateSessionV1(legacy(source), fixture.migrationAt);
    expect(migrated.order).toEqual(expected);
    expect(migrated.layout).toMatchObject({ sidebarVisible: false, outlineVisible: true, sidebarWidth: 228, outlineWidth: 216 });
    expect(migrated.documents.every(doc => doc.addedAt === fixture.migrationAt && doc.groupJoinedAt === fixture.migrationAt)).toBe(true);
    expect(migrated.documents.map(doc => doc.viewState)).toEqual(expect.arrayContaining([expect.objectContaining({ mode: 'split', sourceLine: 12, splitRatio: .63, syncEnabled: false })]));
    expect(parseSessionSnapshot(migrated, 999999)).toEqual(migrated);
    const state = restoreDocumentState(migrated, []);
    expect(state.order).toEqual(expected);
    expect(reduce(state, { type: 'RELOAD', documentId: 'c' }).order).toEqual(expected);
    expect(state.activeDocumentId).toBe('c');
    expect(new Set(migrated.documents.map(doc => doc.addedSequence)).size).toBe(migrated.documents.length);
  });

  it('roundtrips code/text prefs and preferred widths independently from layout and activation', () => {
    let state = reduce(register(['A']), { type: 'REGISTER_BATCH', at: 2, batch: { failures: [], successes: [
      { inputIndex: 0, document: { ...registration('json', 'code'), displayName: 'source.json', language: 'json' } },
      { inputIndex: 1, document: { ...registration('text', 'text'), displayName: 'README' } },
    ] } });
    state = reduce(state, { type: 'VIEW_CHANGED', documentId: 'text', generation: state.generation,
      viewState: { ...defaultViewState('text'), mode: 'preview', wrap: false, splitRatio: .7, sourceLine: 15 } });
    state = reduce(state, { type: 'LAYOUT_CHANGED', layout: { ...state.layout, sidebarWidth: 333, outlineWidth: 301 } });
    const saved = parseSessionSnapshot({ ...sessionContent(state), revision: 8 });
    const restored = restoreDocumentState(saved, []);
    expect(restored.order).toEqual(state.order);
    expect(restored.layout).toEqual(state.layout);
    expect(restored.documents[2].viewState).toMatchObject({ kind: 'text', mode: 'source', wrap: false, splitRatio: .7, sourceLine: 15 });
    expect(restored.documents[1]).toMatchObject({ kind: 'code', language: 'json', viewState: { kind: 'code', mode: 'source', codePreviewFormatting: false, wrap: false } });
  });

  it.each([
    (x: any) => { x.order.readingIds.push('A'); },
    (x: any) => { x.order.readingIds.pop(); },
    (x: any) => { x.order.readingIds[0] = 'missing'; },
    (x: any) => { x.order.pinnedIds.push(x.order.readingIds.pop()); },
    (x: any) => { x.documents[0].group = 'pinned'; },
    (x: any) => { x.documents[0].language = 'javascript'; },
    (x: any) => { delete x.documents[0].language; },
    (x: any) => { x.documents[0].addedSequence = x.documents[1].addedSequence; },
    (x: any) => { x.documents[0].addedAt = -1; },
    (x: any) => { x.documents[0].viewState.mode = 'edit'; },
    (x: any) => { delete x.documents[0].viewState.wrap; },
    (x: any) => { x.layout.sidebarWidth = 0; },
    (x: any) => { x.layout.outlineWidth = Infinity; },
    (x: any) => { x.layout.sidebarAutoExpand = 1; },
    (x: any) => { x.layout.outlineAuto = null; },
    (x: any) => { x.documents[0].fingerprint = null; },
    (x: any) => { x.order.extra = []; },
  ])('rejects invalid v2 metadata before enqueue or restore', mutate => {
    const raw = structuredClone(snapshot()); mutate(raw);
    expect(() => parseSessionSnapshot(raw)).toThrow(ReaderFailure);
  });

  it('rejects injected v2 fields in legacy input rather than treating them as migrated defaults', () => {
    const value = legacy(fixture.cases[0].source);
    value.documents[0].viewState.wrap = false;
    expect(() => migrateSessionV1(value, fixture.migrationAt)).toThrow(ReaderFailure);
  });
});
