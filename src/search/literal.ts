import { SEARCH_LIMITS, yieldSearch, type PreviewSearchQuery } from './contracts';

/** Escaped literal regexp preserves UTF-16 offsets even when Unicode case folding changes string length. */
export async function findLiteral(text: string, query: Pick<PreviewSearchQuery, 'text' | 'caseSensitive'>,
  signal: AbortSignal, limit: number = SEARCH_LIMITS.matches): Promise<{ offsets: number[]; truncated: boolean }> {
  signal.throwIfAborted();
  if (!query.text) return { offsets: [], truncated: false };
  const escaped = query.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const expression = new RegExp(escaped, query.caseSensitive ? 'gu' : 'giu');
  const offsets: number[] = [];
  let next = 0;
  for (let start = 0; start < text.length; start += SEARCH_LIMITS.chunk) {
    signal.throwIfAborted();
    const end = Math.min(text.length, start + SEARCH_LIMITS.chunk);
    const chunk = text.slice(start, Math.min(text.length, end + query.text.length));
    expression.lastIndex = Math.max(0, next - start);
    let match: RegExpExecArray | null;
    while ((match = expression.exec(chunk))) {
      const offset = start + match.index;
      if (offset >= end) break;
      if (offsets.length >= limit) return { offsets, truncated: true };
      offsets.push(offset); next = offset + match[0].length;
    }
    if (end < text.length) await yieldSearch(signal);
  }
  return { offsets, truncated: false };
}
