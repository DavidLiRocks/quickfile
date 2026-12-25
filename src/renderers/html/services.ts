import { resourceAuthorityToken, type ResourceAuthority } from '../contracts';
import type { NativeClient } from '../../native/client';
import type { RegisteredDocument } from '../../domain/document';
import { LIMITS } from '../../domain/limits';
import type { HtmlParseService, HtmlResourceBytes, HtmlResourceDiagnostic, HtmlParseOptions } from './model';

/** Trusted main-application service. Enforce realpath/root and native byte/type budgets.
 * No implementation or capability is passed into the opaque frame. */
export interface HtmlResourceService {
  /** Returns an owned ArrayBuffer; the parser transfers it into its worker. */
  read(document: ResourceAuthority, reference: string, baseResourceId: string | null, signal: AbortSignal): Promise<HtmlResourceBytes>;
}
export interface HtmlLinkLease { readonly commandId: string; dispose(): void | Promise<void> }
export interface HtmlLinkIntentService {
  register(document: ResourceAuthority, reference: string, signal: AbortSignal): Promise<HtmlLinkLease>;
  activate(commandId: string, signal: AbortSignal): void | Promise<void>;
}
export interface HtmlAdapterOptions {
  webPages?: HtmlWebPageService;
  /** Trusted host opt-in for author scripts for this adapter's single render. */
  allowScripts?: boolean;
  resources?: HtmlResourceService;
  links?: HtmlLinkIntentService;
  createParser?: (load: import('./model').ResourceLoader, options?: HtmlParseOptions) => HtmlParseService;
  /** Main-application-only concrete resource diagnostics; data bodies are redacted. */
  onResourceDiagnostic?: (diagnostic: HtmlResourceDiagnostic) => void;
  onCurrentHeading?: (id: string | null) => void;
  bridgeTimeoutMs?: number;
}
export interface HtmlWebPageLease { readonly url: string; print?(snapshot: string): Promise<void>; dispose(): Promise<void> }
export interface HtmlWebPageService {
  /** Interactive previews allow handler attributes and HTTPS subresources.
   * The trusted host may pass extracted scripts as UTF-8 sources. In the HTML,
   * reference each as `__qf_inline_<zero-based index>.js` relative to the page.
   * The HTML and script sources share the native HTML preview budget. */
  create(document: ResourceAuthority, html: string, inlineScripts?: readonly string[], interactive?: boolean): Promise<HtmlWebPageLease>;
}
export function createNativeHtmlWebPageService(client: Pick<NativeClient, 'createHtmlPreview' | 'closeHtmlPreview'> & Partial<Pick<NativeClient, 'printHtmlPreview'>>): HtmlWebPageService {
  return { async create(document, html, inlineScripts, interactive) {
    const id = await client.createHtmlPreview(resourceAuthorityToken(document), html, inlineScripts, interactive);
    // The URL contains only a revocable preview ID, never a native read/resource token.
    const origin = /Windows|Android/.test(navigator.userAgent) ? 'http://qf-html.localhost' : 'qf-html://localhost';
    const printSnapshot = client.printHtmlPreview;
    const print = interactive && printSnapshot && /Macintosh/.test(navigator.userAgent)
      ? (snapshot: string) => printSnapshot(id, snapshot) : undefined;
    return { url: `${origin}/${id}/__document__.html`, print, dispose: () => client.closeHtmlPreview(id) };
  } };
}
/** Adapts the actual landed client names; uses bounded binary resource ranges only.
 * The read lease and its resource tokens remain owned by DocumentSource/Host. */
export function createNativeHtmlResourceService(client: Pick<NativeClient, 'resolveResource' | 'readResource'>): HtmlResourceService {
  return { async read(document, reference, baseResourceId, signal) {
    signal.throwIfAborted();
    const descriptor = await client.resolveResource(resourceAuthorityToken(document), reference, baseResourceId);
    signal.throwIfAborted();
    if (!Number.isSafeInteger(descriptor.sizeBytes) || descriptor.sizeBytes < 0 || descriptor.sizeBytes > LIMITS.resourceBytes) throw new Error('RESOURCE_BUDGET');
    const bytes = new Uint8Array(descriptor.sizeBytes);
    for (let offset = 0; offset < bytes.length; offset += LIMITS.readRangeBytes) {
      const length = Math.min(LIMITS.readRangeBytes, bytes.length - offset);
      const part = await client.readResource(descriptor.resourceToken, offset, length, signal);
      signal.throwIfAborted();
      if (part.byteLength !== length) throw new Error('FILE_CHANGED');
      bytes.set(new Uint8Array(part), offset);
    }
    return { resourceId: descriptor.resourceId, mime: descriptor.mime, role: descriptor.role, sizeBytes: bytes.length, bytes: bytes.buffer };
  } };
}
/** Main application chooses how a registered local document enters its store. */
export function createNativeHtmlLinkIntentService(client: Pick<NativeClient, 'registerLink' | 'issueLinkGesture' | 'resolveDocumentLink' | 'openExternalLink'>,
  openDocument: (document: RegisteredDocument) => void): HtmlLinkIntentService {
  const commands = new Map<string, { readToken: string; linkId: string; kind: 'local' | 'external' }>();
  return {
    async register(document, reference, signal) {
      signal.throwIfAborted();
      const registered = await client.registerLink(resourceAuthorityToken(document), reference);
      signal.throwIfAborted();
      const commandId = crypto.randomUUID(); commands.set(commandId, { readToken: resourceAuthorityToken(document), ...registered });
      return { commandId, dispose: () => { commands.delete(commandId); } };
    },
    async activate(commandId, signal) {
      signal.throwIfAborted(); const command = commands.get(commandId);
      if (!command) throw new Error('TOKEN_EXPIRED');
      const gestureId = await client.issueLinkGesture(command.readToken, command.linkId);
      signal.throwIfAborted();
      if (command.kind === 'local') {
        const document = await client.resolveDocumentLink(command.readToken, command.linkId, gestureId);
        signal.throwIfAborted(); openDocument(document);
      } else await client.openExternalLink(command.readToken, command.linkId, gestureId);
    },
  };
}
