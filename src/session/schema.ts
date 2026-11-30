import { copyViewState, type DocumentKind, type Fingerprint, type LayoutState, type ViewState } from '../domain/document';
import { ReaderFailure, readerError } from '../domain/errors';
import { LIMITS } from '../domain/limits';

/** Frontend save DTO. Native resolves registered references to paths when writing disk JSON. */
export interface SessionDocument {
  readonly id: string;
  readonly fileRef: string | null;
  readonly kind: DocumentKind;
  readonly pinnedAt: number | null;
  readonly pinOrder: number | null;
  readonly lastActivatedAt: number;
  readonly lastActivatedOrder: number;
  readonly fingerprint?: Fingerprint;
  readonly viewState: ViewState;
}

export interface SessionSnapshot {
  readonly schemaVersion: 1;
  readonly revision: number;
  readonly activeDocumentId: string | null;
  readonly documents: readonly SessionDocument[];
  readonly layout: LayoutState;
}

export type SessionContent = Omit<SessionSnapshot, 'revision'>;
type RecordValue = Record<string, unknown>;

function invalid(code = 'SESSION_CORRUPT'): never {
  throw new ReaderFailure(readerError(code, 'session-validate', { scope: 'session', retryable: true }));
}
function object(value: unknown, keys: readonly string[]): RecordValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const result = value as RecordValue;
  if (Object.keys(result).some(key => !keys.includes(key))) return invalid();
  return result;
}
function number(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return invalid();
  return value;
}
function integer(value: unknown, minimum = 0): number {
  const result = number(value);
  if (!Number.isSafeInteger(result) || result < minimum) return invalid();
  return result;
}
function nonnegative(value: unknown): number {
  const result = number(value);
  return result >= 0 ? result : invalid();
}
function text(value: unknown): string {
  if (typeof value !== 'string' || !value.length || value.includes('\0')) return invalid();
  return value;
}
function boolean(value: unknown): boolean {
  return typeof value === 'boolean' ? value : invalid();
}
function clamp(value: unknown, min = 0, max = 1): number {
  return Math.min(max, Math.max(min, number(value)));
}
function kind(value: unknown): DocumentKind {
  if (value === 'markdown' || value === 'html' || value === 'pdf') return value;
  return invalid();
}
function anchor(value: unknown) {
  const data = object(value, ['id', 'ratio', 'fallbackRatio']);
  return Object.freeze({ id: data.id === null ? null : text(data.id),
    ratio: clamp(data.ratio), fallbackRatio: clamp(data.fallbackRatio) });
}

export function parseViewState(value: unknown, documentKind: DocumentKind): ViewState {
  if (documentKind === 'pdf') {
    const data = object(value, ['kind', 'page', 'pageRatio', 'zoom']);
    if (data.kind !== documentKind) return invalid();
    const zoom = object(data.zoom, ['mode', 'value']);
    if (zoom.mode !== 'fit-width' && zoom.mode !== 'fixed') return invalid();
    if (zoom.mode === 'fit-width' && zoom.value !== undefined) return invalid();
    return copyViewState({ kind: 'pdf', page: Math.min(LIMITS.pdfPages, integer(data.page, 1)), pageRatio: clamp(data.pageRatio),
      zoom: zoom.mode === 'fixed' ? { mode: 'fixed', value: clamp(zoom.value, 0.5, 2) } : { mode: 'fit-width' } });
  }
  if (documentKind === 'html') {
    const data = object(value, ['kind', 'anchor']);
    if (data.kind !== documentKind) return invalid();
    return copyViewState({ kind: 'html', anchor: anchor(data.anchor) });
  }
  const data = object(value, ['kind', 'sourceLine', 'sourceLineRatio', 'sourceX', 'preview', 'previewX', 'driver', 'syncEnabled', 'splitRatio']);
  if (data.kind !== documentKind || (data.driver !== 'source' && data.driver !== 'preview')) return invalid();
  return copyViewState({ kind: 'markdown', sourceLine: Math.min(LIMITS.textLines - 1, integer(data.sourceLine)),
    sourceLineRatio: clamp(data.sourceLineRatio), sourceX: nonnegative(data.sourceX), preview: anchor(data.preview),
    previewX: nonnegative(data.previewX), driver: data.driver, syncEnabled: boolean(data.syncEnabled), splitRatio: clamp(data.splitRatio) });
}

export function parseSessionSnapshot(value: unknown): SessionSnapshot {
  const data = object(value, ['schemaVersion', 'revision', 'activeDocumentId', 'documents', 'layout']);
  if (data.schemaVersion !== 1) return invalid('SESSION_VERSION');
  const revision = integer(data.revision);
  if (!Array.isArray(data.documents)) return invalid();
  const ids = new Set<string>();
  const documents = data.documents.map((item): SessionDocument => {
    const doc = object(item, ['id', 'fileRef', 'kind', 'pinnedAt', 'pinOrder', 'lastActivatedAt', 'lastActivatedOrder', 'fingerprint', 'viewState']);
    const id = text(doc.id);
    if (ids.has(id)) return invalid();
    ids.add(id);
    const documentKind = kind(doc.kind);
    const pinnedAt = doc.pinnedAt === null ? null : nonnegative(doc.pinnedAt);
    // Missing order is migrated below for early schema-v1 records.
    const pinOrder = doc.pinOrder === null || doc.pinOrder === undefined ? null : integer(doc.pinOrder, 1);
    if (pinnedAt === null && pinOrder !== null) return invalid();
    let fingerprint: Fingerprint | undefined;
    if (doc.fingerprint !== undefined) {
      const fp = object(doc.fingerprint, ['size', 'modifiedMs']);
      fingerprint = Object.freeze({ size: integer(fp.size), modifiedMs: number(fp.modifiedMs) });
    }
    return Object.freeze({ id, fileRef: doc.fileRef === null ? null : text(doc.fileRef), kind: documentKind,
      pinnedAt, pinOrder, lastActivatedAt: nonnegative(doc.lastActivatedAt), lastActivatedOrder: integer(doc.lastActivatedOrder),
      ...(fingerprint ? { fingerprint } : {}), viewState: parseViewState(doc.viewState, documentKind) });
  });
  const activeDocumentId = data.activeDocumentId === null ? null : text(data.activeDocumentId);
  if (activeDocumentId !== null && !ids.has(activeDocumentId)) return invalid();
  if (documents.length > 0 && activeDocumentId === null) return invalid();
  const layout = object(data.layout, ['sidebarVisible', 'outlineVisible', 'windowWidth', 'windowHeight']);
  let migrated = documents;
  const pinned = documents.filter(doc => doc.pinnedAt !== null);
  if (pinned.some(doc => doc.pinOrder === null)) {
    const sorted = [...pinned].sort((a, b) => a.pinnedAt! - b.pinnedAt! || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const orders = new Map(sorted.map((doc, index) => [doc.id, index + 1]));
    migrated = documents.map(doc => doc.pinnedAt === null ? doc : Object.freeze({ ...doc, pinOrder: orders.get(doc.id)! }));
  }
  return Object.freeze({ schemaVersion: 1, revision, activeDocumentId, documents: Object.freeze(migrated),
    layout: Object.freeze({ sidebarVisible: boolean(layout.sidebarVisible), outlineVisible: boolean(layout.outlineVisible),
      windowWidth: Math.max(800, number(layout.windowWidth)), windowHeight: Math.max(560, number(layout.windowHeight)) }) });
}

export function parseSessionJson(json: string): SessionSnapshot {
  let value: unknown;
  try { value = JSON.parse(json); } catch { return invalid(); }
  return parseSessionSnapshot(value);
}
