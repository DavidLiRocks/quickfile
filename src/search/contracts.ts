import type { PreviewStamp } from '../formatters/contracts';
import type { PdfZoom } from '../domain/document';

export type PreviewSearchScope = 'preview' | 'pdf';
export interface PreviewSearchQuery { readonly text: string; readonly caseSensitive: boolean; readonly requestId: string }
export type PreviewMatchLocation =
  | Readonly<{ kind: 'text' | 'dom'; from: number; to: number }>
  | Readonly<{ kind: 'pdf'; page: number; textItem: number; offset: number; endTextItem: number; endOffset: number }>
  | Readonly<{ kind: 'html'; index: number }>;
export interface PreviewSearchMatch { readonly id: number; readonly location: PreviewMatchLocation }
export interface PreviewSearchResult {
  readonly stamp: PreviewStamp;
  readonly scope: PreviewSearchScope;
  readonly requestId: string;
  readonly query: string;
  readonly caseSensitive: boolean;
  readonly matches: readonly PreviewSearchMatch[];
  readonly status: 'ok' | 'no-text' | 'limited';
  readonly truncated: boolean;
  readonly searchedUnits: number;
  readonly totalUnits: number;
}
export type PreviewNavigationResult = Readonly<{ accepted: true }> | Readonly<{ accepted: false; reason: string }>;
export interface PreviewSearchTarget {
  readonly stamp: PreviewStamp;
  readonly scope: PreviewSearchScope;
  search(query: PreviewSearchQuery, signal?: AbortSignal): Promise<PreviewSearchResult>;
  navigate(result: PreviewSearchResult, index: number, signal?: AbortSignal): Promise<PreviewNavigationResult>;
  clear(): void;
}
export type PdfCommand = Readonly<{ type: 'previous-page' | 'next-page' | 'zoom-out' | 'zoom-in' | 'fit-width' | 'fit-page' }>
  | Readonly<{ type: 'set-zoom'; value: number }>
  | Readonly<{ type: 'go-to-page'; page: number }>;
export interface PdfPreviewStatus {
  readonly documentId: string; readonly generation: number; readonly page: number; readonly pageCount: number;
  readonly zoomMode?: PdfZoom['mode']; readonly zoomPercent?: number;
}
/** Optional adapter protocol; old adapters need not implement unsupported capabilities. */
export interface PreviewCapabilities {
  readRenderedText?(signal: AbortSignal): Promise<string>;
  getSearchTarget?(): PreviewSearchTarget | null;
  command?(command: PdfCommand): Promise<PreviewNavigationResult>;
  getPreviewStatus?(): PdfPreviewStatus | null;
  subscribePreviewStatus?(listener: (status: PdfPreviewStatus | null) => void): () => void;
}
export const SEARCH_LIMITS = Object.freeze({ query: 1024, matches: 5000, text: 5 * 1024 * 1024, nodes: 50_000, pdfItems: 10_000, pdfPages: 1000, chunk: 32_768 });
export const cancelledSearch = () => new DOMException('Preview search cancelled or stale', 'AbortError');
export function checkSearchQuery(query: PreviewSearchQuery): void {
  if (typeof query.text !== 'string' || query.text.length > SEARCH_LIMITS.query || typeof query.caseSensitive !== 'boolean'
    || typeof query.requestId !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(query.requestId)) throw new RangeError('SEARCH_QUERY_LIMIT');
}
export function yieldSearch(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(cancelledSearch()); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); signal.aborted ? reject(cancelledSearch()) : resolve(); }, 0);
    signal.addEventListener('abort', abort, { once: true });
  });
}
