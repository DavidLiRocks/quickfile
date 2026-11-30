import type { DocumentKind } from '../domain/document';
import { readerError, ReaderFailure } from '../domain/errors';
import type { RenderContext, RendererAdapter, RendererFactory } from '../renderers/contracts';
import { defaultViewState, type ViewState } from '../domain/document';

export class RendererRegistry {
  private readonly factories = new Map<DocumentKind, () => RendererAdapter>();
  private readonly listeners = new Set<() => void>();
  register(kind: DocumentKind, factory: () => RendererAdapter): () => void {
    if (this.factories.has(kind)) throw new Error('Renderer already registered: ' + kind);
    this.factories.set(kind, factory);
    for (const listener of this.listeners) listener();
    return () => { if (this.factories.get(kind) === factory) this.factories.delete(kind); };
  }
  has(kind: DocumentKind): boolean { return this.factories.has(kind); }
  registerLoader(kind: DocumentKind, loader: (context: RenderContext) => Promise<RendererAdapter>): () => void {
    return this.register(kind, () => {
      let adapter: RendererAdapter | undefined;
      let disposed = false;
      let disposal: Promise<void> | undefined;
      let view: ViewState = defaultViewState(kind);
      const release = () => disposal ??= adapter ? adapter.dispose() : Promise.resolve();
      return {
        async prepare(input, context) {
          const loaded = await loader(context);
          adapter = loaded;
          if (disposed || context.signal.aborted) { await loaded.dispose(); throw new DOMException('Cancelled', 'AbortError'); }
          await loaded.prepare(input, context);
        },
        async mount(container) { if (adapter && !disposed) await adapter.mount(container); },
        async restore(state) { view = state; if (adapter && !disposed) await adapter.restore(state); },
        capture() { return adapter && !disposed ? adapter.capture() : view; },
        getOutline() { return adapter && !disposed ? adapter.getOutline() : []; },
        async navigate(target) { if (adapter && !disposed) await adapter.navigate(target); },
        dispose() { disposed = true; return release(); },
      };
    });
  }
  readonly create: RendererFactory = kind => {
    const factory = this.factories.get(kind);
    if (!factory) throw new ReaderFailure(readerError('ADAPTER_UNAVAILABLE', 'renderer-registry'));
    return factory();
  };
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
}

export const rendererRegistry = new RendererRegistry();
