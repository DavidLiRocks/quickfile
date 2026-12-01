import {
  copyViewState, defaultLayout, defaultViewState, immutableIds,
  type DocumentEntry, type DocumentId, type LayoutState, type RegisteredDocument,
  type RegistrationBatch, type ReadingGroup, type ViewState,
} from '../domain/document';
import type { ReaderError } from '../domain/errors';
import { fileTypeForName, validLanguage } from '../domain/file-types';

export interface PendingLoad {
  readonly documentId: DocumentId;
  readonly generation: number;
  readonly mode: 'initial' | 'reload';
}

export interface ReadingOrder {
  readonly pinnedIds: readonly DocumentId[];
  readonly readingIds: readonly DocumentId[];
}

export interface DocumentState {
  readonly order: ReadingOrder;
  readonly addedSequence: number;
  readonly documents: readonly DocumentEntry[];
  readonly activeDocumentId: DocumentId | null;
  readonly generation: number;
  readonly activationOrder: number;
  readonly pinOrder: number;
  readonly pending: PendingLoad | null;
  readonly layout: LayoutState;
}

type LoadStamp = Readonly<{ documentId: DocumentId; generation: number }>;
export type DocumentAction =
  | Readonly<{ type: 'REGISTER_BATCH'; batch: RegistrationBatch; at: number; activate?: boolean }>
  | Readonly<{ type: 'ACTIVATE'; documentId: DocumentId; at: number }>
  | Readonly<{ type: 'NAVIGATE_ADJACENT'; direction: 'previous' | 'next'; at: number }>
  | Readonly<{ type: 'MOVE_DOCUMENT'; documentId: DocumentId; targetGroup: ReadingGroup; beforeId: DocumentId | null; at: number }>
  | Readonly<{ type: 'TOGGLE_PIN'; documentId: DocumentId; at: number }>
  | Readonly<{ type: 'CLOSE'; documentId: DocumentId; at: number }>
  | Readonly<{ type: 'RELOAD'; documentId: DocumentId }>
  | (LoadStamp & Readonly<{ type: 'LOAD_READY' }>)
  | (LoadStamp & Readonly<{ type: 'LOAD_FAILED'; error: ReaderError }>)
  | (LoadStamp & Readonly<{ type: 'VIEW_CHANGED'; viewState: ViewState }>)
  | Readonly<{ type: 'OUTLINE_COLLAPSED'; documentId: DocumentId; ids: ReadonlySet<string> }>
  | Readonly<{ type: 'RESELECT_MERGE'; sourceId: DocumentId; document: RegisteredDocument; at: number }>
  | Readonly<{ type: 'LAYOUT_CHANGED'; layout: LayoutState }>;

function nextOrder(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0 || value >= Number.MAX_SAFE_INTEGER) throw new RangeError('Order exhausted');
  return value + 1;
}

function freezeEntry(entry: DocumentEntry): DocumentEntry {
  return Object.freeze({ ...entry, viewState: copyViewState(entry.viewState),
    collapsedOutlineIds: immutableIds(entry.collapsedOutlineIds),
    ...(entry.fingerprint ? { fingerprint: Object.freeze({ ...entry.fingerprint }) } : {}),
    lastError: entry.lastError ? Object.freeze({ ...entry.lastError,
      ...(entry.lastError.detail ? { detail: Object.freeze({ ...entry.lastError.detail }) } : {}) }) : null,
    reloadError: entry.reloadError ? Object.freeze({ ...entry.reloadError,
      ...(entry.reloadError.detail ? { detail: Object.freeze({ ...entry.reloadError.detail }) } : {}) }) : null,
  });
}

export function createDocumentState(
  documents: readonly DocumentEntry[] = [], activeDocumentId: DocumentId | null = null,
  layout: LayoutState = defaultLayout(), order?: ReadingOrder,
): DocumentState {
  if (new Set(documents.map(entry => entry.id)).size !== documents.length
    || (activeDocumentId !== null && !documents.some(entry => entry.id === activeDocumentId))) {
    throw new TypeError('Invalid document identities');
  }
  const explicitOrder = order ?? { pinnedIds: documents.filter(entry => entry.group === 'pinned').map(entry => entry.id),
    readingIds: documents.filter(entry => entry.group === 'reading').map(entry => entry.id) };
  assertReadingOrder(documents, explicitOrder);
  return Object.freeze({ order: freezeOrder(explicitOrder),
    addedSequence: documents.reduce((sequence, entry) => Math.max(sequence, entry.addedSequence), 0),
    documents: Object.freeze(documents.map(entry => freezeEntry({ ...entry,
    status: entry.lastError ? 'error' : 'idle', reloadError: null }))),
    activeDocumentId, generation: 0, pending: null,
    activationOrder: documents.reduce((order, entry) => Math.max(order, entry.lastActivatedOrder), 0),
    pinOrder: documents.reduce((order, entry) => Math.max(order, entry.pinOrder ?? 0), 0), layout: Object.freeze({ ...layout }),
  });
}

