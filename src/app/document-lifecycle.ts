import type { DocumentEntry, RegisteredDocument } from '../domain/document';
import { normalizeError } from '../domain/errors';
import type { NativeClient } from '../native/client';
import { documentEntry, type DocumentStore } from './document-store';
import type { EditingRuntime } from './editing-runtime';
import type { LeaveCoordinator, LeaveKind } from './leave-coordinator';

export async function protectDocument(leave: LeaveCoordinator, editing: EditingRuntime, kind: LeaveKind,
  ids: readonly string[], commit: () => void, current?: () => boolean): Promise<boolean> {
  if (current?.() === false || leave.isBusy) return false;
  const result = await leave.run({ intentId: crypto.randomUUID(), kind, targetDocumentIds: ids }, current, commit);
  if (result.status === 'blocked' && current?.() !== false) {
    if ((kind === 'quit' || kind === 'close-window') && result.reason === 'LEAVE_FAILED') throw result.cause ?? new Error(result.reason);
    if (result.reason === 'SAVE_UNRESOLVED') await editing.dialogs.unresolved();
    else editing.diagnose(normalizeError(result.cause ?? new Error(result.reason), 'leave'), result.documentId ?? ids[0] ?? null,
      kind === 'reload' ? 'read' : 'save');
  }
  return result.status === 'completed';
}

interface ReselectOptions {
  keepSourcePosition?: boolean;
  client: Pick<NativeClient, 'reselectDocument' | 'releaseDocument'>;
  store: DocumentStore;
  live(): boolean;
  waitComposition(): Promise<void>;
  fullscreen?: { exit(reason: string): Promise<boolean> };
  protect(ids: readonly string[], commit: () => void, current: () => boolean): Promise<boolean>;
  reclaim(document: RegisteredDocument): Promise<void>;
  settle(documentId: string): Promise<void>;
}

/** The picker reply owns a registration until the store accepts the replacement. */
export async function reselectDocument(source: DocumentEntry, options: ReselectOptions): Promise<void> {
  const { client, store, fullscreen } = options;
  const current = () => {
    const state = store.getSnapshot();
    return options.live() && state.activeDocumentId === source.id
      && documentEntry(state, source.id)?.registrationId === source.registrationId;
  };
  if (!current()) return;
  await options.waitComposition();
  if (!current()) return;
  if (fullscreen && !await fullscreen.exit('reselect')) return;
  if (!current()) return;
  const document = await client.reselectDocument(source.id);
  if (!document) return;
  let adopted = false;
  try {
    if (!current()) return;
    const completed = await options.protect(source.id === document.id ? [] : [source.id], () => {
      if (!current()) throw new DOMException('Superseded reselect', 'AbortError');
      try { store.dispatch({ type: 'RESELECT_MERGE', sourceId: source.id, document, at: Date.now(), keepSourcePosition: options.keepSourcePosition }); }
      finally { adopted = documentEntry(store.getSnapshot(), document.id)?.registrationId === document.registrationId; }
    }, current);
    if (completed) await options.settle(document.id);
  } finally {
    if (!adopted) await options.reclaim(document);
    else if (source.id !== document.id) await client.releaseDocument(source.id, source.registrationId);
  }
}
