import DOMPurify from 'dompurify';
import { defaultViewState, type Pane, type ViewState } from '../../domain/document';
import { assertDocumentSize, LIMITS } from '../../domain/limits';
import { readerError, ReaderFailure } from '../../domain/errors';
import type { OutlineItem, OutlineTarget } from '../../domain/outline';
import type { AuthorizedDocument, RenderContext, RendererAdapter } from '../contracts';
import { BlockMap } from './block-map';
import { LayoutAnchor } from './layout-anchor';
import { MarkdownLayoutFailure } from './layout-budget';
import { abortError, clamp, type MeasuredBlock, type ParsedMarkdown } from './model';
import { ScrollCoordinator } from './scroll';
import { isImageResourceCandidate, type MarkdownAdapterOptions, type MarkdownDiagramHandle } from './services';
import { createMarkdownWorkerParser } from './worker-client';
import './markdown.css';

type MarkdownState = Extract<ViewState, { kind: 'markdown' }>;
type Cleanup = () => void | Promise<void>;
const navigationKeys = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

export class MarkdownAdapter implements RendererAdapter {
  private context?: RenderContext;
  private input?: AuthorizedDocument;
  private parsed?: ParsedMarkdown;
  private parser?: ReturnType<typeof createMarkdownWorkerParser>;
  private readonly abort = new AbortController();
  private disposed = false;
  private disposal?: Promise<void>;
  private readonly cleanup: Cleanup[] = [];
  private readonly pendingDisposals = new Set<Promise<void>>();
  private root?: HTMLElement;
  private body?: HTMLElement;
  private source?: HTMLElement;
  private preview?: HTMLElement;
  private content?: HTMLElement;
  private sourceText?: HTMLPreElement;
  private gutter?: HTMLElement;
  private syncInput?: HTMLInputElement;
  private divider?: HTMLElement;
  private frame = 0;
  private needMeasure = false;
  private needSync = false;
  private measuring = false;
  private lineHeight = 20;
  private map = new BlockMap([], 20, 20, 0);
  private readonly layoutAnchor = new LayoutAnchor();
  private layoutSize = '';
  private readonly scroll = new ScrollCoordinator();
  private state: MarkdownState = defaultViewState('markdown');
  private publishedState = '';
  private headingPositions: { id: string; source: number; preview: number }[] = [];
  private currentHeading: string | null = null;
  private readonly nodes = new Map<string, HTMLElement>();
  private readonly links = new Map<string, string>();
  private readonly diagramHandles = new Map<string, MarkdownDiagramHandle>();
  private mountedNodes = 0;
  private readonly decodedNodes = new Map<string, number>();
  private splitDragging = false;
  private navigationTarget?: { blockId: string; sourceY: number; epoch: number; diagramId?: string };

  constructor(private readonly options: MarkdownAdapterOptions = {}) {}
  async prepare(input: AuthorizedDocument, context: RenderContext): Promise<void> {
    if (this.disposed) throw abortError();
    if (this.context) throw new Error('Markdown adapter is single-use');
    this.context = context; this.input = input;
    if (input.kind !== 'markdown' || input.documentId !== context.documentId) throw new ReaderFailure(readerError('READ_CONTRACT', this.operationId()));
    this.check();
    const cancel = () => { this.abort.abort(); void this.dispose(); };
    context.signal.addEventListener('abort', cancel, { once: true });
    this.cleanup.push(() => context.signal.removeEventListener('abort', cancel));
    assertDocumentSize('markdown', input.sizeBytes, this.operationId());
    const bytes = new Uint8Array(input.sizeBytes);
    for (let offset = 0; offset < bytes.length;) {
      this.check(); const length = Math.min(LIMITS.readRangeBytes, bytes.length - offset);
      const chunk = await input.readRange(offset, length, this.abort.signal); this.check();
      if (chunk.byteLength !== length) throw new ReaderFailure(readerError('READ_CONTRACT', this.operationId()));
      bytes.set(new Uint8Array(chunk), offset); offset += length;
    }
    this.parser = (this.options.createParser ?? createMarkdownWorkerParser)();
    try {
      const parsed = await this.parser.parse(bytes.buffer, { documentId: context.documentId, generation: context.generation }, this.abort.signal);
      this.check(); this.parsed = parsed;
    } catch (cause) {
      this.check();
      if (cause instanceof MarkdownLayoutFailure) throw new ReaderFailure(readerError('MARKDOWN_LAYOUT_LIMIT', this.operationId(), { detail: cause.detail }));
      const code = cause instanceof Error && /^(FILE_TOO_LARGE|UNSUPPORTED_ENCODING|TOO_MANY_LINES|TOO_MANY_NODES|MARKDOWN_PARSE_TIMEOUT)$/.test(cause.message) ? cause.message : 'MARKDOWN_PARSE_FAILED';
      throw new ReaderFailure(readerError(code, this.operationId(), { retryable: code.startsWith('MARKDOWN_') }));
    } finally { this.parser?.dispose(); this.parser = undefined; }
  }

