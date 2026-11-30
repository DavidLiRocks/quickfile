import type { DocumentEntry, DocumentId, DocumentKind, ViewState } from '../domain/document';
import type { ReaderError } from '../domain/errors';
import type { OutlineItem, OutlineTarget } from '../domain/outline';
import type { ResolvedResource } from '../resources/contracts';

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
  readRange(offset: number, length: number, signal: AbortSignal): Promise<ArrayBuffer>;
}

export interface AuthorizedRead {
  readonly document: AuthorizedDocument;
  readonly resources: ResourceScope;
  /** Releases resources and native lease; must also work after a cancelled open. */
  dispose(): Promise<void>;
}

export interface DocumentSource {
  open(entry: DocumentEntry, context: Readonly<{ generation: number; signal: AbortSignal }>): Promise<AuthorizedRead>;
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

export interface RendererAdapter {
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
