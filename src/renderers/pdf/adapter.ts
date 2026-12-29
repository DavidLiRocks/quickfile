import { AnnotationMode, AnnotationType, getDocument, PDFWorker, TextLayer,
  type PDFDocumentLoadingTask, type PDFDocumentProxy, type PDFPageProxy, type PageViewport, type RenderTask } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { defaultViewState, nextZoomPercent, ZOOM_PERCENTAGES, type ViewState } from '../../domain/document';
import { ReaderFailure, readerError, type ReaderError } from '../../domain/errors';
import { assertDocumentSize, LIMITS } from '../../domain/limits';
import type { OutlineItem, OutlineTarget } from '../../domain/outline';
import type { AuthorizedDocument, RenderContext, RendererAdapter } from '../contracts';
import { observeRanges, type PdfObserver, type PdfStage } from './observation';
import { authorizedRangeSource } from './authorized-source';
import { NativeRangeTransport, type RangeSource } from './range-transport';
import { buildPdfOutline, currentBookmark, destinationHorizontalCoordinate, destinationPoint, DestinationResolver, safeExternalUrl, type BookmarkPosition } from './outline';
import { canvasSize, clamp, CSS_UNITS, MAX_ZOOM, MIN_ZOOM, normalizeZoom, PageIndex, PageScheduler, validPageInput, type PageAnchor, type PdfZoom } from './page-scheduler';
import { icon } from '../../ui/icons';
import '../../settings/theme.css';
import './pdf.css';
import { createPassivePdfWorker } from './worker-policy';
import { abortable, settleWithin } from './task-lifetime';
import { createPdfDomResources, type PdfDomResources } from './dom-resources';
import { pageText } from './page-text';
import { createPdfSearchTarget } from './search';
import { RangeHighlight } from '../../search/range-highlight';
import type { PdfCommand, PdfPreviewStatus, PreviewMatchLocation, PreviewNavigationResult, PreviewSearchTarget } from '../../search/contracts';
import { I18nService, type MessageParams } from '../../i18n/service';

type PdfState = Extract<ViewState, { kind: 'pdf' }>;
type ZoomPoint = Readonly<{ x: number; y: number }>;
const PINCH_SETTLE_MS = 150;
export interface PdfExternalLinkIntent {
  readonly documentId: string;
  readonly generation: number;
  readonly readToken: string;
  readonly url: string;
  /** The trusted DOM activation is supplied for CommandRouter's one-shot gesture registration. */
  readonly event: MouseEvent | KeyboardEvent;
}
export interface PdfAdapterOptions {
  readonly observe?: PdfObserver;
  readonly i18n?: I18nService;
  readonly showControls?: boolean;
  readonly onStatus?: (status: PdfPreviewStatus | null) => void;
  /** Application-owned callback: register/validate URL and gesture, then route to native. */
  readonly onExternalLinkIntent?: (intent: PdfExternalLinkIntent, signal: AbortSignal) => void | Promise<void>;
  readonly onCurrentOutline?: (id: string | null, stamp: Readonly<{ documentId: string; generation: number }>) => void;
}
interface PagePaint {
  readonly content: HTMLDivElement;
  readonly scale: number;
  readonly canvas: HTMLCanvasElement;
}
interface PageLayers extends PagePaint {
  readonly node: HTMLElement;
  readonly text: HTMLDivElement;
  readonly links: HTMLDivElement;
  readonly listeners: AbortController;
  painted: boolean;
  page?: PDFPageProxy;
  task?: RenderTask;
  textTask?: TextLayer;
  textItems?: Map<number, HTMLElement>;
  nodeCount: number;
}
const abortError = () => new DOMException('PDF adapter disposed', 'AbortError');

/** Product PDF reader. Native lease ownership stays entirely with RendererHost. */
export class PdfAdapter implements RendererAdapter {
  private readonly lifetime = new AbortController();
  private context?: RenderContext;
  private input?: AuthorizedDocument;
  private source?: RangeSource;
  private transport?: NativeRangeTransport;
  private loading?: PDFDocumentLoadingTask;
  private worker?: ReturnType<typeof createPassivePdfWorker>;
  private pdfWorker?: PDFWorker;
  private domResources?: PdfDomResources;
  private pdf?: PDFDocumentProxy;
  private resolver?: DestinationResolver;
  private index?: PageIndex;
  private scheduler?: PageScheduler;
  private root?: HTMLElement;
  private scroller?: HTMLElement;
  private pages?: HTMLElement;
  private pageInput?: HTMLInputElement;
  private previous?: HTMLButtonElement;
  private next?: HTMLButtonElement;
  private zoomSelect?: HTMLSelectElement;
  private status?: HTMLElement;
  private placeholders: HTMLElement[] = [];
  private layers = new Map<number, PageLayers>();
  private readonly previousPaints = new Map<number, PagePaint>();
  private viewports = new Map<number, PageViewport>();
  private outline: readonly OutlineItem[] = [];
  private bookmarkPositions: BookmarkPosition[] = [];
  private currentOutline: string | null = null;
  private state: PdfState = defaultViewState('pdf');
  private cleanup: Array<() => void> = [];
  private frame = 0;
  private webkitGesture?: { startZoom: number; lastInput: number };
  private pendingPinch?: { value: number; point: ZoomPoint };
  private pinchRenderTimer?: ReturnType<typeof setTimeout>;
  private measureTimer?: ReturnType<typeof setTimeout>;
  private deadline?: ReturnType<typeof setTimeout>;
  private measureNext = 2;
  private layoutWidth = 0;
  private layoutHeight = 0;
  private disposed = false;
  private disposal?: Promise<void>;
  private prepared = false;
  private intentRevision = 0;
  private published = '';
  private failure?: ReaderFailure;
  private workerRelease?: Promise<void>;
  private readonly observe?: PdfObserver;
  private seenDiagnostics = new Set<string>();
  private layerNodes = 0;
  private interactive = true;
  private searchTarget?: PreviewSearchTarget;
  private searchHighlight?: RangeHighlight;
  private activeSearchLocation?: Extract<PreviewMatchLocation, { kind: 'pdf' }>;
  private searchPage?: number;
  private readonly statusListeners = new Set<(status: PdfPreviewStatus | null) => void>();
  private lastStatus = '';
  private readonly i18n: I18nService;
  constructor(private readonly options: PdfAdapterOptions = {}) {
    const observe = options.observe;
    if (observe) this.observe = event => {
      try { observe(event); } catch { /* A diagnostic sink cannot interrupt reading or disposal. */ }
    };
    this.i18n = options.i18n ?? new I18nService({ languages: typeof navigator === 'undefined' ? ['en'] : navigator.languages });
    this.cleanup.push(this.i18n.subscribe(() => this.refreshLabels()));
  }
  private label(node: HTMLElement, key: string, params: MessageParams = {}, attribute = 'textContent'): void {
    const labels = JSON.parse(node.dataset.qfLabels ?? '{}') as Record<string, { key: string; params: MessageParams }>;
    labels[attribute] = { key, params }; node.dataset.qfLabels = JSON.stringify(labels);
    const text = this.i18n.message(key, params);
    if (attribute === 'textContent') node.textContent = text; else node.setAttribute(attribute, text);
  }
  private refreshLabels(): void {
    if (!this.root) return;
    for (const node of [this.root, ...this.root.querySelectorAll<HTMLElement>('[data-qf-labels]')]) {
      const labels = JSON.parse(node.dataset.qfLabels ?? '{}') as Record<string, { key: string; params: MessageParams }>;
      for (const [attribute, value] of Object.entries(labels)) this.label(node, value.key, value.params, attribute);
    }
  }

