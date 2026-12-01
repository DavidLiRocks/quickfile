import type { DiagramPlaceholder } from '../markdown/model';
import type { MarkdownDiagramHandle, MarkdownDiagramService } from '../markdown/services';
import type { DiagramInput, DiagramOutput, EngineId } from './contracts';
import { validateInput } from './contracts';
import { DiagramCache, diagramCacheKey, type DiagramTheme } from './cache';
import { FrameEngine, renderDot } from './frame-engine';
import { prepareDiagramOutput } from './output';
import { DiagramQueue, type DiagramTask } from './queue';
import { resolveDiagram, type DiagramRoute } from './registry';
import { DiagramViewer, type DiagramState } from './viewer';
import { diagramScrollRoot, diagramVisibility, observeDiagramVisibilityChanges } from './visibility';
import './diagram.css';
import { readerError, type ReaderError } from '../../domain/errors';

type AttachContext = Parameters<MarkdownDiagramService['attach']>[2];
type Frame = Pick<FrameEngine, 'render' | 'dispose'>;
export interface DiagramServiceEvent {
  documentId: string; generation: number; blockId: string; attempt: number; state: DiagramState;
  engine: DiagramRoute['engine']; cacheHit?: boolean; parseMs?: number; layoutMs?: number; svgNodes?: number;
}
/** Snapshot of the exact cleaned SVG whose budgeted image has decoded and been
 * committed to this block. No DOM, URL, source capability or mutable model escapes.
 */
export interface DiagramCommittedOutput {
  readonly phase: 'committed';
  readonly documentId: string;
  readonly generation: number;
  readonly blockId: string;
  readonly attempt: number;
  readonly engine: EngineId;
  readonly theme: DiagramTheme;
  readonly svg: string;
  readonly width: number;
  readonly height: number;
  readonly decodedWidth: number;
  readonly decodedHeight: number;
  readonly svgNodes: number;
  readonly diagramType: string;
  readonly cacheHit: boolean;
}
export interface MarkdownDiagramServiceOptions {
  onDiagnostic?: (error: ReaderError) => void;
  theme?: DiagramTheme | 'system';
  /** Lower budgets are useful on constrained hosts. Values above 16 MiB are clamped. */
  cacheBytes?: number;
  /** Engine seams for deterministic lifecycle tests; production uses the existing M0 engines. */
  createFrameEngine?: (container: HTMLElement) => Frame;
  renderDot?: (source: string, signal: AbortSignal) => Promise<DiagramOutput>;
  onEvent?: (event: Readonly<DiagramServiceEvent>) => void;
  /** Optional synchronous read-only observation, after decode/commit and final
   * budget acceptance. Covers cache hits; never called for stale/cancelled work.
   * The service stores no observation history. Callers own and clear any copies
   * using their document lifecycle; callback exceptions cannot break reading.
   */
  onOutput?: (output: DiagramCommittedOutput) => void;
}
export interface MarkdownDiagramServiceController extends MarkdownDiagramService {
  attach(placeholder: DiagramPlaceholder, element: HTMLElement, context: AttachContext): MarkdownDiagramHandle;
  /** Generations use RendererHost's monotonically increasing activation counter. */
  setTheme(theme: DiagramTheme | 'system'): void;
  dispose(): void;
  snapshot(): Readonly<{ blocks: number; active: number; pending: number; images: number; decodedNodes: number; estimatedPixels: number; cacheBytes: number; cacheEntries: number }>;
}
interface Lease { url: string; image: HTMLImageElement; nodes: number; pixels: number }
interface Block {
  placeholder: DiagramPlaceholder; element: HTMLElement; context: AttachContext; route: DiagramRoute;
  viewer: DiagramViewer; root: HTMLElement | null; group: VisibilityGroup;
  attempt: number; order: number; state: DiagramState; visible: boolean; near: boolean; distance: number; navigation: boolean;
  key: string; lease?: Lease; modalNodes: number; disposed: boolean; capacityFallback: boolean; abortListener: () => void;
}
interface VisibilityGroup { blocks: Set<Block>; visible?: IntersectionObserver; near?: IntersectionObserver; refreshAncestors?: () => void; cleanup?: () => void }
const names = { mermaid: 'Mermaid', dot: 'DOT', flow: 'Flow', sequence: 'Sequence' };