  async mount(container: HTMLElement): Promise<void> {
    this.check(); if (!this.parsed || this.root) throw new Error('Markdown prepare/mount order');
    const doc = container.ownerDocument;
    const element = <T extends keyof HTMLElementTagNameMap>(tag: T, className: string) => { const e = doc.createElement(tag); e.className = className; return e; };
    const root = this.root = element('div', 'ff-md');
    const controls = element('div', 'ff-md-controls');
    const titles = element('span', ''); titles.textContent = '源文 / 预览';
    const label = element('label', ''); const toggle = this.syncInput = element('input', ''); toggle.type = 'checkbox'; toggle.checked = true;
    label.append(toggle, doc.createTextNode('同步滚动')); controls.append(titles, label);
    const body = this.body = element('div', 'ff-md-body');
    const sourceWrap = element('section', 'ff-md-source-wrap'); sourceWrap.setAttribute('aria-label', '源文');
    const source = this.source = element('div', 'ff-md-source'); source.tabIndex = 0; source.setAttribute('role', 'region'); source.setAttribute('aria-label', '只读 Markdown 源文');
    const pre = this.sourceText = element('pre', ''); pre.textContent = this.parsed.text;
    pre.setAttribute('aria-readonly', 'true'); source.append(pre);
    const gutter = this.gutter = element('div', 'ff-md-gutter'); gutter.setAttribute('aria-hidden', 'true'); sourceWrap.append(source, gutter);
    const divider = this.divider = element('div', 'ff-md-divider'); divider.tabIndex = 0; divider.setAttribute('role', 'separator'); divider.setAttribute('aria-orientation', 'vertical'); divider.setAttribute('aria-label', '调整源文与预览宽度');
    const preview = this.preview = element('section', 'ff-md-preview'); preview.tabIndex = 0; preview.setAttribute('aria-label', 'Markdown 预览');
    const content = this.content = element('div', 'ff-md-preview-content'); preview.append(content);
    body.append(sourceWrap, divider, preview); root.append(controls, body); container.append(root);
    // Every chunk is already URL-free; DOMPurify is a separate allowlist boundary.
    let batch = 0;
    for (const html of this.parsed.chunks) {
      this.check();
      let fragment: DocumentFragment;
      try {
        fragment = DOMPurify.sanitize(html, {
          RETURN_DOM_FRAGMENT: true, ALLOW_DATA_ATTR: false,
          ADD_ATTR: ['data-ff-node', 'data-ff-resource', 'data-ff-diagram'],
          FORBID_TAGS: ['style', 'script', 'iframe', 'svg', 'math', 'form', 'object', 'embed', 'link', 'meta', 'base'],
          FORBID_ATTR: ['href', 'src', 'srcset', 'style', 'id', 'name', 'action', 'formaction', 'poster', 'background'],
        });
      } finally { DOMPurify.removed.length = 0; }
      const walker = doc.createTreeWalker(fragment, 0xFFFFFFFF); let count = 0;
      while (walker.nextNode()) { count++; if (this.mountedNodes + count > LIMITS.renderedNodes) throw new ReaderFailure(readerError('TOO_MANY_NODES', this.operationId())); }
      this.mountedNodes += count;
      // A single huge list/table is still chunked: detach children before attaching
      // each node so one top-level token cannot bypass the per-frame mount budget.
      const stack: { parent: Node; children: Node[]; index: number }[] = [{ parent: content, children: Array.from(fragment.childNodes), index: 0 }];
      while (stack.length) {
        const current = stack.at(-1)!;
        const node = current.children[current.index++];
        if (!node) { stack.pop(); continue; }
        const children = Array.from(node.childNodes);
        if (children.length) node.textContent = '';
        current.parent.appendChild(node); batch++;
        if (children.length) stack.push({ parent: node, children, index: 0 });
        if (batch >= 600) { batch = 0; await this.nextFrame(); this.check(); }
      }
    }
    for (const node of content.querySelectorAll<HTMLElement>('[data-ff-node]')) this.nodes.set(node.dataset.ffNode!, node);
    for (const h of this.parsed.headings) { const node = this.nodes.get(h.id); if (node) node.id = h.id; }
    this.lineHeight = Number.parseFloat(getComputedStyle(pre).lineHeight) || 20;
    pre.style.height = `${this.parsed.lineStarts.length * this.lineHeight}px`;
    this.installEvents(); this.applySplit(this.state.splitRatio);
    this.measure(); this.updateState(false); this.check(); this.renderGutter();
    this.observe(); this.startResources(); this.check(); this.startDiagrams();
    const empty = !this.parsed.text.trim();
    this.context!.publish({ type: 'outline', outline: this.parsed.outline });
    if (this.alive() && empty) this.context!.publish({ type: 'empty' });
  }

