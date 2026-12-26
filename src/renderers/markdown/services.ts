import type { ResourceAuthority } from '../contracts';
import type { DiagramPlaceholder, MarkdownParseService } from './model';
import type { I18nService } from '../../i18n/service';
import type { DiagramOutputs, MarkdownParseResultCache } from './parse-result-cache';

export interface MarkdownImageLease {
  /** Blob minted from locally authorized, validated bytes. Raw document URLs are rejected. */
  readonly url: string;
  /** Sanitized SVG's decoded node count; raster images use 1. */
  readonly decodedNodes: number;
  dispose(): void | Promise<void>;
}
export interface MarkdownLinkLease {
  readonly commandId: string;
  dispose(): void | Promise<void>;
}
/** Native integration must enforce root/realpath, byte/MIME budgets, SVG cleaning,
 * and link protocol policy. This interface itself does not grant filesystem access.
 */
export interface MarkdownResourceService {
  /** Receives relative references or passive data:image candidates; validate the
   * actual MIME/decoded size and sanitize SVG before minting a Blob lease. */
  image(document: ResourceAuthority, reference: string, signal: AbortSignal): Promise<MarkdownImageLease>;
  link(document: ResourceAuthority, reference: string, signal: AbortSignal): Promise<MarkdownLinkLease>;
  activate(commandId: string, signal: AbortSignal): void | Promise<void>;
}
export interface MarkdownDiagramHandle {
  dispose(): void | Promise<void>;
  prioritize?(): void;
}
export interface MarkdownDiagramService {
  /** M3 owns scheduling/engines, cleanup, and output sanitizing. M2 only owns the slot. */
  attach(placeholder: DiagramPlaceholder, element: HTMLElement, context: Readonly<{
    documentId: string; generation: number; signal: AbortSignal;
    outputs?: DiagramOutputs;
    layoutChanged(): void;
    /** Call before attaching decoded output. Replaces this slot's previous reservation. */
    reserveDecodedNodes(count: number): boolean;
  }>): MarkdownDiagramHandle | Promise<MarkdownDiagramHandle>;
}
export interface MarkdownAdapterOptions {
  i18n?: I18nService;
  resources?: MarkdownResourceService;
  diagrams?: MarkdownDiagramService;
  /** A fresh parser is owned and disposed by each adapter; default is a real Worker. */
  createParser?: () => MarkdownParseService;
  /** Host-owned, bounded plain parser results. No per-run resources or authority. */
  parseResultCache?: MarkdownParseResultCache;
  onCurrentHeading?: (id: string | null) => void;
  /** Smooth explicit navigation in a standalone, source-free preview. */
  smoothNavigation?: boolean;
}

export function isRelativeImageReference(reference: string): boolean {
  return !!reference && !/[\u0000-\u001f\u007f]/.test(reference)
    && !/^(?:[a-z][a-z\d+.-]*:|[\\/]|#)/i.test(reference.trim());
}

/** Routing eligibility only, never an authorization or decoded-content check. */
export function isImageResourceCandidate(reference: string): boolean {
  return isRelativeImageReference(reference) || (!/[\u0000-\u001f\u007f]/.test(reference)
    && /^data:image\/(?:png|jpeg|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon|svg\+xml)(?:;[^,\s]*)?,/i.test(reference));
}
