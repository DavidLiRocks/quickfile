import { defaultViewState } from '../domain/document';
import type { ReaderError } from '../domain/errors';
import type { RendererEvent, TextPreviewAdapter } from '../renderers/contracts';
import { OutlineController } from '../ui/outline-controller';
import { FloatingOutline } from '../ui/floating-outline';
import { icon } from '../ui/icons';
import { isEnvironment, isPreviewInput, type PreviewInput, type QuickLookEnvironment } from './protocol';
import { defaultQuickLookPresentation, resolveQuickLookPresentation, type QuickLookPresentation, type QuickLookPresentationResolver } from './presentation';
import { I18nService } from '../i18n/service';
import { isFullPreview } from './viewport';

export interface RunServices {
  adapter: TextPreviewAdapter;
  setEnvironment?(appearance: 'light' | 'dark', environment?: QuickLookEnvironment): void;
  authorizeImages?(): Promise<void>;
  dispose(): void;
}
export interface RunContext {
  input: PreviewInput; generation: number; signal: AbortSignal; active(): boolean;
  i18n: I18nService;
  publish(event: RendererEvent): void; diagnose(error: ReaderError): void;
  setImageAccessNeeded(needed: boolean): void;
}
interface Run {
  input: PreviewInput; generation: number; abort: AbortController; node: HTMLElement; body: HTMLElement;
  outline: FloatingOutline; issues: HTMLDetailsElement; model: OutlineController;
  services: RunServices; environment: QuickLookEnvironment; presentation: QuickLookPresentation;
  i18n: I18nService; languageEpoch: number; environmentReady: Promise<void>;
  languageRetry: HTMLButtonElement; imageAccess: HTMLButtonElement;
  disposed: boolean; resize?: ResizeObserver; disposal?: Promise<void>; diagnostics: ReaderError[]; external: boolean;
}
/** Each continuation owns one run. No asynchronous cleanup mutates the common host. */
export class QuickLookRuntime {
  private current?: Run;
  private generation = 0;
  private resolver: QuickLookPresentationResolver = resolveQuickLookPresentation;
  constructor(private readonly host: HTMLElement, private readonly options: {
    createServices(context: RunContext): RunServices;
    native(message: Record<string, unknown>): Promise<unknown>;
    createI18n?(environment: QuickLookEnvironment): I18nService;
  }) {}
  private active(run: Run): boolean { return this.current === run && this.generation === run.generation && !run.disposed && !run.abort.signal.aborted; }
  async showMissingHost(environment: QuickLookEnvironment): Promise<void> {
    const i18n = new I18nService({ languages: environment.preferredLanguages });
    try {
      await i18n.ready();
      // A render or disposal supersedes the startup handshake, even while a locale loads.
      if (this.generation === 0) this.showFailure(this.resolver(environment, i18n), 'needsHost');
    } finally { i18n.dispose(); }
  }
  private showFailure({ language, direction, labels }: QuickLookPresentation, reason: 'needsHost' | 'failure'): void {
    document.documentElement.lang = language;
    document.documentElement.dir = direction;
    const failure = document.createElement('main');
    failure.className = 'ql-failure';
    failure.innerHTML = `<div role="status">
      <span class="ql-failure-mark" aria-hidden="true"></span>
      <h1></h1><p></p>
    </div>`;
    failure.querySelector('.ql-failure-mark')!.append(icon('type-file'), icon('preview'));
    failure.querySelector('h1')!.textContent = labels.empty;
    failure.querySelector('p')!.textContent = labels[reason];
    this.host.replaceChildren(failure);
  }
  /** ResizeObserver is available on the macOS 13 WebKit deployment baseline. */
  private viewport(run: Run): void {
    const { width, height } = run.node.getBoundingClientRect();
    run.node.dataset.preview = isFullPreview(width, height) ? 'full' : 'compact';
    run.node.dataset.narrow = String(width < 536);
    this.updateOutlineAvailability(run);
  }
  private focusBody(run: Run): void { if (this.active(run)) run.body.querySelector<HTMLElement>('.qf-md-preview')?.focus({ preventScroll: true }); }
  private updateOutlineAvailability(run: Run): void {
    // Count all Markdown headings, including children of a single document title.
    const available = run.node.dataset.preview === 'full' && run.model.orderedNodes.size >= 2;
    if (!available) {
      if (run.outline.node.contains(document.activeElement)) this.focusBody(run);
      run.outline.close();
    }
    run.outline.node.hidden = !available;
  }
  private labels(run: Run): void {
    const presentation = run.presentation = this.resolver(run.environment, run.i18n), labels = presentation.labels;
    document.documentElement.lang = presentation.language; document.documentElement.dir = presentation.direction; run.node.dir = presentation.direction;
    run.body.setAttribute('aria-label', labels.preview); run.body.querySelector('.qf-md-preview')?.setAttribute('aria-label', labels.preview);
    run.outline.setLabels(labels.outline, labels.toggleOutline);
    run.issues.querySelector('summary')!.textContent = labels.details;
    run.imageAccess.textContent = labels.chooseImageFolder;
    this.diagnostics(run);
  }
  private diagnostics(run: Run): void {
    const list = run.issues.querySelector('ul')!; list.replaceChildren();
    for (const error of run.diagnostics) { const row = document.createElement('li'); row.textContent = `${run.presentation.labels.diagnostic(error)} (${error.code})`; list.append(row); }
    if (run.external) { const row = document.createElement('li'); row.textContent = run.presentation.labels.externalLink; list.append(row); }
    run.languageRetry.hidden = run.i18n.loadState().status !== 'failed';
    run.languageRetry.disabled = false; run.languageRetry.textContent = run.i18n.message('settings.retryLanguage');
    run.issues.hidden = !list.childElementCount;
  }
  externalLink(generation: number): void {
    const run = this.current; if (!run || !this.active(run) || run.generation !== generation) return;
    run.external = true; this.diagnostics(run); run.issues.open = true;
  }
  /** Called by T037 with a shared resolver; no settings store is read here. */
  configurePresentation(resolver: QuickLookPresentationResolver): void {
    this.resolver = resolver; if (this.current && this.active(this.current)) this.labels(this.current);
  }
  updateEnvironment(value: unknown): boolean {
    if (!isEnvironment(value)) return false;
    const run = this.current; if (!run || !this.active(run) || value.requestId !== run.input.requestId) return false;
    run.environment = { systemAppearance: value.systemAppearance, preferredLanguages: [...value.preferredLanguages] };
    this.environment(run); return true;
  }
  /** Environment updates keep their synchronous accepted/rejected receipt; callers may await application. */
  async ready(): Promise<void> {
    for (;;) {
      const run = this.current; if (!run || !this.active(run)) return;
      const pending = run.environmentReady; await pending;
      if (this.current === run && run.environmentReady === pending) return;
    }
  }
  async retryLanguage(): Promise<void> {
    const run = this.current; if (!run || !this.active(run)) return;
    void run.i18n.retry(); this.environment(run); await this.ready();
  }
  private environment(run: Run): void {
    document.documentElement.dataset.systemAppearance = run.environment.systemAppearance;
    document.documentElement.dataset.theme = run.environment.systemAppearance;
    document.documentElement.style.colorScheme = run.environment.systemAppearance;
    run.services.setEnvironment?.(run.environment.systemAppearance, run.environment);
    void run.i18n.refreshSystemLanguages(run.environment.preferredLanguages);
    run.languageRetry.disabled = true;
    const epoch = ++run.languageEpoch;
    run.environmentReady = run.i18n.ready(run.abort.signal).then(() => {
      if (!this.active(run) || epoch !== run.languageEpoch) return;
      run.diagnostics = run.diagnostics.filter(error => error.code !== 'I18N_LOAD_FAILED');
      if (run.i18n.loadState().status === 'failed' && run.diagnostics.length < 20) run.diagnostics.push({ code: 'I18N_LOAD_FAILED', scope: 'document', messageKey: 'settings.languageLoadFailed', retryable: true, operationId: run.input.requestId });
      this.labels(run);
    }).catch(error => { if (this.active(run) && !(error instanceof DOMException && error.name === 'AbortError')) throw error; });
  }
  private retire(run: Run): Promise<void> {
    if (run.disposal) return run.disposal;
    run.disposed = true; run.resize?.disconnect(); run.node.remove(); run.outline.dispose();
    // Install the promise before abort listeners can synchronously re-enter.
    run.disposal = Promise.resolve().then(async () => {
      await run.services.adapter.dispose();
    });
    run.abort.abort(); run.services.dispose(); run.i18n.dispose(); return run.disposal;
  }
  dispose(): Promise<void> {
    ++this.generation; const run = this.current; this.current = undefined; this.host.replaceChildren();
    return run ? this.retire(run) : Promise.resolve();
  }
  async render(value: unknown): Promise<void> {
    if (!isPreviewInput(value)) throw new Error('QUICKLOOK_INPUT_INVALID');
    // Freeze caller-owned fields before the first await (including the language array).
    const input = { ...value, preferredLanguages: [...value.preferredLanguages] };
    const previous = this.current; this.current = undefined; const generation = ++this.generation;
    if (previous) void this.retire(previous).catch(() => {});
    const node = document.createElement('div'); node.className = 'ql-run'; node.dataset.preview = 'compact';
    node.dataset.generation = String(generation); node.dataset.requestId = input.requestId;
    node.innerHTML = `
      <div class="ql-content">
        <main class="ql-body" id="preview"></main>
      </div>
      <div>
        <button class="ql-image-access" type="button" hidden></button>
        <details id="issues" hidden><summary></summary><ul></ul><button class="ql-language-retry" type="button" hidden></button></details>
      </div>`;
    const body = node.querySelector<HTMLElement>('.ql-body')!;
    const model = new OutlineController(), abort = new AbortController();
    const run = { input, generation, abort, node, body, model, environment: input,
      i18n: this.options.createI18n?.(input) ?? new I18nService({ languages: input.preferredLanguages }), languageEpoch: 0, environmentReady: Promise.resolve(),
      presentation: defaultQuickLookPresentation, disposed: false, diagnostics: [], external: false,
      issues: node.querySelector<HTMLDetailsElement>('details')!,
      languageRetry: node.querySelector<HTMLButtonElement>('.ql-language-retry')!,
      imageAccess: node.querySelector<HTMLButtonElement>('.ql-image-access')!,
    } as unknown as Run;
    const outline = run.outline = new FloatingOutline(model, {
      labels: run.presentation.labels.outline,
      navigate: target => {
        if (!this.active(run) || outline.node.hidden) return;
        this.focusBody(run);
        void run.services.adapter.navigate(target).catch(() => {});
      },
    });
    body.before(outline.node);
    const diagnose = (error: ReaderError) => {
      if (!this.active(run)) return;
      if (run.diagnostics.length < 20) run.diagnostics.push(error); this.diagnostics(run);
    };
    const publish = (event: RendererEvent) => {
      if (!this.active(run)) return;
      if (event.type === 'diagnostic') diagnose(event.error);
      else if (event.type === 'outline') { model.update(event.outline); this.updateOutlineAvailability(run); }
      else if (event.type === 'current-heading') model.setCurrent(event.id);
    };
    run.services = this.options.createServices({ input, generation, i18n: run.i18n, signal: abort.signal, active: () => this.active(run), publish, diagnose,
      setImageAccessNeeded: needed => { if (this.active(run)) run.imageAccess.hidden = !needed; },
    });
    this.current = run; document.title = input.name; this.environment(run);
    run.languageRetry.addEventListener('click', () => { if (this.active(run)) void this.retryLanguage(); }, { signal: abort.signal });
    run.imageAccess.addEventListener('click', async event => {
      if (!event.isTrusted || !this.active(run) || run.imageAccess.hidden || run.imageAccess.disabled || !run.services.authorizeImages) return;
      run.imageAccess.disabled = true;
      try { await run.services.authorizeImages(); }
      finally { if (this.active(run)) run.imageAccess.disabled = false; }
    }, { signal: abort.signal });
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Node && !outline.node.contains(event.target)) outline.close();
    };
    node.addEventListener('pointerdown', dismissOutside, { capture: true, signal: abort.signal });
    node.addEventListener('focusin', dismissOutside, { signal: abort.signal });
    // Hover does not move focus into the preview; Escape can target document.body.
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented && outline.close(true)) event.preventDefault();
    }, { signal: abort.signal });
    try {
      await this.ready(); if (!this.active(run)) return;
      this.host.replaceChildren(node); this.viewport(run);
      run.resize = new ResizeObserver(() => { if (this.active(run)) this.viewport(run); }); run.resize.observe(node);
      const adapter = run.services.adapter;
      await adapter.prepareText({ snapshot: { documentId: input.requestId, bufferRevision: 0, kind: 'markdown', language: null, text: input.text },
        stamp: { documentId: input.requestId, rendererGeneration: generation, bufferRevision: 0, requestId: input.requestId }, resourceScopeToken: input.requestId,
      }, { documentId: input.requestId, generation, signal: abort.signal, resources: { own() {}, async dispose() {} }, publish });
      if (!this.active(run)) return;
      await adapter.mount(body); if (!this.active(run)) return;
      await adapter.restore(defaultViewState('markdown')); if (!this.active(run)) return;
      adapter.setInteractive?.(true); this.labels(run);
      await this.options.native({ type: 'rendered', requestId: input.requestId });
    } catch (error) {
      if (!this.active(run)) return;
      this.current = undefined; await this.retire(run).catch(() => {});
      // Failure cleanup can be asynchronous too. Never overwrite a replacement.
      if (this.generation !== generation) return;
      this.showFailure(run.presentation, 'failure');
      await this.options.native({ type: 'failed', requestId: input.requestId, code: error instanceof Error ? error.message.slice(0, 128) : 'MARKDOWN_PARSE_FAILED' });
    }
  }
}
