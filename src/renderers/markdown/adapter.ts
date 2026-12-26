import DOMPurify from 'dompurify';
import { defaultViewState, type Pane, type ViewState } from '../../domain/document';
import { assertDocumentSize, LIMITS } from '../../domain/limits';
import { readerError, ReaderFailure } from '../../domain/errors';
import type { OutlineItem, OutlineTarget } from '../../domain/outline';
import type { AuthorizedDocument, RenderContext, RendererAdapter, ResourceAuthority, SourceViewport, TextPreviewAdapter, TextPreviewInput } from '../contracts';
import { resourceAuthorityToken } from '../contracts';
import { paragraphPatch } from './paragraph-refresh';
import { BlockMap } from './block-map';
import { LayoutAnchor } from './layout-anchor';
import { MarkdownLayoutFailure } from './layout-budget';
import { abortError, clamp, type MeasuredBlock, type ParsedMarkdown } from './model';
import { ParagraphWindows } from './paragraph-window';
import { ScrollCoordinator } from './scroll';
import { isImageResourceCandidate, type MarkdownAdapterOptions, type MarkdownDiagramHandle } from './services';
import { createMarkdownWorkerParser } from './worker-client';
import '../../settings/theme.css';
import './markdown.css';
import './typography.css';
import 'katex/dist/katex.min.css';
import { interaction } from '../../ui/layout';
import type { PreviewStamp } from '../../formatters/contracts';
import type { PreviewSearchTarget } from '../../search/contracts';
import { createDomPreviewSearchTarget } from '../../search/dom-target';
import { I18nService } from '../../i18n/service';
import { canonicalParsed, copyDiagram, copyOutline, parseResultKey, type DiagramOutputs } from './parse-result-cache';
export { MarkdownParseResultCache } from './parse-result-cache';

type MarkdownState = Extract<ViewState, { kind: 'markdown' }>;
type Cleanup = () => void | Promise<void>;
const navigationKeys = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
const selectionName = 'qf-markdown-selection';

// WebKit scans even long paragraphs that already have spaces at every
// script boundary. Limit the shortcut to printable ASCII, basic Han and 、。
// Check the flattened text so boundaries across inline markup count too.
const safeAutospaceText = /^[\u0020-\u007e\u4e00-\u9fff\u3001\u3002]*$/u;
const autospaceBoundary = /[!-~][^\u0020-\u007e]|[^\u0020-\u007e][!-~]/u;
function canDisableAutomaticSpacing(paragraph: Element, repeated = false): boolean {
  const text = paragraph.textContent;
  return text !== null && (repeated || text.length >= 256) && safeAutospaceText.test(text) && !autospaceBoundary.test(text)
    && !paragraph.querySelector(':not(strong, em, a, del, s, mark, code)');
}

function sanitizeChunk(html: string): DocumentFragment {
  try {
    return DOMPurify.sanitize(html, {
      RETURN_DOM_FRAGMENT: true, ALLOW_DATA_ATTR: false,
      ADD_ATTR: ['data-qf-node', 'data-qf-resource', 'data-qf-diagram', 'data-qf-math'],
      FORBID_TAGS: ['style', 'script', 'iframe', 'svg', 'math', 'form', 'object', 'embed', 'link', 'meta', 'base'],
      FORBID_ATTR: ['href', 'src', 'srcset', 'style', 'id', 'name', 'action', 'formaction', 'poster', 'background'],
    });
  } finally { DOMPurify.removed.length = 0; }
}

export class MarkdownAdapter implements RendererAdapter, TextPreviewAdapter {
  private context?: RenderContext;
  private input?: ResourceAuthority;
  private sourceViewport?: SourceViewport;
  private previewOnly = false;
  private previewStamp?: PreviewStamp;
  private searchTarget?: PreviewSearchTarget;
  private interactive = true;
  private parsed?: ParsedMarkdown;
  private diagramOutputs?: DiagramOutputs;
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
  private selectionHighlight?: Highlight;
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
  private paragraphs?: ParagraphWindows;
  private readonly decodedNodes = new Map<string, number>();
  private splitDragging = false;
  private effectiveSplitRatio = 0.5;
  private navigationTarget?: { blockId: string; sourceLine: number; sourceY: number; epoch: number; diagramId?: string; smoothTop?: number };

