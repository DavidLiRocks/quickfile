import { createDocumentState, type DocumentState } from '../app/document-store';
import { immutableIds, type DocumentEntry } from '../domain/document';
import { readerError, type ReaderError } from '../domain/errors';
import { parseSessionSnapshot, type SessionContent, type SessionSnapshot } from './schema';

export function sessionContent(state: DocumentState): SessionContent {
  return Object.freeze({
    schemaVersion: 2, order: state.order, activeDocumentId: state.activeDocumentId, layout: state.layout,
    ...(state.previewReceipts?.length ? { previewReceipts: state.previewReceipts } : {}),
    documents: Object.freeze(state.documents.map(entry => Object.freeze({
      id: entry.id, fileRef: entry.fileRef, kind: entry.kind, language: entry.language,
      group: entry.group, addedAt: entry.addedAt, addedSequence: entry.addedSequence, groupJoinedAt: entry.groupJoinedAt,
      pinnedAt: entry.pinnedAt, pinOrder: entry.pinOrder,
      lastActivatedAt: entry.lastActivatedAt, lastActivatedOrder: entry.lastActivatedOrder,
      ...(entry.fingerprint ? { fingerprint: entry.fingerprint } : {}), viewState: entry.viewState,
    }))),
  });
}

/** Native restores private paths and reissues references; the TS session layer never resolves paths. */
export interface RestoredReference {
  readonly id: string;
  readonly fileRef: string | null;
  readonly displayName: string;
  readonly displayPath: string;
  readonly error?: ReaderError;
  readonly registrationId?: string;
  readonly pending?:boolean;
}

export function restoreDocumentState(snapshot: SessionSnapshot, references: readonly RestoredReference[]): DocumentState {
  const validated = parseSessionSnapshot(snapshot);
  const byId = new Map(references.map(reference => [reference.id, reference]));
  if (byId.size !== references.length) throw new TypeError('Duplicate restored reference');
  const entries: DocumentEntry[] = validated.documents.map(doc => {
    const reference = byId.get(doc.id);
    const fileRef = reference?.fileRef ?? null;
    const error = reference?.error ?? (fileRef === null && !reference?.pending
      ? readerError('FILE_NOT_FOUND', 'session-restore', { retryable: true }) : null);
    return { ...doc, fileRef, registrationId: reference?.registrationId,...(reference?.pending?{registrationPending:true}:{}), displayName: reference?.displayName ?? doc.id,
      displayPath: reference?.displayPath ?? '', status: error ? 'error' : 'idle',
      lastError: error, reloadError: null, collapsedOutlineIds: immutableIds() };
  });
  // Legacy sessions only saved visibility. Keep the list and recognize the old width-based outline default.
  const { layout } = validated;
  const restoredLayout = { ...layout, sidebarAutoExpand: layout.sidebarAutoExpand ?? false,
    outlineAuto: layout.outlineAuto ?? (layout.outlineVisible === (layout.windowWidth >= 1100)) };
  // The controller issues RELOAD for the active ID only, without changing restored MRU.
  return Object.freeze({ ...createDocumentState(entries, validated.activeDocumentId, restoredLayout, validated.order),
    ...(validated.previewReceipts ? { previewReceipts: validated.previewReceipts } : {}) });
}