class MarkdownDiagrams implements MarkdownDiagramServiceController {
  private readonly blocks = new Map<HTMLElement, Block>();
  private readonly groups = new Map<HTMLElement | null, VisibilityGroup>();
  private readonly cache: DiagramCache;
  private readonly queue = new DiagramQueue(() => this.reconcile());
  private readonly media = matchMedia('(prefers-color-scheme: dark)');
  private readonly cleanups: (() => void)[] = [];
  private themeSetting: DiagramTheme | 'system';
  private theme: DiagramTheme;
  private generation = -1;
  private documentId?: string;
  private order = 0;
  private frame?: Frame;
  private measurement?: HTMLElement;
  private disposed = false;
  private reconcileScheduled = false;

  constructor(private readonly options: MarkdownDiagramServiceOptions) {
    this.cache = new DiagramCache(options.cacheBytes);
    this.themeSetting = options.theme ?? 'system'; this.theme = this.currentTheme();
    const mediaChanged = () => { if (this.themeSetting === 'system') this.updateTheme(); };
    this.media.addEventListener('change', mediaChanged); this.cleanups.push(() => this.media.removeEventListener('change', mediaChanged));
    const visibilityChanged = () => {
      this.queue.setPaused(document.visibilityState === 'hidden');
      if (document.visibilityState === 'hidden') {
        for (const block of this.blocks.values()) {
          if (block.state === 'rendering') { this.invalidate(block); this.state(block, 'pending', '回到前台后渲染图表'); }
          this.release(block);
        }
        this.disposeFrame();
      } else { for (const block of this.blocks.values()) this.measure(block); }
      this.reconcile();
    };
    document.addEventListener('visibilitychange', visibilityChanged);
    this.cleanups.push(() => document.removeEventListener('visibilitychange', visibilityChanged));
    this.queue.setPaused(document.visibilityState === 'hidden');
  }

  attach(placeholder: DiagramPlaceholder, element: HTMLElement, context: AttachContext): MarkdownDiagramHandle {
    // A stale attachment cannot invalidate a newer document, even if called late by a host.
    if (this.disposed || context.signal.aborted || !Number.isSafeInteger(context.generation) || context.generation < 0
      || context.generation < this.generation || (context.generation === this.generation && context.documentId !== this.documentId)) {
      return { dispose() {} };
    }
    if (context.generation > this.generation) {
      for (const block of [...this.blocks.values()]) this.disposeBlock(block);
      this.disposeFrame(); this.generation = context.generation; this.documentId = context.documentId;
    }
    const previous = this.blocks.get(element); if (previous) this.disposeBlock(previous);
    const route = resolveDiagram(placeholder.language, placeholder.source);
    const root = diagramScrollRoot(element); const group = this.visibilityGroup(root);
    const block = { placeholder: { ...placeholder }, element, context, route, root, group,
      attempt: 0, order: this.order++, state: 'pending', visible: false, near: false, distance: Infinity,
      navigation: false, key: '', modalNodes: 0, disposed: false, capacityFallback: false, abortListener: () => this.disposeBlock(block),
    } as Block;
    const label = `${route.engine ? names[route.engine] : route.language || '代码'} 图表（第 ${placeholder.sourceLine + 1} 行）`;
    block.viewer = new DiagramViewer(element, {
      label, source: placeholder.source,
      sourceChanged: showing => {
        if (!this.alive(block)) return;
        this.invalidate(block); this.release(block);
        if (!route.engine) this.state(block, 'unsupported', route.reason);
        else this.state(block, 'pending', showing ? '原始图表源码' : '等待渲染图表');
        this.reconcile();
      },
      retry: () => {
        if (!this.alive(block)) return;
        this.invalidate(block); this.release(block); block.viewer.showDiagram(); block.navigation = true;
        if (!route.engine) this.state(block, 'unsupported', route.reason);
        else this.state(block, 'pending', '等待重试图表');
        this.reconcile();
      },
      layoutChanged: () => { if (this.alive(block)) context.layoutChanged(); },
      reserveModal: nodes => {
        if (!this.alive(block)) return nodes === 0;
        if (!this.reserve(block, block.lease?.nodes ?? 0, nodes)) return false;
        block.modalNodes = nodes; return true;
      },
      modalClosed: () => { if (this.alive(block)) this.sweepResources(); },
    });
    block.viewer.setTheme(this.theme); block.key = this.taskKey(block);
    this.blocks.set(element, block); group.blocks.add(block); group.refreshAncestors?.();
    context.signal.addEventListener('abort', block.abortListener, { once: true });
    this.measure(block); group.visible?.observe(element); group.near?.observe(element);
    if (!this.reserve(block, 0)) this.budgetFallback(block);
    else if (!route.engine) this.state(block, 'unsupported', route.reason);
    else this.state(block, 'pending', '进入可见区域后渲染图表');
    this.reconcile();
    return {
      dispose: () => this.disposeBlock(block),
      prioritize: () => {
        if (!this.alive(block)) return;
        if (block.state === 'pending' && !block.viewer.showingSource) block.navigation = true;
        this.measure(block); this.reconcile();
      },
    };
  }