function freezeOrder(order: ReadingOrder): ReadingOrder {
  return Object.freeze({ pinnedIds: Object.freeze([...order.pinnedIds]), readingIds: Object.freeze([...order.readingIds]) });
}

export function assertReadingOrder(documents: readonly DocumentEntry[], order: ReadingOrder): void {
  const ids = [...order.pinnedIds, ...order.readingIds];
  if (ids.length !== documents.length || new Set(ids).size !== ids.length
    || documents.some(entry => !(entry.group === 'pinned' ? order.pinnedIds : order.readingIds).includes(entry.id)
      || (entry.group === 'pinned') !== (entry.pinnedAt !== null))) throw new TypeError('Invalid reading order');
}

function replace(state: DocumentState, patch: Partial<DocumentState>, documents = state.documents): DocumentState {
  const next = { ...state, ...patch, documents: Object.freeze([...documents]) };
  assertReadingOrder(next.documents, next.order);
  return Object.freeze({ ...next, order: patch.order ? freezeOrder(patch.order) : state.order });
}

function updateEntry(state: DocumentState, id: DocumentId, update: (entry: DocumentEntry) => DocumentEntry): DocumentState {
  return replace(state, {}, state.documents.map(entry => entry.id === id ? freezeEntry(update(entry)) : entry));
}

function activate(state: DocumentState, id: DocumentId, at: number): DocumentState {
  if (!state.documents.some(entry => entry.id === id)) return state;
  const generation = nextOrder(state.generation);
  const order = nextOrder(state.activationOrder);
  const documents = state.documents.map(entry => {
    if (entry.id === id) return freezeEntry({ ...entry, lastActivatedAt: at, lastActivatedOrder: order,
      status: 'loading', lastError: entry.fileRef === null ? entry.lastError : null, reloadError: null });
    return entry.status === 'loading' || entry.status === 'ready'
      ? freezeEntry({ ...entry, status: 'idle', reloadError: null }) : entry;
  });
  return replace(state, { activeDocumentId: id, generation, activationOrder: order,
    pending: Object.freeze({ documentId: id, generation, mode: 'initial' }) }, documents);
}

function registeredEntry(document: RegisteredDocument, at: number, sequence: number): DocumentEntry {
  const language = document.language ?? fileTypeForName(document.displayName)?.language ?? null;
  if (!validLanguage(document.kind, language)) throw new TypeError('Invalid registration language');
  return freezeEntry({ ...document, language, group: 'reading', addedAt: at, addedSequence: sequence, groupJoinedAt: at,
    pinnedAt: null, pinOrder: null, lastActivatedAt: 0,
    lastActivatedOrder: 0, status: 'idle', lastError: null, reloadError: null,
    viewState: defaultViewState(document.kind), collapsedOutlineIds: immutableIds() });
}

function moveDocument(state: DocumentState, documentId: string, targetGroup: ReadingGroup,
  beforeId: string | null, at: number): DocumentState {
  const entry = state.documents.find(item => item.id === documentId);
  const target = targetGroup === 'pinned' ? state.order.pinnedIds : state.order.readingIds;
  if (!entry || beforeId === documentId || (beforeId !== null && !target.includes(beforeId))) return state;
  const pinnedIds = state.order.pinnedIds.filter(id => id !== documentId);
  const readingIds = state.order.readingIds.filter(id => id !== documentId);
  const destination = targetGroup === 'pinned' ? pinnedIds : readingIds;
  destination.splice(beforeId === null ? destination.length : destination.indexOf(beforeId), 0, documentId);
  if (pinnedIds.every((id, i) => id === state.order.pinnedIds[i]) && pinnedIds.length === state.order.pinnedIds.length
    && readingIds.every((id, i) => id === state.order.readingIds[i]) && readingIds.length === state.order.readingIds.length) return state;
  const pinOrder = entry.group !== targetGroup && targetGroup === 'pinned' ? nextOrder(state.pinOrder) : state.pinOrder;
  const documents = state.documents.map(item => item.id !== documentId || item.group === targetGroup ? item
    : freezeEntry({ ...item, group: targetGroup, groupJoinedAt: at,
      pinnedAt: targetGroup === 'pinned' ? at : null, pinOrder: targetGroup === 'pinned' ? pinOrder : null }));
  return replace(state, { order: { pinnedIds, readingIds }, pinOrder }, documents);
}