  private readonly i18n: I18nService;
  constructor(private readonly options: MarkdownAdapterOptions = {}) {
    this.i18n = options.i18n ?? new I18nService({ languages: navigator.languages });
    this.cleanup.push(this.i18n.subscribe(() => this.refreshLabels()));
    if (!options.i18n) this.cleanup.push(() => this.i18n.dispose());
  }
  private refreshLabels(): void {
    if (!this.root || this.disposed) return;
    this.preview?.setAttribute('aria-label', this.i18n.message('quicklook.preview'));
    this.source?.setAttribute('aria-label', this.i18n.message('markdown.source'));
    this.divider?.setAttribute('aria-label', this.i18n.message('split.resize'));
    const title = this.root.querySelector<HTMLElement>('.qf-md-controls>span'); if (title) title.textContent = this.i18n.message('markdown.readonlySplit');
    const sync = this.root.querySelector<HTMLElement>('.qf-md-controls label>span'); if (sync) sync.textContent = this.i18n.message('preview.sync');
    for (const node of this.root.querySelectorAll<HTMLElement>('[data-qf-ui-title]')) node.title = this.i18n.message(node.dataset.qfUiTitle!);
    for (const node of this.root.querySelectorAll<HTMLElement>('.qf-md-diagram:not(.qf-diagram)>p')) node.textContent = this.i18n.message('diagram.pending');
  }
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
    await this.parse(bytes.buffer);
  }
  async prepareText(input: TextPreviewInput, context: RenderContext): Promise<void> {
    if (this.disposed) throw abortError();
    if (this.context) throw new Error('Markdown adapter is single-use');
    this.previewOnly = true; this.previewStamp = input.stamp; this.interactive = false; this.sourceViewport = input.sourceViewport;
    this.context = context; this.input = { documentId: input.snapshot.documentId, resourceScopeToken: input.resourceScopeToken };
    if (input.snapshot.kind !== 'markdown' || input.snapshot.documentId !== context.documentId) throw new ReaderFailure(readerError('READ_CONTRACT', this.operationId()));
    const cancel = () => { this.abort.abort(); void this.dispose(); };
    context.signal.addEventListener('abort', cancel, { once: true });
    this.cleanup.push(() => context.signal.removeEventListener('abort', cancel));
    this.check();
    const bytes = new TextEncoder().encode(input.snapshot.text);
    assertDocumentSize('markdown', bytes.byteLength, this.operationId());
    const key = parseResultKey(input.snapshot), cache = this.options.parseResultCache;
    const cached = key && cache?.lookupPreview(key, input.snapshot.text, this.abort.signal);
    this.check();
    if (cached) { this.parsed = cached.parsed; this.diagramOutputs = cached.outputs; return; }
    await this.parse(bytes.buffer);
    this.check();
    if (key && this.parsed) this.diagramOutputs = cache?.admitPreview(key, input.snapshot.text, this.parsed, this.abort.signal);
  }
  setInteractive(enabled: boolean): void {
    this.interactive = enabled;
    // The source editor owns its position; only react to later user input/layout.
    if (!enabled) { this.cancelNavigation(); this.searchTarget?.clear(); this.clearSelectionHighlight(); }
  }
  private async parse(bytes: ArrayBuffer): Promise<void> {
    this.parser = (this.options.createParser ?? createMarkdownWorkerParser)();
    try {
      const parsed = await this.parser.parse(bytes, { documentId: this.context!.documentId, generation: this.context!.generation }, this.abort.signal);
      this.check(); this.parsed = canonicalParsed(parsed, !this.options.createParser);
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
    const root = this.root = element('div', 'qf-md');
    let pre: HTMLPreElement | undefined;
    let content: HTMLElement;
    if (this.previewOnly) {
      root.classList.add('qf-md-preview-only');
      const preview = this.preview = element('section', 'qf-md-preview'); preview.tabIndex = 0;
      content = this.content = element('div', 'qf-md-preview-content'); preview.append(content); root.append(preview); container.append(root);
    } else {
      const controls = element('div', 'qf-md-controls');
      const titles = element('span', ''); titles.textContent = this.i18n.message('markdown.readonlySplit');
      const label = element('label', ''); const toggle = this.syncInput = element('input', ''); toggle.type = 'checkbox'; toggle.checked = true;
      const syncText = element('span', ''); syncText.textContent = this.i18n.message('preview.sync'); label.append(toggle, syncText); controls.append(titles, label);
      const body = this.body = element('div', 'qf-md-body');
      const sourceWrap = element('section', 'qf-md-source-wrap'); sourceWrap.setAttribute('aria-label', this.i18n.message('mode.source'));
      const source = this.source = element('div', 'qf-md-source'); source.tabIndex = 0; source.setAttribute('role', 'region');
      pre = this.sourceText = element('pre', ''); pre.textContent = this.parsed.text;
      pre.setAttribute('aria-readonly', 'true'); source.append(pre);
      const gutter = this.gutter = element('div', 'qf-md-gutter'); gutter.setAttribute('aria-hidden', 'true'); sourceWrap.append(source, gutter);
      const divider = this.divider = element('div', 'qf-md-divider'); divider.tabIndex = 0; divider.setAttribute('role', 'separator'); divider.setAttribute('aria-orientation', 'vertical');
      const preview = this.preview = element('section', 'qf-md-preview'); preview.tabIndex = 0;
      content = this.content = element('div', 'qf-md-preview-content'); preview.append(content);
      body.append(sourceWrap, divider, preview); root.append(controls, body); container.append(root);
    }
    // Every chunk is already URL-free; DOMPurify is a separate allowlist boundary.
    const math = new Map((this.parsed.math ?? []).map(expression => [expression.id, expression]));
    const prepareChunk = (html: string): DocumentFragment => {
      let fragment: DocumentFragment;
      try {
        fragment = sanitizeChunk(html);
        // Keep native table layout and scroll only its viewport, including for raw HTML.
        for (const table of fragment.querySelectorAll('table')) {
          const viewport = element('div', 'qf-md-table-scroll');
          table.replaceWith(viewport);
          viewport.append(table);
        }
        // Author HTML never receives this policy. Only the worker's KaTeX output
        // for an opaque parser-owned slot may retain math layout styles/MathML.
        for (const slot of fragment.querySelectorAll<HTMLElement>('[data-qf-math]')) {
          const expression = math.get(slot.dataset.qfMath!); if (!expression) continue;
          slot.append(DOMPurify.sanitize(expression.html, {
            RETURN_DOM_FRAGMENT: true, ALLOW_DATA_ATTR: false,
            FORBID_TAGS: ['style', 'script', 'iframe', 'form', 'object', 'embed', 'link', 'meta', 'base', 'img', 'image', 'a', 'foreignObject', 'animate', 'set'],
            FORBID_ATTR: ['href', 'xlink:href', 'src', 'srcset', 'id', 'name', 'action', 'formaction', 'poster', 'background'],
          }));
        }
      } finally { DOMPurify.removed.length = 0; }
      return fragment;
    };
    if (this.parsed.paragraphWindows) this.paragraphs = new ParagraphWindows(this.parsed.paragraphWindows);
    const staged = container.inert && (this.previewOnly || !!this.paragraphs);
    let initialWindows = staged && this.previewOnly ? this.paragraphs : undefined;
    let batch = 0, index = 0, frameStart = staged ? performance.now() : 0;
    for (const html of this.parsed.chunks) {
      const group = this.paragraphs?.at(index++);
      this.check();
      // Only byte-identical simple paragraphs can clone a previously
      // sanitized body. All first occurrences and ordinary chunks use the
      // complete table and math preparation path.
      const clone = group?.clone(html);
      const fragment = clone ?? prepareChunk(html);
      const walker = doc.createTreeWalker(fragment, 0xFFFFFFFF); let count = 0;
      while (walker.nextNode()) { count++; if (this.mountedNodes + count > LIMITS.renderedNodes) throw new ReaderFailure(readerError('TOO_MANY_NODES', this.operationId())); }
      this.mountedNodes += count;
      const paragraph = fragment.firstElementChild;
      // The template's spacing decision applies to every identical copy.
      // Even short text is worth checking once for a whole paragraph window.
      if (!clone && paragraph?.localName === 'p' && fragment.childElementCount === 1 && canDisableAutomaticSpacing(paragraph, !!group)) {
        paragraph.setAttribute('data-qf-spaced', '');
      }
      group?.register(paragraph as HTMLElement);
      if (batch + count < 600) {
        content.appendChild(fragment); batch += count;
        continue;
      }
      // Large lists/tables can span multiple batches. Preserve the node
      // budget even when the entire input is one top-level token.
      const stack: { parent: Node; children: Node[]; index: number }[] = [{ parent: content, children: Array.from(fragment.childNodes), index: 0 }];
      while (stack.length) {
        const current = stack.at(-1)!;
        const node = current.children[current.index++];
        if (!node) { stack.pop(); continue; }
        const children = Array.from(node.childNodes);
        if (children.length) node.textContent = '';
        current.parent.appendChild(node); batch++;
        if (children.length) stack.push({ parent: node, children, index: 0 });
        if (batch >= 600) {
          batch = 0;
          // Hidden, inert previews do not paint until commit. Yield a task for
          // each short batch, and wait for a frame after 8 ms or a large block.
          const shortBatch = staged && count < 600 && performance.now() - frameStart < 8;
          await this.nextFrame(shortBatch);
          this.check();
          if (staged && !shortBatch) frameStart = performance.now();
          // Set shared heights while only the first batch depends on them.
          // Full measurement below still handles late groups and width changes.
          if (initialWindows) {
            initialWindows.measure(content);
            initialWindows = undefined;
          }
        }
      }
    }
    for (const node of content.querySelectorAll<HTMLElement>('[data-qf-node]')) this.nodes.set(node.dataset.qfNode!, node);
    for (const h of this.parsed.headings) { const node = this.nodes.get(h.id); if (node) node.id = h.id; }
    if (pre) { this.lineHeight = Number.parseFloat(getComputedStyle(pre).lineHeight) || 20; pre.style.height = `${this.parsed.lineStarts.length * this.lineHeight}px`; }
    this.installEvents(); this.applySplit(this.state.splitRatio, false);
    this.measure(); this.updateState(false); this.check(); this.renderGutter();
    this.refreshLabels(); this.observe(); this.startResources(); this.check(); this.startDiagrams();
    const empty = !this.parsed.text.trim();
    this.context!.publish({ type: 'outline', outline: copyOutline(this.parsed.outline) });
    if (this.alive() && empty) this.context!.publish({ type: 'empty' });
  }

  tryRefresh(previous: TextPreviewAdapter, state: ViewState): readonly OutlineItem[] | undefined {
    if (!(previous instanceof MarkdownAdapter) || !previous.alive() || previous.interactive
      || !previous.previewOnly || !this.previewOnly || !previous.root || !previous.preview || !previous.content
      || !this.parsed || !previous.parsed || state.kind !== 'markdown' || this.root
      || previous.options.createParser || this.options.createParser || previous.sourceViewport !== this.sourceViewport
      || !previous.input || !this.input || previous.input.documentId !== this.input.documentId
      || !resourceAuthorityToken(this.input) || resourceAuthorityToken(previous.input) !== resourceAuthorityToken(this.input)) return;
    this.check();
    const patch = paragraphPatch(previous.content, previous.parsed, this.parsed, sanitizeChunk);
    if (!patch) return;
    const { current, replacement } = patch;
    if (canDisableAutomaticSpacing(replacement)) replacement.setAttribute('data-qf-spaced', '');
    const outline = this.getOutline();
    const { scrollTop, scrollLeft } = previous.preview;
    this.root = previous.root; this.preview = previous.preview; this.content = previous.content;
    this.mountedNodes = previous.mountedNodes;
    // Transfer only DOM. Rebuild the map, search target and listeners for this
    // run. The old run still owns the root if synchronous restoration fails.
    try {
      current.replaceWith(replacement);
      for (const node of this.content.querySelectorAll<HTMLElement>('[data-qf-node]')) this.nodes.set(node.dataset.qfNode!, node);
      this.restoreState(state);
      this.installEvents(); this.observe(); this.check();
    } catch (cause) {
      this.root = undefined;
      replacement.replaceWith(current);
      previous.preview.scrollTop = scrollTop; previous.preview.scrollLeft = scrollLeft;
      throw cause;
    }
    previous.root = undefined;
    return outline;
  }

  async restore(state: ViewState): Promise<void> { this.restoreState(state); }
  private restoreState(state: ViewState): void {
    this.check(); if (state.kind !== 'markdown' || !this.preview) return;
    this.cancelNavigation();
    this.scroll.navigation(); this.scroll.driver = state.driver === 'preview' ? 'preview' : 'source'; this.scroll.setEnabled(state.syncEnabled);
    if (this.syncInput) this.syncInput.checked = this.scroll.enabled;
    this.state = { ...state, splitRatio: clamp(state.splitRatio, 0, 1) };
    this.applySplit(this.state.splitRatio, false); this.measure();
    const sourceY = this.lineY(clamp(state.sourceLine + clamp(state.sourceLineRatio, 0, 1), 0, this.parsed!.lineStarts.length));
    this.write('source', sourceY); this.write('preview', this.map.resolve(state.preview, state.preview.id ? sourceY : undefined));
    if (this.source) this.source.scrollLeft = Math.max(0, state.sourceX); this.preview.scrollLeft = Math.max(0, state.previewX);
    if (this.scroll.enabled) this.synchronize();
    this.updateState(false); this.renderGutter();
  }
  capture(): ViewState { if (!this.disposed && this.preview) { this.reconcileLayout(); this.updateState(false); } return { ...this.state, preview: { ...this.state.preview } }; }
  getOutline(): readonly OutlineItem[] { return this.parsed ? copyOutline(this.parsed.outline) : []; }
  getSearchTarget(): PreviewSearchTarget | null {
    if (!this.alive() || !this.interactive || !this.content || !this.preview) return null;
    return this.searchTarget ??= createDomPreviewSearchTarget({ root: this.content,
      reflow: this.paragraphs && {
        preservesText: record => this.paragraphs?.rewraps(record) ?? false,
        beforeHighlight: (first, last) => {
          this.cancelNavigation();
          this.paragraphs?.pin(first, last, this.preview!);
        },
      },
      stamp: this.previewStamp ?? { documentId: this.context!.documentId, rendererGeneration: this.context!.generation, bufferRevision: 0, requestId: `md-${this.context!.generation}` },
      signal: this.abort.signal, isCurrent: () => this.alive() && this.interactive });
  }
  getCurrentHeadingId(): string | null { return this.currentHeading; }
  setSyncEnabled(enabled: boolean): void {
    if (!this.alive() || !this.preview) return;
    this.reconcileLayout();
    this.scroll.setEnabled(enabled); this.syncInput!.checked = enabled;
    if (enabled) this.synchronize(); this.updateState(true);
  }
  async navigate(target: OutlineTarget): Promise<void> {
    this.check(); if (target.kind !== 'markdown' || !this.preview || !this.interactive) return;
    this.scroll.navigation(); const epoch = this.scroll.intentEpoch;
    const sourceY = this.lineY(clamp(target.sourceLine, 0, this.parsed!.lineStarts.length - 1));
    const nextHeading = this.parsed!.headings.find(h => h.sourceLine > target.sourceLine)?.sourceLine ?? Infinity;
    const diagramId = this.parsed!.diagrams.find(d => d.id === target.blockId
      || d.sourceLine >= target.sourceLine && d.sourceLine < nextHeading)?.id;
    this.navigationTarget = { blockId: target.blockId, sourceLine: target.sourceLine, sourceY, epoch, diagramId };
    if (diagramId) this.diagramHandles.get(diagramId)?.prioritize?.();
    if (this.options.smoothNavigation && this.previewOnly && !this.sourceViewport) {
      // Measurements are already maintained by the layout observers. Rebuilding
      // the entire map twice for a click delays the first scrolling frame.
      if (this.needMeasure || this.layoutSize !== this.sizeSignature()) this.measure();
      this.applyNavigation(true);
      this.updateState(true);
      return;
    }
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
    this.clearSelectionHighlight();
    this.searchTarget?.clear(); this.searchTarget = undefined;
    this.disposed = true;
    const cleanups = this.cleanup.splice(0);
    // Install the promise before abort listeners can re-enter disposal. Cleanups
    // keep their own targets until they finish; the adapter can drop its owners now.
    this.disposal = Promise.allSettled(cleanups.map(cleanup => Promise.resolve().then(cleanup))).then(() => Promise.allSettled([...this.pendingDisposals])).then(() => undefined);
    this.abort.abort(); this.parser?.dispose(); this.parser = undefined;
    this.navigationTarget = undefined;
    if (this.frame) cancelAnimationFrame(this.frame); this.frame = 0;
    this.root?.remove(); this.nodes.clear(); this.links.clear(); this.diagramHandles.clear();
    this.parsed = undefined; this.diagramOutputs = undefined; this.input = undefined; this.context = undefined;
    this.root = undefined; this.body = undefined; this.source = undefined; this.preview = undefined; this.content = undefined;
    this.sourceViewport = undefined; this.sourceText = undefined; this.gutter = undefined; this.syncInput = undefined; this.divider = undefined;
    this.map = new BlockMap([], this.lineHeight, 0, 0); this.headingPositions = []; this.decodedNodes.clear();
    this.paragraphs = undefined; this.mountedNodes = 0; this.needMeasure = false; this.needSync = false; this.splitDragging = false;
    this.layoutSize = ''; this.publishedState = '';
    // Keep the small last ViewState for synchronous capture() after disposal.
    return this.disposal;
  }
  private sourceGeometry(): { scrollTop: number; scrollLeft: number; scrollHeight: number; clientHeight: number } {
    return this.sourceViewport?.geometry() ?? this.source ?? { scrollTop: this.state.sourceLine * this.lineHeight, scrollLeft: this.state.sourceX, scrollHeight: (this.parsed?.lineStarts.length ?? 1) * this.lineHeight, clientHeight: this.preview?.clientHeight ?? 0 };
  }
  private sourceVisible(): boolean { return !this.previewOnly || !!this.sourceViewport && this.sourceGeometry().clientHeight > 0; }
  private readingPane(): Pane {
    if (!this.sourceVisible()) return 'preview';
    if (!this.preview?.clientHeight) return 'source';
    return this.scroll.driver;
  }
  private lineY(line: number): number { return this.sourceViewport && this.sourceVisible() ? this.sourceViewport.lineToY(line) : line * this.lineHeight; }
  private operationId(): string { return `markdown:${this.context?.generation ?? 0}`; }
  private alive(): boolean { return !this.disposed && !this.abort.signal.aborted && !!this.context && !this.context.signal.aborted && this.context.documentId === this.input?.documentId; }
  private check(): void { if (!this.alive()) throw abortError(); }
  private async nextFrame(taskOnly = false): Promise<void> {
    if (this.abort.signal.aborted) throw abortError();
    await new Promise<void>((resolve, reject) => {
      const signal = this.abort.signal;
      // Quick Look prepares its view offscreen. WebKit suspends animation frames
      // until the host displays it, which happens only after mount completes.
      // Keep the frame budget when visible, but always make offscreen progress.
      let id: number | undefined, timer: ReturnType<typeof setTimeout> | undefined, channel: MessageChannel | undefined;
      const finish = (cancelled = false) => {
        if (id !== undefined) cancelAnimationFrame(id);
        clearTimeout(timer); channel?.port1.close(); channel?.port2.close(); signal.removeEventListener('abort', abort);
        if (cancelled) reject(abortError()); else resolve();
      };
      const abort = () => finish(true);
      signal.addEventListener('abort', abort, { once: true });
      if (taskOnly || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) {
        // Hidden WK views also throttle nested timers. MessageChannel yields a
        // task without depending on painting or the background timer budget.
        channel = new MessageChannel(); channel.port1.onmessage = () => finish(); channel.port2.postMessage(null);
      } else {
        id = requestAnimationFrame(() => finish()); timer = setTimeout(() => finish(), 32);
      }
    });
  }
  private listen(target: EventTarget, type: string, listener: EventListener, options?: AddEventListenerOptions): void {
    const guarded: EventListener = event => { if (this.alive()) listener(event); };
    target.addEventListener(type, guarded, options); this.cleanup.push(() => target.removeEventListener(type, guarded, options));
  }
  private clearSelectionHighlight(): void {
    if (!this.selectionHighlight) return;
    const registry = this.content!.ownerDocument.defaultView?.CSS?.highlights;
    // A replacement preview can already own the document-wide name.
    if (registry?.get(selectionName) === this.selectionHighlight) registry.delete(selectionName);
    this.selectionHighlight = undefined;
    this.content!.classList.remove(selectionName);
  }
  private paintSelection(): void {
    const content = this.content!, selection = content.ownerDocument.getSelection();
    if (!this.interactive || !selection || selection.isCollapsed || selection.rangeCount !== 1 ||
        !content.contains(selection.anchorNode) || !content.contains(selection.focusNode)) {
      this.clearSelectionHighlight();
      return;
    }
    // One range follows line wrapping even in long documents. Leave the real
    // selection intact for copying, keyboard extension and sharing.
    const win = content.ownerDocument.defaultView!;
    try {
      const highlight = new win.Highlight(selection.getRangeAt(0).cloneRange());
      win.CSS.highlights.set(selectionName, highlight);
      this.selectionHighlight = highlight;
      content.classList.add(selectionName);
    } catch {
      this.clearSelectionHighlight();
    }
  }
  private installEvents(): void {
    const content = this.content!, doc = content.ownerDocument;
    const win = doc.defaultView;
    if (win?.CSS?.highlights && typeof win.Highlight === 'function' && win.CSS.supports(`selector(::highlight(${selectionName}))`)) {
      this.listen(doc, 'selectionchange', () => this.paintSelection());
    }
    // WebKit and Chromium target body for document-wide Select All, including
    // native menu commands. Drag selections and editable fields target their own nodes.
    this.listen(doc, 'selectstart', event => {
      if (event.target !== doc.body || event.defaultPrevented || !this.interactive ||
          doc.querySelector('dialog[open]') || content.closest('[inert]') || !content.getClientRects().length) return;
      const selection = doc.getSelection();
      if (!selection) return;
      event.preventDefault();
      selection.selectAllChildren(this.sourceText && this.source?.contains(doc.activeElement) ? this.sourceText : content);
    });
    for (const pane of ['source', 'preview'] as const) {
      const node = this[pane]; if (!node) continue;
      // Settle any previous reflow before the new input's default scroll action.
      // This makes new intent win without interpreting a browser-clamped old top.
      const intent = () => { if (!this.interactive) return; this.cancelNavigation(); this.reconcileLayout(); this.scroll.intent(pane); };
      this.listen(node, 'wheel', intent, { passive: true }); this.listen(node, 'touchstart', intent, { passive: true });
      this.listen(node, 'pointerdown', intent, { passive: true });
      this.listen(node, 'keydown', event => { const e = event as KeyboardEvent; if (navigationKeys.has(e.key) && !e.altKey && !e.metaKey && !e.ctrlKey) intent(); });
      this.listen(node, 'scroll', () => {
        const target = this.navigationTarget;
        if (pane === 'preview' && target?.smoothTop !== undefined && Math.abs(node.scrollTop - target.smoothTop) <= 1) {
          target.smoothTop = undefined;
        }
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
    if (this.sourceViewport) this.cleanup.push(this.sourceViewport.subscribe(event => {
      if (!this.alive() || !this.interactive) return;
      if (event !== 'layout' && !this.sourceVisible()) return;
      if (event === 'intent') { this.cancelNavigation(); this.reconcileLayout(); this.scroll.intent('source'); }
      else if (event === 'layout') this.needMeasure = true;
      else if (this.scroll.onScroll('source', this.sourceGeometry().scrollTop)) this.needSync = true;
      this.schedule();
    }));
    if (this.syncInput) this.listen(this.syncInput, 'change', () => this.setSyncEnabled(this.syncInput!.checked));
    this.listen(this.content!, 'click', event => {
      const link = (event.target as Element).closest<HTMLElement>('a[data-qf-resource]'); if (!link) return;
      event.preventDefault(); const id = link.dataset.qfResource!;
      const ref = this.parsed!.resources.find(r => r.id === id);
      if (ref?.destination.startsWith('#')) {
        let slug: string; try { slug = decodeURIComponent(ref.destination.slice(1)); } catch { return; }
        const heading = this.parsed!.headings.find(h => h.slug === slug || h.id === slug);
        if (heading) void this.navigate({ kind: 'markdown', blockId: heading.id, sourceLine: heading.sourceLine }).catch(() => undefined);
      } else { const command = this.links.get(id); if (command) void Promise.resolve().then(() => this.options.resources?.activate(command, this.abort.signal)).catch(() => { if (this.alive()) this.diagnostic('LINK_FAILED', 'resource'); }); }
    });
    this.listen(this.content!, 'keydown', event => { const e = event as KeyboardEvent; if ((e.key === 'Enter' || e.key === ' ') && (e.target as Element).matches('a[data-qf-resource]')) { e.preventDefault(); (e.target as HTMLElement).click(); } });
    const divider = this.divider; if (!divider) return;
    let cancelDrag: (() => void) | undefined;
    this.cleanup.push(() => cancelDrag?.());
    this.listen(divider, 'pointerdown', event => {
      const e = event as PointerEvent; if (e.button !== 0) return;
      e.preventDefault(); cancelDrag?.();
      const original = this.state.splitRatio, id = e.pointerId;
      let pending = original, frame = 0;
      divider.setPointerCapture(id); this.splitDragging = true; interaction(true);
      const shield = document.createElement('div'); shield.className = 'resize-shield'; document.body.append(shield);
      const apply = () => { frame = 0; this.applySplit(pending); this.invalidateLayout(); };
      const move = (event: PointerEvent) => {
        if (event.pointerId !== id) return;
        const rect = this.body!.getBoundingClientRect(); pending = (event.clientX - rect.left - 0.5) / Math.max(1, rect.width - 1);
        if (!frame) frame = requestAnimationFrame(apply);
      };
      const finish = (cancel: boolean) => {
        if (frame) cancelAnimationFrame(frame);
        window.removeEventListener('pointermove', move, true); window.removeEventListener('pointerup', up, true); window.removeEventListener('pointercancel', abort, true);
        window.removeEventListener('keydown', escape, true); divider.removeEventListener('lostpointercapture', abort);
        cancelDrag = undefined; this.splitDragging = false;
        if (divider.hasPointerCapture(id)) divider.releasePointerCapture(id);
        shield.remove(); interaction(false);
        if (cancel) { this.state = { ...this.state, splitRatio: original }; this.applySplit(original, false); }
        else this.applySplit(pending);
        this.invalidateLayout(); this.updateState(true);
      };
      const up = (event: PointerEvent) => { if (event.pointerId === id) { move(event); finish(false); } };
      const abort = (event?: Event) => { if (!(event instanceof PointerEvent) || event.pointerId === id) finish(true); };
      const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); finish(true); } };
      cancelDrag = abort; window.addEventListener('pointermove', move, true); window.addEventListener('pointerup', up, true); window.addEventListener('pointercancel', abort, true);
      window.addEventListener('keydown', escape, true); divider.addEventListener('lostpointercapture', abort);
    });
    this.listen(divider, 'dblclick', () => { this.applySplit(0.5); this.invalidateLayout(); this.updateState(true); });
    this.listen(divider, 'keydown', event => {
      const e = event as KeyboardEvent; if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const ratio = e.key === 'Home' ? 0 : e.key === 'End' ? 1 : e.key === 'ArrowLeft' ? this.effectiveSplitRatio - 0.02 : e.key === 'ArrowRight' ? this.effectiveSplitRatio + 0.02 : null;
      if (ratio === null) return; e.preventDefault(); this.applySplit(ratio); this.invalidateLayout(); this.updateState(true);
    });
  }
  private observe(): void {
    const observer = new ResizeObserver(() => { this.applySplit(this.state.splitRatio, false); this.invalidateLayout(); });
    observer.observe(this.root!); observer.observe(this.content!);
    for (const node of this.nodes.values()) observer.observe(node);
    this.cleanup.push(() => observer.disconnect());
    this.listen(this.content!, 'load', () => this.invalidateLayout(), { capture: true });
    this.listen(this.content!, 'error', () => this.invalidateLayout(), { capture: true });
    this.listen(window, 'resize', () => { this.applySplit(this.state.splitRatio, false); this.invalidateLayout(); });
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
    return `${this.content!.scrollHeight}:${this.content!.clientWidth}:${this.sourceGeometry().scrollHeight}:${this.sourceGeometry().clientHeight}:${this.preview!.scrollHeight}:${this.preview!.clientHeight}:${this.preview!.clientWidth}`;
  }
  private rememberPosition(): void { this.layoutAnchor.remember(this.map, this.sourceGeometry().scrollTop, this.preview!.scrollTop); }
  private reconcileLayout(): void {
    if (!this.preview || (!this.needMeasure && this.layoutSize === this.sizeSignature())) return;
    const revealingPreview = this.previewOnly && !this.map.previewHeight && this.preview.clientHeight > 0;
    this.measure();
    this.scroll.driver = this.readingPane();
    if (this.applyNavigation()) { this.needSync = false; this.rememberPosition(); return; }
    // Resolve the cached logical reading position; current DOM coordinates may
    // already have been clamped to the new, shorter document's scroll range.
    const saved = this.layoutAnchor.resolve(this.map);
    // CodeMirror preserves its logical reading anchor while its virtual geometry
    // settles. Never replace that authoritative source position with old pixels.
    if (saved && this.previewOnly) {
      if (revealingPreview && this.scroll.enabled && !this.sourceVisible()) {
        // The old preview had no geometry. Map the last visible source line with the new layout.
        const line = this.state.sourceLine + this.state.sourceLineRatio;
        this.write('preview', line === 0 ? 0 : this.map.sourceToPreview(this.lineY(line)));
      } else if (this.scroll.driver === 'preview') this.write('preview', saved.previewY);
    } else if (saved) { this.write('source', saved.sourceY); this.write('preview', saved.previewY); }
    if (this.scroll.enabled) this.synchronize();
    this.needSync = false; this.rememberPosition();
  }
  private applySplit(ratio: number, remember = true): void {
    if (!this.body || this.previewOnly) return;
    const available = Math.max(520, this.body.getBoundingClientRect().width - 1);
    const min = 260 / available, effective = clamp(ratio, min, 1 - min);
    this.effectiveSplitRatio = effective;
    if (remember) this.state = { ...this.state, splitRatio: effective };
    // A fractional fr track exactly at its minimum can leave unused space in
    // WebKit. Measure the first track in CSS pixels; the last track fills the rest.
    this.body.style.gridTemplateColumns = `minmax(260px,${effective * available}px) 1px minmax(260px,1fr)`;
    this.divider!.setAttribute('aria-valuemin', String(Math.round(min * 100)));
    this.divider!.setAttribute('aria-valuemax', String(Math.round((1 - min) * 100)));
    this.divider!.setAttribute('aria-valuenow', String(Math.round(effective * 100)));
  }
  private top(node: HTMLElement): number { return node.getBoundingClientRect().top - this.content!.getBoundingClientRect().top; }
  private measure(): void {
    if (!this.parsed || !this.content || this.measuring) return; this.measuring = true;
    try {
      this.paragraphs?.measure(this.content);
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
      // Visibility is constant during this synchronous pass. Read it again on
      // each reflow, but keep CodeMirror's per-line heights when it is visible.
      const viewport = this.sourceViewport;
      const geometry = viewport?.geometry();
      const visible = geometry && geometry.clientHeight > 0;
      const sourceHeight = visible ? geometry.scrollHeight : this.parsed.lineStarts.length * this.lineHeight;
      const lineToY = viewport && visible ? (line: number) => viewport.lineToY(line) : (line: number) => line * this.lineHeight;
      this.map = new BlockMap(blocks, this.lineHeight, sourceHeight, this.content.scrollHeight, lineToY);
      this.headingPositions = this.parsed.headings.map(h => {
        const source = lineToY(h.sourceLine);
        return { id: h.id, source, preview: edges.get(h.id)?.top ?? this.map.sourceToPreview(source) };
      });
      this.layoutSize = this.sizeSignature(); this.needMeasure = false;
    } finally { this.measuring = false; }
  }
  private write(pane: Pane, y: number): void {
    if (pane === 'source' && this.previewOnly) {
      if (!this.interactive || !this.sourceViewport || !this.sourceVisible()) return;
      const geometry = this.sourceGeometry(), top = clamp(y, 0, Math.max(0, geometry.scrollHeight - geometry.clientHeight));
      this.scroll.write(pane, top); this.sourceViewport.scrollTo(top); return;
    }
    const node = this[pane]; if (!node) return;
    const top = clamp(y, 0, Math.max(0, node.scrollHeight - node.clientHeight));
    this.scroll.write(pane, top); node.scrollTop = top;
  }
  private synchronize(): void {
    if (this.previewOnly && (!this.interactive || !this.sourceViewport)) return;
    // Hidden CodeMirror has no usable pixel geometry. Its zero-height range
    // must never drive the visible preview or receive scroll synchronization.
    if (!this.sourceVisible() || !this.preview?.clientHeight) return;
    if (this.applyNavigation()) return;
    if (this.scroll.driver === 'source') this.write('preview', this.map.sourceToPreview(this.sourceGeometry().scrollTop));
    else this.write('source', this.map.previewToSource(this.preview!.scrollTop));
  }
  private cancelNavigation(): void {
    if (this.navigationTarget?.smoothTop !== undefined && this.preview) {
      // Stop the browser's animation at the current reading position so the
      // user's next wheel, touch, pointer or keyboard action takes over.
      this.preview.scrollTo({ top: this.preview.scrollTop, behavior: 'auto' });
    }
    this.navigationTarget = undefined;
  }
  private applyNavigation(smooth = false): boolean {
    const target = this.navigationTarget;
    if (!target || target.epoch !== this.scroll.intentEpoch) return false;
    const node = this.nodes.get(target.blockId);
    // A source pane can clamp hundreds of lines before the requested EOF heading.
    // Keep the logical target for both panes; never infer its preview coordinate
    // from that clamped source position after async layout changes.
    const sourceY = this.previewOnly ? this.lineY(target.sourceLine) : target.sourceY;
    this.write('source', sourceY);
    const previewY = node ? this.top(node) : this.map.sourceToPreview(sourceY);
    if (smooth || target.smoothTop !== undefined) {
      const preview = this.preview!;
      const top = clamp(previewY, 0, Math.max(0, preview.scrollHeight - preview.clientHeight));
      // Reflow may move the destination while scrolling. Retarget only if its
      // position changed, so observer callbacks never restart the same animation.
      if (target.smoothTop !== undefined && Math.abs(target.smoothTop - top) < 0.5) return true;
      target.smoothTop = undefined;
      if (Math.abs(preview.scrollTop - top) > 1 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        target.smoothTop = top;
        this.scroll.write('preview', top);
        preview.scrollTo({ top, behavior: 'smooth' });
      } else this.write('preview', top);
    } else this.write('preview', previewY);
    return true;
  }
  private readState(): MarkdownState {
    const sourceY = !this.sourceVisible() ? (this.scroll.enabled ? this.map.previewToSource(this.preview!.scrollTop) / this.lineHeight : this.state.sourceLine + this.state.sourceLineRatio)
      : this.sourceViewport ? this.sourceViewport.yToLine(this.sourceGeometry().scrollTop) : this.sourceGeometry().scrollTop / this.lineHeight;
    return { ...this.state, kind: 'markdown', sourceLine: Math.floor(sourceY), sourceLineRatio: sourceY - Math.floor(sourceY), sourceX: this.sourceVisible() ? this.sourceGeometry().scrollLeft : this.state.sourceX,
      preview: this.map.anchor(this.preview!.scrollTop), previewX: this.preview!.scrollLeft,
      driver: this.readingPane(), syncEnabled: this.scroll.enabled, splitRatio: this.state.splitRatio };
  }
  private updateState(publish: boolean): void {
    if (!this.preview || !this.alive()) return;
    this.reconcileLayout();
    this.paragraphs?.update(this.preview);
    const next = this.readState(); this.state = next;
    this.rememberPosition();
    const pane = this.readingPane(); const y = (pane === 'source' ? this.sourceGeometry().scrollTop : this.preview!.scrollTop) + 1;
    let lo = 0; let hi = this.headingPositions.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (this.headingPositions[mid]![pane] <= y) lo = mid + 1; else hi = mid; }
    const target = this.navigationTarget;
    // Keep an explicit destination selected when EOF clamps it below the top.
    let requested: string | undefined;
    if (target && target.epoch === this.scroll.intentEpoch) for (const heading of this.parsed!.headings) {
      if (heading.sourceLine > target.sourceLine) break;
      requested = heading.id;
    }
    const current = requested ?? this.headingPositions[Math.max(0, lo - 1)]?.id ?? null;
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
    for (const node of this.content!.querySelectorAll<HTMLElement>('[data-qf-resource]')) {
      const ref = references.get(node.dataset.qfResource!); if (!ref) continue;
      if (ref.kind === 'link') { node.tabIndex = 0; node.setAttribute('role', 'link'); if (ref.destination.startsWith('#')) continue; }
      const service = this.options.resources;
      if (!service || (ref.kind === 'image' && !isImageResourceCandidate(ref.destination))) { node.dataset.qfUiTitle = 'error.resource_unavailable'; node.title = this.i18n.message('error.resource_unavailable'); this.diagnostic('RESOURCE_UNAVAILABLE', 'resource'); continue; }
      void Promise.resolve().then(async () => {
        this.check();
        if (ref.kind === 'image') {
          const lease = await service.image(this.input!, ref.destination, this.abort.signal); this.own(() => lease.dispose()); this.check();
          if (!lease.url.startsWith('blob:') || !this.reserve(ref.id, lease.decodedNodes)) throw new Error('RESOURCE_LIMIT');
          (node as HTMLImageElement).src = lease.url;
        } else {
          const lease = await service.link(this.input!, ref.destination, this.abort.signal); this.own(() => lease.dispose()); this.check(); this.links.set(ref.id, lease.commandId);
        }
      }).catch(() => { if (this.alive()) { node.dataset.qfUiTitle = 'error.resource_failed'; node.title = this.i18n.message('error.resource_failed'); this.diagnostic('RESOURCE_FAILED', 'resource'); this.invalidateLayout(); } });
    }
  }
  private startDiagrams(): void {
    const service = this.options.diagrams; if (!service) return;
    const outputs = this.options.createParser ? undefined : this.diagramOutputs;
    for (const placeholder of this.parsed!.diagrams) {
      const element = this.nodes.get(placeholder.id); if (!element) continue;
      void Promise.resolve().then(async () => {
        this.check(); const handle = await service.attach(copyDiagram(placeholder), element, {
          documentId: this.context!.documentId, generation: this.context!.generation, signal: this.abort.signal, outputs,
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
