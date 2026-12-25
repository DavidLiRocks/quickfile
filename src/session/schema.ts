import { copyViewState, PDF_MAX_ZOOM, PDF_MIN_ZOOM, ZOOM_PERCENTAGES, type DocumentKind, type Fingerprint, type LayoutState, type ReadingGroup, type ViewState } from '../domain/document';
import { validLanguage, type CodeLanguage } from '../domain/file-types';
import { ReaderFailure, readerError } from '../domain/errors';
import { LIMITS } from '../domain/limits';
import type { ReadingOrder } from '../app/document-store';

/** Native resolves authorized references to private disk paths. No text or runtime ownership is persisted. */
export interface SessionDocument {
  readonly id: string;
  readonly fileRef: string | null;
  readonly kind: DocumentKind;
  readonly language: CodeLanguage | null;
  readonly group: ReadingGroup;
  readonly addedAt: number;
  readonly addedSequence: number;
  readonly groupJoinedAt: number;
  readonly pinnedAt: number | null;
  readonly pinOrder: number | null;
  readonly lastActivatedAt: number;
  readonly lastActivatedOrder: number;
  readonly fingerprint?: Fingerprint;
  readonly viewState: ViewState;
}
export interface SessionSnapshot {
  /** Durable inbox receipts, committed with membership before native deletion. */
  readonly previewReceipts?: readonly string[];
  readonly schemaVersion: 2;
  readonly revision: number;
  readonly activeDocumentId: string | null;
  readonly documents: readonly SessionDocument[];
  readonly order: ReadingOrder;
  readonly layout: LayoutState;
}
export type SessionContent = Omit<SessionSnapshot, 'revision'>;
type RecordValue = Record<string, unknown>;
const DOC_KEYS = ['id', 'fileRef', 'kind', 'pinnedAt', 'pinOrder', 'lastActivatedAt', 'lastActivatedOrder', 'fingerprint', 'viewState'];
const POSITION_KEYS = ['sourceLine', 'sourceLineRatio', 'sourceX', 'preview', 'previewX', 'driver', 'syncEnabled'];
const PREFERENCE_KEYS = ['mode', 'wrap', 'splitRatio', 'codePreviewFormatting', 'zoomPercent'];
const LAYOUT_KEYS = ['sidebarVisible', 'outlineVisible', 'windowWidth', 'windowHeight'];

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
  if (value === 'markdown' || value === 'html' || value === 'pdf' || value === 'text' || value === 'code') return value;
  return invalid();
}
function anchor(value: unknown) {
  const data = object(value, ['id', 'ratio', 'fallbackRatio']);
  return Object.freeze({ id: data.id === null ? null : text(data.id), ratio: clamp(data.ratio), fallbackRatio: clamp(data.fallbackRatio) });
}

export function parseViewState(value: unknown, documentKind: DocumentKind): ViewState {
  if (documentKind === 'pdf') {
    const data = object(value, ['kind', 'page', 'pageRatio', 'zoom']);
    if (data.kind !== documentKind) return invalid();
    const zoom = object(data.zoom, ['mode', 'value']);
    if (zoom.mode !== 'fit-width' && zoom.mode !== 'fit-page' && zoom.mode !== 'fixed') return invalid();
    if (zoom.mode !== 'fixed' && zoom.value !== undefined) return invalid();
    return copyViewState({ kind: 'pdf', page: Math.min(LIMITS.pdfPages, integer(data.page, 1)), pageRatio: clamp(data.pageRatio),
      zoom: zoom.mode === 'fixed' ? { mode: 'fixed', value: clamp(zoom.value, PDF_MIN_ZOOM, PDF_MAX_ZOOM) } : { mode: zoom.mode } });
  }
  const data = object(value, ['kind', ...PREFERENCE_KEYS, ...(documentKind === 'html' ? ['anchor'] : POSITION_KEYS)]);
  if (data.kind !== documentKind || !['source', 'preview', 'split'].includes(data.mode as string)) return invalid();
  const zoomPercent = data.zoomPercent === undefined ? 100 : ZOOM_PERCENTAGES.find(percent => percent === data.zoomPercent);
  if (zoomPercent === undefined) return invalid();
  const preferences = { mode: data.mode as 'source' | 'preview' | 'split', wrap: boolean(data.wrap), zoomPercent,
    splitRatio: clamp(data.splitRatio), codePreviewFormatting: boolean(data.codePreviewFormatting) };
  if (documentKind === 'html') return copyViewState({ kind: 'html', anchor: anchor(data.anchor), ...preferences });
  if (data.driver !== 'source' && data.driver !== 'preview') return invalid();
  return copyViewState({ kind: documentKind, sourceLine: Math.min(LIMITS.textLines - 1, integer(data.sourceLine)),
    sourceLineRatio: clamp(data.sourceLineRatio), sourceX: nonnegative(data.sourceX), preview: anchor(data.preview),
    previewX: nonnegative(data.previewX), driver: data.driver, syncEnabled: boolean(data.syncEnabled), ...preferences });
}

