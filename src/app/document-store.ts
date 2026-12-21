import {
  copyViewState, defaultLayout, defaultViewState, immutableIds,
  type DocumentEntry, type DocumentId, type LayoutState, type RegisteredDocument,
  type RegistrationBatch, type ReadingGroup, type ViewState,
} from '../domain/document';
import { isMissingFileError, type ReaderError } from '../domain/errors';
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
  readonly previewReceipts?: readonly string[];
  readonly order: ReadingOrder;
  readonly orderRevision: number;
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
export type SidebarOnReady = 'promote' | 'reveal';
export type DocumentAction =
  | Readonly<{ type: 'PREVIEW_RECEIVED'; eventId: string; document?: RegisteredDocument; at: number }>
  | Readonly<{ type: 'PREVIEW_ACKED'; eventId: string }>
  | Readonly<{ type: 'REGISTER_BATCH'; batch: RegistrationBatch; at: number; activate?: boolean; sidebarOnReady?: SidebarOnReady }>
  | Readonly<{type:'RESTORE_REGISTRATION_FAILED';documentId:string;error:ReaderError}>
  | Readonly<{ type: 'RESTORE_FINISHED'; error: ReaderError }>
  | Readonly<{ type: 'ACTIVATE'; documentId: DocumentId; at: number; sidebarOnReady?: SidebarOnReady }>
  | (LoadStamp & Readonly<{ type: 'PROMOTE_READING' }>)
  | Readonly<{ type: 'NAVIGATE_ADJACENT'; direction: 'previous' | 'next'; at: number }>
  | Readonly<{ type: 'MOVE_DOCUMENT'; documentId: DocumentId; targetGroup: ReadingGroup; beforeId: DocumentId | null; at: number }>
  | Readonly<{ type: 'TOGGLE_PIN'; documentId: DocumentId; at: number }>
  | Readonly<{ type: 'CLOSE'; documentId: DocumentId; at: number }>
  | Readonly<{ type: 'RELOAD'; documentId: DocumentId }>
  | (LoadStamp & Readonly<{ type: 'LOAD_READY' }>)
  | (LoadStamp & Readonly<{ type: 'LOAD_FAILED'; error: ReaderError }>)
  | Readonly<{ type: 'FILE_AVAILABILITY'; documentId: DocumentId; missing: boolean }>
  | (LoadStamp & Readonly<{ type: 'VIEW_CHANGED'; viewState: ViewState }>)
  | Readonly<{ type: 'OUTLINE_COLLAPSED'; documentId: DocumentId; ids: ReadonlySet<string> }>
  | Readonly<{ type: 'RESELECT_MERGE'; sourceId: DocumentId; document: RegisteredDocument; at: number; keepSourcePosition?: boolean }>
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

function layoutForDocuments(layout: LayoutState, count: number): LayoutState {
  return layout.sidebarAutoExpand && count > 1
    ? Object.freeze({ ...layout, sidebarVisible: true, sidebarAutoExpand: false })
    : layout;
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
  return Object.freeze({ order: freezeOrder(explicitOrder), orderRevision: 0,
    addedSequence: documents.reduce((sequence, entry) => Math.max(sequence, entry.addedSequence), 0),
    documents: Object.freeze(documents.map(entry => freezeEntry({ ...entry,
    status: entry.lastError ? 'error' : 'idle', reloadError: null, fileMissing: isMissingFileError(entry.lastError) }))),
    activeDocumentId, generation: 0, pending: null,
    activationOrder: documents.reduce((order, entry) => Math.max(order, entry.lastActivatedOrder), 0),
    pinOrder: documents.reduce((order, entry) => Math.max(order, entry.pinOrder ?? 0), 0),
    layout: layoutForDocuments(Object.freeze({ ...layout }), documents.length),
  });
}

function freezeOrder(order: ReadingOrder): ReadingOrder {
  return Object.freeze({ pinnedIds: Object.freeze([...order.pinnedIds]), readingIds: Object.freeze([...order.readingIds]) });
}