  setTheme(theme: DiagramTheme | 'system'): void { if (!this.disposed) { this.themeSetting = theme; this.updateTheme(); } }
  snapshot(): ReturnType<MarkdownDiagramServiceController['snapshot']> {
    const queue = this.queue.snapshot(), cache = this.cache.snapshot();
    const leases = [...this.blocks.values()].flatMap(block => block.lease ? [block.lease] : []);
    return { blocks: this.blocks.size, active: queue.active, pending: queue.pending, images: leases.length,
      decodedNodes: leases.reduce((n, lease) => n + lease.nodes, 0), estimatedPixels: leases.reduce((n, lease) => n + lease.pixels, 0),
      cacheBytes: cache.bytes, cacheEntries: cache.entries };
  }
  dispose(): void {
    if (this.disposed) return; this.disposed = true;
    this.queue.dispose(); for (const block of [...this.blocks.values()]) this.disposeBlock(block);
    this.disposeFrame(); this.cache.clear(); this.cleanups.splice(0).forEach(cleanup => cleanup());
  }

  private currentTheme(): DiagramTheme { return this.themeSetting === 'system' ? this.media.matches ? 'dark' : 'light' : this.themeSetting; }
  private updateTheme(): void {
    const theme = this.currentTheme(); if (theme === this.theme) return; this.theme = theme;
    for (const block of this.blocks.values()) {
      block.viewer.setTheme(theme);
      if (!block.route.engine || block.capacityFallback) { block.context.layoutChanged(); continue; }
      this.invalidate(block); this.release(block);
      this.state(block, 'pending', block.viewer.showingSource ? '原始图表源码' : '主题已更新，等待渲染图表');
    }
    this.reconcile();
  }
  private alive(block: Block, attempt = block.attempt): boolean {
    return !this.disposed && !block.disposed && !block.context.signal.aborted && this.blocks.get(block.element) === block
      && block.context.documentId === this.documentId && block.context.generation === this.generation && block.attempt === attempt;
  }
  private taskKey(block: Block): string { return JSON.stringify([block.context.documentId, block.context.generation, block.placeholder.id, block.order, block.attempt]); }
  private invalidate(block: Block): void {
    this.queue.cancel(block.key); block.attempt++; block.key = this.taskKey(block); block.navigation = false;
    if (block.route.engine) block.state = 'pending';
  }
  private state(block: Block, state: DiagramState, message: string, metrics: Partial<DiagramServiceEvent> = {}): void {
    if (!this.alive(block)) return;
    block.state = state; block.viewer.setState(state, message);
    // Chrome, source text, and decoded SVG nodes all share M2's document budget.
    if (!this.reserve(block, block.lease?.nodes ?? 0)) { this.budgetFallback(block); return; }
    this.emit(block, metrics);
  }
  private emit(block: Block, metrics: Partial<DiagramServiceEvent> = {}): void {
    // Observability cannot break document reading or the serial pipeline.
    try { this.options.onEvent?.(Object.freeze({ ...metrics, documentId: block.context.documentId, generation: block.context.generation,
      blockId: block.placeholder.id, attempt: block.attempt, engine: block.route.engine, state: block.state })); } catch { /* host telemetry */ }
  }
  private reserve(block: Block, svgNodes: number, modalNodes = block.modalNodes): boolean {
    return block.context.reserveDecodedNodes(svgNodes + (block.viewer?.nodeCount ?? 0) + modalNodes);
  }
  private budgetFallback(block: Block): void {
    // If even the controls cannot fit, use the placeholder's existing single text node.
    this.queue.cancel(block.key); block.attempt++; block.key = this.taskKey(block);
    this.release(block); block.state = 'error'; block.capacityFallback = true; block.viewer.dispose();
    block.element.textContent = `${block.route.language}：文档节点数量超出限制。\n${block.placeholder.source}`;
    block.context.reserveDecodedNodes(0); block.context.layoutChanged(); this.emit(block);
  }
  private reconcile(): void {
    // M2 attaches all placeholders in one batch. Scan that batch once, avoiding
    // quadratic work while still returning each handle synchronously.
    if (this.disposed || this.reconcileScheduled) return;
    this.reconcileScheduled = true;
    queueMicrotask(() => { this.reconcileScheduled = false; if (!this.disposed) this.refreshWindow(); });
  }
  private refreshWindow(): void {
    const candidates: DiagramTask[] = [];
    for (const block of this.blocks.values()) {
      if (!this.alive(block) || !block.route.engine || block.capacityFallback || block.state !== 'pending' || block.viewer.showingSource
        || (!block.visible && !block.navigation)) continue;
      const attempt = block.attempt;
      candidates.push({ key: block.key, priority: block.navigation ? 0 : 1, order: block.order,
        run: signal => this.run(block, attempt, signal) });
    }
    this.queue.reconcile(candidates);
  }
  private async run(block: Block, attempt: number, signal: AbortSignal): Promise<void> {
    const current = () => this.alive(block, attempt) && !signal.aborted;
    if (!current() || !block.route.engine || block.capacityFallback || block.state !== 'pending'
      || block.viewer.showingSource || (!block.visible && !block.navigation) || isBackground()) return;
    const engine = block.route.engine; const theme = this.theme;
    block.navigation = false; this.state(block, 'rendering', '正在渲染图表…');
    try {
      // Reuse the engine's input contract before hashing; model validation remains in M0.
      validateInput(block.placeholder.source);
      const key = await diagramCacheKey(engine, block.placeholder.source, theme);
      if (!current()) return;
      let value = this.cache.get(key); const cacheHit = !!value;
      let output: DiagramOutput | undefined;
      if (!value) {
        output = engine === 'dot'
          ? await (this.options.renderDot ?? renderDot)(block.placeholder.source, signal)
          : await this.renderFrame({ engine, source: block.placeholder.source }, signal);
        if (!current()) return;
        value = prepareDiagramOutput(output);
        if (!current()) return;
        this.cache.set(key, value);
      }
      if (!current()) return;
      this.measure(block);
      if ((!block.near && !block.visible) || document.visibilityState === 'hidden') {
        this.state(block, 'pending', '进入可见区域后显示图表'); return;
      }
      // Reserve SVG decoded complexity BEFORE minting/attaching an image.
      if (!this.reserve(block, value.nodes + 2)) throw new Error('DIAGRAM_DOCUMENT_NODE_LIMIT');
      const image = block.element.ownerDocument.createElement('img'); image.decoding = 'async';
      const url = URL.createObjectURL(new Blob([value.svg], { type: 'image/svg+xml' }));
      const lease: Lease = { url, image, nodes: value.nodes, pixels: value.width * value.height }; block.lease = lease;
      image.src = url;
      await decodeImage(image, signal);
      if (!current() || block.lease !== lease) { if (block.lease === lease) this.release(block); return; }
      lease.pixels = image.naturalWidth * image.naturalHeight;
      block.viewer.setImage(image);
      const warning = value.warnings.length ? `；${value.warnings.join('；').slice(0, 500)}` : '';
      this.state(block, 'ready', `图表已就绪${warning}`, { cacheHit, svgNodes: value.nodes, parseMs: output?.parseMs, layoutMs: output?.layoutMs });
      // Host callbacks during state/layout notification may synchronously dispose,
      // cancel or switch generation. Recheck after those callbacks, at commit.
      if (this.options.onOutput && current() && this.isCommitted(block, lease)) {
        try {
          this.options.onOutput(Object.freeze({ phase: 'committed', documentId: block.context.documentId,
            generation: block.context.generation, blockId: block.placeholder.id, attempt,
            engine, theme, svg: value.svg, width: value.width, height: value.height,
            decodedWidth: image.naturalWidth, decodedHeight: image.naturalHeight,
            svgNodes: value.nodes, diagramType: value.diagramType, cacheHit }));
        } catch { /* read-only observation must not change the render outcome */ }
      }
      this.sweepResources();
    } catch (error) {
      if (!current()) return;
      this.release(block);
      const message = error instanceof Error ? error.message : String(error);
      const unsupported = /DIAGRAM_UNSUPPORTED/.test(message);
      this.state(block, unsupported ? 'unsupported' : 'error', diagramErrorMessage(message));
      try {
        const code = /\b(?:DIAGRAM_[A-Z_]+|DOT_HARD_TIMEOUT|SVG_[A-Z_]+)\b/.exec(message)?.[0] ?? 'DIAGRAM_PARSE_FAILED';
        this.options.onDiagnostic?.(readerError(code, `diagram-${block.placeholder.id}`, { scope: 'diagram', retryable: true,
          detail: { resourceLabel: `${block.route.language} 图表（源文第 ${block.placeholder.sourceLine + 1} 行）`, resourceReason: diagramErrorMessage(message) } }));
      } catch { /* Diagnostic presentation cannot change the rendering outcome. */ }
    }
  }
  private async renderFrame(input: DiagramInput, signal: AbortSignal): Promise<DiagramOutput> {
    signal.throwIfAborted();
    if (!this.measurement) {
      this.measurement = document.createElement('div'); this.measurement.className = 'ff-diagram-measurement';
      this.measurement.setAttribute('aria-hidden', 'true'); this.measurement.inert = true; document.body.append(this.measurement);
    }
    const frame = this.frame ??= (this.options.createFrameEngine ?? (container => new FrameEngine(container)))(this.measurement);
    const abort = () => { if (this.frame === frame) this.disposeFrame(); else frame.dispose(); };
    signal.addEventListener('abort', abort, { once: true });
    try { return await frame.render(input); }
    catch (error) {
      // A watchdog cannot prove the DOM engine stopped; discard that frame before reuse.
      if (signal.aborted || /WATCHDOG|TIMEOUT|ENGINE_BUSY/.test(String(error))) abort();
      throw error;
    } finally { signal.removeEventListener('abort', abort); }
  }
  private disposeFrame(): void { this.frame?.dispose(); this.frame = undefined; this.measurement?.remove(); this.measurement = undefined; }
  private isCommitted(block: Block, lease: Lease): boolean {
    return block.state === 'ready' && block.lease === lease && lease.image.isConnected;
  }
  private release(block: Block): void {
    const lease = block.lease; block.lease = undefined;
    if (lease) {
      block.viewer.removeImage(this.alive(block)); lease.image.removeAttribute('src'); URL.revokeObjectURL(lease.url);
      if (block.state === 'ready') { block.state = 'pending'; if (this.alive(block)) block.viewer.setState('pending', '进入可见区域后显示图表'); }
    }
    if (this.alive(block)) this.reserve(block, 0);
  }
  private measure(block: Block): void { Object.assign(block, diagramVisibility(block.element, block.root)); }
  private sweepResources(): void {
    // Keep all visible images and at most two neighboring decoded images.
    const neighbors = [...this.blocks.values()].filter(block => block.lease && !block.visible && block.near)
      .sort((a, b) => a.distance - b.distance).slice(0, 2);
    const keep = new Set(neighbors);
    for (const block of this.blocks.values()) if (block.lease && !block.visible && !keep.has(block) && !block.viewer.modalOpen) {
      // Revoking an image during decode is cancellation, not a syntax/engine failure.
      const decoding = block.state === 'rendering';
      if (decoding) this.invalidate(block);
      this.release(block);
      if (decoding) this.state(block, 'pending', '进入可见区域后显示图表');
    }
  }
  private visibilityGroup(root: HTMLElement | null): VisibilityGroup {
    const previous = this.groups.get(root); if (previous) return previous;
    const group: VisibilityGroup = { blocks: new Set() }; this.groups.set(root, group);
    const changed = () => {
      for (const block of group.blocks) this.measure(block);
      this.sweepResources(); this.reconcile();
    };
    const ancestors = observeDiagramVisibilityChanges(() => [...group.blocks].map(block => block.element), changed);
    group.refreshAncestors = ancestors.refresh; group.cleanup = ancestors.dispose;
    if (typeof IntersectionObserver !== 'undefined') {
      group.visible = new IntersectionObserver(changed, { root, threshold: 0 });
      group.near = new IntersectionObserver(changed, { root, rootMargin: '256px 0px', threshold: 0 });
    } else {
      let frame = 0;
      const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; changed(); }); };
      (root ?? window).addEventListener('scroll', schedule, { passive: true }); window.addEventListener('resize', schedule);
      group.cleanup = () => { ancestors.dispose(); if (frame) cancelAnimationFrame(frame); (root ?? window).removeEventListener('scroll', schedule); window.removeEventListener('resize', schedule); };
    }
    return group;
  }
  private disposeBlock(block: Block): void {
    if (block.disposed) return;
    block.disposed = true; this.queue.cancel(block.key); block.attempt++;
    this.release(block); block.viewer.dispose(); block.context.reserveDecodedNodes(0);
    block.context.signal.removeEventListener('abort', block.abortListener);
    block.group.visible?.unobserve(block.element); block.group.near?.unobserve(block.element); block.group.blocks.delete(block);
    if (!block.group.blocks.size) {
      block.group.visible?.disconnect(); block.group.near?.disconnect(); block.group.cleanup?.(); this.groups.delete(block.root);
    } else block.group.refreshAncestors?.();
    if (this.blocks.get(block.element) === block) this.blocks.delete(block.element);
    if (!this.blocks.size) this.disposeFrame();
    this.reconcile();
  }
}