export function displayedDocumentIds(state: DocumentState): readonly DocumentId[] {
  return Object.freeze([...state.order.pinnedIds, ...state.order.readingIds]);
}

export function isCurrent(state: DocumentState, stamp: LoadStamp): boolean {
  return stamp.documentId === state.activeDocumentId && stamp.generation === state.generation;
}

export function reduceDocumentState(state: DocumentState, action: DocumentAction): DocumentState {
  switch (action.type) {
    case 'REGISTER_BATCH': {
      if (!action.batch.successes.length) return state;
      const documents = [...state.documents];
      const readingIds = [...state.order.readingIds];
      let activationOrder = state.activationOrder;
      let addedSequence = state.addedSequence;
      let lastId = '';
      for (const item of [...action.batch.successes].sort((a, b) => a.inputIndex - b.inputIndex)) {
        lastId = item.document.id;
        const index = documents.findIndex(entry => entry.id === lastId);
        if (index < 0) {
          activationOrder = nextOrder(activationOrder);
          addedSequence = nextOrder(addedSequence);
          documents.push(freezeEntry({ ...registeredEntry(item.document, action.at, addedSequence), lastActivatedOrder: activationOrder }));
          readingIds.unshift(lastId);
        } else {
          const old = documents[index];
          if (old.kind !== item.document.kind) throw new TypeError('Registration kind changed');
          // Renew ownership, but a fresh disk fingerprint must never replace a dirty buffer's baseline.
          documents[index] = freezeEntry({ ...old, fileRef: item.document.fileRef,
            registrationId: item.document.registrationId, displayName: item.document.displayName,
            displayPath: item.document.displayPath });
        }
      }
      const registered = replace(state, { activationOrder, addedSequence,
        order: { pinnedIds: state.order.pinnedIds, readingIds } }, documents);
      return action.activate === false ? registered : activate(registered, lastId, action.at);
    }
    case 'ACTIVATE': return activate(state, action.documentId, action.at);
    case 'NAVIGATE_ADJACENT': {
      const ids = displayedDocumentIds(state);
      const current = state.activeDocumentId === null ? -1 : ids.indexOf(state.activeDocumentId);
      const index = current < 0 ? (action.direction === 'next' ? 0 : ids.length - 1)
        : current + (action.direction === 'next' ? 1 : -1);
      return index >= 0 && index < ids.length ? activate(state, ids[index], action.at) : state;
    }
    case 'MOVE_DOCUMENT': return moveDocument(state, action.documentId, action.targetGroup, action.beforeId, action.at);
    case 'TOGGLE_PIN': {
      const entry = state.documents.find(item => item.id === action.documentId);
      if (!entry) return state;
      return entry.group === 'reading' ? moveDocument(state, entry.id, 'pinned', null, action.at)
        : moveDocument(state, entry.id, 'reading', state.order.readingIds[0] ?? null, action.at);
    }
    case 'CLOSE': {
      if (!state.documents.some(entry => entry.id === action.documentId)) return state;
      const remaining = state.documents.filter(entry => entry.id !== action.documentId);
      const closed = replace(state, { order: { pinnedIds: state.order.pinnedIds.filter(id => id !== action.documentId),
        readingIds: state.order.readingIds.filter(id => id !== action.documentId) } }, remaining);
      if (state.activeDocumentId !== action.documentId) return closed;
      const fallback = [...remaining].sort(compareMru)[0];
      if (fallback) return activate(closed, fallback.id, action.at);
      return replace(closed, { activeDocumentId: null, generation: nextOrder(state.generation), pending: null });
    }
    case 'RELOAD': {
      if (state.activeDocumentId !== action.documentId) return state;
      const entry = state.documents.find(item => item.id === action.documentId)!;
      const generation = nextOrder(state.generation);
      const mode = entry.status === 'ready' ? 'reload' : 'initial';
      const updated = updateEntry(state, entry.id, item => ({ ...item, status: mode === 'reload' ? 'ready' : 'loading',
        lastError: item.fileRef === null ? item.lastError : null, reloadError: null }));
      return replace(updated, { generation, pending: Object.freeze({ documentId: entry.id, generation, mode }) });
    }
    case 'LOAD_READY':
    case 'LOAD_FAILED': {
      if (!isCurrent(state, action) || state.pending?.generation !== action.generation) return state;
      const reload = state.pending.mode === 'reload';
      const updated = updateEntry(state, action.documentId, entry => action.type === 'LOAD_READY'
        ? { ...entry, status: 'ready', lastError: null, reloadError: null }
        : { ...entry, status: reload ? 'ready' : 'error',
          lastError: reload ? null : action.error, reloadError: reload ? action.error : null });
      return replace(updated, { pending: null });
    }
    case 'VIEW_CHANGED':
      if (!isCurrent(state, action)) return state;
      return updateEntry(state, action.documentId, entry => action.viewState.kind === entry.kind
        ? { ...entry, viewState: action.viewState } : entry);
    case 'OUTLINE_COLLAPSED':
      return updateEntry(state, action.documentId, entry => ({ ...entry, collapsedOutlineIds: action.ids }));
    case 'RESELECT_MERGE': {
      const source = state.documents.find(entry => entry.id === action.sourceId);
      if (!source) return state;
      const target = state.documents.find(entry => entry.id === action.document.id);
      const existingTarget = target && target !== source ? target : null;
      const base = existingTarget ?? source;
      const merged = freezeEntry({ ...base, ...action.document,
        language: existingTarget ? base.language : action.document.language ?? fileTypeForName(action.document.displayName)?.language ?? null,
        fingerprint: existingTarget ? base.fingerprint : action.document.fingerprint,
        viewState: base.kind === action.document.kind ? base.viewState : defaultViewState(action.document.kind),
        collapsedOutlineIds: base.collapsedOutlineIds, lastError: null, reloadError: null, status: 'idle' });
      const documents = state.documents.flatMap(entry => {
        if (entry.id === source.id) return existingTarget ? [] : [merged];
        return entry.id === existingTarget?.id ? [merged] : [entry];
      });
      const remap = (ids: readonly string[]) => ids.flatMap(id => id === source.id ? existingTarget ? [] : [merged.id] : [id]);
      return activate(replace(state, { order: { pinnedIds: remap(state.order.pinnedIds),
        readingIds: remap(state.order.readingIds) } }, documents), merged.id, action.at);
    }
    case 'LAYOUT_CHANGED': return replace(state, { layout: Object.freeze({ ...action.layout }) });
  }
}

