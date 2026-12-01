import type { NativeClient } from '../native/client';
import { normalizeError, readerError } from '../domain/errors';
import type { RegisteredDocument } from '../domain/document';
import { resourceAuthorityToken, type RenderContext, type TextPreviewFactory } from '../renderers/contracts';

type LinkClient = Pick<NativeClient, 'registerLink' | 'issueLinkGesture' | 'resolveDocumentLink' | 'openExternalLink'>;
export interface TextProductRendererOptions {
  client: Pick<NativeClient, 'resolveResource' | 'readResource'> & LinkClient;
  links?: LinkClient | ((context: RenderContext) => LinkClient);
  interactive?: (context: RenderContext) => boolean;
  onLinkIntent?: () => void;
  openDocument?: (document: RegisteredDocument) => void;
}
/** Lazy product factories; text revisions never access the native document content reader. */
export function createTextProductRendererFactory(options: TextProductRendererOptions): TextPreviewFactory {
  return async (kind, context) => {
    const linkClient = typeof options.links === 'function' ? options.links(context) : options.links ?? options.client;
    const diagnose = (cause: unknown, reference: string) => {
      if (context.signal.aborted) return;
      const error = normalizeError(cause, 'text-resource');
      context.publish({ type: 'diagnostic', error: readerError(error.code, error.operationId, { scope: 'resource', detail: { resourceLabel: /^data:/i.test(reference) ? '嵌入资源' : reference.slice(0, 1024) } }) });
    };
    if (kind === 'text' || kind === 'code') return (await import('../renderers/text-preview')).createTextLinePreview();
    const { createNativeHtmlLinkIntentService } = await import('../renderers/html/services');
    const links = createNativeHtmlLinkIntentService(linkClient, options.openDocument ?? (() => {}));
    const activate = async (command: string, signal: AbortSignal) => {
      signal.throwIfAborted();
      if (options.interactive && !options.interactive(context)) throw new DOMException('Cancelled', 'AbortError');
      options.onLinkIntent?.(); await links.activate(command, signal);
    };
    if (kind === 'markdown') {
      const [{ createMarkdownAdapter }, { createMarkdownDiagramService }] = await Promise.all([import('../renderers/markdown/adapter'), import('../renderers/diagrams/service')]);
      context.signal.throwIfAborted();
      const diagrams = createMarkdownDiagramService({ theme: 'system' }); context.resources.own(() => diagrams.dispose());
      return createMarkdownAdapter({ diagrams, onCurrentHeading: id => context.publish({ type: 'current-heading', id }), resources: {
        async image(_authority, reference, signal) {
          try {
            const resolved = await context.resources.resolve?.(reference, null, signal); signal.throwIfAborted();
            if (!resolved || resolved.role !== 'image' || !resolved.url.startsWith('blob:')) throw new Error('RESOURCE_TYPE');
            return { url: resolved.url, decodedNodes: resolved.decodedNodes, dispose() {} };
          } catch (cause) { diagnose(cause, reference); throw cause; }
        },
        async link(authority, reference, signal) { try { return await links.register(authority, reference, signal); } catch (cause) { diagnose(cause, reference); throw cause; } },
        activate,
      } });
    }
    const [{ createHtmlAdapter }, { createNativeHtmlResourceService }] = await Promise.all([import('../renderers/html/adapter'), import('../renderers/html/services')]);
    const resources = createNativeHtmlResourceService(options.client);
    return createHtmlAdapter({ resources: { async read(authority, reference, base, signal) {
      // The explicitly tagged resource authority carries the genuine independent native token.
      if (!resourceAuthorityToken(authority)) throw new Error('RESOURCE_UNAVAILABLE');
      try { return await resources.read(authority, reference, base, signal); } catch (cause) { diagnose(cause, reference); throw cause; }
    } }, links: { register: links.register, activate }, onCurrentHeading: id => context.publish({ type: 'current-heading', id }) });
  };
}