/** Pure v1 migration. Production startup migrates private disk data in Rust exactly once. */
export function migrateSessionV1(value: unknown, migrationAt = Date.now()): SessionSnapshot {
  nonnegative(migrationAt);
  const data = object(value, ['schemaVersion', 'revision', 'activeDocumentId', 'documents', 'layout']);
  if (data.schemaVersion !== 1) return invalid('SESSION_VERSION');
  nonnegative(migrationAt);
  if (!Array.isArray(data.documents)) return invalid();
  const docs: RecordValue[] = data.documents.map(item => {
    const doc = object(item, DOC_KEYS);
    if (!['pdf', 'markdown', 'html'].includes(doc.kind as string)) return invalid();
    text(doc.id); nonnegative(doc.lastActivatedAt); integer(doc.lastActivatedOrder);
    if (doc.pinnedAt !== null) nonnegative(doc.pinnedAt);
    if (doc.pinOrder !== null && doc.pinOrder !== undefined) integer(doc.pinOrder, 1);
    if (doc.pinnedAt === null && doc.pinOrder != null) return invalid();
    const view = object(doc.viewState, doc.kind === 'pdf' ? ['kind', 'page', 'pageRatio', 'zoom']
      : doc.kind === 'html' ? ['kind', 'anchor'] : ['kind', ...POSITION_KEYS, 'splitRatio']);
    return { ...doc, pinOrder: doc.pinOrder ?? null, viewState: doc.kind === 'pdf' ? view : {
      ...view, mode: doc.kind === 'html' ? 'preview' : 'split', wrap: true,
      splitRatio: doc.kind === 'html' ? 0.5 : view.splitRatio, codePreviewFormatting: false } };
  });
  const compareId = (a: RecordValue, b: RecordValue) => (a.id as string) < (b.id as string) ? -1 : (a.id as string) > (b.id as string) ? 1 : 0;
  const pinned = docs.filter(doc => doc.pinnedAt !== null);
  if (pinned.some(doc => doc.pinOrder === null)) {
    pinned.sort((a, b) => (a.pinnedAt as number) - (b.pinnedAt as number) || compareId(a, b));
    pinned.forEach((doc, index) => { doc.pinOrder = index + 1; });
  }
  pinned.sort((a, b) => (a.pinOrder as number) - (b.pinOrder as number)
    || (a.pinnedAt as number) - (b.pinnedAt as number) || compareId(a, b));
  const reading = docs.filter(doc => doc.pinnedAt === null).sort((a, b) => (b.lastActivatedOrder as number) - (a.lastActivatedOrder as number)
    || (b.lastActivatedAt as number) - (a.lastActivatedAt as number) || compareId(a, b));
  const order = { pinnedIds: pinned.map(doc => doc.id), readingIds: reading.map(doc => doc.id) };
  const sequences = new Map([...pinned, ...reading].map((doc, i) => [doc.id, i + 1]));
  const layout = object(data.layout, LAYOUT_KEYS);
  return parseSessionSnapshot({ ...data, schemaVersion: 2, order,
    documents: docs.map(doc => ({ ...doc, language: null, group: doc.pinnedAt === null ? 'reading' : 'pinned',
      addedAt: migrationAt, groupJoinedAt: migrationAt, addedSequence: sequences.get(doc.id) })),
    layout: { ...layout, sidebarWidth: 228, outlineWidth: 216 } });
}