  private observed<T>(stage: PdfStage, operation: Promise<T>, signal = this.lifetime.signal, page?: number): Promise<T> {
    const observe = this.observe;
    if (!observe) return abortable(operation, signal);
    observe({ stage, status: 'start', page });
    return abortable(operation, signal).then(result => {
      observe({ stage, status: 'ok', page });
      return result;
    }, error => {
      const status = this.failure?.error.code === 'PDF_TIMEOUT' ? 'timeout' : this.failure || !signal.aborted ? 'error' : 'cancelled';
      observe({ stage, status, page });
      throw error;
    });
  }

  async prepare(input: AuthorizedDocument, context: RenderContext): Promise<void> {
    if (this.context || this.disposed) throw abortError();
    this.input = input; this.context = context;
    const cancel = () => { void this.dispose(); };
    context.signal.addEventListener('abort', cancel, { once: true });
    this.cleanup.push(() => context.signal.removeEventListener('abort', cancel));
    this.startDeadline();
    try {
      this.check();
      if (input.kind !== 'pdf' || input.documentId !== context.documentId) throw new ReaderFailure(readerError('READ_CONTRACT', this.operationId()));
      assertDocumentSize('pdf', input.sizeBytes, this.operationId());
      if (!input.sizeBytes) throw new ReaderFailure(readerError('FORMAT_INVALID', this.operationId(), { retryable: true }));
      const source = authorizedRangeSource(input, this.lifetime.signal);
      this.source = this.observe ? observeRanges(source, this.observe) : source;
      const initial = new Uint8Array(await abortable(this.source.read(0, Math.min(262144, input.sizeBytes), this.lifetime.signal), this.lifetime.signal));
      this.check();
      this.transport = new NativeRangeTransport(this.source, initial);
      this.observe?.({ stage: 'worker', status: 'start' });
      this.worker = createPassivePdfWorker();
      if (this.observe) {
        this.worker.worker.addEventListener('message', event => {
          if (event.data?.action === 'ready') this.observe?.({ stage: 'worker', status: 'ok' });
        }, { once: true, signal: this.lifetime.signal });
      }
      const workerError = () => {
        this.observe?.({ stage: 'worker', status: 'error' });
        this.failDocument('PDF_LOAD_FAILED');
      };
      this.listen(this.worker.worker, 'error', workerError);
      this.listen(this.worker.worker, 'messageerror', workerError);
      this.pdfWorker = PDFWorker.create({ port: this.worker.worker, verbosity: 0 });
      // This is an application resource path, never a URL or base from the PDF.
      const resources = new URL(`${import.meta.env.BASE_URL}pdf/`, window.location.href).href;
      const domResources = this.domResources = createPdfDomResources(window.document);
      const task = this.loading = getDocument({ range: this.transport, worker: this.pdfWorker, ownerDocument: domResources.ownerDocument, rangeChunkSize: 262144,
        disableAutoFetch: true, disableStream: true, cMapUrl: `${resources}cmaps/`, cMapPacked: true,
        standardFontDataUrl: `${resources}standard_fonts/`, wasmUrl: `${resources}wasm/`,
        useSystemFonts: false, useWorkerFetch: true, enableXfa: false, disableWorkerRendering: true,
        stopAtErrors: true, verbosity: 0 });
      task.onPassword = () => this.failDocument('PDF_ENCRYPTED');
      this.transport.onFailure(error => this.failDocument('PDF_READ_FAILED', error));
      const loaded = task.promise.then(pdf => {
        // Capture the public instance before abortable can discard a late result.
        // A scope already disposed releases a late factory immediately.
        domResources.ownFilterFactory(pdf.filterFactory);
        return pdf;
      });
      this.pdf = await this.observed('document', loaded); this.check();
      if (this.pdf.numPages > LIMITS.pdfPages) throw new ReaderFailure(readerError('PAGE_LIMIT', this.operationId(), {
        retryable: true, detail: { limit: LIMITS.pdfPages, actual: this.pdf.numPages },
      }));
      const first = await this.observed('first-page', this.pdf.getPage(1)); this.check();
      const viewport = first.getViewport({ scale: 1 });
      this.viewports.set(1, viewport); this.index = new PageIndex(this.pdf.numPages, viewport, 24); first.cleanup();
      this.resolver = new DestinationResolver(this.pdf, this.lifetime.signal);
      this.prepared = true; this.stopDeadline();
      // Bookmark destinations can involve further range requests. Let the
      // first page render even when a bookmark lookup never settles.
      void this.loadOutline(this.pdf, this.resolver);
    } catch (cause) {
      const error = this.toFailure(this.failure ?? cause);
      await this.dispose(); throw error;
    }
  }

  private async loadOutline(pdf: PDFDocumentProxy, resolver: DestinationResolver): Promise<void> {
    const signal = this.lifetime.signal;
    try {
      const bookmarks = await this.observed('outline', pdf.getOutline());
      const outline = await abortable(buildPdfOutline(bookmarks, resolver, signal), signal);
      if (!this.alive()) return;
      this.outline = outline;
      this.rebuildBookmarks();
      if (this.root) {
        this.context!.publish({ type: 'outline', outline });
        this.updateState(false);
      }
    } catch {
      if (this.alive()) this.diagnostic('PDF_OUTLINE_FAILED', '此 PDF 的书签无法读取，正文仍可阅读。');
    }
  }

