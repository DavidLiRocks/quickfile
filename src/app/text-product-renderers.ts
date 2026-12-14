import { LazyFormatterClient } from '../formatters/lazy-client';
import type { NativeClient } from '../native/client';
import { normalizeError, readerError } from '../domain/errors';
import type { RegisteredDocument } from '../domain/document';
import { resourceAuthorityToken, type RenderContext, type TextPreviewFactory } from '../renderers/contracts';
import type { HtmlWebPageService } from '../renderers/html/services';
import { appTheme } from '../settings/environment';
import { appI18n } from '../i18n/app';
import type {ProductRendererObserver} from './product-renderers';
import type { MarkdownParseResultCache } from '../renderers/markdown/parse-result-cache';

type LinkClient = Pick<NativeClient, 'registerLink' | 'issueLinkGesture' | 'resolveDocumentLink' | 'openExternalLink'>;
export interface TextProductRendererOptions {
  observer?:ProductRendererObserver;
  webPages?: HtmlWebPageService;
  loadSharePreferences?: () => Promise<import('../settings/share-preferences').SharePreferences>;
  client: Pick<NativeClient, 'resolveResource' | 'readResource'> & LinkClient & Partial<Pick<NativeClient, 'createHtmlPreview' | 'closeHtmlPreview'>>;
  links?: LinkClient | ((context: RenderContext) => LinkClient);
  interactive?: (context: RenderContext) => boolean;
  onLinkIntent?: () => void;
  openDocument?: (document: RegisteredDocument) => void;
}
/** Lazy product factories; text revisions never access the native document content reader. */
export function createTextProductRendererFactory(options: TextProductRendererOptions): TextPreviewFactory {
  const formatter = new LazyFormatterClient();
  let parseResultCache: MarkdownParseResultCache | undefined;
  let claimed = false, disposed = false;
  const check = (context: RenderContext) => { context.signal.throwIfAborted(); if (disposed) throw new DOMException('Text preview factory disposed', 'AbortError'); };
  const factory: TextPreviewFactory = async (kind, context, previewOptions) => {
    check(context);
    const linkClient = typeof options.links === 'function' ? options.links(context) : options.links ?? options.client;
    const diagnose = (cause: unknown, reference: string) => {
      if (context.signal.aborted) return;
      const error = normalizeError(cause, 'text-resource');
      context.publish({ type: 'diagnostic', error: readerError(error.code, error.operationId, { scope: 'resource', detail: { resourceLabel: /^data:/i.test(reference) ? '嵌入资源' : reference.slice(0, 1024) } }) });
    };
    if (kind === 'text' || kind === 'code') {
      const { createTextLinePreview } = await import('../renderers/text-preview'); check(context);
      return createTextLinePreview({ formatter, themeProvider: appTheme, i18n: appI18n });
    }
    const { createNativeHtmlLinkIntentService } = await import('../renderers/html/services'); check(context);
    const links = createNativeHtmlLinkIntentService(linkClient, options.openDocument ?? (() => {}));
    const activate = async (command: string, signal: AbortSignal) => {
      signal.throwIfAborted();
      if (options.interactive && !options.interactive(context)) throw new DOMException('Cancelled', 'AbortError');
      options.onLinkIntent?.(); await links.activate(command, signal);
    };
    if (kind === 'markdown') {
      const [{ createMarkdownAdapter, MarkdownParseResultCache }, { createMarkdownDiagramService }] = await Promise.all([import('../renderers/markdown/adapter'), import('../renderers/diagrams/service')]);
      check(context);
      parseResultCache ??= new MarkdownParseResultCache();
      const diagrams = createMarkdownDiagramService({ theme: 'system', themeProvider: appTheme, i18n: appI18n, onDiagnostic: error => context.publish({ type: 'diagnostic', error }),...options.observer?.diagramOptions }); context.resources.own(() => diagrams.dispose());
      const releaseObserver=options.observer?.diagramRun?.(diagrams,context);if(releaseObserver)context.resources.own(releaseObserver);
      return createMarkdownAdapter({ parseResultCache, diagrams, i18n: appI18n, onCurrentHeading: id => context.publish({ type: 'current-heading', id }), resources: {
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
    const [{ createHtmlAdapter }, { createNativeHtmlResourceService, createNativeHtmlWebPageService }] = await Promise.all([import('../renderers/html/adapter'), import('../renderers/html/services')]);
    check(context); const resources = createNativeHtmlResourceService(options.client);
    // The main reader explicitly selects static or scripted. Other hosts retain the empty-shell compatibility path.
    const webPages = previewOptions?.allowHtmlScripts === false ? undefined : options.webPages ??
      (options.client.createHtmlPreview && options.client.closeHtmlPreview ? createNativeHtmlWebPageService({ createHtmlPreview: options.client.createHtmlPreview, closeHtmlPreview: options.client.closeHtmlPreview }) : undefined);
    const shareSelection = await options.loadSharePreferences?.().catch(() => undefined);
    check(context);
    return createHtmlAdapter({ webPages, shareSelection, allowScripts: previewOptions?.allowHtmlScripts, resources: { async read(authority, reference, base, signal) {
      // The explicitly tagged resource authority carries the genuine independent native token.
      if (!resourceAuthorityToken(authority)) throw new Error('RESOURCE_UNAVAILABLE');
      try { return await resources.read(authority, reference, base, signal); } catch (cause) { diagnose(cause, reference); throw cause; }
    } }, links: { register: links.register, activate }, onCurrentHeading: id => context.publish({ type: 'current-heading', id }) });
  };
  factory.claimHost = () => { if (claimed || disposed) throw new Error('TEXT_PREVIEW_FACTORY_ALREADY_OWNED'); claimed = true; };
  factory.scheduleIdleTrim = (...args) => disposed ? undefined : parseResultCache?.scheduleIdleTrim(...args);
  factory.dispose = () => { if (disposed) return; disposed = true; formatter.dispose(); parseResultCache?.dispose(); };
  return factory;
}