const documentIndexes = new WeakMap<readonly DocumentEntry[], ReadonlyMap<string, number>>();
const orderIndexes = new WeakMap<ReadingOrder, { ids: readonly string[]; positions: ReadonlyMap<string, number> }>();
function documentIndex(documents: readonly DocumentEntry[]): ReadonlyMap<string, number> {
  let index = documentIndexes.get(documents);
  if (!index) { index = new Map(documents.map((entry, i) => [entry.id, i])); documentIndexes.set(documents, index); }
  return index;
}
export function documentEntry(state: DocumentState, id: string | null): DocumentEntry | undefined {
  const index = id === null ? undefined : documentIndex(state.documents).get(id);
  return index === undefined ? undefined : state.documents[index];
}
function orderIndex(order: ReadingOrder) {
  let index = orderIndexes.get(order);
  if (!index) {
    const ids = Object.freeze([...order.pinnedIds, ...order.readingIds]);
    index = { ids, positions: new Map(ids.map((id, i) => [id, i])) }; orderIndexes.set(order, index);
  }
  return index;
}
export function assertReadingOrder(documents: readonly DocumentEntry[], order: ReadingOrder): void {
  const pinned = new Set(order.pinnedIds), reading = new Set(order.readingIds), seen = new Set<string>();
  if (pinned.size !== order.pinnedIds.length || reading.size !== order.readingIds.length
    || pinned.size + reading.size !== documents.length) throw new TypeError('Invalid reading order');
  for (const entry of documents) {
    if (seen.has(entry.id) || pinned.has(entry.id) === reading.has(entry.id)
      || !(entry.group === 'pinned' ? pinned : reading).has(entry.id)
      || (entry.group === 'pinned') !== (entry.pinnedAt !== null)) throw new TypeError('Invalid reading order');
    seen.add(entry.id);
  }
}
function replace(state: DocumentState, patch: Partial<DocumentState>, documents = state.documents): DocumentState {
  // All membership/group mutations supply order. Non-order actions update validated entries only.
  if (patch.order) assertReadingOrder(documents, patch.order);
  const next = Object.freeze({ ...state, ...patch,
    documents: documents === state.documents ? documents : Object.freeze(documents),
    order: patch.order ? freezeOrder(patch.order) : state.order,
    orderRevision: patch.order ? nextOrder(state.orderRevision) : state.orderRevision });
  return next;
}
function updateEntry(state: DocumentState, id: DocumentId, update: (entry: DocumentEntry) => DocumentEntry): DocumentState {
  const index = documentIndex(state.documents).get(id); if (index === undefined) return state;
  const previous = state.documents[index], updated = update(previous); if (updated === previous) return state;
  const documents = [...state.documents]; documents[index] = freezeEntry(updated);
  documentIndexes.set(documents, documentIndex(state.documents));
  return replace(state, {}, documents);
}
function activate(state: DocumentState, id: DocumentId, at: number): DocumentState {
  const entry = documentEntry(state, id); if (!entry) return state;
  const generation = nextOrder(state.generation), order = nextOrder(state.activationOrder);
  let next = state;
  const previous = documentEntry(state, state.activeDocumentId);
  if (previous && previous.id !== id && (previous.status === 'loading' || previous.status === 'ready'))
    next = updateEntry(next, previous.id, item => ({ ...item, status: 'idle', reloadError: null }));
  next = updateEntry(next, id, item => ({ ...item, lastActivatedAt: at, lastActivatedOrder: order,
    status: 'loading', lastError: item.fileRef === null ? item.lastError : null, reloadError: null }));
  return replace(next, { activeDocumentId: id, generation, activationOrder: order,
    pending: Object.freeze({ documentId: id, generation, mode: 'initial' }) });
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
  const entry = documentEntry(state, documentId);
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
  return orderIndex(state.order).ids;
}

export function isCurrent(state: DocumentState, stamp: LoadStamp): boolean {
  return stamp.documentId === state.activeDocumentId && stamp.generation === state.generation;
}

