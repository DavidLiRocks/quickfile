import {
  copyViewState, defaultLayout, defaultViewState, immutableIds,
  type DocumentEntry, type DocumentId, type LayoutState, type RegisteredDocument,
  type RegistrationBatch, type ViewState,
} from '../domain/document';
import type { ReaderError } from '../domain/errors';

export interface PendingLoad {
  readonly documentId: DocumentId;
  readonly generation: number;
  readonly mode: 'initial' | 'reload';
}

export interface DocumentState {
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
  layout: LayoutState = defaultLayout(),
): DocumentState {
  if (new Set(documents.map(entry => entry.id)).size !== documents.length
    || (activeDocumentId !== null && !documents.some(entry => entry.id === activeDocumentId))) {
    throw new TypeError('Invalid document identities');
  }
  return Object.freeze({ documents: Object.freeze(documents.map(entry => freezeEntry({ ...entry,
    status: entry.lastError ? 'error' : 'idle', reloadError: null }))),
    activeDocumentId, generation: 0, pending: null,
    activationOrder: documents.reduce((order, entry) => Math.max(order, entry.lastActivatedOrder), 0),
    pinOrder: documents.reduce((order, entry) => Math.max(order, entry.pinOrder ?? 0), 0), layout: Object.freeze({ ...layout }),
  });
}

function replace(state: DocumentState, patch: Partial<DocumentState>, documents = state.documents): DocumentState {
  return Object.freeze({ ...state, ...patch, documents: Object.freeze([...documents]) });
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

function registeredEntry(document: RegisteredDocument): DocumentEntry {
  return freezeEntry({ ...document, pinnedAt: null, pinOrder: null, lastActivatedAt: 0,
    lastActivatedOrder: 0, status: 'idle', lastError: null, reloadError: null,
    viewState: defaultViewState(document.kind), collapsedOutlineIds: immutableIds() });
}

export function isCurrent(state: DocumentState, stamp: LoadStamp): boolean {
  return stamp.documentId === state.activeDocumentId && stamp.generation === state.generation;
}

export function reduceDocumentState(state: DocumentState, action: DocumentAction): DocumentState {
  switch (action.type) {
    case 'REGISTER_BATCH': {
      if (!action.batch.successes.length) return state;
      const documents = [...state.documents];
      let activationOrder = state.activationOrder;
      let lastId = '';
      for (const item of [...action.batch.successes].sort((a, b) => a.inputIndex - b.inputIndex)) {
        lastId = item.document.id;
        // Native Registry owns canonical-path and symlink identity, never compare display paths here.
        const index = documents.findIndex(entry => entry.id === lastId);
        if (index < 0) {
          // Initialize new references in input order, without refreshing existing background MRU.
          activationOrder = nextOrder(activationOrder);
          documents.push(freezeEntry({ ...registeredEntry(item.document), lastActivatedOrder: activationOrder }));
        } else {
          const old = documents[index];
          documents[index] = freezeEntry({ ...old, ...item.document,
            viewState: old.kind === item.document.kind ? old.viewState : defaultViewState(item.document.kind),
            fingerprint: item.document.fingerprint });
        }
      }
      const registered = replace(state, { activationOrder }, documents);
      return action.activate === false ? registered : activate(registered, lastId, action.at);
    }
    case 'ACTIVATE': return activate(state, action.documentId, action.at);
    case 'TOGGLE_PIN': {
      const entry = state.documents.find(item => item.id === action.documentId);
      if (!entry) return state;
      const order = entry.pinnedAt === null ? nextOrder(state.pinOrder) : state.pinOrder;
      const updated = updateEntry(state, entry.id, item => ({ ...item,
        pinnedAt: item.pinnedAt === null ? action.at : null,
        pinOrder: item.pinnedAt === null ? order : null }));
      return replace(updated, { pinOrder: order });
    }
    case 'CLOSE': {
      if (!state.documents.some(entry => entry.id === action.documentId)) return state;
      const remaining = state.documents.filter(entry => entry.id !== action.documentId);
      const closed = replace(state, {}, remaining);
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
      const pins = [source, ...(target && target !== source ? [target] : [])]
        .filter(entry => entry.pinnedAt !== null)
        .sort((a, b) => a.pinnedAt! - b.pinnedAt! || comparePin(a, b));
      const pin = pins[0];
      const merged = freezeEntry({ ...(target ?? source), ...action.document,
        fingerprint: action.document.fingerprint,
        pinnedAt: pin?.pinnedAt ?? null, pinOrder: pin?.pinOrder ?? null,
        viewState: source.kind === action.document.kind ? source.viewState : defaultViewState(action.document.kind),
        collapsedOutlineIds: immutableIds(), lastError: null, reloadError: null, status: 'idle' });
      // The source slot is retained when there is no existing target identity.
      const documents = state.documents.flatMap(entry => {
        if (entry.id === source.id) return target && target !== source ? [] : [merged];
        return entry.id === target?.id ? [merged] : [entry];
      });
      return activate(replace(state, {}, documents), merged.id, action.at);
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

function comparePin(a: DocumentEntry, b: DocumentEntry): number {
  return (a.pinOrder ?? Infinity) - (b.pinOrder ?? Infinity)
    || (a.pinnedAt ?? Infinity) - (b.pinnedAt ?? Infinity) || compareId(a, b);
}

export function documentGroups(state: DocumentState): Readonly<{ pinned: readonly DocumentEntry[]; recent: readonly DocumentEntry[] }> {
  return Object.freeze({
    pinned: Object.freeze(state.documents.filter(entry => entry.pinnedAt !== null).sort(comparePin)),
    recent: Object.freeze(state.documents.filter(entry => entry.pinnedAt === null).sort(compareMru)),
  });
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
