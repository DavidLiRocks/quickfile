import type { EditorState } from '@codemirror/state';
import type { SearchQuery } from '@codemirror/search';

export interface SourceMatch { readonly from: number; readonly to: number }
export interface SourceSearchIndex {
  readonly matches: readonly SourceMatch[]; readonly limited: boolean; readonly durationMs: number; readonly maxSliceMs: number;
}
export const SOURCE_SEARCH_LIMITS = Object.freeze({ queryLength: 256, matches: 50_000, replaceMatches: 5_000, chunk: 2_048, sliceMs: 6, highlights: 1_000 });
const yieldTask = () => new Promise<void>(resolve => setTimeout(resolve, 0));

/** Bounded CM literal cursors allow cancellation even for no-match scans. */
export async function indexSourceMatches(state: EditorState, query: SearchQuery, signal: AbortSignal): Promise<SourceSearchIndex | null> {
  const started = performance.now(); let slice = started, maxSliceMs = 0, lastEnd = 0;
  const matches: SourceMatch[] = [];
  if (!query.valid || query.search.length > SOURCE_SEARCH_LIMITS.queryLength) return { matches, limited: false, durationMs: 0, maxSliceMs: 0 };
  // Each source code point contributes at least one normalized code unit. Two
  // source units per normalized query unit covers surrogate pairs at boundaries.
  const overlap = query.search.normalize('NFKD').toLowerCase().length * 2 + 2;
  const finish = (limited: boolean): SourceSearchIndex => ({ matches, limited, durationMs: performance.now() - started, maxSliceMs: Math.max(maxSliceMs, performance.now() - slice) });
  for (let position = 0; position < state.doc.length;) {
    if (signal.aborted) return null;
    let end = Math.min(state.doc.length, position + SOURCE_SEARCH_LIMITS.chunk);
    const unit = state.doc.sliceString(end, end + 1).charCodeAt(0);
    if (unit >= 0xdc00 && unit <= 0xdfff) end++;
    const cursor = query.getCursor(state, Math.max(position, lastEnd), Math.min(state.doc.length, end + overlap));
    for (let next = cursor.next(); !next.done && next.value.from < end; next = cursor.next()) {
      if (signal.aborted) return null;
      if (matches.length === SOURCE_SEARCH_LIMITS.matches) return finish(true);
      const match = { from: next.value.from, to: next.value.to }; matches.push(match); lastEnd = match.to;
      if (matches.length % 256 === 0 && performance.now() - slice >= SOURCE_SEARCH_LIMITS.sliceMs) {
        maxSliceMs = Math.max(maxSliceMs, performance.now() - slice); await yieldTask(); slice = performance.now();
      }
    }
    position = Math.max(end, lastEnd);
    if (performance.now() - slice >= SOURCE_SEARCH_LIMITS.sliceMs) { maxSliceMs = Math.max(maxSliceMs, performance.now() - slice); await yieldTask(); slice = performance.now(); }
  }
  return signal.aborted ? null : finish(false);
}

export function sourceMatchAt(matches: readonly SourceMatch[], position: number): number {
  let left = 0, right = matches.length;
  while (left < right) { const middle = (left + right) >>> 1; if (matches[middle].from < position) left = middle + 1; else right = middle; }
  return left;
}