function compareMru(a: DocumentEntry, b: DocumentEntry): number {
  return b.lastActivatedOrder - a.lastActivatedOrder || b.lastActivatedAt - a.lastActivatedAt || compareId(a, b);
}

function compareId(a: DocumentEntry, b: DocumentEntry): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function documentGroups(state: DocumentState): Readonly<{
  pinned: readonly DocumentEntry[]; reading: readonly DocumentEntry[]; recent: readonly DocumentEntry[];
}> {
  const byId = new Map(state.documents.map(entry => [entry.id, entry]));
  const pinned = Object.freeze(state.order.pinnedIds.map(id => byId.get(id)!));
  const reading = Object.freeze(state.order.readingIds.map(id => byId.get(id)!));
  return Object.freeze({ pinned, reading, recent: reading });
}

export class DocumentStore {
  private state: DocumentState;
  private readonly listeners = new Set<(state: DocumentState, action: DocumentAction) => void>();

  constructor(initial = createDocumentState()) { this.state = initial; }
  getSnapshot(): DocumentState { return this.state; }
  dispatch(action: DocumentAction): DocumentState {
    const next = reduceDocumentState(this.state, action);
    if (next !== this.state) {
      this.state = next;
      for (const listener of [...this.listeners]) listener(next, action);
    }
    return next;
  }
  subscribe(listener: (state: DocumentState, action: DocumentAction) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
}