async function decodeImage(image: HTMLImageElement, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const abort = () => { image.removeAttribute('src'); cleanup(); reject(new DOMException('Diagram cancelled', 'AbortError')); };
    const cleanup = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    void image.decode().then(() => { cleanup(); if (image.naturalWidth > 0 && image.naturalHeight > 0) resolve(); else reject(new Error('SVG_DECODE_FAILED')); }, error => { cleanup(); reject(error); });
  });
}

// Read afresh across async boundaries; the mutable browser property must not be
// narrowed to a constant visible/hidden state for the rest of a render attempt.
function isBackground(): boolean { return document.visibilityState === 'hidden'; }

function diagramErrorMessage(message: string): string {
  if (/DIAGRAM_INPUT_LIMIT/.test(message)) return '图表定义超出 32 KiB 或 1000 行限制；请缩小图表后重试。';
  if (/DIAGRAM_MODEL_LIMIT/.test(message)) return '图表模型超出 200 个条目或 400 条关系限制。';
  if (/DOCUMENT_NODE_LIMIT/.test(message)) return '图表超出文档的解码节点预算。';
  if (/SVG_(?:BYTE|NODE)_LIMIT/.test(message)) return '图表输出超出 2 MiB 或 10,000 个 SVG 节点限制。';
  if (/DIAGRAM_UNSUPPORTED/.test(message)) return '当前版本未支持此图表类型。';
  if (/DIAGRAM_ACTIVE_CONTENT|DIAGRAM_CONFIG_REJECTED/.test(message)) return '图表包含不允许的链接、回调、资源或配置。';
  if (/DOT_HARD_TIMEOUT/.test(message)) return 'DOT 布局超过 3 秒，计算任务已终止；可重试。';
  if (/WATCHDOG/.test(message)) return '图表布局未及时完成，测量环境已清理；可重试。';
  return `图表未能渲染；可检查源码后重试。${message ? `（${message.slice(0, 180)}）` : ''}`;
}

/** One controller per RendererHost. attach returns synchronously; layouts are deferred. */
export function createMarkdownDiagramService(options: MarkdownDiagramServiceOptions = {}): MarkdownDiagramServiceController {
  return new MarkdownDiagrams(options);
}
