import type { PreviewStamp } from '../formatters/contracts';
import { SEARCH_LIMITS, type PreviewSearchTarget, type PreviewNavigationResult } from './contracts';
import { findLiteral } from './literal';
import { createPreviewSearchTarget } from './target';

export interface TextPreviewSearchOptions {
  readonly text: string; readonly stamp: PreviewStamp; readonly signal?: AbortSignal; isCurrent?(): boolean;
  navigate(from: number, to: number, signal: AbortSignal): void | PreviewNavigationResult | Promise<void | PreviewNavigationResult>;
  clear(): void;
}
export function createTextPreviewSearchTarget(options: TextPreviewSearchOptions): PreviewSearchTarget {
  return createPreviewSearchTarget({ ...options, scope: 'preview', clearHighlight: options.clear,
    async collect(query, signal) {
      const text = options.text.slice(0, SEARCH_LIMITS.text), limited = text.length !== options.text.length;
      const found = await findLiteral(text, query, signal);
      return { locations: found.offsets.map(from => ({ kind: 'text' as const, from, to: from + query.text.length })),
        status: limited ? 'limited' : text.trim() ? 'ok' : 'no-text', truncated: limited || found.truncated, searchedUnits: text.length, totalUnits: options.text.length };
    },
    async locate(location, signal) {
      if (location.kind !== 'text') return { accepted: false, reason: 'INVALID_LOCATION' };
      return await options.navigate(location.from, location.to, signal) ?? { accepted: true };
    },
  });
}