  async restore(state: ViewState): Promise<void> {
    this.check(); if (state.kind !== 'markdown' || !this.source || !this.preview) return;
    this.navigationTarget = undefined;
    this.scroll.navigation(); this.scroll.driver = state.driver === 'preview' ? 'preview' : 'source'; this.scroll.setEnabled(state.syncEnabled);
    this.syncInput!.checked = this.scroll.enabled;
    this.state = { ...state, splitRatio: clamp(state.splitRatio, 0, 1) };
    this.applySplit(this.state.splitRatio); this.measure();
    const sourceY = clamp(state.sourceLine + clamp(state.sourceLineRatio, 0, 1), 0, this.parsed!.lineStarts.length) * this.lineHeight;
    this.write('source', sourceY); this.write('preview', this.map.resolve(state.preview, state.preview.id ? sourceY : undefined));
    this.source.scrollLeft = Math.max(0, state.sourceX); this.preview.scrollLeft = Math.max(0, state.previewX);
    if (this.scroll.enabled) this.synchronize();
    this.updateState(false); this.renderGutter();
  }
  capture(): ViewState { if (!this.disposed && this.source) { this.reconcileLayout(); this.updateState(false); } return { ...this.state, preview: { ...this.state.preview } }; }
  getOutline(): readonly OutlineItem[] { return this.parsed?.outline ?? []; }
  getCurrentHeadingId(): string | null { return this.currentHeading; }
  setSyncEnabled(enabled: boolean): void {
    if (!this.alive() || !this.source) return;
    this.reconcileLayout();
    this.scroll.setEnabled(enabled); this.syncInput!.checked = enabled;
    if (enabled) this.synchronize(); this.updateState(true);
  }
  async navigate(target: OutlineTarget): Promise<void> {
    this.check(); if (target.kind !== 'markdown' || !this.source || !this.preview) return;
    this.scroll.navigation(); const epoch = this.scroll.intentEpoch;
    const sourceY = clamp(target.sourceLine, 0, this.parsed!.lineStarts.length - 1) * this.lineHeight;
    const nextHeading = this.parsed!.headings.find(h => h.sourceLine > target.sourceLine)?.sourceLine ?? Infinity;
    const diagramId = this.parsed!.diagrams.find(d => d.id === target.blockId
      || d.sourceLine >= target.sourceLine && d.sourceLine < nextHeading)?.id;
    this.navigationTarget = { blockId: target.blockId, sourceY, epoch, diagramId };
    if (diagramId) this.diagramHandles.get(diagramId)?.prioritize?.();
    this.measure(); this.applyNavigation();
    this.updateState(true); this.renderGutter();
    await this.nextFrame(); this.check();
    if (epoch !== this.scroll.intentEpoch) return;
    this.measure(); this.applyNavigation(); this.updateState(true);
  }
  /** Images, fonts and M3 all share the same coalesced anchor-preserving remeasurement. */
  invalidateLayout(): void { if (this.alive()) { this.needMeasure = true; this.schedule(); } }

