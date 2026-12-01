import { EditorState } from '@codemirror/state';
import { SearchQuery } from '@codemirror/search';
import { describe, expect, it } from 'vitest';
import { indexSourceMatches, sourceMatchAt, SOURCE_SEARCH_LIMITS } from '../../src/ui/source-search-task';

describe('cancelable bounded CodeMirror literal search', () => {
  it('matches the standard cursor across chunk boundaries, Unicode normalization, and non-overlap', async () => {
    for (const [text, needle, caseSensitive] of [
      ['a'.repeat(2047) + 'needle' + 'a'.repeat(2044) + 'needle', 'needle', false],
      ['a'.repeat(2047) + '😀NEEDLE café\n' + 'a'.repeat(2047) + '😀needle cafe\u0301', '😀needle', false],
      ['a'.repeat(2046) + 'cafe\u0301' + 'a'.repeat(2046) + 'café', 'café', false],
      ['a'.repeat(10_001), 'aaa', false], ['\\n\n\\n', '\\n', true],
    ] as const) {
      const state = EditorState.create({ doc: text }), query = new SearchQuery({ search: needle, caseSensitive, literal: true });
      const expected = [], cursor = query.getCursor(state);
      for (let next = cursor.next(); !next.done; next = cursor.next()) expected.push({ from: next.value.from, to: next.value.to });
      const actual = await indexSourceMatches(state, query, new AbortController().signal);
      expect(actual?.matches).toEqual(expected); expect(actual?.limited).toBe(false);
    }
  });
  it('limits matching and reports a lower bound rather than pretending it counted the entire document', async () => {
    const state = EditorState.create({ doc: 'a'.repeat(5 * 1024 * 1024) });
    const result = await indexSourceMatches(state, new SearchQuery({ search: 'a', literal: true }), new AbortController().signal);
    expect(result?.limited).toBe(true); expect(result?.matches).toHaveLength(SOURCE_SEARCH_LIMITS.matches);
  });
  it('yields and cancels a 5MiB no-match scan, including cancellation before work', async () => {
    const abort = new AbortController(), state = EditorState.create({ doc: 'a'.repeat(5 * 1024 * 1024) }), query = new SearchQuery({ search: 'z', literal: true });
    setTimeout(() => abort.abort(), 0);
    expect(await indexSourceMatches(state, query, abort.signal)).toBeNull();
    expect(await indexSourceMatches(state, query, abort.signal)).toBeNull();
  });
  it('binary searches cached matches for navigation without rescanning the text', () => {
    const matches = [{ from: 2, to: 4 }, { from: 6, to: 8 }, { from: 10, to: 12 }];
    expect(sourceMatchAt(matches, 0)).toBe(0); expect(sourceMatchAt(matches, 2)).toBe(0);
    expect(sourceMatchAt(matches, 5)).toBe(1); expect(sourceMatchAt(matches, 20)).toBe(3);
  });
});
