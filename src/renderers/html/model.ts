import type { OutlineItem } from '../../domain/outline';
import type { ResourceDescriptor } from '../../resources/contracts';

export interface HtmlResourceBytes extends Omit<ResourceDescriptor, 'resourceToken'> { readonly bytes: ArrayBuffer }
export interface HtmlLink { readonly id: string; readonly reference?: string; readonly anchorId?: string; readonly missing?: boolean }
export interface HtmlResourceDiagnostic {
  readonly code: string;
  /** Document-authored reference, bounded and data-body redacted; never sent to the frame. */
  readonly reference: string | null;
  readonly baseResourceId: string | null;
  readonly reason: string;
}
export interface HtmlLocalScript {
  readonly reference: string;
  readonly integrity?: string;
  readonly anonymous?: boolean;
  readonly module: boolean;
  readonly defer?: boolean;
  readonly async?: boolean;
  readonly noModule?: boolean;
}
export interface HtmlDocument {
  /** Script descriptors in document order, corresponding to worker-generated markers. */
  readonly localScripts?: readonly HtmlLocalScript[];
  /** UTF-8 sources served by the page lease as __qf_inline_<index>.js. */
  readonly inlineScripts?: readonly string[];
  /** Named, inert data blocks kept out of the executable script list. */
  readonly jsonBlocks?: readonly { readonly id: string; readonly text: string }[];
  readonly hasEventHandlers?: true;
  readonly hasRemoteResources?: true;
  readonly html: string;
  readonly outline: readonly OutlineItem[];
  readonly links: readonly HtmlLink[];
  readonly anchors: readonly string[];
  readonly diagnostics: readonly string[];
  /** Structured diagnostics for main-application resource summaries. */
  readonly resourceDiagnostics?: readonly HtmlResourceDiagnostic[];
  readonly nodes: number;
  readonly resourceBytes: number;
}
export interface HtmlParseOptions {
  /** Existing empty application shell exception. */
  readonly allowLocalScripts?: boolean;
  /** Explicit authorization for the current render, including documents with static content. */
  readonly allowScripts?: boolean;
  /** Only the desktop interactive page may request HTTPS subresources. */
  readonly allowRemoteResources?: boolean;
}
export interface HtmlParseService {
  parse(bytes: ArrayBuffer, signal: AbortSignal): Promise<HtmlDocument>;
  dispose(): void;
}
export type ResourceLoader = (reference: string, baseResourceId: string | null, signal: AbortSignal) => Promise<HtmlResourceBytes>;
export function abortHtml(): DOMException { return new DOMException('HTML run cancelled', 'AbortError'); }
export function htmlFailure(code: string): never { throw new Error(code); }
export function relativeReference(value: string): boolean {
  return !!value && value.length <= 8192 && !/[\u0000-\u001f\u007f\\]/.test(value)
    && !/^(?:[a-z][a-z\d+.-]*:|\/|#)/i.test(value);
}
export function linkReference(value: string): boolean {
  if (value.length > 8192 || /[\u0000-\u001f\u007f\\]/.test(value)) return false;
  if (/^https?:\/\//i.test(value)) {
    try { const url = new URL(value); return !url.username && !url.password && !!url.hostname; } catch { return false; }
  }
  return relativeReference(value);
}