  dispose(): Promise<void> {
    if (this.disposal) return this.disposal;
    this.disposed = true;
    const cleanups = this.cleanup.splice(0);
    // Install the promise before abort listeners can re-enter disposal. Cleanups
    // keep their own targets until they finish; the adapter can drop its owners now.
    this.disposal = Promise.allSettled(cleanups.map(cleanup => Promise.resolve().then(cleanup))).then(() => Promise.allSettled([...this.pendingDisposals])).then(() => undefined);
    this.abort.abort(); this.parser?.dispose(); this.parser = undefined;
    this.navigationTarget = undefined;
    if (this.frame) cancelAnimationFrame(this.frame); this.frame = 0;
    this.root?.remove(); this.nodes.clear(); this.links.clear(); this.diagramHandles.clear();
    this.parsed = undefined; this.input = undefined; this.context = undefined;
    this.root = undefined; this.body = undefined; this.source = undefined; this.preview = undefined; this.content = undefined;
    this.sourceText = undefined; this.gutter = undefined; this.syncInput = undefined; this.divider = undefined;
    this.map = new BlockMap([], this.lineHeight, 0, 0); this.headingPositions = []; this.decodedNodes.clear();
    this.mountedNodes = 0; this.needMeasure = false; this.needSync = false; this.splitDragging = false;
    this.layoutSize = ''; this.publishedState = '';
    // Keep the small last ViewState for synchronous capture() after disposal.
    return this.disposal;
  }
  private operationId(): string { return `markdown:${this.context?.generation ?? 0}`; }
  private alive(): boolean { return !this.disposed && !this.abort.signal.aborted && !!this.context && !this.context.signal.aborted && this.context.documentId === this.input?.documentId; }
  private check(): void { if (!this.alive()) throw abortError(); }
  private async nextFrame(): Promise<void> {
    if (this.abort.signal.aborted) throw abortError();
    await new Promise<void>((resolve, reject) => {
      const signal = this.abort.signal;
      const abort = () => { cancelAnimationFrame(id); signal.removeEventListener('abort', abort); reject(abortError()); };
      const id = requestAnimationFrame(() => { signal.removeEventListener('abort', abort); resolve(); });
      signal.addEventListener('abort', abort, { once: true });
    });
  }
  private listen(target: EventTarget, type: string, listener: EventListener, options?: AddEventListenerOptions): void {
    const guarded: EventListener = event => { if (this.alive()) listener(event); };
    target.addEventListener(type, guarded, options); this.cleanup.push(() => target.removeEventListener(type, guarded, options));
  }
  private installEvents(): void {
    for (const pane of ['source', 'preview'] as const) {
      const node = this[pane]!;
      // Settle any previous reflow before the new input's default scroll action.
      // This makes new intent win without interpreting a browser-clamped old top.
      const intent = () => { this.navigationTarget = undefined; this.reconcileLayout(); this.scroll.intent(pane); };
      this.listen(node, 'wheel', intent, { passive: true }); this.listen(node, 'touchstart', intent, { passive: true });
      this.listen(node, 'pointerdown', intent, { passive: true });
      this.listen(node, 'keydown', event => { const e = event as KeyboardEvent; if (navigationKeys.has(e.key) && !e.altKey && !e.metaKey && !e.ctrlKey) intent(); });
      this.listen(node, 'scroll', () => {
        // scroll can precede ResizeObserver after the browser clamps its range.
        // Keep the last valid logical anchor until new geometry is installed.
        if (this.layoutSize !== this.sizeSignature()) this.needMeasure = true;
        else {
          if (this.scroll.onScroll(pane, node.scrollTop)) this.needSync = true;
          this.rememberPosition();
        }
        this.schedule();
      }, { passive: true });
    }
    this.listen(this.syncInput!, 'change', () => this.setSyncEnabled(this.syncInput!.checked));
    this.listen(this.content!, 'click', event => {
      const link = (event.target as Element).closest<HTMLElement>('a[data-ff-resource]'); if (!link) return;
      event.preventDefault(); const id = link.dataset.ffResource!;
      const ref = this.parsed!.resources.find(r => r.id === id);
      if (ref?.destination.startsWith('#')) {
        let slug: string; try { slug = decodeURIComponent(ref.destination.slice(1)); } catch { return; }
        const heading = this.parsed!.headings.find(h => h.slug === slug || h.id === slug);
        if (heading) void this.navigate({ kind: 'markdown', blockId: heading.id, sourceLine: heading.sourceLine }).catch(() => undefined);
      } else { const command = this.links.get(id); if (command) void Promise.resolve().then(() => this.options.resources?.activate(command, this.abort.signal)).catch(() => { if (this.alive()) this.diagnostic('LINK_FAILED', 'resource'); }); }
    });
    this.listen(this.content!, 'keydown', event => { const e = event as KeyboardEvent; if ((e.key === 'Enter' || e.key === ' ') && (e.target as Element).matches('a[data-ff-resource]')) { e.preventDefault(); (e.target as HTMLElement).click(); } });
    const divider = this.divider!;
    this.listen(divider, 'pointerdown', event => {
      const e = event as PointerEvent; if (e.button !== 0) return;
      e.preventDefault(); divider.setPointerCapture(e.pointerId); this.splitDragging = true;
    });
    this.listen(divider, 'pointermove', event => {
      if (!this.splitDragging) return;
      const e = event as PointerEvent; const rect = this.body!.getBoundingClientRect();
      this.applySplit((e.clientX - rect.left - 4) / Math.max(1, rect.width - 8)); this.invalidateLayout();
    });
    const end = () => { if (this.splitDragging) { this.splitDragging = false; this.updateState(true); } };
    this.listen(divider, 'pointerup', end); this.listen(divider, 'pointercancel', end); this.listen(divider, 'lostpointercapture', end);
    this.listen(divider, 'keydown', event => {
      const e = event as KeyboardEvent;
      const ratio = e.key === 'Home' ? 0 : e.key === 'End' ? 1 : e.key === 'ArrowLeft' ? this.state.splitRatio - 0.02 : e.key === 'ArrowRight' ? this.state.splitRatio + 0.02 : null;
      if (ratio === null) return; e.preventDefault(); this.applySplit(ratio); this.invalidateLayout(); this.updateState(true);
    });
  }
  private observe(): void {
    const observer = new ResizeObserver(() => this.invalidateLayout());
    observer.observe(this.root!); observer.observe(this.content!);
    for (const node of this.nodes.values()) observer.observe(node);
    this.cleanup.push(() => observer.disconnect());
    this.listen(this.content!, 'load', () => this.invalidateLayout(), { capture: true });
    this.listen(this.content!, 'error', () => this.invalidateLayout(), { capture: true });
    this.listen(window, 'resize', () => { this.applySplit(this.state.splitRatio); this.invalidateLayout(); });
    if (document.fonts) { this.listen(document.fonts, 'loadingdone', () => this.invalidateLayout()); void document.fonts.ready.then(() => { if (this.alive()) this.invalidateLayout(); }); }
  }
  private schedule(): void {
    if (this.frame || !this.alive()) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0; if (!this.alive()) return;
      this.reconcileLayout();
      if (this.needSync) { this.needSync = false; if (this.scroll.enabled) this.synchronize(); }
      this.renderGutter(); this.updateState(!this.splitDragging);
    });
  }
  private sizeSignature(): string {
    return `${this.content!.scrollHeight}:${this.content!.clientWidth}:${this.source!.scrollHeight}:${this.source!.clientHeight}:${this.preview!.scrollHeight}:${this.preview!.clientHeight}:${this.preview!.clientWidth}`;
  }
  private rememberPosition(): void { this.layoutAnchor.remember(this.map, this.source!.scrollTop, this.preview!.scrollTop); }
  private reconcileLayout(): void {
    if (!this.source || (!this.needMeasure && this.layoutSize === this.sizeSignature())) return;
    this.measure();
    if (this.applyNavigation()) { this.needSync = false; this.rememberPosition(); return; }
    // Resolve the cached logical reading position; current DOM coordinates may
    // already have been clamped to the new, shorter document's scroll range.
    const saved = this.layoutAnchor.resolve(this.map);
    if (saved) { this.write('source', saved.sourceY); this.write('preview', saved.previewY); }
    if (this.scroll.enabled) this.synchronize();
    this.needSync = false; this.rememberPosition();
  }
  private applySplit(ratio: number): void {
    if (!this.body) return;
    const available = Math.max(520, this.body.clientWidth - 8);
    const min = 260 / available; ratio = clamp(ratio, min, 1 - min);
    this.state = { ...this.state, splitRatio: ratio };
    this.body.style.gridTemplateColumns = `minmax(260px,${ratio}fr) 8px minmax(260px,${1 - ratio}fr)`;
    this.divider!.setAttribute('aria-valuemin', String(Math.round(min * 100)));
    this.divider!.setAttribute('aria-valuemax', String(Math.round((1 - min) * 100)));
    this.divider!.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
  }
  private top(node: HTMLElement): number { return node.getBoundingClientRect().top - this.content!.getBoundingClientRect().top; }
  private measure(): void {
    if (!this.parsed || !this.content || this.measuring) return; this.measuring = true;
    try {
      const contentTop = this.content.getBoundingClientRect().top;
      const edges = new Map<string, { top: number; bottom: number }>();
      for (const [id, node] of this.nodes) { const rect = node.getBoundingClientRect(); edges.set(id, { top: rect.top - contentTop, bottom: rect.bottom - contentTop }); }
      const blocks: MeasuredBlock[] = []; let bottom = 0;
      for (const b of this.parsed.blocks) {
        const start = edges.get(b.start.nodeId)?.[b.start.edge]; const end = edges.get(b.end.nodeId)?.[b.end.edge];
        if (start === undefined || end === undefined || end <= start) continue;
        const top = Math.max(bottom, start); const height = Math.max(0, end - top); bottom = top + height;
        blocks.push({ ...b, previewTop: top, previewHeight: height, measurementRevision: (this.map.blocks[0]?.measurementRevision ?? 0) + 1 });
      }
      this.map = new BlockMap(blocks, this.lineHeight, this.parsed.lineStarts.length * this.lineHeight, this.content.scrollHeight);
      this.headingPositions = this.parsed.headings.map(h => ({ id: h.id, source: h.sourceLine * this.lineHeight, preview: edges.get(h.id)?.top ?? this.map.sourceToPreview(h.sourceLine * this.lineHeight) }));
      this.layoutSize = this.sizeSignature(); this.needMeasure = false;
    } finally { this.measuring = false; }
  }
  private write(pane: Pane, y: number): void {
    const node = this[pane]!; const top = clamp(y, 0, Math.max(0, node.scrollHeight - node.clientHeight));
    this.scroll.write(pane, top); node.scrollTop = top;
  }
  private synchronize(): void {
    if (this.applyNavigation()) return;
    if (this.scroll.driver === 'source') this.write('preview', this.map.sourceToPreview(this.source!.scrollTop));
    else this.write('source', this.map.previewToSource(this.preview!.scrollTop));
  }
  private applyNavigation(): boolean {
    const target = this.navigationTarget;
    if (!target || target.epoch !== this.scroll.intentEpoch) return false;
    const node = this.nodes.get(target.blockId);
    // A source pane can clamp hundreds of lines before the requested EOF heading.
    // Keep the logical target for both panes; never infer its preview coordinate
    // from that clamped source position after async layout changes.
    this.write('source', target.sourceY);
    this.write('preview', node ? this.top(node) : this.map.sourceToPreview(target.sourceY));
    return true;
  }
  private readState(): MarkdownState {
    const sourceY = this.source!.scrollTop / this.lineHeight;
    return { kind: 'markdown', sourceLine: Math.floor(sourceY), sourceLineRatio: sourceY - Math.floor(sourceY), sourceX: this.source!.scrollLeft,
      preview: this.map.anchor(this.preview!.scrollTop), previewX: this.preview!.scrollLeft,
      driver: this.scroll.driver, syncEnabled: this.scroll.enabled, splitRatio: this.state.splitRatio };
  }
  private updateState(publish: boolean): void {
    if (!this.source || !this.alive()) return;
    this.reconcileLayout();
    const next = this.readState(); this.state = next;
    this.rememberPosition();
    const pane = this.scroll.driver; const y = this[pane]!.scrollTop + 1;
    let lo = 0; let hi = this.headingPositions.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (this.headingPositions[mid]![pane] <= y) lo = mid + 1; else hi = mid; }
    const current = this.headingPositions[lo - 1]?.id ?? null;
    if (current !== this.currentHeading) { this.currentHeading = current; this.options.onCurrentHeading?.(current); }
    const serialized = JSON.stringify(next);
    if (publish && this.alive() && serialized !== this.publishedState) { this.publishedState = serialized; this.context!.publish({ type: 'view', viewState: next }); }
  }
  private renderGutter(): void {
    if (!this.gutter || !this.source || !this.parsed) return;
    const start = Math.max(0, Math.floor(this.source.scrollTop / this.lineHeight) - 4);
    const end = Math.min(this.parsed.lineStarts.length, Math.ceil((this.source.scrollTop + this.source.clientHeight) / this.lineHeight) + 4);
    const fragment = this.gutter.ownerDocument.createDocumentFragment();
    for (let line = start; line < end; line++) { const node = this.gutter.ownerDocument.createElement('span'); node.textContent = String(line + 1); node.style.top = `${line * this.lineHeight - this.source.scrollTop}px`; fragment.append(node); }
    this.gutter.replaceChildren(fragment);
  }
  private own(cleanup: Cleanup): void { if (this.alive()) this.cleanup.push(cleanup); else { const pending = Promise.resolve().then(cleanup).catch(() => undefined); this.pendingDisposals.add(pending); void pending.finally(() => this.pendingDisposals.delete(pending)); } }
  private diagnostic(code: string, scope: 'resource' | 'diagram'): void { if (this.alive()) this.context!.publish({ type: 'diagnostic', error: readerError(code, this.operationId(), { scope, retryable: true }) }); }
  private reserve(id: string, count: number): boolean {
    if (!this.alive() || !Number.isSafeInteger(count) || count < 0) return false;
    let total = this.mountedNodes + count; for (const [key, n] of this.decodedNodes) if (key !== id) total += n;
    if (total > LIMITS.renderedNodes) return false;
    this.decodedNodes.set(id, count); return true;
  }
  private startResources(): void {
    const references = new Map(this.parsed!.resources.map(ref => [ref.id, ref]));
    for (const node of this.content!.querySelectorAll<HTMLElement>('[data-ff-resource]')) {
      const ref = references.get(node.dataset.ffResource!); if (!ref) continue;
      if (ref.kind === 'link') { node.tabIndex = 0; node.setAttribute('role', 'link'); if (ref.destination.startsWith('#')) continue; }
      const service = this.options.resources;
      if (!service || (ref.kind === 'image' && !isImageResourceCandidate(ref.destination))) { node.setAttribute('title', '本地资源服务尚未提供或资源地址不允许'); this.diagnostic('RESOURCE_UNAVAILABLE', 'resource'); continue; }
      void Promise.resolve().then(async () => {
        this.check();
        if (ref.kind === 'image') {
          const lease = await service.image(this.input!, ref.destination, this.abort.signal); this.own(() => lease.dispose()); this.check();
          if (!lease.url.startsWith('blob:') || !this.reserve(ref.id, lease.decodedNodes)) throw new Error('RESOURCE_LIMIT');
          (node as HTMLImageElement).src = lease.url;
        } else {
          const lease = await service.link(this.input!, ref.destination, this.abort.signal); this.own(() => lease.dispose()); this.check(); this.links.set(ref.id, lease.commandId);
        }
      }).catch(() => { if (this.alive()) { node.setAttribute('title', '资源未加载'); this.diagnostic('RESOURCE_FAILED', 'resource'); this.invalidateLayout(); } });
    }
  }
  private startDiagrams(): void {
    const service = this.options.diagrams; if (!service) return;
    for (const placeholder of this.parsed!.diagrams) {
      const element = this.nodes.get(placeholder.id); if (!element) continue;
      void Promise.resolve().then(async () => {
        this.check(); const handle = await service.attach(placeholder, element, {
          documentId: this.context!.documentId, generation: this.context!.generation, signal: this.abort.signal,
          layoutChanged: () => this.invalidateLayout(), reserveDecodedNodes: count => this.reserve(placeholder.id, count),
        });
        this.own(() => handle.dispose()); this.check(); this.diagramHandles.set(placeholder.id, handle);
        if (this.navigationTarget?.diagramId === placeholder.id) handle.prioritize?.();
        this.invalidateLayout();
      }).catch(() => this.diagnostic('DIAGRAM_FAILED', 'diagram'));
    }
  }
}

export function createMarkdownAdapter(options: MarkdownAdapterOptions = {}): MarkdownAdapter { return new MarkdownAdapter(options); }