export function reduceDocumentState(state: DocumentState, action: DocumentAction): DocumentState {
  switch (action.type) {
    case 'PREVIEW_RECEIVED': {
      const receipts = state.previewReceipts ?? [];
      if (receipts.includes(action.eventId)) return state;
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(action.eventId) || receipts.length >= 128) throw new TypeError('Invalid preview receipt');
      // Existing entries, owners and view/Undo state are deliberately untouched.
      const next = action.document && !documentEntry(state, action.document.id)
        ? reduceDocumentState(state, { type: 'REGISTER_BATCH', batch: { successes: [{ inputIndex: 0, document: action.document }], failures: [] },
          at: action.at, activate: state.activeDocumentId === null }) : state;
      return replace(next, { previewReceipts: Object.freeze([...receipts, action.eventId]) });
    }
    case 'PREVIEW_ACKED': return replace(state, { previewReceipts: Object.freeze((state.previewReceipts ?? []).filter(id => id !== action.eventId)) });
    case 'REGISTER_BATCH': {
      if (!action.batch.successes.length) return state;
      const documents = [...state.documents];
      const indexes = new Map(documentIndex(state.documents));
      const newIds: string[] = [];
      let activationOrder = state.activationOrder;
      let addedSequence = state.addedSequence;
      let lastId = '';
      for (const item of [...action.batch.successes].sort((a, b) => a.inputIndex - b.inputIndex)) {
        lastId = item.document.id;
        const index = indexes.get(lastId);
        if (index === undefined) {
          indexes.set(lastId, documents.length);
          activationOrder = nextOrder(activationOrder);
          addedSequence = nextOrder(addedSequence);
          documents.push(freezeEntry({ ...registeredEntry(item.document, action.at, addedSequence), lastActivatedOrder: activationOrder }));
          newIds.push(lastId);
        } else {
          const old = documents[index];
          if (old.kind !== item.document.kind) throw new TypeError('Registration kind changed');
          // Renew ownership, but a fresh disk fingerprint must never replace a dirty buffer's baseline.
          documents[index] = freezeEntry({ ...old, fileRef: item.document.fileRef,
            registrationId: item.document.registrationId, displayName: item.document.displayName,
            displayPath: item.document.displayPath,
            fileMissing: false,
            ...(old.registrationPending?{registrationPending:false,status:'idle' as const,lastError:null,reloadError:null}:{}),
          });
        }
      }
      documentIndexes.set(documents, indexes);
      const registered = replace(state, { activationOrder, addedSequence,
        layout: layoutForDocuments(state.layout, documents.length),
        // Registration also covers Quick Look, background segments and superseded opens.
        order: newIds.length ? { pinnedIds: state.order.pinnedIds, readingIds: [...state.order.readingIds, ...newIds] } : undefined }, documents);
      return action.activate === false ? registered : activate(registered, lastId, action.at);
    }
    case 'RESTORE_REGISTRATION_FAILED':return updateEntry(state,action.documentId,item=>item.registrationPending?({...item,registrationPending:false,status:'error',lastError:action.error,fileMissing:isMissingFileError(action.error)}):item);
    case 'RESTORE_FINISHED': {
      // Settle an interrupted suffix in one render, retaining all published owners.
      if (!state.documents.some(entry => entry.registrationPending)) return state;
      const documents = state.documents.map(entry => !entry.registrationPending ? entry : freezeEntry({
        ...entry, registrationPending: false, status: 'error', lastError: action.error, reloadError: null,
      }));
      documentIndexes.set(documents, documentIndex(state.documents));
      return replace(state, {}, documents);
    }
    case 'ACTIVATE': return activate(state, action.documentId, action.at);
    case 'PROMOTE_READING': {
      if (!isCurrent(state, action) || state.pending) return state;
      const entry = documentEntry(state, action.documentId);
      const { pinnedIds, readingIds } = state.order;
      if (entry?.status !== 'ready' || entry.group !== 'reading' || readingIds[0] === entry.id) return state;
      return replace(state, { order: { pinnedIds, readingIds: [entry.id, ...readingIds.filter(id => id !== entry.id)] } });
    }
    case 'NAVIGATE_ADJACENT': {
      const ids = displayedDocumentIds(state);
      const current = state.activeDocumentId === null ? -1 : (orderIndex(state.order).positions.get(state.activeDocumentId) ?? -1);
      const index = current < 0 ? (action.direction === 'next' ? 0 : ids.length - 1)
        : current + (action.direction === 'next' ? 1 : -1);
      return index >= 0 && index < ids.length ? activate(state, ids[index], action.at) : state;
    }
    case 'MOVE_DOCUMENT': return moveDocument(state, action.documentId, action.targetGroup, action.beforeId, action.at);
    case 'TOGGLE_PIN': {
      const entry = documentEntry(state, action.documentId);
      if (!entry) return state;
      return entry.group === 'reading' ? moveDocument(state, entry.id, 'pinned', null, action.at)
        : moveDocument(state, entry.id, 'reading', state.order.readingIds[0] ?? null, action.at);
    }
    case 'CLOSE': {
      if (!documentEntry(state, action.documentId)) return state;
      const remaining = state.documents.filter(entry => entry.id !== action.documentId);
      const closed = replace(state, { order: { pinnedIds: state.order.pinnedIds.filter(id => id !== action.documentId),
        readingIds: state.order.readingIds.filter(id => id !== action.documentId) } }, remaining);
      if (state.activeDocumentId !== action.documentId) return closed;
      const fallback = remaining.reduce<DocumentEntry | undefined>((best, entry) => !best || compareMru(entry, best) < 0 ? entry : best, undefined);
      if (fallback) return activate(closed, fallback.id, action.at);
      return replace(closed, { activeDocumentId: null, generation: nextOrder(state.generation), pending: null });
    }
    case 'RELOAD': {
      if (state.activeDocumentId !== action.documentId) return state;
      const entry = documentEntry(state, action.documentId)!;
      const generation = nextOrder(state.generation);
      const mode = entry.status === 'ready' ? 'reload' : 'initial';
      const updated = updateEntry(state, entry.id, item => ({ ...item, status: mode === 'reload' ? 'ready' : 'loading',
        lastError: item.fileRef === null ? item.lastError : null, reloadError: null }));
      return replace(updated, { generation, pending: Object.freeze({ documentId: entry.id, generation, mode }) });
    }
    case 'LOAD_READY':
    case 'LOAD_FAILED': {
      if (!isCurrent(state, action)) return state;
      if (!state.pending) {
        // The preview host can recover a failed open from the current buffer.
        // This says nothing about whether the file is still available on disk.
        const entry = documentEntry(state, action.documentId);
        if (action.type !== 'LOAD_READY' || entry?.status !== 'error' || !entry.fileRef ||
          (entry.kind !== 'html' && entry.kind !== 'markdown')) return state;
        return updateEntry(state, entry.id, item => ({ ...item, status: 'ready', lastError: null }));
      }
      if (state.pending.generation !== action.generation) return state;
      const reload = state.pending.mode === 'reload';
      const updated = updateEntry(state, action.documentId, entry => action.type === 'LOAD_READY'
        ? { ...entry, status: 'ready', lastError: null, reloadError: null, fileMissing: false }
        : { ...entry, status: reload ? 'ready' : 'error',
          lastError: reload ? null : action.error, reloadError: reload ? action.error : null,
          fileMissing: entry.fileMissing || isMissingFileError(action.error) });
      return replace(updated, { pending: null });
    }
    case 'FILE_AVAILABILITY':
      return updateEntry(state, action.documentId, entry => !!entry.fileMissing === action.missing ? entry : { ...entry, fileMissing: action.missing });
    case 'VIEW_CHANGED':
      if (!isCurrent(state, action)) return state;
      return updateEntry(state, action.documentId, entry => action.viewState.kind === entry.kind
        ? { ...entry, viewState: action.viewState } : entry);
    case 'OUTLINE_COLLAPSED':
      return updateEntry(state, action.documentId, entry => ({ ...entry, collapsedOutlineIds: action.ids }));
    case 'RESELECT_MERGE': {
      const source = documentEntry(state, action.sourceId);
      if (!source) return state;
      const target = documentEntry(state, action.document.id);
      const existingTarget = target && target !== source ? target : null;
      const base = existingTarget ?? source;
      const slot = action.keepSourcePosition ? source : base;
      const merged = freezeEntry({ ...slot, ...action.document,
        language: existingTarget ? base.language : action.document.language ?? fileTypeForName(action.document.displayName)?.language ?? null,
        fingerprint: existingTarget ? base.fingerprint : action.document.fingerprint,
        viewState: base.kind === action.document.kind ? base.viewState : defaultViewState(action.document.kind),
        collapsedOutlineIds: base.collapsedOutlineIds, lastError: null, reloadError: null, status: 'idle', fileMissing: false });
      const duplicate = slot === source ? existingTarget : source;
      const documents = state.documents.filter(entry => entry !== duplicate).map(entry => entry === slot ? merged : entry);
      const remap = (ids: readonly string[]) => ids.filter(id => id !== duplicate?.id).map(id => id === slot.id ? merged.id : id);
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
  const byId = { get: (id: string) => documentEntry(state, id) };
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
