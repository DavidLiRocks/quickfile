import { PDF_MAX_ZOOM as MAX_ZOOM, PDF_MIN_ZOOM as MIN_ZOOM, type PdfZoom } from '../../domain/document';
export { MAX_ZOOM, MIN_ZOOM, type PdfZoom };

/** Geometry is kept for every page; expensive layers are kept only in the window. */
export interface PageSize { readonly width: number; readonly height: number }
export interface PageAnchor { readonly page: number; readonly pageRatio: number }
export const PAGE_GAP = 16;
export const CSS_UNITS = 96 / 72;
export const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
export function normalizeZoom(zoom: PdfZoom): PdfZoom {
  return zoom.mode === 'fixed' ? { mode: 'fixed', value: clamp(zoom.value, MIN_ZOOM, MAX_ZOOM) }
    : { mode: zoom.mode === 'fit-page' ? 'fit-page' : 'fit-width' };
}
export function validPageInput(value: string, count: number): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const page = Number(value); return Number.isSafeInteger(page) && page >= 1 && page <= count ? page : null;
}

/** At 1000 pages, rebuilding this compact prefix array is cheaper and simpler than a tree. */
export class PageIndex {
  private sizes: PageSize[];
  private tops: number[] = [];
  private heights: number[] = [];
  private scales: number[] = [];
  private widths: number[] = [];
  private availableWidth = 1;
  private availableHeight = 1;
  private zoom: PdfZoom = { mode: 'fit-width' };
  totalHeight = 0;
  maxWidth = 0;
  constructor(readonly count: number, estimate: PageSize, private readonly outerPadding = PAGE_GAP) {
    if (!Number.isInteger(count) || count < 1 || count > 1000) throw new RangeError('PDF page count');
    this.assertSize(estimate); this.sizes = Array.from({ length: count }, () => ({ ...estimate })); this.rebuild();
  }
  layout(availableWidth: number, zoom: PdfZoom, availableHeight = availableWidth): void {
    this.availableHeight = Math.max(1, availableHeight);
    this.availableWidth = Math.max(1, availableWidth); this.zoom = normalizeZoom(zoom); this.rebuild();
  }
  measure(page: number, size: PageSize): boolean {
    this.assertSize(size); const i = this.offset(page); const previous = this.sizes[i];
    if (previous.width === size.width && previous.height === size.height) return false;
    this.sizes[i] = { ...size }; this.rebuild(); return true;
  }
  top(page: number): number { return this.tops[this.offset(page)]; }
  height(page: number): number { return this.heights[this.offset(page)]; }
  get fittedPageHeight(): number { return this.availableHeight + 2 * this.outerPadding; }
  width(page: number): number { return this.widths[this.offset(page)]; }
  scale(page: number): number { return this.scales[this.offset(page)]; }
  anchor(scrollTop: number): PageAnchor {
    let lo = 0, hi = this.count;
    // Scroll offsets can be rounded to whole CSS pixels by the WebView.
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (this.tops[mid] <= scrollTop + 0.75) lo = mid + 1; else hi = mid; }
    const i = Math.max(0, lo - 1);
    return { page: i + 1, pageRatio: clamp((scrollTop - this.tops[i]) / this.heights[i], 0, 1) };
  }
  position(anchor: PageAnchor): number {
    const page = Math.round(clamp(anchor.page, 1, this.count)); return this.top(page) + clamp(anchor.pageRatio, 0, 1) * this.height(page);
  }
  window(scrollTop: number, viewportHeight: number): PageWindow {
    const first = this.anchor(scrollTop).page;
    const last = this.anchor(scrollTop + Math.max(1, viewportHeight) - 0.01).page;
    return { first, last, start: Math.max(1, first - 2), end: Math.min(this.count, last + 2) };
  }
  private offset(page: number): number {
    if (!Number.isInteger(page) || page < 1 || page > this.count) throw new RangeError('PDF page'); return page - 1;
  }
  private assertSize(size: PageSize): void {
    if (![size.width, size.height].every(n => Number.isFinite(n) && n > 0)) throw new RangeError('PDF dimensions');
  }
  private rebuild(): void {
    let top = this.outerPadding; this.maxWidth = 0;
    // Each fitted page owns one viewport, including landscape and mixed-size pages.
    const slot = this.zoom.mode === 'fit-page' ? this.fittedPageHeight : 0;
    for (let i = 0; i < this.count; i++) {
      const scale = this.zoom.mode === 'fixed' ? this.zoom.value * CSS_UNITS
        : Math.min(this.availableWidth / this.sizes[i].width, slot ? this.availableHeight / this.sizes[i].height : Infinity);
      this.scales[i] = scale; this.widths[i] = this.sizes[i].width * scale; this.heights[i] = this.sizes[i].height * scale;
      this.tops[i] = slot ? i * slot + (slot - this.heights[i]) / 2 : top;
      top += this.heights[i] + PAGE_GAP; this.maxWidth = Math.max(this.maxWidth, this.widths[i]);
    }
    this.totalHeight = slot ? slot * this.count : top + this.outerPadding - PAGE_GAP;
  }
}

