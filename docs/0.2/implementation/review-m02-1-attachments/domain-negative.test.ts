import { expect, it } from 'vitest';
import { createDocumentState, reduceDocumentState } from '../../../../src/app/document-store';
import { defaultLayout, defaultViewState } from '../../../../src/domain/document';
import { parseSessionSnapshot } from '../../../../src/session/schema';
import { sessionContent } from '../../../../src/session/snapshot';
import { register } from '../../../../tests/domain/helpers';

it('independent deterministic model: 3000 anchored moves preserve both groups and reject stale anchors', () => {
  let state = register(['A', 'B', 'C', 'D', 'E']);
  let pinned: string[] = [], reading = ['E', 'D', 'C', 'B', 'A'];
  let seed = 417;
  const random = (max: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % max; };
  for (let step = 0; step < 3000; step++) {
    const documentId = ['A', 'B', 'C', 'D', 'E', 'missing'][random(6)];
    const targetGroup = random(2) ? 'pinned' : 'reading';
    const beforeId = ['A', 'B', 'C', 'D', 'E', 'stale', null][random(7)];
    const target = targetGroup === 'pinned' ? pinned : reading;
    if (documentId !== 'missing' && beforeId !== documentId && (beforeId === null || target.includes(beforeId))) {
      pinned = pinned.filter(id => id !== documentId); reading = reading.filter(id => id !== documentId);
      const result = targetGroup === 'pinned' ? pinned : reading;
      result.splice(beforeId === null ? result.length : result.indexOf(beforeId), 0, documentId);
    }
    state = reduceDocumentState(state, { type: 'MOVE_DOCUMENT', documentId, targetGroup, beforeId, at: step });
    expect(state.order).toEqual({ pinnedIds: pinned, readingIds: reading });
    expect(state.activeDocumentId).toBe('E');
    expect(() => parseSessionSnapshot({ ...sessionContent(state), revision: step + 1 })).not.toThrow();
  }
});

it('strict v2 rejects independently mutated metadata, ownership, view and order shapes', () => {
  const base = structuredClone({ ...sessionContent(register(['A', 'B'])), revision: 17 });
  const mutations: Array<(raw: any) => void> = [
    raw => { raw.documents[0].addedSequence = raw.documents[1].addedSequence; },
    raw => { raw.documents[0].registrationId = 'runtime-owner'; },
    raw => { raw.documents[0].dirty = true; },
    raw => { raw.documents[0].language = 'typescript'; },
    raw => { raw.documents[0].viewState.kind = 'text'; },
    raw => { delete raw.documents[0].viewState.wrap; },
    raw => { raw.documents[0].viewState.splitRatio = Infinity; },
    raw => { raw.order.readingIds[0] = 'unknown'; },
    raw => { raw.order.readingIds.reverse(); raw.order.pinnedIds.push(raw.order.readingIds[0]); },
    raw => { raw.activeDocumentId = null; },
    raw => { raw.layout.outlineWidth = NaN; },
    raw => { raw.schemaVersion = 77; },
  ];
  for (const mutate of mutations) {
    const raw = structuredClone(base); mutate(raw);
    expect(() => parseSessionSnapshot(raw)).toThrow();
  }
  for (const kind of ['text', 'code'] as const) {
    const state = reduceDocumentState(createDocumentState([], null, defaultLayout()), {
      type: 'REGISTER_BATCH', at: 10, batch: { failures: [], successes: [{ inputIndex: 0, document: {
        id: kind, fileRef: 'ref-' + kind, displayName: kind === 'code' ? 'a.tsx' : 'a.txt', displayPath: '/a',
        kind, language: kind === 'code' ? 'tsx' : null,
      } }] },
    });
    const document = state.documents[0];
    const changed = { ...defaultViewState(kind), mode: 'preview' as const, splitRatio: 0.73, wrap: false, codePreviewFormatting: true };
    const next = reduceDocumentState(state, { type: 'VIEW_CHANGED', documentId: kind, generation: state.generation, viewState: changed });
    const parsed = parseSessionSnapshot({ ...sessionContent(next), revision: 1 });
    expect(parsed.documents[0].viewState).toEqual(changed);
    expect(parsed.documents[0].language).toBe(document.language);
  }
});
