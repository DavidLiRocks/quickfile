import type { DocumentEntry, DocumentId, DocumentKind, ViewState } from '../domain/document';
import type { ReaderError } from '../domain/errors';
import type { OutlineItem, OutlineTarget } from '../domain/outline';
import type { ResolvedResource } from '../resources/contracts';
import type { PreviewCapabilities } from '../search/contracts';

export interface ResourceScope {
  own(cleanup: () => void | Promise<void>): void;
  dispose(): Promise<void>;
  /** Optional for compatibility with adapters that do not load passive resources. */
  resolve?(relativeUrl: string, baseResourceId?: string | null, signal?: AbortSignal): Promise<ResolvedResource>;
}

export interface AuthorizedDocument {
  readonly documentId: DocumentId;
  readonly kind: DocumentKind;
  readonly readToken: string;
  readonly sizeBytes: number;
  readonly modifiedMs: number;
  readonly resourceRootLabel: string;
  readonly diskRevision?: string;
  readRange(offset: number, length: number, signal: AbortSignal): Promise<ArrayBuffer>;
}

export interface AuthorizedRead {
  readonly document: AuthorizedDocument;
  readonly resources: ResourceScope;
  /** Releases resources and native lease; must also work after a cancelled open. */
  dispose(): Promise<void>;
}

export interface DocumentReadContext {
  readonly generation: number;
  readonly signal: AbortSignal;
  readonly historyVersion?: number;
}

export interface DocumentSource {
  open(entry: DocumentEntry, context: DocumentReadContext): Promise<AuthorizedRead>;
}

export type RendererEvent =
  | Readonly<{ type: 'view'; viewState: ViewState }>
  | Readonly<{ type: 'outline'; outline: readonly OutlineItem[] }>
  | Readonly<{ type: 'diagnostic'; error: ReaderError }>
  | Readonly<{ type: 'current-heading'; id: string | null }>
  | Readonly<{ type: 'empty' }>;

export interface RenderContext {
  readonly documentId: DocumentId;
  readonly generation: number;
  readonly signal: AbortSignal;
  readonly resources: ResourceScope;
  /** Run-bound; a disposed or uncommitted adapter cannot publish to the application. */
  publish(event: RendererEvent): void;
}

export interface RendererAdapter extends PreviewCapabilities {
  prepare(input: AuthorizedDocument, context: RenderContext): Promise<void>;
  mount(container: HTMLElement): Promise<void>;
  restore(state: ViewState): Promise<void>;
  capture(): ViewState;
  getOutline(): readonly OutlineItem[];
  navigate(target: OutlineTarget): Promise<void>;
  /** Idempotent, including during prepare/mount/restore; late allocations must self-release. */
  dispose(): Promise<void>;
}

export type RendererFactory = (kind: DocumentKind) => RendererAdapter;

/** Staging may be connected for iframe/font/layout work, but must remain hidden and inert. */
export interface RendererSurface {
  stage(): HTMLElement;
  /** Synchronous atomic replacement; the old body stays attached until this succeeds. */
  commit(container: HTMLElement): void;
  remove(container: HTMLElement): void;
}

/** Real logical-line geometry supplied by the independent source editor. */
export interface SourceViewport {
  geometry(): { scrollTop: number; scrollLeft: number; clientHeight: number; scrollHeight: number; lineCount: number };
  lineToY(line: number): number;
  yToLine(y: number): number;
  scrollTo(y: number, x?: number): void;
  subscribe(listener: (event: 'intent' | 'scroll' | 'layout') => void): () => void;
}
export interface TextResourceAuthority {
  readonly documentId: string;
  readonly resourceScopeToken: string;
}
export type ResourceAuthority = AuthorizedDocument | TextResourceAuthority;
export function resourceAuthorityToken(authority: ResourceAuthority): string {
  return 'resourceScopeToken' in authority ? authority.resourceScopeToken : authority.readToken;
}
export interface TextPreviewInput {
  readonly snapshot: import('../editor/buffers').TextSnapshot;
  readonly stamp: import('../formatters/contracts').PreviewStamp;
  readonly resourceScopeToken: string;
  readonly sourceViewport?: SourceViewport;
  readonly formatting?: boolean;
  readonly wrap?: boolean;
}
export interface TextPreviewAdapter extends PreviewCapabilities {
  prepareText(input: TextPreviewInput, context: RenderContext): Promise<void>;
  /** Synchronously restore and take ownership of the existing body. A refusal
   * or error must leave the previous adapter and its surface intact. */
  tryRefresh?(previous: TextPreviewAdapter, state: ViewState): readonly OutlineItem[] | undefined;
  mount(container: HTMLElement): Promise<void>;
  restore(state: ViewState): Promise<void>;
  capture(): ViewState;
  getOutline(): readonly OutlineItem[];
  navigate(target: OutlineTarget): Promise<void>;
  /** Staging and stale bodies must never move the independent source editor. */
  setInteractive?(enabled: boolean): void;
  dispose(): Promise<void>;
}
export type IdleTrimTask = () => void;
export type TextPreviewFactory = ((kind: import('../editor/buffers').TextSnapshot['kind'], context: RenderContext,
  options?: Readonly<{ allowHtmlScripts?: boolean }>) => TextPreviewAdapter | Promise<TextPreviewAdapter>) & {
  /** Optional exclusive lifetime claim. A product factory belongs to one host. */
  claimHost?(): void;
  /** Optional derived-cache task. Returns synchronous cancel; settle names the exact task. */
  scheduleIdleTrim?(protectedIds: readonly (string | undefined)[], canTrim: () => boolean, settled: (task: IdleTrimTask) => void): IdleTrimTask | undefined;
  /** Host-owned services survive clear/revisions; final host disposal releases them. */
  dispose?(): void | Promise<void>;
};
