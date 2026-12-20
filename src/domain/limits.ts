import type { DocumentKind } from './document';
import { ReaderFailure, readerError } from './errors';
import { fileTypeForName } from './file-types';

export const MiB = 1024 * 1024;
export const LIMITS = Object.freeze({
  pdfBytes: 100 * MiB,
  pdfPages: 1000,
  textBytes: 5 * MiB,
  htmlBytes: 20 * MiB,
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

// Only a read-only HTML snapshot may exceed the editable text budget.
export function textReadLimit(kind: DocumentKind, writable: boolean | undefined, editLimit: number = LIMITS.textBytes): number {
  return kind === 'html' && writable === false ? LIMITS.htmlBytes : editLimit;
}

export function assertDocumentSize(kind: DocumentKind, sizeBytes: number, operationId: string): void {
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
    throw new ReaderFailure(readerError('INVALID_SIZE', operationId));
  }
  const limit = kind === 'pdf' ? LIMITS.pdfBytes : textReadLimit(kind, false);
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