  async mount(container: HTMLElement): Promise<void> {
    this.check(); if (!this.prepared || this.root) throw new Error('PDF mount lifecycle');
    this.startDeadline();
    const doc = container.ownerDocument;
    const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] => {
      const node = doc.createElement(tag); node.className = className; return node;
    };
    const root = this.root = make('section', 'qf-pdf'); this.label(root, 'pdf.reader', {}, 'aria-label');
    const controls = make('div', 'qf-pdf-controls'); controls.hidden = this.options.showControls === false; controls.setAttribute('role', 'toolbar'); this.label(controls, 'pdf.controls', {}, 'aria-label');
    const button = (glyph?: 'minus' | 'plus') => {
      const node = make('button', ''); node.type = 'button';
      if (glyph) node.append(icon(glyph));
      return node;
    };
    this.previous = button(); this.next = button(); this.label(this.previous, 'pdf.previous'); this.label(this.previous, 'pdf.previous', {}, 'aria-label'); this.label(this.next, 'pdf.next'); this.label(this.next, 'pdf.next', {}, 'aria-label');
    const label = make('label', 'qf-pdf-page-label'), pageCaption = make('span', ''); this.label(pageCaption, 'pdf.pageNumber'); label.append(pageCaption);
    const pageInput = this.pageInput = make('input', 'qf-pdf-page-input'); pageInput.type = 'text'; pageInput.inputMode = 'numeric';
    this.label(pageInput, 'pdf.pageNumber', {}, 'aria-label'); pageInput.setAttribute('autocomplete', 'off');
    label.append(pageInput, ` / ${this.pdf!.numPages}`);
    const zoom = this.zoomSelect = make('select', ''); this.label(zoom, 'pdf.zoom', {}, 'aria-label');
    for (const mode of ['fit-width', 'fit-page'] as const) {
      const option = doc.createElement('option'); option.value = mode;
      this.label(option, mode === 'fit-width' ? 'pdf.fitWidth' : 'pdf.fitPage'); zoom.append(option);
    }
    for (const percent of ZOOM_PERCENTAGES) {
      const option = doc.createElement('option'); option.value = String(percent / 100); option.textContent = `${percent}%`; zoom.append(option);
    }
    const zoomOut = button('minus'); const zoomIn = button('plus'); this.label(zoomOut, 'diagram.zoomOut', {}, 'aria-label'); this.label(zoomIn, 'diagram.zoomIn', {}, 'aria-label');
    controls.append(this.previous, label, this.next, zoomOut, zoom, zoomIn);
    const status = this.status = make('div', 'qf-pdf-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.hidden = true;
    const scroller = this.scroller = make('div', 'qf-pdf-scroll'); scroller.tabIndex = 0; scroller.setAttribute('role', 'region'); this.label(scroller, 'pdf.continuous', {}, 'aria-label');
    this.searchHighlight = new RangeHighlight(scroller);
    this.searchTarget = createPdfSearchTarget({ pdf: this.pdf!, stamp: { documentId: this.input!.documentId, rendererGeneration: this.context!.generation, bufferRevision: 0, requestId: `pdf-${this.context!.generation}` },
      signal: this.lifetime.signal, isCurrent: () => this.alive() && this.interactive && !!this.scroller,
      releasePage: (page, number) => { if (!this.layers.has(number)) page.cleanup(); },
      navigate: (location, signal) => this.navigateMatch(location, signal), clear: () => { this.activeSearchLocation = undefined; this.searchHighlight?.clear(); } });
    const pages = this.pages = make('div', 'qf-pdf-pages'); scroller.append(pages);
    for (let page = 1; page <= this.pdf!.numPages; page++) {
      const placeholder = make('section', 'qf-pdf-page'); placeholder.dataset.page = String(page); this.label(placeholder, 'pdf.pageLabel', { page }, 'aria-label');
      pages.append(placeholder); this.placeholders.push(placeholder);
    }
    root.append(controls, status, scroller); container.append(root);
    this.scheduler = new PageScheduler((page, signal) => this.renderPage(page, signal), page => this.releasePage(page));
    this.listen(scroller, 'scroll', () => this.schedule(), { passive: true });
    this.listenForPinch(scroller);
    for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) this.listen(scroller, type, event => { if (!event.defaultPrevented) this.intentRevision++; }, { passive: true });
    this.listen(this.previous, 'click', () => this.runAction(() => this.goToPage(this.readState().page - 1)));
    this.listen(this.next, 'click', () => this.runAction(() => this.goToPage(this.readState().page + 1)));
    let pageDirty = false;
    this.listen(pageInput, 'input', () => { pageDirty = true; });
    const submitPage = () => {
      if (!pageDirty) return;
      pageDirty = false;
      const page = validPageInput(pageInput.value, this.pdf!.numPages);
      if (page === null) { pageInput.value = String(this.state.page); this.notice('pdf.pageRange', { total: this.pdf!.numPages }); return; }
      this.runAction(() => this.goToPage(page));
    };
    this.listen(pageInput, 'keydown', event => { if ((event as KeyboardEvent).key === 'Enter') { event.preventDefault(); submitPage(); } });
    this.listen(pageInput, 'blur', submitPage);
    this.listen(zoom, 'change', () => this.runAction(() => this.setZoom(zoom.value === 'fit-width' || zoom.value === 'fit-page' ? { mode: zoom.value } : { mode: 'fixed', value: Number(zoom.value) })));
    this.listen(zoomOut, 'click', () => this.runAction(() => this.command({ type: 'zoom-out' })));
    this.listen(zoomIn, 'click', () => this.runAction(() => this.command({ type: 'zoom-in' })));
    const observer = new ResizeObserver(() => {
      if (!this.alive()) return;
      const width = scroller.clientWidth, height = scroller.clientHeight;
      if (width && (width !== this.layoutWidth || height !== this.layoutHeight)) {
        // Hiding the toolbar can change only the height. Rewriting scrollTop then
        // interrupts the first keyboard scroll in WebKit even at the same position.
        const rescale = width !== this.layoutWidth || this.state.zoom.mode === 'fit-page';
        this.relayout(rescale ? this.readState() : undefined, rescale);
      }
      this.schedule();
    });
    observer.observe(scroller); this.cleanup.push(() => observer.disconnect());
    this.listen(window, 'resize', () => { this.relayout(this.readState(), true); this.schedule(); });
    this.relayout(this.state, false); this.updateWindow(); this.updateState(false);
    // A staging surface can be hidden/inert. Explicit scheduling still prepares its first screen.
    try { await this.waitForPage(this.state.page); this.check(); }
    catch (cause) { throw this.toFailure(this.failure ?? cause); }
    finally { this.stopDeadline(); }
    this.context!.publish({ type: 'outline', outline: this.outline }); this.startMeasuring();
  }

  async restore(state: ViewState): Promise<void> {
    this.check(); if (state.kind !== 'pdf') return;
    const revision = ++this.intentRevision;
    const needsRender = this.cancelPinch();
    const next: PdfState = { kind: 'pdf', page: Math.round(clamp(state.page, 1, this.pdf!.numPages)), pageRatio: clamp(state.pageRatio, 0, 1), zoom: normalizeZoom(state.zoom) };
    const changed = JSON.stringify(next.zoom) !== JSON.stringify(this.state.zoom);
    this.state = next;
    if (!this.scroller) return;
    // RendererHost waits for the saved page before committing a staged
    // document. A stalled page outside the initial window must be bounded too.
    const staging = !this.interactive;
    if (staging) this.startDeadline();
    this.observe?.({ stage: 'restore', status: 'start', page: next.page });
    try {
      this.relayout(next, changed || needsRender); await this.ensureMeasured(next.page); this.check();
      if (revision !== this.intentRevision) {
        this.observe?.({ stage: 'restore', status: 'cancelled', page: next.page });
        return;
      }
      this.writePosition(next); this.updateWindow(next.page); this.updateState(false);
      await this.waitForPage(next.page); this.check();
      this.observe?.({ stage: 'restore', status: 'ok', page: next.page });
    } catch (cause) {
      this.observe?.({ stage: 'restore', status: this.alive() ? 'error' : 'cancelled', page: next.page });
      if (!staging) throw cause;
      throw this.toFailure(this.failure ?? cause);
    } finally {
      if (staging) this.stopDeadline();
    }
  }
  capture(): PdfState {
    if (this.alive() && this.scroller) this.updateState(false);
    return { ...this.state, zoom: { ...this.state.zoom } };
  }
  getOutline(): readonly OutlineItem[] { return this.outline; }
  getCurrentOutlineId(): string | null { return this.currentOutline; }
  getOutlineDisabledReason(id: string): string | null {
    const stack = [...this.outline];
    while (stack.length) { const item = stack.pop()!; if (item.id === id) return item.target ? null : this.i18n.message('pdf.noTarget'); stack.push(...item.children); }
    return null;
  }
  async navigate(target: OutlineTarget): Promise<void> {
    this.check(); if (target.kind !== 'pdf' || !this.scroller || !Number.isInteger(target.page) || target.page < 1 || target.page > this.pdf!.numPages
      || ![target.x, target.y].every(value => value === null || (typeof value === 'number' && Number.isFinite(value)))) return;
    const revision = ++this.intentRevision;
    await this.ensureMeasured(target.page); this.check(); if (revision !== this.intentRevision) return;
    const viewport = this.viewports.get(target.page)!;
    const point = destinationPoint(target, viewport);
    const horizontal = destinationHorizontalCoordinate(target, viewport);
    this.writePosition({ page: target.page, pageRatio: point.ratio });
    if (horizontal !== null) this.scroller.scrollLeft = Math.max(0, this.left(target.page) + horizontal * this.index!.scale(target.page) - 16);
    this.updateWindow(target.page); this.updateState(true);
    await this.waitForPage(target.page); this.check();
  }
  async goToPage(page: number): Promise<void> { return this.navigate({ kind: 'pdf', page, x: null, y: null }); }
  async setZoom(zoom: PdfZoom): Promise<void> {
    this.check(); this.cancelPinch(); this.intentRevision++;
    this.applyZoom(zoom);
    if (!this.scroller) return;
    this.updateWindow(); this.updateState(true);
    await this.waitForPage(this.state.page); this.check();
  }

  async readRenderedText(signal: AbortSignal): Promise<string> {
    const pdf = this.pdf;
    if (!pdf || !this.interactive) throw abortError();
    const wait = <T>(task: Promise<T>) => abortable(abortable(task, this.lifetime.signal), signal);
    const pages: string[] = [];
    let remaining = LIMITS.clipboardCharacters;
    // The DOM only holds the current rendering window. Stream one page at a
    // time from the open document, without moving the viewport or rendering.
    for (let number = 1; number <= pdf.numPages; number++) {
      this.check(); signal.throwIfAborted();
      if (!this.interactive) throw abortError();
      const page = await wait(pdf.getPage(number));
      try {
        const { text, limited } = await pageText(page, remaining, wait);
        if (limited) throw new RangeError('COPY_LIMIT');
        const value = text.trimEnd();
        if (value) {
          remaining -= value.length + (pages.length ? 2 : 0);
          if (remaining < 0) throw new RangeError('COPY_LIMIT');
          pages.push(value);
        }
      } finally { if (!this.layers.has(number)) page.cleanup(); }
    }
    return pages.join('\n\n');
  }

  getSearchTarget(): PreviewSearchTarget | null { return this.alive() && this.interactive ? this.searchTarget ?? null : null; }
  setInteractive(enabled: boolean): void {
    this.interactive = enabled;
    if (!enabled) {
      this.searchTarget?.clear();
      if (this.cancelPinch()) this.repaintAfterPinch();
    }
  }
  getPreviewStatus(): PdfPreviewStatus | null {
    if (!this.alive() || !this.pdf || !this.scroller) return null;
    const { page, zoom } = this.readState();
    return { documentId: this.input!.documentId, generation: this.context!.generation, page, pageCount: this.pdf.numPages,
      zoomMode: zoom.mode, zoomPercent: this.zoomPercentAt(page) };
  }
  subscribePreviewStatus(listener: (status: PdfPreviewStatus | null) => void): () => void {
    this.statusListeners.add(listener); try { listener(this.getPreviewStatus()); } catch { /* Subscriber errors do not own renderer state. */ } return () => this.statusListeners.delete(listener);
  }
  async command(command: PdfCommand): Promise<PreviewNavigationResult> {
    if (!this.alive() || !this.interactive || !this.scroller) return { accepted: false, reason: 'UNAVAILABLE' };
    const page = this.readState().page;
    if (command.type === 'go-to-page') {
      if (!Number.isSafeInteger(command.page) || command.page < 1 || command.page > this.pdf!.numPages) return { accepted: false, reason: 'INVALID_PAGE' };
      await this.goToPage(command.page);
    } else if (command.type === 'previous-page' || command.type === 'next-page') {
      const next = page + (command.type === 'previous-page' ? -1 : 1);
      if (next < 1 || next > this.pdf!.numPages) return { accepted: false, reason: 'PAGE_BOUNDARY' };
      await this.goToPage(next);
    } else if (command.type === 'fit-width' || command.type === 'fit-page') await this.setZoom({ mode: command.type });
    else if (command.type === 'set-zoom') {
      if (!Number.isFinite(command.value) || command.value < MIN_ZOOM || command.value > MAX_ZOOM) return { accepted: false, reason: 'ZOOM_BOUNDARY' };
      await this.setZoom({ mode: 'fixed', value: command.value });
    } else if (command.type === 'zoom-out' || command.type === 'zoom-in') {
      const percent = nextZoomPercent(this.zoomPercentAt(page), command.type);
      if (percent === undefined) return { accepted: false, reason: 'ZOOM_BOUNDARY' };
      await this.setZoom({ mode: 'fixed', value: percent / 100 });
    } else return { accepted: false, reason: 'UNSUPPORTED' };
    return { accepted: true };
  }
  private async navigateMatch(location: Extract<PreviewMatchLocation, { kind: 'pdf' }>, signal: AbortSignal): Promise<PreviewNavigationResult> {
    const revision = ++this.intentRevision;
    signal.throwIfAborted(); this.check();
    await abortable(this.ensureMeasured(location.page), signal); signal.throwIfAborted(); this.check();
    if (revision !== this.intentRevision || !this.interactive) return { accepted: false, reason: 'STALE_RESULT' };
    this.searchPage = location.page;
    try {
      this.writePosition({ page: location.page, pageRatio: 0 }); this.updateWindow(location.page); this.updateState(true);
      await abortable(this.waitForPage(location.page), signal); signal.throwIfAborted(); this.check();
      if (revision !== this.intentRevision || !this.interactive) return { accepted: false, reason: 'STALE_RESULT' };
      this.activeSearchLocation = location;
      return this.highlightMatch(location, true);
    } finally { if (this.searchPage === location.page) { this.searchPage = undefined; if (this.alive()) this.updateWindow(); } }
  }
  private highlightMatch(location: Extract<PreviewMatchLocation, { kind: 'pdf' }>, reveal: boolean): PreviewNavigationResult {
    const layers = this.layers.get(location.page), first = layers?.textItems?.get(location.textItem)?.firstChild, last = layers?.textItems?.get(location.endTextItem)?.firstChild;
    if (!first || !last || location.offset > (first.textContent?.length ?? 0) || location.endOffset > (last.textContent?.length ?? 0)) return { accepted: false, reason: 'TEXT_LAYER_UNAVAILABLE' };
    const range = this.scroller!.ownerDocument.createRange(); range.setStart(first, location.offset); range.setEnd(last, location.endOffset);
    if (reveal) {
      const scroller = this.scroller!, rect = range.getBoundingClientRect(), box = scroller.getBoundingClientRect();
      if (rect.top < box.top || rect.bottom > box.bottom) scroller.scrollTop = Math.max(this.index!.top(location.page), scroller.scrollTop + rect.top - box.top - scroller.clientHeight / 2);
      if (rect.left < box.left || rect.right > box.right) scroller.scrollLeft = Math.max(0, scroller.scrollLeft + rect.left - box.left - scroller.clientWidth / 2);
      this.updateState(true);
    }
    return this.searchHighlight!.show(range) ? { accepted: true } : { accepted: false, reason: 'MATCH_NOT_VISIBLE' };
  }

  dispose(): Promise<void> {
    if (this.disposal) return this.disposal;
    this.searchTarget?.clear(); this.searchTarget = undefined; this.searchHighlight?.dispose(); this.searchHighlight = undefined;
    this.observe?.({ stage: 'destroy', status: 'start' });
    this.disposed = true; this.lifetime.abort();
    this.cancelPinch();
    try { this.options.onStatus?.(null); } catch { /* Continue independent resource cleanup. */ } for (const listener of this.statusListeners) { try { listener(null); } catch { /* Subscribers cannot interrupt renderer ownership. */ } } this.statusListeners.clear();
    this.stopDeadline();
    if (this.frame) cancelAnimationFrame(this.frame); this.frame = 0;
    if (this.measureTimer !== undefined) clearTimeout(this.measureTimer); this.measureTimer = undefined;
    for (const cleanup of this.cleanup.splice(0)) cleanup();
    const scheduler = this.scheduler?.dispose();
    for (const page of [...this.layers.keys()]) this.releasePage(page);
    for (const page of this.previousPaints.keys()) this.releasePreviousPaint(page);
    this.root?.remove(); this.placeholders = []; this.viewports.clear();
    // Destroy unblocks pending getPage/text/annotation RPCs before waiting for the serial render.
    this.disposal = (async () => {
      await this.releaseWorker();
      try { this.domResources?.dispose(); } catch { /* Continue releasing the view. */ }
      this.domResources = undefined;
      await scheduler;
      TextLayer.cleanup();
      this.observe?.({ stage: 'destroy', status: 'ok' });
      this.pdf = undefined; this.loading = undefined; this.transport = undefined; this.source = undefined;
      this.scheduler = undefined; this.root = undefined; this.scroller = undefined; this.pages = undefined;
      this.pageInput = undefined; this.previous = undefined; this.next = undefined; this.zoomSelect = undefined; this.status = undefined;
      this.resolver = undefined; this.outline = []; this.bookmarkPositions = []; this.index = undefined; this.input = undefined; this.context = undefined;
    })();
    return this.disposal;
  }

  private releaseWorker(): Promise<void> {
    return this.workerRelease ??= (async () => {
      const release = [
        () => this.loading?.destroy(),
        () => this.transport ? this.transport.dispose() : this.source?.close(),
      ];
      await settleWithin(Promise.allSettled(release.map(cleanup => Promise.resolve().then(cleanup))), 500);
      // A dead worker may never acknowledge Terminate. Reclaim its port and
      // blob URL independently. Keep DOM resources owned by the visible view.
      try { this.pdfWorker?.destroy(); } catch { /* Continue terminating the worker. */ }
      try { this.worker?.dispose(); } catch { /* Continue releasing the view. */ }
      this.pdfWorker = undefined; this.worker = undefined;
    })();
  }

  private failDocument(code: string, cause?: unknown): void {
    if (!this.alive() || this.failure) return;
    this.failure = cause instanceof ReaderFailure ? cause : new ReaderFailure(readerError(code, this.operationId(), { retryable: true }));
    // The loading promise may already have resolved. Abort the actual page or
    // layer wait instead of relying on a failed worker to acknowledge destroy.
    if (!this.root || !this.interactive || this.deadline !== undefined) {
      void this.dispose();
    } else {
      // Leave the last committed pixels in place until reload or navigation.
      this.diagnostic(code);
      this.lifetime.abort();
      this.scheduler?.stopPending();
      void this.releaseWorker();
    }
  }

  private operationId(): string { return `pdf:${this.context?.generation ?? 0}`; }
  private startDeadline(): void {
    this.stopDeadline();
    this.deadline = setTimeout(() => {
      this.failDocument('PDF_TIMEOUT');
    }, 30_000);
  }
  private stopDeadline(): void { if (this.deadline !== undefined) clearTimeout(this.deadline); this.deadline = undefined; }
  private alive(): boolean { return !this.disposed && !this.lifetime.signal.aborted && !!this.context && !this.context.signal.aborted; }
  private check(): void { if (!this.alive()) throw this.failure ?? abortError(); }
  private toFailure(cause: unknown): Error {
    if (cause instanceof ReaderFailure) return cause;
    if (!this.alive() || (cause instanceof Error && cause.name === 'AbortError')) return abortError();
    const name = cause instanceof Error ? cause.name : '';
    const code = name === 'PasswordException' ? 'PDF_ENCRYPTED' : ['InvalidPDFException', 'ResponseException', 'FormatError'].includes(name) ? 'FORMAT_INVALID' : 'PDF_LOAD_FAILED';
    return new ReaderFailure(readerError(code, this.operationId(), { retryable: true }));
  }
  private listen(target: EventTarget, type: string, listener: EventListener, options: AddEventListenerOptions = {}): void {
    target.addEventListener(type, listener, { ...options, signal: this.lifetime.signal });
  }
  private listenForPinch(scroller: HTMLElement): void {
    const point = (event: MouseEvent): ZoomPoint => {
      const box = scroller.getBoundingClientRect();
      return { x: clamp(event.clientX - box.left - scroller.clientLeft, 0, scroller.clientWidth),
        y: clamp(event.clientY - box.top - scroller.clientTop, 0, scroller.clientHeight) };
    };
    const current = (focus: ZoomPoint) => this.pendingPinch?.value ?? this.zoomAt(this.index!.anchor(scroller.scrollTop + focus.y).page);
    const queue = (value: number, focus: ZoomPoint) => {
      if (!Number.isFinite(value) || value <= 0) return;
      const before = current(focus), next = clamp(value, MIN_ZOOM, MAX_ZOOM);
      // Fit width can exceed the fixed zoom limits in either direction.
      if (value === before || (value > before ? next <= before : next >= before)) return;
      this.pendingPinch = { value: next, point: focus };
      this.intentRevision++;
      this.schedule();
    };
    // WebKit reports cumulative scale, including after a pause mid-pinch.
    this.listen(scroller, 'gesturestart', raw => {
      if (!this.interactive || raw.defaultPrevented) return;
      raw.preventDefault();
      this.webkitGesture = { startZoom: current(point(raw as MouseEvent)), lastInput: performance.now() };
    }, { passive: false });
    this.listen(window, 'gesturechange', raw => {
      if (!this.webkitGesture) return;
      raw.preventDefault();
      this.webkitGesture.lastInput = performance.now();
      const gesture = raw as MouseEvent & { scale: number };
      queue(this.webkitGesture.startZoom * gesture.scale, point(gesture));
    }, { capture: true, passive: false });
    this.listen(window, 'gestureend', event => {
      if (!this.webkitGesture) return;
      event.preventDefault();
      this.webkitGesture = undefined;
    }, { capture: true, passive: false });
    this.listen(window, 'blur', () => { this.webkitGesture = undefined; });
    // Chromium exposes trackpad pinch as ctrl+wheel. Plain wheel pans normally.
    this.listen(scroller, 'wheel', raw => {
      if (!this.interactive || raw.defaultPrevented) return;
      if (this.webkitGesture) {
        // A repaint can detach the gesture target before gestureend reaches
        // window. Suppress only overlapping wheels, never a new scroll after idle.
        if (performance.now() - this.webkitGesture.lastInput < PINCH_SETTLE_MS) { raw.preventDefault(); return; }
        this.webkitGesture = undefined;
      }
      const wheel = raw as WheelEvent;
      if (!wheel.ctrlKey) return;
      const unit = wheel.deltaMode === 1 ? 16 : wheel.deltaMode === 2 ? scroller.clientHeight : 1;
      if (!wheel.deltaY) return;
      wheel.preventDefault();
      const focus = point(wheel), pixels = clamp(wheel.deltaY * unit, -500, 500);
      queue(current(focus) * Math.exp(-pixels * .002), focus);
    }, { passive: false });
  }
  private cancelPinch(): boolean {
    this.pendingPinch = undefined;
    this.webkitGesture = undefined;
    if (this.pinchRenderTimer === undefined) return false;
    clearTimeout(this.pinchRenderTimer); this.pinchRenderTimer = undefined;
    return true;
  }
  private runAction(action: () => Promise<unknown>): void {
    if (this.alive()) void action().catch(error => {
      if (this.alive() && !(error instanceof Error && error.name === 'AbortError')) this.diagnostic('PDF_NAVIGATION_FAILED', '无法定位到该页，可重新加载后重试。');
    });
  }
  private notice(key: string, params: MessageParams = {}): void { if (this.status) { this.label(this.status, key, params); this.status.hidden = false; } }
  private diagnostic(code: string, _message?: string): void {
    if (!this.alive() || this.seenDiagnostics.has(code)) return;
    this.seenDiagnostics.add(code); this.notice(`error.${code.toLowerCase()}`);
    const error: ReaderError = readerError(code, this.operationId(), { scope: 'resource', retryable: true });
    this.context!.publish({ type: 'diagnostic', error });
  }
  private readState(): PdfState {
    if (!this.index || !this.scroller) return this.state;
    if (this.state.zoom.mode === 'fit-page') {
      // The browser clamps scrollTop to the old document height before
      // ResizeObserver runs. Keep the last known page until slots are resized.
      if (this.scroller.clientHeight > this.layoutHeight) return this.state;
      const page = 1 + Math.round(this.scroller.scrollTop / this.index.fittedPageHeight);
      return { ...this.state, page: clamp(page, 1, this.index.count), pageRatio: 0 };
    }
    return { kind: 'pdf', ...this.index.anchor(this.scroller.scrollTop), zoom: this.state.zoom };
  }
  private writePosition(anchor: PageAnchor): void {
    if (this.state.zoom.mode === 'fit-page') {
      // Explicit navigation can arrive between the resize and its observer.
      this.state = { ...this.state, page: anchor.page, pageRatio: 0 };
      this.scroller!.scrollTop = (anchor.page - 1) * this.index!.fittedPageHeight;
      return;
    }
    this.scroller!.scrollTop = anchor.page === 1 && anchor.pageRatio === 0 ? 0 : Math.ceil(this.index!.position(anchor));
  }
  private zoomAt(page: number): number {
    return this.state.zoom.mode === 'fixed' ? this.state.zoom.value : this.index!.scale(page) / CSS_UNITS;
  }
  private zoomPercentAt(page: number): number {
    // Step from the displayed percentage so a fitted or pinched scale never repeats a label.
    return Math.round(this.zoomAt(page) * 100);
  }
  private applyZoom(zoom: PdfZoom, point?: ZoomPoint): void {
    const scroller = this.scroller, index = this.index;
    const view = this.readState();
    this.state = { ...view, zoom: normalizeZoom(zoom) };
    if (!scroller || !index) return;
    const x = point?.x ?? scroller.clientWidth / 2;
    const y = point?.y ?? 0;
    const anchor = point ? index.anchor(scroller.scrollTop + y) : view;
    const horizontal = (scroller.scrollLeft + x - this.left(anchor.page)) / index.scale(anchor.page);
    const gap = scroller.scrollTop + y - index.position(anchor);
    this.relayout(point ? undefined : view, !point);
    scroller.scrollLeft = this.left(anchor.page) + horizontal * index.scale(anchor.page) - x;
    if (point) {
      scroller.scrollTop = index.position(anchor) + gap - y;
      if (this.activeSearchLocation) this.highlightMatch(this.activeSearchLocation, false);
    }
  }
  private relayout(anchor: PageAnchor | undefined, invalidate: boolean): void {
    if (!this.scroller || !this.index) return;
    this.layoutWidth = this.scroller.clientWidth;
    this.layoutHeight = this.scroller.clientHeight;
    this.index.layout(this.layoutWidth - 48, this.state.zoom, this.layoutHeight - 48);
    if (invalidate) this.invalidatePages();
    this.positionPages();
    if (anchor) this.writePosition(anchor);
  }
  private left(page: number): number { return 24 + (Math.max(this.layoutWidth - 48, this.index!.maxWidth) - this.index!.width(page)) / 2; }
  private positionPages(): void {
    if (!this.pages) return;
    // A short last page can still be placed at the viewport top by page navigation.
    const tail = this.state.zoom.mode === 'fit-page' ? 0 : Math.max(0, this.scroller!.clientHeight - this.index!.height(this.index!.count) - 24);
    this.pages.style.height = `${this.index!.totalHeight + tail}px`; this.pages.style.width = `${Math.max(this.layoutWidth, this.index!.maxWidth + 48)}px`;
    for (let page = 1; page <= this.index!.count; page++) {
      const node = this.placeholders[page - 1];
      node.style.top = `${this.index!.top(page)}px`; node.style.left = `${this.left(page)}px`;
      node.style.width = `${this.index!.width(page)}px`; node.style.height = `${this.index!.height(page)}px`;
    }
    for (const [page, paint] of this.layers) this.positionPaint(page, paint);
    for (const [page, paint] of this.previousPaints) this.positionPaint(page, paint);
  }
  private positionPaint(page: number, paint: PagePaint): void {
    const ratio = this.index!.scale(page) / paint.scale;
    paint.content.style.transform = ratio === 1 ? '' : `scale(${ratio})`;
  }
  private invalidatePages(pages = this.scheduler?.retainedPages ?? []): void {
    // Keep only the painted canvas from each retiring page. The scheduler
    // still renders one replacement at a time and owns the new page layers.
    for (const page of pages) {
      const layers = this.layers.get(page);
      if (!layers?.painted) continue;
      const { canvas, content, scale } = layers;
      this.previousPaints.set(page, { canvas, content, scale });
      this.layerNodes += 2;
    }
    this.scheduler?.invalidate(pages);
  }
  private repaintAfterPinch(): void {
    const outdated = [];
    for (const [page, layers] of this.layers) if (layers.scale !== this.index!.scale(page)) outdated.push(page);
    this.invalidatePages(outdated);
    this.updateWindow();
  }
  private updateWindow(target?: number): void {
    if (!this.scroller || !this.scheduler) return;
    const window = this.searchPage === undefined ? this.index!.window(this.scroller.scrollTop, this.scroller.clientHeight)
      : { first: this.searchPage, last: this.searchPage, start: this.searchPage, end: this.searchPage };
    for (const page of this.previousPaints.keys()) {
      if (page < window.start || page > window.end) this.releasePreviousPaint(page);
    }
    this.scheduler.update(window, target);
  }
  private async waitForPage(page: number): Promise<void> {
    while (true) {
      this.check();
      try { await this.scheduler!.waitFor(page); return; }
      catch (error) {
        this.check();
        if (!(error instanceof Error && error.name === 'AbortError')) throw error;
        // Resize or a newer restore can cancel a render while keeping the target
        // in the viewport. Retry only inside the current retention window.
        this.updateWindow();
        if (!this.scheduler!.retainedPages.includes(page)) return;
      }
    }
  }
  private updateState(publish: boolean): void {
    if (!this.alive() || !this.index || !this.scroller) return;
    this.state = this.readState();
    if (this.pageInput && this.pageInput !== this.pageInput.ownerDocument.activeElement) this.pageInput.value = String(this.state.page);
    this.previous!.disabled = this.state.page <= 1; this.next!.disabled = this.state.page >= this.pdf!.numPages;
    const value = this.state.zoom.mode === 'fixed' ? String(this.state.zoom.value) : this.state.zoom.mode;
    if (this.zoomSelect && ![...this.zoomSelect.options].some(option => option.value === value)) {
      const option = this.zoomSelect.ownerDocument.createElement('option'); option.value = value; option.textContent = `${Math.round(this.state.zoom.mode === 'fixed' ? this.state.zoom.value * 100 : 100)}%`; option.dataset.custom = 'true';
      for (const old of this.zoomSelect.querySelectorAll('[data-custom]')) old.remove(); this.zoomSelect.append(option);
    }
    if (this.zoomSelect) this.zoomSelect.value = value;
    const current = currentBookmark(this.bookmarkPositions, this.state.page, this.state.pageRatio);
    if (current !== this.currentOutline) { this.currentOutline = current; this.options.onCurrentOutline?.(current, { documentId: this.input!.documentId, generation: this.context!.generation }); }
    const status = this.getPreviewStatus(), statusKey = JSON.stringify(status);
    if (statusKey !== this.lastStatus) {
      this.lastStatus = statusKey; try { this.options.onStatus?.(status); } catch { /* Subscribers cannot interrupt renderer ownership. */ }
      for (const listener of this.statusListeners) { try { listener(status); } catch { /* Subscribers cannot interrupt renderer ownership. */ } }
    }
    const serialized = JSON.stringify(this.state);
    if (publish && serialized !== this.published) { this.published = serialized; this.context!.publish({ type: 'view', viewState: { ...this.state, zoom: { ...this.state.zoom } } }); }
  }
  private schedule(): void {
    if (this.frame || !this.alive()) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (!this.alive()) return;
      const pinch = this.pendingPinch; this.pendingPinch = undefined;
      if (pinch) {
        this.applyZoom({ mode: 'fixed', value: pinch.value }, pinch.point);
        // Scale existing layers during the pinch. Repaint at the final size
        // after input settles, so repeated updates do not cancel canvas jobs.
        clearTimeout(this.pinchRenderTimer);
        this.pinchRenderTimer = setTimeout(() => {
          this.pinchRenderTimer = undefined;
          if (this.alive()) this.repaintAfterPinch();
        }, PINCH_SETTLE_MS);
      }
      this.updateWindow(); this.updateState(true);
    });
  }
  private async ensureMeasured(pageNumber: number): Promise<void> {
    if (this.viewports.has(pageNumber)) return;
    const page = await abortable(this.pdf!.getPage(pageNumber), this.lifetime.signal); this.check(); this.recordSize(pageNumber, page);
    if (!this.layers.has(pageNumber)) page.cleanup();
  }
  private recordSize(pageNumber: number, page: PDFPageProxy): void {
    const viewport = page.getViewport({ scale: 1 }); this.viewports.set(pageNumber, viewport);
    const anchor = this.readState();
    if (this.index!.measure(pageNumber, viewport) && this.scroller) { this.positionPages(); this.writePosition(anchor); this.schedule(); }
    this.rebuildBookmarks();
  }
  private startMeasuring(): void {
    if (!this.alive() || this.measureNext > this.index!.count || this.measureTimer !== undefined) return;
    this.measureTimer = setTimeout(() => {
      this.measureTimer = undefined;
      if (!this.alive()) return;
      const page = this.measureNext++;
      void this.ensureMeasured(page).catch(() => { if (this.alive()) this.diagnostic('PDF_PAGE_SIZE_FAILED', '部分页面尺寸无法预读，将在阅读时重试。'); })
        .finally(() => { if (this.alive()) this.startMeasuring(); });
    }, 16);
  }
  private rebuildBookmarks(): void {
    const positions: BookmarkPosition[] = []; const stack = [...this.outline].reverse(); let order = 0;
    while (stack.length) {
      const item = stack.pop()!; const target = item.target;
      if (target?.kind === 'pdf') {
        const viewport = this.viewports.get(target.page);
        // Page-top targets are known without measuring; coordinate targets wait for real geometry.
        if (viewport || (target.x === null && target.y === null)) positions.push({ id: item.id, page: target.page, ratio: viewport ? destinationPoint(target, viewport).ratio : 0, order });
      }
      order++; for (let i = item.children.length - 1; i >= 0; i--) stack.push(item.children[i]);
    }
    this.bookmarkPositions = positions;
  }
  private async renderPage(pageNumber: number, signal: AbortSignal): Promise<void> {
    let layers: PageLayers | undefined;
    let proxy: PDFPageProxy | undefined;
    const check = () => { this.check(); signal.throwIfAborted(); };
    try {
      check(); const page = proxy = await abortable(this.pdf!.getPage(pageNumber), signal); check(); this.recordSize(pageNumber, page);
      const viewport = page.getViewport({ scale: this.index!.scale(pageNumber) });
      const node = this.placeholders[pageNumber - 1]; const doc = node.ownerDocument;
      const content = doc.createElement('div'); content.className = 'qf-pdf-page-content';
      content.style.width = `${viewport.width}px`; content.style.height = `${viewport.height}px`;
      const canvas = doc.createElement('canvas'); canvas.className = 'qf-pdf-canvas'; canvas.setAttribute('aria-hidden', 'true');
      const text = doc.createElement('div'); text.className = 'qf-pdf-text';
      const links = doc.createElement('div'); links.className = 'qf-pdf-links';
      layers = { node, content, scale: viewport.scale, canvas, text, links, page, listeners: new AbortController(), painted: false, nodeCount: 4 }; this.layers.set(pageNumber, layers); this.layerNodes += 4;
      const release = () => this.releasePage(pageNumber);
      signal.addEventListener('abort', release, { once: true });
      layers.listeners.signal.addEventListener('abort', () => signal.removeEventListener('abort', release), { once: true });
      const size = canvasSize(viewport.width, viewport.height, window.devicePixelRatio || 1);
      canvas.width = size.width; canvas.height = size.height; canvas.style.width = `${viewport.width}px`; canvas.style.height = `${viewport.height}px`;
      content.style.setProperty('--total-scale-factor', String(viewport.scale * page.userUnit));
      const replacing = this.previousPaints.has(pageNumber);
      if (!replacing) content.append(canvas);
      content.append(text, links); node.append(content); node.dataset.state = 'rendering';
      const context = canvas.getContext('2d', { alpha: false }); if (!context) throw new Error('PDF_CANVAS_UNAVAILABLE');
      layers.task = page.render({ canvas, canvasContext: context, viewport, annotationMode: AnnotationMode.ENABLE,
        transform: [size.width / viewport.width, 0, 0, size.height / viewport.height, 0, 0], background: '#ffffff' });
      await this.observed('paint', layers.task.promise, signal, pageNumber); check(); layers.task = undefined;
      if (replacing) {
        content.prepend(canvas);
        this.releasePreviousPaint(pageNumber);
      }
      layers.painted = true;
      // Bound the input before PDF.js allocates one DOM span per text item.
      try {
        const content = await this.observed('text', page.getTextContent(), signal, pageNumber); check();
        if (content.items.length <= 10_000 && this.reserveNodes(layers, content.items.length * 3)) {
          layers.textTask = new TextLayer({ textContentSource: content, container: text, viewport });
          await this.observed('text-layer', layers.textTask.render(), signal, pageNumber); check();
          const textItems = layers.textItems = new Map<number, HTMLElement>(); let textIndex = 0;
          for (let item = 0; item < content.items.length; item++) if ('str' in content.items[item]) textItems.set(item, layers.textTask.textDivs[textIndex++]);
          // PDF.js 6 emits CSS round() sizes. Explicit pixels also support the deployed WKWebView.
          const unrotated = page.getViewport({ scale: viewport.scale, rotation: 0 });
          text.style.width = `${unrotated.width}px`; text.style.height = `${unrotated.height}px`;
        } else { this.pageNotice(layers, 'error.pdf_text_limit'); this.diagnostic('PDF_TEXT_LIMIT', '部分页面的文字层超过容量限制，页面图像仍可阅读。'); }
      } catch {
        check(); layers.textTask?.cancel(); text.replaceChildren();
        this.pageNotice(layers, 'error.pdf_text_failed'); this.diagnostic('PDF_TEXT_FAILED', '部分页面的文字层无法读取，页面图像仍可阅读。');
      }
      try {
        const annotations = await abortable(page.getAnnotations({ intent: 'display' }), signal); check();
        if (annotations.length <= 10_000) {
          for (const annotation of annotations) {
            if (annotation.annotationType !== AnnotationType.LINK || !Array.isArray(annotation.rect) || annotation.rect.length !== 4
              || !annotation.rect.every((n: unknown) => typeof n === 'number' && Number.isFinite(n))) continue;
            // Only GoTo and validated http(s) URI links have UI. No Launch/JS/GoToR/actions.
            const url = annotation.dest ? null : safeExternalUrl(annotation.url);
            const target = annotation.dest ? await abortable(this.resolver!.resolve(annotation.dest), signal) : null; check();
            if (!target && !url) continue;
            if (!this.reserveNodes(layers, 1)) { this.diagnostic('PDF_LINK_LIMIT', '链接层超过容量限制，部分链接已停用。'); break; }
            const rect = [...viewport.convertToViewportPoint(annotation.rect[0], annotation.rect[1]), ...viewport.convertToViewportPoint(annotation.rect[2], annotation.rect[3])];
            const link = doc.createElement('a'); link.className = 'qf-pdf-link'; link.tabIndex = 0; link.setAttribute('role', 'link');
            this.label(link, target ? 'pdf.pageLink' : 'pdf.externalLink', target ? { page: target.page } : { url: url! }, 'aria-label');
            if (target) this.label(link, 'pdf.pageLabel', { page: target.page }, 'title'); else link.title = url!;
            link.style.left = `${Math.max(0, Math.min(rect[0], rect[2]))}px`; link.style.top = `${Math.max(0, Math.min(rect[1], rect[3]))}px`;
            link.style.width = `${Math.min(viewport.width, Math.abs(rect[2] - rect[0]))}px`; link.style.height = `${Math.min(viewport.height, Math.abs(rect[3] - rect[1]))}px`;
            // No href: neither the browser nor a synthetic click can navigate the app itself.
            link.addEventListener('click', event => {
              event.preventDefault(); if (!this.alive() || signal.aborted) return;
              if (target) this.runAction(() => this.navigate(target));
              else if (url) this.activateExternal(url, event, signal);
            }, { signal: layers.listeners.signal });
            link.addEventListener('keydown', event => {
              if (event.key !== 'Enter' && event.key !== ' ') return;
              event.preventDefault();
              if (target) this.runAction(() => this.navigate(target));
              // Native keyboard activation needs the original trusted gesture, not .click().
              else if (url) this.activateExternal(url, event, signal);
            }, { signal: layers.listeners.signal });
            links.append(link);
          }
        } else this.diagnostic('PDF_LINK_LIMIT', '部分页面的链接过多，链接层已停用。');
      } catch { check(); this.diagnostic('PDF_LINKS_FAILED', '部分页面的链接无法读取，正文仍可阅读。'); }
      check(); node.dataset.state = 'ready';
      if (this.activeSearchLocation?.page === pageNumber) this.highlightMatch(this.activeSearchLocation, false);
    } catch (error) {
      if (layers && this.layers.get(pageNumber) === layers && !signal.aborted && this.alive()) {
        if (this.previousPaints.has(pageNumber)) layers.canvas.width = layers.canvas.height = 0;
        this.pageNotice(layers, 'error.pdf_page_failed'); this.diagnostic('PDF_PAGE_FAILED', '部分页面无法完整读取，可重新加载或重新选择文件。');
      }
      throw error;
    } finally {
      if (proxy && (!layers || this.layers.get(pageNumber) !== layers)) proxy.cleanup();
    }
  }
  private pageNotice(layers: PageLayers, key: string): void {
    const note = layers.node.ownerDocument.createElement('div'); note.className = 'qf-pdf-page-notice'; this.label(note, key); layers.content.append(note);
  }
  private activateExternal(url: string, event: MouseEvent | KeyboardEvent, signal: AbortSignal): void {
    if (!event.isTrusted || !this.alive() || signal.aborted) return;
    if (!this.options.onExternalLinkIntent) { this.notice('error.pdf_link_failed'); return; }
    void Promise.resolve().then(() => {
      this.check(); signal.throwIfAborted();
      return this.options.onExternalLinkIntent!({ documentId: this.input!.documentId, generation: this.context!.generation,
        readToken: this.input!.readToken, url, event }, this.lifetime.signal);
    }).catch(() => { if (this.alive() && !signal.aborted) this.diagnostic('PDF_LINK_FAILED', '外部链接未能打开。'); });
  }
  private releasePage(pageNumber: number): void {
    const layers = this.layers.get(pageNumber); if (!layers) return;
    if (this.activeSearchLocation?.page === pageNumber) this.searchHighlight?.clear();
    this.layers.delete(pageNumber); this.layerNodes -= layers.nodeCount; layers.listeners.abort(); layers.task?.cancel(); layers.textTask?.cancel();
    if (this.previousPaints.get(pageNumber)?.canvas === layers.canvas) {
      for (const child of [...layers.content.children]) if (child !== layers.canvas) child.remove();
    } else {
      layers.canvas.width = layers.canvas.height = 0;
      layers.content.remove();
    }
    delete layers.node.dataset.state;
    // renderPage's finally retries cleanup after a cancelled render task settles.
    layers.page?.cleanup(); layers.page = undefined; layers.task = undefined; layers.textTask = undefined;
  }
  private releasePreviousPaint(page: number): void {
    const paint = this.previousPaints.get(page); if (!paint) return;
    this.previousPaints.delete(page); this.layerNodes -= 2;
    paint.canvas.width = paint.canvas.height = 0;
    paint.content.remove();
  }
  private reserveNodes(layers: PageLayers, count: number): boolean {
    if (this.layerNodes + count + this.placeholders.length + 64 > LIMITS.renderedNodes) return false;
    this.layerNodes += count; layers.nodeCount += count; return true;
  }
}

export function createPdfAdapter(options: PdfAdapterOptions = {}): PdfAdapter { return new PdfAdapter(options); }