export interface PageWindow { readonly first: number; readonly last: number; readonly start: number; readonly end: number }
export function pagePriority(window: PageWindow, target = window.first): number[] {
  const pages = Array.from({ length: window.end - window.start + 1 }, (_, i) => i + window.start);
  return pages.sort((a, b) => Number(b >= window.first && b <= window.last) - Number(a >= window.first && a <= window.last)
    || Math.abs(a - target) - Math.abs(b - target) || a - b);
}
export function canvasSize(width: number, height: number, dpr: number): { width: number; height: number; scale: number } {
  if (![width, height].every(n => Number.isFinite(n) && n > 0)) throw new RangeError('PDF canvas dimensions');
  const scale = Math.min(clamp(dpr, 1, 2), Math.sqrt(8_000_000) / Math.sqrt(width) / Math.sqrt(height), 8192 / width, 8192 / height);
  // Flooring guarantees the allocation itself, including rounding, is within 8M pixels.
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)), scale };
}
const cancelled = () => new DOMException('PDF task cancelled', 'AbortError');
type Slot = { controller: AbortController; status: 'queued' | 'running' | 'ready' | 'failed'; error?: unknown;
  waiters: Array<{ resolve(): void; reject(error: unknown): void }> };

/** One render operation (including text and links) at a time, even during rapid eviction. */
export class PageScheduler {
  private slots = new Map<number, Slot>();
  private order: number[] = [];
  private active?: Promise<void>;
  private disposed = false;
  constructor(private readonly render: (page: number, signal: AbortSignal) => Promise<void>, private readonly release: (page: number) => void) {}
  update(window: PageWindow, target?: number): void {
    if (this.disposed) return;
    this.order = pagePriority(window, target);
    const keep = new Set(this.order);
    for (const [page, slot] of this.slots) if (!keep.has(page)) { this.evict(page, slot); }
    for (const page of this.order) if (!this.slots.has(page)) this.slots.set(page, { controller: new AbortController(), status: 'queued', waiters: [] });
    this.pump();
  }
  waitFor(page: number): Promise<void> {
    const slot = this.slots.get(page);
    if (!slot) return Promise.reject(cancelled());
    if (slot.status === 'ready') return Promise.resolve();
    if (slot.status === 'failed') return Promise.reject(slot.error);
    return new Promise((resolve, reject) => slot.waiters.push({ resolve, reject }));
  }
  invalidate(pages: Iterable<number> = this.slots.keys()): void {
    for (const page of pages) {
      const slot = this.slots.get(page);
      if (slot) this.evict(page, slot);
    }
  }
  /** Cancel all pending RPCs on a fatal worker failure. Keep the readable pages until replacement. */
  stopPending(): void {
    this.disposed = true;
    for (const [page, slot] of this.slots) if (slot.status !== 'ready') this.evict(page, slot);
  }
  dispose(): Promise<void> { this.disposed = true; this.invalidate(); return this.active ?? Promise.resolve(); }
  get retainedPages(): readonly number[] { return [...this.slots.keys()]; }
  private evict(page: number, slot: Slot): void {
    this.slots.delete(page); slot.controller.abort(); this.release(page);
    for (const waiter of slot.waiters.splice(0)) waiter.reject(cancelled());
  }
  private pump(): void {
    if (this.active || this.disposed) return;
    const page = this.order.find(p => this.slots.get(p)?.status === 'queued');
    if (page === undefined) return;
    const slot = this.slots.get(page)!; slot.status = 'running';
    this.active = Promise.resolve().then(() => {
      slot.controller.signal.throwIfAborted(); return this.render(page, slot.controller.signal);
    }).then(() => {
      slot.controller.signal.throwIfAborted(); slot.status = 'ready';
      for (const waiter of slot.waiters.splice(0)) waiter.resolve();
    }).catch(error => {
      // Only eviction can be retried by waitForPage. Retrying an AbortError
      // cached on a live failed slot would starve timers in a microtask loop.
      slot.status = 'failed';
      slot.error = !slot.controller.signal.aborted && error instanceof Error && error.name === 'AbortError'
        ? new Error('PDF_PAGE_INTERRUPTED', { cause: error }) : error;
      for (const waiter of slot.waiters.splice(0)) waiter.reject(slot.error);
    }).finally(() => { this.active = undefined; this.pump(); });
  }
}
