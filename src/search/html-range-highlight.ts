/** HTML painting never inserts nodes, attributes or style elements in the author document. */
export interface HtmlHighlightRect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
export interface HtmlHighlightGeometry {
  readonly mode: 'css' | 'rects'; readonly sequence: number;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly rects: readonly HtmlHighlightRect[];
}
export const HTML_HIGHLIGHT_LIMITS = Object.freeze({ rects: 200, dimension: 32_768 });

export class HtmlRangeHighlight {
  private range?: Range;
  private sheet?: CSSStyleSheet;
  private native?: { registry: HighlightRegistry; name: string };
  private mode: HtmlHighlightGeometry['mode'] = 'rects';
  private readonly lifetime = new AbortController();
  private readonly resize: ResizeObserver;
  private timer?: ReturnType<typeof setTimeout>;
  private sequence = 0;
  constructor(private readonly root: HTMLElement, private readonly report: (geometry: HtmlHighlightGeometry) => void) {
    const doc = root.ownerDocument, win = doc.defaultView!;
    const remeasure = () => {
      if (!this.range || this.timer !== undefined) return;
      // At most 30 geometry messages/second, including nested scroll and reflow.
      this.timer = setTimeout(() => { this.timer = undefined; if (this.range && !this.lifetime.signal.aborted) this.draw(); }, 34);
    };
    doc.addEventListener('scroll', remeasure, { capture: true, passive: true, signal: this.lifetime.signal });
    win.addEventListener('resize', remeasure, { signal: this.lifetime.signal });
    win.visualViewport?.addEventListener('resize', remeasure, { signal: this.lifetime.signal });
    win.visualViewport?.addEventListener('scroll', remeasure, { signal: this.lifetime.signal });
    this.resize = new ResizeObserver(remeasure); this.resize.observe(doc.documentElement);
    doc.fonts?.addEventListener('loadingdone', remeasure, { signal: this.lifetime.signal });
  }
  show(range: Range): boolean {
    this.clear(); this.range = range;
    const doc = this.root.ownerDocument, runtime = doc.defaultView as Window & typeof globalThis;
    try {
      if (runtime.CSS?.highlights && typeof runtime.Highlight === 'function' && typeof runtime.CSSStyleSheet === 'function' && 'adoptedStyleSheets' in doc) {
        const name = `ff-preview-find-${crypto.randomUUID()}`, sheet = new runtime.CSSStyleSheet();
        sheet.replaceSync(`::highlight(${name}) { background-color: #ffbd2780; }`);
        if (sheet.cssRules.length !== 1) throw new Error('CSS_HIGHLIGHT_STYLE_UNSUPPORTED');
        this.sheet = sheet; doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
        runtime.CSS.highlights.set(name, new runtime.Highlight(range)); this.native = { registry: runtime.CSS.highlights, name }; this.mode = 'css';
      }
    } catch { this.releaseNative(); this.mode = 'rects'; }
    const visible = this.draw(); if (!visible) this.clear(); return visible;
  }
  clear(): void {
    this.range = undefined; this.releaseNative(); this.mode = 'rects';
    if (this.timer !== undefined) clearTimeout(this.timer); this.timer = undefined;
    this.publish([]);
  }
  dispose(): void { this.clear(); this.lifetime.abort(); this.resize.disconnect(); }
  private releaseNative(): void {
    this.native?.registry.delete(this.native.name); this.native = undefined;
    if (this.sheet) { this.root.ownerDocument.adoptedStyleSheets = this.root.ownerDocument.adoptedStyleSheets.filter(sheet => sheet !== this.sheet); this.sheet = undefined; }
  }
  private publish(rects: readonly HtmlHighlightRect[]): void {
    const win = this.root.ownerDocument.defaultView!;
    this.report({ mode: this.mode, sequence: ++this.sequence, viewport: { width: Math.max(1, Math.min(HTML_HIGHLIGHT_LIMITS.dimension, win.innerWidth)), height: Math.max(1, Math.min(HTML_HIGHLIGHT_LIMITS.dimension, win.innerHeight)) }, rects });
  }
  private draw(): boolean {
    const range = this.range;
    if (!range || !range.startContainer.isConnected || !this.root.contains(range.startContainer)) { this.clear(); return false; }
    const win = this.root.ownerDocument.defaultView!, limit = HTML_HIGHLIGHT_LIMITS.dimension;
    const clip = { left: 0, top: 0, right: Math.min(limit, win.innerWidth), bottom: Math.min(limit, win.innerHeight) };
    // CSS transforms are already reflected in Range/client rects. Clip only actual
    // overflow ancestors; the authored body itself may be a transformed grid.
    for (let parent = range.startContainer.parentElement; parent; parent = parent.parentElement) {
      const style = win.getComputedStyle(parent), box = parent.getBoundingClientRect();
      if (/(hidden|clip|auto|scroll)/.test(style.overflowX)) { clip.left = Math.max(clip.left, box.left); clip.right = Math.min(clip.right, box.right); }
      if (/(hidden|clip|auto|scroll)/.test(style.overflowY)) { clip.top = Math.max(clip.top, box.top); clip.bottom = Math.min(clip.bottom, box.bottom); }
    }
    const rects: HtmlHighlightRect[] = [];
    for (const box of range.getClientRects()) {
      const x = Math.max(clip.left, box.left), y = Math.max(clip.top, box.top), right = Math.min(clip.right, box.right), bottom = Math.min(clip.bottom, box.bottom);
      if ([x, y, right, bottom].every(Number.isFinite) && right > x && bottom > y) rects.push({ x, y, width: right - x, height: bottom - y });
      if (rects.length >= HTML_HIGHLIGHT_LIMITS.rects) break;
    }
    this.publish(rects); return rects.length > 0;
  }
}
