import { MarkdownAdapter } from '../renderers/markdown/adapter';
import { createMarkdownWorkerParser } from '../renderers/markdown/worker-client';
import MarkdownWorker from '../workers/markdown.worker.ts?worker&inline';
import DotWorker from '../renderers/diagrams/dot.worker.ts?worker&inline';
import { FrameEngine, renderDotWithWorker } from '../renderers/diagrams/frame-engine';
import { createMarkdownDiagramService } from '../renderers/diagrams/service';
import { parseDataImage } from '../resources/data-image';
import { cleanSvg } from '../renderers/diagrams/svg-policy';
import { QuickLookRuntime } from './runtime';
import { isPreviewReply } from './protocol';
import type { QuickLookPresentationResolver } from './presentation';
import { ThemeService, type SystemAppearance } from '../settings/theme';
import '../settings/theme.css';
import './quicklook.css';

interface QuickLookBridge { postMessage(message: Record<string, unknown>): Promise<unknown> }
declare global {
  interface Window {
    webkit?: { messageHandlers: { quickLook: QuickLookBridge } };
    quickFileQuickLookRequestId?: string;
    quickFileQuickLook: {
      render(input: unknown): Promise<void>; dispose(): Promise<void>; updateEnvironment(input: unknown): boolean;
      configurePresentation(resolver: QuickLookPresentationResolver): void;
      ready(): Promise<void>; retryLanguage(): Promise<void>;
    };
  }
}
async function native(message: Record<string, unknown>): Promise<unknown> {
  const bridge = window.webkit?.messageHandlers.quickLook;
  if (!bridge) throw new Error('QUICKLOOK_BRIDGE_UNAVAILABLE');
  return bridge.postMessage(message);
}
const host = document.querySelector<HTMLElement>('#quicklook')!;
const runtime = new QuickLookRuntime(host, { native, createServices(context) {
  const { input, generation, signal, active, diagnose, i18n } = context, urls = new Set<string>();
  let disposed = false;
  let imageAccess: { approved: Promise<void>; resume(): void } | undefined;
  async function localImage(reference: string, abort: AbortSignal): Promise<string> {
    for (;;) {
      const reply = await native({ type: 'imageResult', requestId: input.requestId, reference });
      abort.throwIfAborted(); signal.throwIfAborted();
      if (!isPreviewReply(reply, input.requestId)) throw new Error('RESOURCE_FAILED');
      if (reply.status === 'loaded' && typeof reply.dataURL === 'string') return reply.dataURL;
      if (reply.status !== 'accessDenied') throw new Error('RESOURCE_FAILED');
      // Keep the adapter's original image request pending so it can attach the
      // eventual lease in place, with its normal node budget and layout anchoring.
      if (!imageAccess) {
        let resume!: () => void;
        const approved = new Promise<void>(resolve => { resume = resolve; });
        imageAccess = { approved, resume };
        context.setImageAccessNeeded(true);
      }
      await imageAccess.approved;
      abort.throwIfAborted(); signal.throwIfAborted();
    }
  }
  const observers = new Set<() => void>();
  const appearance: SystemAppearance = { matches: input.systemAppearance === 'dark', addEventListener: (_, listener) => { observers.add(listener); }, removeEventListener: (_, listener) => { observers.delete(listener); } };
  const theme = new ThemeService('auto', appearance);
  const diagrams = createMarkdownDiagramService({ cacheBytes: 4 * 1024 * 1024, onDiagnostic: diagnose,
    themeProvider: theme, i18n,
    createFrameEngine: container => new FrameEngine(container, { scriptUrl: new URL('./runtime/diagram-runner.js', location.href).href, title: i18n.message('diagram.measurement') }),
    renderDot: (source, abort, timeout = 3000, effective = theme.snapshot().effective) => renderDotWithWorker(new DotWorker(), source, abort, timeout, effective),
  });
  const adapter = new MarkdownAdapter({ diagrams, i18n, smoothNavigation: true, onCurrentHeading: id => context.publish({ type: 'current-heading', id }), createParser: () => createMarkdownWorkerParser(() => new MarkdownWorker()),
    resources: {
      async image(_authority, reference, abort) {
        abort.throwIfAborted(); signal.throwIfAborted();
        if (!active()) throw new DOMException('Stale preview', 'AbortError');
        const value = reference.startsWith('data:') ? reference : await localImage(reference, abort);
        abort.throwIfAborted(); signal.throwIfAborted();
        if (!active() || disposed) throw new DOMException('Stale preview', 'AbortError');
        const { mime, bytes } = parseDataImage(value);
        let nodes = 1, blob: Blob;
        if (mime === 'image/svg+xml') {
          const safe = cleanSvg(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); nodes = safe.nodes;
          blob = new Blob([safe.svg], { type: mime });
        } else blob = new Blob([bytes], { type: mime });
        const url = URL.createObjectURL(blob); urls.add(url);
        return { url, decodedNodes: nodes, dispose() { if (urls.delete(url)) URL.revokeObjectURL(url); } };
      },
      async link(_authority, reference) { return { commandId: reference, dispose() {} }; },
      activate() { runtime.externalLink(generation); },
    },
  });
  return { adapter,
    async authorizeImages() {
      const pending = imageAccess;
      if (!pending) return;
      const reply = await native({ type: 'authorizeImages', requestId: input.requestId }).catch(() => undefined);
      if (!active() || !isPreviewReply(reply, input.requestId) || reply.status !== 'granted') return;
      imageAccess = undefined;
      context.setImageAccessNeeded(false);
      pending.resume();
    },
    setEnvironment(value: 'light' | 'dark') { if (disposed) return;
      Object.assign(appearance, { matches: value === 'dark' }); for (const observer of observers) observer();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      imageAccess?.resume(); imageAccess = undefined;
      diagrams.dispose(); theme.dispose(); observers.clear(); for (const url of urls) URL.revokeObjectURL(url); urls.clear();
    },
  };
} });
window.quickFileQuickLook = {
  render: input => runtime.render(input), dispose: () => runtime.dispose(), updateEnvironment: input => runtime.updateEnvironment(input),
  configurePresentation: resolver => runtime.configurePresentation(resolver),
  ready: () => runtime.ready(), retryLanguage: () => runtime.retryLanguage(),
};
addEventListener('pagehide', () => { void runtime.dispose(); });
void native({ type: 'ready', requestId: window.quickFileQuickLookRequestId }).catch(() => runtime.showMissingHost({
  preferredLanguages: navigator.languages,
  systemAppearance: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
}));
