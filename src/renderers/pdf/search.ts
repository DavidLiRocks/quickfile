import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { PreviewStamp } from '../../formatters/contracts';
import { SEARCH_LIMITS, yieldSearch, type PreviewMatchLocation, type PreviewNavigationResult, type PreviewSearchTarget } from '../../search/contracts';
import { findLiteral } from '../../search/literal';
import { textPieceAt } from '../../search/pieces';
import { createPreviewSearchTarget } from '../../search/target';
import { abortable } from './task-lifetime';

interface PdfPiece { item: number; start: number; end: number }
interface IndexedPage { text: string; pieces: PdfPiece[]; limited: boolean }
export interface PdfSearchOptions {
  pdf: Pick<PDFDocumentProxy, 'numPages' | 'getPage'>; stamp: PreviewStamp; signal: AbortSignal; isCurrent(): boolean;
  releasePage?(page: PDFPageProxy, pageNumber: number): void;
  navigate(location: Extract<PreviewMatchLocation, { kind: 'pdf' }>, signal: AbortSignal): Promise<PreviewNavigationResult>;
  clear(): void;
}
/** Text-only serial extraction. Search never calls render() or allocates a canvas/text layer. */
export function createPdfSearchTarget(options: PdfSearchOptions): PreviewSearchTarget {
  const pages = new Map<number, IndexedPage>();
  let bytes = 0, serial: Promise<unknown> = Promise.resolve(), extractionFailed = false;
  const pending = new Map<number, Promise<IndexedPage>>();
  options.signal.addEventListener('abort', () => { pages.clear(); pending.clear(); }, { once: true });
  const extract = (number: number): Promise<IndexedPage> => {
    const cached = pages.get(number); if (cached) return Promise.resolve(cached);
    const active = pending.get(number); if (active) return active;
    const task = serial.catch(() => {}).then(async () => {
      options.signal.throwIfAborted();
      const page = await options.pdf.getPage(number); let result: IndexedPage;
      try {
        options.signal.throwIfAborted();
        // PDF.js getTextContent has no per-call AbortSignal. A single outstanding RPC is
        // shared; caller cancellation stops waiting and prevents extracting another page.
        const content = await page.getTextContent(); options.signal.throwIfAborted();
        const chunks: string[] = [], pieces: PdfPiece[] = []; let length = 0, limited = false;
        for (let item = 0; item < content.items.length; item++) {
          if (item >= SEARCH_LIMITS.pdfItems || bytes + length >= SEARCH_LIMITS.text) { limited = true; break; }
          const entry = content.items[item]; if (!('str' in entry)) continue;
          const value = entry.str.slice(0, SEARCH_LIMITS.text - bytes - length);
          pieces.push({ item, start: length, end: length + value.length }); chunks.push(value); length += value.length;
          if (value.length < entry.str.length) { limited = true; break; }
          if (entry.hasEOL && bytes + length < SEARCH_LIMITS.text) { chunks.push('\n'); length++; }
        }
        result = { text: chunks.join(''), pieces, limited }; bytes += result.text.length;
        pages.set(number, result);
      } finally { options.releasePage?.(page, number); }
      return result;
    });
    pending.set(number, task); serial = task;
    void task.then(() => pending.delete(number), () => { pending.delete(number); }); return task;
  };
  return createPreviewSearchTarget({ stamp: options.stamp, scope: 'pdf', signal: options.signal, isCurrent: options.isCurrent, clearHighlight: options.clear,
    async collect(query, signal) {
      const locations: PreviewMatchLocation[] = []; let limited = false, hasText = false, searchedUnits = 0;
      const totalUnits = options.pdf.numPages, count = Math.min(totalUnits, SEARCH_LIMITS.pdfPages);
      for (let page = 1; page <= count; page++) {
        signal.throwIfAborted();
        if (bytes >= SEARCH_LIMITS.text && !pages.has(page)) { limited = true; break; }
        let indexed: IndexedPage;
        try { indexed = await abortable(extract(page), signal); }
        catch (cause) { signal.throwIfAborted(); options.signal.throwIfAborted(); extractionFailed = true; limited = true; searchedUnits++; await yieldSearch(signal); continue; }
        signal.throwIfAborted(); searchedUnits++; limited ||= indexed.limited; hasText ||= !!indexed.text.trim();
        const found = await findLiteral(indexed.text, query, signal, SEARCH_LIMITS.matches - locations.length);
        for (const offset of found.offsets) {
          const end = offset + query.text.length;
          const first = textPieceAt(indexed.pieces, offset), last = textPieceAt(indexed.pieces, end, true);
          if (first && last) locations.push({ kind: 'pdf', page, textItem: first.item, offset: offset - first.start, endTextItem: last.item, endOffset: end - last.start });
        }
        if (found.truncated) { limited = true; break; }
        await yieldSearch(signal);
      }
      limited ||= count < totalUnits || extractionFailed;
      return { locations, status: limited ? 'limited' : hasText ? 'ok' : 'no-text', truncated: limited, searchedUnits, totalUnits };
    },
    async locate(location, signal) {
      if (location.kind !== 'pdf') return { accepted: false, reason: 'INVALID_LOCATION' };
      return options.navigate(location, signal);
    },
  });
}
