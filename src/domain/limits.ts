import type { DocumentKind } from './document';
import { ReaderFailure, readerError } from './errors';
import { fileTypeForName } from './file-types';

export const MiB = 1024 * 1024;
export const LIMITS = Object.freeze({
  pdfBytes: 100 * MiB,
  pdfPages: 1000,
  clipboardCharacters: 50 * MiB,
  textBytes: 5 * MiB,
  htmlEditBytes: 50 * MiB,
  htmlBytes: 200 * MiB,
  htmlPageBytes: 64 * 1024,
  textLines: 50_000,
  renderedNodes: 50_000,
  resourceBytes: 20 * MiB,
  documentResourceBytes: 100 * MiB,
  readRangeBytes: MiB,
  pdfRangeCacheBytes: 8 * MiB,
  sessionDebounceMs: 500,
});

export function documentKindForName(name: string): DocumentKind | null {
  return fileTypeForName(name)?.kind ?? null;
}

// Full HTML previews above the edit limit require an explicit read-only request.
export function textReadLimit(kind: DocumentKind, writable: boolean | undefined, allowLargeHtml = false): number {
  if (kind !== 'html' || writable === undefined) return LIMITS.textBytes;
  return !writable && allowLargeHtml ? LIMITS.htmlBytes : LIMITS.htmlEditBytes;
}

export function assertDocumentSize(kind: DocumentKind, sizeBytes: number, operationId: string): void {
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
    throw new ReaderFailure(readerError('INVALID_SIZE', operationId));
  }
  const limit = kind === 'pdf' ? LIMITS.pdfBytes : textReadLimit(kind, false, true);
  if (sizeBytes > limit) {
    throw new ReaderFailure(readerError('FILE_TOO_LARGE', operationId, { detail: { limit, actual: sizeBytes } }));
  }
}

export function assertReadRange(offset: number, length: number, sizeBytes: number): void {
  if (![offset, length, sizeBytes].every(value => Number.isSafeInteger(value) && value >= 0)
    || length > LIMITS.readRangeBytes || offset > sizeBytes || length > sizeBytes - offset) {
    throw new ReaderFailure(readerError('INVALID_RANGE', 'read-range'));
  }
}
