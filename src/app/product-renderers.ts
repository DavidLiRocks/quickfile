import type { NativeClient } from '../native/client';
import { normalizeError, readerError, ReaderFailure } from '../domain/errors';
import type { RenderContext } from '../renderers/contracts';
import type { ResourceSource } from './native-document-source';
import { RendererRegistry } from './renderer-registry';
import { CommandRouter } from './command-router';
import type { MarkdownDiagramServiceOptions, MarkdownDiagramServiceController } from '../renderers/diagrams/service';
import { appTheme } from '../settings/environment';
import { appI18n } from '../i18n/app';

export interface ProductRendererObserver {
  pdfStage?(event: import('../renderers/pdf/observation').PdfObservation, context: RenderContext): void;
  showPdfControls?: boolean;
  diagramOptions?: Pick<MarkdownDiagramServiceOptions, 'onEvent' | 'onOutput' | 'renderDot'>;
  diagramRun?(controller: MarkdownDiagramServiceController, context: RenderContext): () => void;
}

/** Product and integration fixtures use the same lazy factories and native facades. */
export function registerProductRenderers(registry: RendererRegistry, client: NativeClient, source: ResourceSource,
  commands: CommandRouter, interactive: (context: RenderContext) => boolean, observer?: ProductRendererObserver): void {
  const diagnose = (context: RenderContext, cause: unknown, reference: string) => {
    const error = normalizeError(cause, 'resource-load');
    if (error.code === 'CANCELLED' || context.signal.aborted) return;
    const label = reference.startsWith('data:') ? '嵌入图片' : reference.slice(0, 1024);
    context.publish({ type: 'diagnostic', error: readerError(error.code, error.operationId,
      { scope: 'resource', detail: { resourceLabel: label } }) });
  };
  registry.registerLoader('markdown', async context => {
    const [{ createMarkdownAdapter }, { createMarkdownDiagramService }, { createMarkdownWorkerParser }, { isImageResourceCandidate }, { markdownResourceService }] = await Promise.all([
      import('../renderers/markdown/index'), import('../renderers/diagrams/index'),
      import('../renderers/markdown/worker-client'), import('../renderers/markdown/services'), import('../resources/markdown-service'),
    ]);
    context.signal.throwIfAborted();
    // A controller belongs to one adapter run. A reload candidate must never
    // invalidate the diagrams in the still-readable committed body.
    const diagrams = createMarkdownDiagramService({ theme: 'system', themeProvider: appTheme, i18n: appI18n, onDiagnostic: error => context.publish({ type: 'diagnostic', error }), ...observer?.diagramOptions });
    context.resources.own(() => diagrams.dispose());
    const releaseObserver = observer?.diagramRun?.(diagrams, context);
    if (releaseObserver) context.resources.own(releaseObserver);
    // The router's controller transaction already accepts local results. Format
    // facades must not perform a second adoption outside that transaction.
    const resources = markdownResourceService({ ...client, ...commands.links(client, context, () => interactive(context)) }, source, () => {});
    const linkLabels = new Map<string, string>();
    return createMarkdownAdapter({ diagrams, i18n: appI18n,
      createParser: () => {
        const parser = createMarkdownWorkerParser();
        return { dispose: () => parser.dispose(), async parse(bytes, stamp, signal) {
          const parsed = await parser.parse(bytes, stamp, signal);
          for (const ref of parsed.resources) if (ref.kind === 'image' && !isImageResourceCandidate(ref.destination)) {
            diagnose(context, new ReaderFailure(readerError(/^https?:|^\/\//i.test(ref.destination) ? 'RESOURCE_REMOTE' : 'RESOURCE_FORBIDDEN', 'markdown-resource')), ref.destination);
          }
          return parsed;
        } };
      },
      resources: { ...resources,
        async activate(commandId, signal) {
          commands.beginLinkIntent();
          try { await resources.activate(commandId, signal); }
          catch (cause) { diagnose(context, cause, linkLabels.get(commandId) ?? '文档链接'); throw cause; }
        },
        async image(document, reference, signal) {
          try { return await resources.image(document, reference, signal); }
          catch (cause) { diagnose(context, cause, reference); throw cause; }
        },
        async link(document, reference, signal) {
          try {
            const lease = await resources.link(document, reference, signal); linkLabels.set(lease.commandId, reference);
            return { commandId: lease.commandId, dispose() { linkLabels.delete(lease.commandId); return lease.dispose(); } };
          }
          catch (cause) { diagnose(context, cause, reference); throw cause; }
        },
      }, onCurrentHeading: id => context.publish({ type: 'current-heading', id }),
    });
  });
  registry.registerLoader('html', async context => {
    const { createHtmlAdapter, createNativeHtmlResourceService, createNativeHtmlLinkIntentService } = await import('../renderers/html/index');
    const resources = createNativeHtmlResourceService(client);
    const resourceLabels = new Map<string, string>();
    const links = createNativeHtmlLinkIntentService(commands.links(client, context, () => interactive(context)), () => {});
    return createHtmlAdapter({
      resources: { async read(document, reference, base, signal) {
        try {
          const resource = await resources.read(document, reference, base, signal);
          resourceLabels.set(resource.resourceId, base && resourceLabels.has(base) ? `${resourceLabels.get(base)} → ${reference}` : reference);
          return resource;
        }
        catch (cause) { diagnose(context, cause, reference); throw cause; }
      } },
      onResourceDiagnostic: diagnostic => context.publish({ type: 'diagnostic', error: readerError(diagnostic.code, 'html-resource', {
        scope: 'resource', detail: {
          resourceLabel: diagnostic.reference ?? '文档样式', resourceReason: diagnostic.reason,
          ...(diagnostic.baseResourceId && resourceLabels.has(diagnostic.baseResourceId) ? { resourceBase: resourceLabels.get(diagnostic.baseResourceId) } : {}),
        },
      }) }),
      links: { ...links, activate(commandId, signal) { commands.beginLinkIntent(); return links.activate(commandId, signal); } },
      onCurrentHeading: id => context.publish({ type: 'current-heading', id }),
    });
  });
  registerPdfRenderer(registry, client, commands, interactive, observer);
}

// The desktop editing runtime supplies its own lazy text preview factories.
// Only PDF needs the binary renderer registry in that entry point.
export function registerPdfRenderer(registry: RendererRegistry, client: NativeClient, commands: CommandRouter,
  interactive: (context: RenderContext) => boolean, observer?: ProductRendererObserver): void {
  registry.registerLoader('pdf', async context => {
    const { createPdfAdapter } = await import('../renderers/pdf/adapter');
    const links = commands.links(client, context, () => interactive(context));
    const observe = observer?.pdfStage;
    return createPdfAdapter({ observe: observe && (event => observe(event, context)), showControls: observer?.showPdfControls, i18n: appI18n,
      onCurrentOutline: id => context.publish({ type: 'current-heading', id }),
      async onExternalLinkIntent(intent, signal) {
        signal.throwIfAborted();
        if (!intent.event.isTrusted || !interactive(context)) throw new ReaderFailure(readerError('CANCELLED', 'pdf-link'));
        const link = await links.registerLink(intent.readToken, intent.url); signal.throwIfAborted();
        if (link.kind !== 'external') throw new ReaderFailure(readerError('LINK_REJECTED', 'pdf-link'));
        const gesture = await links.issueLinkGesture(intent.readToken, link.linkId); signal.throwIfAborted();
        await links.openExternalLink(intent.readToken, link.linkId, gesture);
      },
    });
  });
}