export function parseSessionSnapshot(value: unknown, migrationAt?: number): SessionSnapshot {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const version = (value as RecordValue).schemaVersion;
    if (version === 1) return migrateSessionV1(value, migrationAt);
    if (version !== 2) return invalid('SESSION_VERSION');
  }
  const data = object(value, ['schemaVersion', 'revision', 'activeDocumentId', 'documents', 'order', 'layout', 'previewReceipts']);
  if (data.schemaVersion !== 2) return invalid('SESSION_VERSION');
  const revision = integer(data.revision);
  if (!Array.isArray(data.documents)) return invalid();
  const ids = new Set<string>();
  const sequences = new Set<number>();
  const documents = data.documents.map((item): SessionDocument => {
    const doc = object(item, [...DOC_KEYS, 'language', 'group', 'addedAt', 'addedSequence', 'groupJoinedAt']);
    const id = text(doc.id);
    if (ids.has(id)) return invalid();
    ids.add(id);
    const documentKind = kind(doc.kind);
    if (!validLanguage(documentKind, doc.language)) return invalid();
    if (doc.group !== 'reading' && doc.group !== 'pinned') return invalid();
    const pinnedAt = doc.pinnedAt === null ? null : nonnegative(doc.pinnedAt);
    const pinOrder = doc.pinOrder === null ? null : integer(doc.pinOrder, 1);
    if ((doc.group === 'pinned') !== (pinnedAt !== null) || (pinnedAt === null) !== (pinOrder === null)) return invalid();
    const addedSequence = integer(doc.addedSequence, 1);
    if (sequences.has(addedSequence)) return invalid();
    sequences.add(addedSequence);
    let fingerprint: Fingerprint | undefined;
    if (doc.fingerprint !== undefined) {
      const fp = object(doc.fingerprint, ['size', 'modifiedMs']);
      fingerprint = Object.freeze({ size: integer(fp.size), modifiedMs: number(fp.modifiedMs) });
    }
    return Object.freeze({ id, fileRef: doc.fileRef === null ? null : text(doc.fileRef), kind: documentKind,
      language: doc.language, group: doc.group, addedAt: nonnegative(doc.addedAt), addedSequence,
      groupJoinedAt: nonnegative(doc.groupJoinedAt), pinnedAt, pinOrder,
      lastActivatedAt: nonnegative(doc.lastActivatedAt), lastActivatedOrder: integer(doc.lastActivatedOrder),
      ...(fingerprint ? { fingerprint } : {}), viewState: parseViewState(doc.viewState, documentKind) });
  });
  const activeDocumentId = data.activeDocumentId === null ? null : text(data.activeDocumentId);
  if (activeDocumentId !== null && !ids.has(activeDocumentId)) return invalid();
  if (documents.length > 0 && activeDocumentId === null) return invalid();
  const order = object(data.order, ['pinnedIds', 'readingIds']);
  if (!Array.isArray(order.pinnedIds) || !Array.isArray(order.readingIds)) return invalid();
  const pinnedIds = Object.freeze(order.pinnedIds.map(text));
  const readingIds = Object.freeze(order.readingIds.map(text));
  const ordered = [...pinnedIds, ...readingIds];
  const pinnedSet = new Set(pinnedIds), readingSet = new Set(readingIds);
  if (ordered.length !== ids.size || new Set(ordered).size !== ordered.length || ordered.some(id => !ids.has(id))
    || documents.some(doc => !(doc.group === 'pinned' ? pinnedSet : readingSet).has(doc.id))) return invalid();
  const layout = object(data.layout, [...LAYOUT_KEYS, 'sidebarWidth', 'outlineWidth', 'sidebarAutoExpand', 'outlineAuto']);
  if (number(layout.sidebarWidth) <= 0 || number(layout.outlineWidth) <= 0) return invalid();
  const receipts = data.previewReceipts;
  if (receipts !== undefined && (!Array.isArray(receipts) || receipts.length > 128 || new Set(receipts).size !== receipts.length
    || receipts.some(id => typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)))) return invalid();
  return Object.freeze({ schemaVersion: 2, revision, activeDocumentId, documents: Object.freeze(documents),
    ...(receipts?.length ? { previewReceipts: Object.freeze([...receipts] as string[]) } : {}),
    order: Object.freeze({ pinnedIds, readingIds }),
    layout: Object.freeze({ sidebarVisible: boolean(layout.sidebarVisible), outlineVisible: boolean(layout.outlineVisible),
      ...(layout.sidebarAutoExpand === undefined ? {} : { sidebarAutoExpand: boolean(layout.sidebarAutoExpand) }),
      ...(layout.outlineAuto === undefined ? {} : { outlineAuto: boolean(layout.outlineAuto) }),
      sidebarWidth: number(layout.sidebarWidth), outlineWidth: number(layout.outlineWidth),
      windowWidth: Math.max(800, number(layout.windowWidth)), windowHeight: Math.max(560, number(layout.windowHeight)) }) });
}

export function parseSessionJson(json: string, migrationAt?: number): SessionSnapshot {
  let value: unknown;
  try { value = JSON.parse(json); } catch { return invalid(); }
  return parseSessionSnapshot(value, migrationAt);
}
