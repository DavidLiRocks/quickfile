export type FormatLanguage = 'json' | 'xml' | 'javascript' | 'jsx' | 'typescript' | 'tsx' | 'css' | 'python' | 'go' | 'html';
export interface PreviewStamp { readonly documentId: string; readonly rendererGeneration: number; readonly bufferRevision: number; readonly requestId: string }
export interface FormatRequest { readonly stamp: PreviewStamp; readonly language: FormatLanguage; readonly text: string }
export type FormatReply = { stamp: PreviewStamp; ok: true; text: string; durationMs: number }
  | { stamp: PreviewStamp; ok: false; code: 'SYNTAX' | 'UNSUPPORTED_STRUCTURE' | 'LIMIT' | 'CANCELLED' | 'TIMEOUT' | 'ENGINE'; message: string };
export const FORMAT_LIMITS = Object.freeze({ bytes: 5 * 1024 * 1024, lines: 50_000, deadlineMs: 3_000, diagnosticBytes: 8 * 1024 });
export function sameStamp(a: PreviewStamp, b: PreviewStamp): boolean {
  return a.documentId === b.documentId && a.rendererGeneration === b.rendererGeneration && a.bufferRevision === b.bufferRevision && a.requestId === b.requestId;
}
export function assertFormatSize(text: string): void {
  if (new TextEncoder().encode(text).length > FORMAT_LIMITS.bytes || (text.match(/\r\n|\r|\n/g) ?? []).length + 1 > FORMAT_LIMITS.lines) throw new Error('LIMIT');
}
