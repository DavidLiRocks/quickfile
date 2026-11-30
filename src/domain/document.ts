import type { ReaderError } from './errors';

export type DocumentId = string;
export type FileRef = string;
export type DocumentKind = 'pdf' | 'markdown' | 'html';
export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error';
export type Pane = 'source' | 'preview';

export interface RatioAnchor {
  readonly id: string | null;
  readonly ratio: number;
  readonly fallbackRatio: number;
}

export type ViewState =
  | Readonly<{ kind: 'pdf'; page: number; pageRatio: number;
    zoom: Readonly<{ mode: 'fit-width' }> | Readonly<{ mode: 'fixed'; value: number }> }>
  | Readonly<{ kind: 'markdown'; sourceLine: number; sourceLineRatio: number;
    sourceX: number; preview: RatioAnchor; previewX: number;
    driver: Pane; syncEnabled: boolean; splitRatio: number }>
  | Readonly<{ kind: 'html'; anchor: RatioAnchor }>;

export interface Fingerprint {
  readonly size: number;
  readonly modifiedMs: number;
}

export interface RegisteredDocument {
  readonly id: DocumentId;
  readonly fileRef: FileRef;
  readonly displayName: string;
  readonly displayPath: string;
  readonly kind: DocumentKind;
  readonly fingerprint?: Fingerprint;
  /** Runtime registration ownership; never persisted in the session. */
  readonly registrationId?: string;
}

export interface RegistrationBatch {
  readonly successes: readonly Readonly<{ inputIndex: number; document: RegisteredDocument }>[];
  readonly failures: readonly Readonly<{ inputIndex: number; displayName?: string; error: ReaderError }>[];
}

export interface DocumentEntry {
  readonly id: DocumentId;
  readonly fileRef: FileRef | null;
  readonly displayName: string;
  readonly displayPath: string;
  readonly kind: DocumentKind;
  readonly fingerprint?: Fingerprint;
  readonly registrationId?: string;
  readonly pinnedAt: number | null;
  readonly pinOrder: number | null;
  readonly lastActivatedAt: number;
  readonly lastActivatedOrder: number;
  readonly status: LoadStatus;
  readonly lastError: ReaderError | null;
  readonly reloadError: ReaderError | null;
  readonly viewState: ViewState;
  readonly collapsedOutlineIds: ReadonlySet<string>;
}

export interface LayoutState {
  readonly sidebarVisible: boolean;
  readonly outlineVisible: boolean;
  readonly windowWidth: number;
  readonly windowHeight: number;
}

export function defaultLayout(windowWidth = 1180): LayoutState {
  return Object.freeze({ sidebarVisible: true, outlineVisible: windowWidth >= 1100, windowWidth, windowHeight: 800 });
}

export function defaultViewState(kind: 'pdf'): Extract<ViewState, { kind: 'pdf' }>;
export function defaultViewState(kind: 'markdown'): Extract<ViewState, { kind: 'markdown' }>;
export function defaultViewState(kind: 'html'): Extract<ViewState, { kind: 'html' }>;
export function defaultViewState(kind: DocumentKind): ViewState;
export function defaultViewState(kind: DocumentKind): ViewState {
  const anchor = Object.freeze({ id: null, ratio: 0, fallbackRatio: 0 });
  if (kind === 'pdf') return Object.freeze({ kind, page: 1, pageRatio: 0, zoom: Object.freeze({ mode: 'fit-width' }) });
  if (kind === 'html') return Object.freeze({ kind, anchor });
  return Object.freeze({ kind, sourceLine: 0, sourceLineRatio: 0, sourceX: 0, preview: anchor,
    previewX: 0, driver: 'source', syncEnabled: true, splitRatio: 0.5 });
}

export function copyViewState(state: ViewState): ViewState {
  if (state.kind === 'pdf') return Object.freeze({ ...state, zoom: Object.freeze({ ...state.zoom }) });
  if (state.kind === 'html') return Object.freeze({ ...state, anchor: Object.freeze({ ...state.anchor }) });
  return Object.freeze({ ...state, preview: Object.freeze({ ...state.preview }) });
}

// Object.freeze(Set) does not protect its contents. Expose only read operations.
export function immutableIds(ids: Iterable<string> = []): ReadonlySet<string> {
  const values = new Set(ids);
  const result: ReadonlySet<string> = Object.freeze({
    get size() { return values.size; },
    has: (id: string) => values.has(id),
    entries: () => values.entries(), keys: () => values.keys(), values: () => values.values(),
    [Symbol.iterator]: () => values[Symbol.iterator](),
    forEach: (callback: (value: string, key: string, set: ReadonlySet<string>) => void, thisArg?: unknown) => {
      values.forEach(value => callback.call(thisArg, value, value, result));
    },
  });
  return result;
}
