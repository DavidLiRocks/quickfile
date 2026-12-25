import type { ReaderError } from './errors';
import type { CodeLanguage } from './file-types';

export type DocumentId = string;
export type FileRef = string;
export type DocumentKind = 'pdf' | 'markdown' | 'html' | 'text' | 'code';
export type ReadingGroup = 'reading' | 'pinned';
export type ViewMode = 'source' | 'preview' | 'split';
export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error';
export type Pane = 'source' | 'preview';
export const ZOOM_PERCENTAGES = [50, 75, 90, 100, 110, 125, 150, 175, 200] as const;
const DESCENDING_ZOOM_PERCENTAGES = [...ZOOM_PERCENTAGES].reverse();
export const PDF_MIN_ZOOM = ZOOM_PERCENTAGES[0] / 100, PDF_MAX_ZOOM = ZOOM_PERCENTAGES[ZOOM_PERCENTAGES.length - 1] / 100;
export type PdfZoom = Readonly<{ mode: 'fit-width' | 'fit-page' }> | Readonly<{ mode: 'fixed'; value: number }>;

export function nextZoomPercent(percent: number, direction: 'zoom-in' | 'zoom-out'): number | undefined {
  return direction === 'zoom-in'
    ? ZOOM_PERCENTAGES.find(value => value > percent)
    : DESCENDING_ZOOM_PERCENTAGES.find(value => value < percent);
}

export function isSourceOnly(kind: DocumentKind): kind is 'text' | 'code' {
  return kind === 'text' || kind === 'code';
}

export interface RatioAnchor {
  readonly id: string | null;
  readonly ratio: number;
  readonly fallbackRatio: number;
}

export interface TextPreferences {
  readonly mode: ViewMode;
  readonly wrap: boolean;
  readonly splitRatio: number;
  readonly codePreviewFormatting: boolean;
  readonly zoomPercent: number;
}

/** Preview adapters own reading positions; the workspace owns display preferences. */
export function textPreferences({ mode, wrap, splitRatio, codePreviewFormatting, zoomPercent }: TextPreferences): TextPreferences {
  return { mode, wrap, splitRatio, codePreviewFormatting, zoomPercent };
}

export interface SourcePosition {
  readonly sourceLine: number;
  readonly sourceLineRatio: number;
  readonly sourceX: number;
  readonly preview: RatioAnchor;
  readonly previewX: number;
  readonly driver: Pane;
  readonly syncEnabled: boolean;
}
export type ViewState =
  | Readonly<{ kind: 'pdf'; page: number; pageRatio: number; zoom: PdfZoom }>
  | Readonly<{ kind: 'markdown' } & SourcePosition & TextPreferences>
  | Readonly<{ kind: 'html'; anchor: RatioAnchor } & TextPreferences>
  | Readonly<{ kind: 'text' } & SourcePosition & TextPreferences>
  | Readonly<{ kind: 'code' } & SourcePosition & TextPreferences>;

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
  readonly language?: CodeLanguage | null;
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
  readonly language: CodeLanguage | null;
  readonly group: ReadingGroup;
  readonly addedAt: number;
  readonly addedSequence: number;
  readonly groupJoinedAt: number;
  readonly fingerprint?: Fingerprint;
  readonly registrationId?: string;
  /** Runtime metadata only: native restore capability has not been ACKed. */
  readonly registrationPending?:boolean;
  readonly pinnedAt: number | null;
  readonly pinOrder: number | null;
  readonly lastActivatedAt: number;
  readonly lastActivatedOrder: number;
  readonly status: LoadStatus;
  readonly lastError: ReaderError | null;
  readonly reloadError: ReaderError | null;
  readonly fileMissing?: boolean;
  readonly viewState: ViewState;
  readonly collapsedOutlineIds: ReadonlySet<string>;
}

export interface LayoutState {
  readonly sidebarVisible: boolean;
  readonly sidebarAutoExpand?: boolean;
  /** Manual preference. In auto mode the current outline determines visibility. */
  readonly outlineVisible: boolean;
  readonly outlineAuto?: boolean;
  readonly sidebarWidth: number;
  readonly outlineWidth: number;
  readonly windowWidth: number;
  readonly windowHeight: number;
}

export function defaultLayout(windowWidth = 1180): LayoutState {
  return Object.freeze({ sidebarVisible: false, sidebarAutoExpand: true, outlineVisible: false, outlineAuto: true,
    sidebarWidth: 228, outlineWidth: 216, windowWidth, windowHeight: 800 });
}

export function defaultViewState(kind: 'pdf'): Extract<ViewState, { kind: 'pdf' }>;
export function defaultViewState(kind: 'markdown'): Extract<ViewState, { kind: 'markdown' }>;
export function defaultViewState(kind: 'html'): Extract<ViewState, { kind: 'html' }>;
export function defaultViewState(kind: 'text'): Extract<ViewState, { kind: 'text' }>;
export function defaultViewState(kind: 'code'): Extract<ViewState, { kind: 'code' }>;
export function defaultViewState(kind: DocumentKind): ViewState;
export function defaultViewState(kind: DocumentKind): ViewState {
  const anchor = Object.freeze({ id: null, ratio: 0, fallbackRatio: 0 });
  if (kind === 'pdf') return Object.freeze({ kind, page: 1, pageRatio: 0, zoom: Object.freeze({ mode: 'fit-width' }) });
  const preferences = { wrap: false, splitRatio: 0.5, codePreviewFormatting: false, zoomPercent: 100 };
  if (kind === 'html') return Object.freeze({ kind, anchor, ...preferences, mode: 'preview' });
  if (kind === 'markdown' || kind === 'text' || kind === 'code') {
    return Object.freeze({ kind, sourceLine: 0, sourceLineRatio: 0, sourceX: 0, preview: anchor,
      previewX: 0, driver: 'source', syncEnabled: kind === 'markdown', ...preferences,
      mode: isSourceOnly(kind) ? 'source' : 'preview' });
  }
  throw new TypeError('Unknown document kind');
}

/** Old sessions may request a presentation the current editor no longer supports. */
export function normalizeViewState(state: ViewState): ViewState {
  if (state.kind === 'html' && state.wrap) return { ...state, wrap: false };
  if ((state.kind === 'text' || state.kind === 'code') &&
      (state.mode !== 'source' || state.codePreviewFormatting || state.syncEnabled || state.driver !== 'source')) {
    return { ...state, mode: 'source', driver: 'source', syncEnabled: false, codePreviewFormatting: false };
  }
  return state;
}

export function copyViewState(input: ViewState): ViewState {
  const state = normalizeViewState(input);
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
