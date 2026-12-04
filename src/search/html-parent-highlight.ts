import type { HtmlHighlightGeometry } from './html-range-highlight';

/** A fallback overlay belongs exclusively to the application, outside the opaque frame. */
export class HtmlParentHighlight {
  private layer?: HTMLElement;
  private geometry?: HtmlHighlightGeometry;
  private readonly resize: ResizeObserver;
  private readonly lifetime = new AbortController();
  private tick = 0;
  constructor(private readonly frame: HTMLIFrameElement, private readonly isCurrent: () => boolean) {
    const doc = frame.ownerDocument, win = doc.defaultView!;
    const redraw = () => { if (!this.geometry || this.tick) return; this.tick = win.requestAnimationFrame(() => { this.tick = 0; this.draw(); }); };
    doc.addEventListener('scroll', redraw, { capture: true, passive: true, signal: this.lifetime.signal });
    win.addEventListener('resize', redraw, { signal: this.lifetime.signal });
    this.resize = new ResizeObserver(redraw); this.resize.observe(frame);
  }
  show(geometry: HtmlHighlightGeometry): void {
    this.geometry = geometry;
    if (geometry.mode === 'css' || !geometry.rects.length) { this.layer?.remove(); this.layer = undefined; return; }
    this.draw();
  }
  clear(): void { this.geometry = undefined; this.layer?.remove(); this.layer = undefined; }
  dispose(): void { this.clear(); this.lifetime.abort(); this.resize.disconnect(); if (this.tick) this.frame.ownerDocument.defaultView!.cancelAnimationFrame(this.tick); this.tick = 0; }
  private draw(): void {
    const geometry = this.geometry, frame = this.frame, doc = frame.ownerDocument, win = doc.defaultView!;
    if (!geometry || geometry.mode !== 'rects' || !frame.isConnected || !this.isCurrent() || !frame.offsetWidth || !frame.offsetHeight) { this.clear(); return; }
    const box = frame.getBoundingClientRect(), sx = box.width / frame.offsetWidth, sy = box.height / frame.offsetHeight;
    const originX = box.left + frame.clientLeft * sx, originY = box.top + frame.clientTop * sy;
    const width = frame.clientWidth * sx, height = frame.clientHeight * sy;
    const clip = { left: Math.max(0, originX), top: Math.max(0, originY), right: Math.min(win.innerWidth, originX + width), bottom: Math.min(win.innerHeight, originY + height) };
    for (let parent = frame.parentElement; parent; parent = parent.parentElement) {
      const style = win.getComputedStyle(parent), bounds = parent.getBoundingClientRect();
      if (/(hidden|clip|auto|scroll)/.test(style.overflowX)) { clip.left = Math.max(clip.left, bounds.left); clip.right = Math.min(clip.right, bounds.right); }
      if (/(hidden|clip|auto|scroll)/.test(style.overflowY)) { clip.top = Math.max(clip.top, bounds.top); clip.bottom = Math.min(clip.bottom, bounds.bottom); }
    }
    const layer = this.layer ??= doc.createElement('div'); layer.dataset.qfHtmlSearchOverlay = 'true'; layer.setAttribute('aria-hidden', 'true');
    layer.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483000!important;overflow:hidden!important';
    const nodes = doc.createDocumentFragment();
    for (const rect of geometry.rects) {
      const left = Math.max(clip.left, originX + rect.x * width / geometry.viewport.width), top = Math.max(clip.top, originY + rect.y * height / geometry.viewport.height);
      const right = Math.min(clip.right, originX + (rect.x + rect.width) * width / geometry.viewport.width), bottom = Math.min(clip.bottom, originY + (rect.y + rect.height) * height / geometry.viewport.height);
      if (right <= left || bottom <= top) continue;
      const node = doc.createElement('span'); node.style.cssText = `all:initial!important;position:absolute!important;pointer-events:none!important;left:${left}px!important;top:${top}px!important;width:${right - left}px!important;height:${bottom - top}px!important;background:#ffbd2780!important;outline:1px solid #b66b00!important;border-radius:2px!important`;
      nodes.append(node);
    }
    layer.replaceChildren(nodes); if (!layer.isConnected) doc.body.append(layer);
  }
}
