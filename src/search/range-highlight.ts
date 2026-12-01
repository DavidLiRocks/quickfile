/** Application-owned rects keep author text nodes and PDF.js text spans unchanged. */
export class RangeHighlight {
  private layer?: HTMLElement;
  private range?: Range;
  private readonly lifetime = new AbortController();
  private readonly resize: ResizeObserver;
  private frame = 0;
  constructor(private readonly root: HTMLElement) {
    const doc = root.ownerDocument, win = doc.defaultView!;
    const redraw = () => {
      if (!this.range || this.frame) return;
      this.frame = win.requestAnimationFrame(() => { this.frame = 0; this.draw(); });
    };
    doc.addEventListener('scroll', redraw, { capture: true, passive: true, signal: this.lifetime.signal });
    win.addEventListener('resize', redraw, { signal: this.lifetime.signal });
    this.resize = new ResizeObserver(redraw); this.resize.observe(root);
  }
  show(range: Range): boolean {
    this.clear(); this.range = range;
    const doc = this.root.ownerDocument;
    const layer = this.layer = doc.createElement('div'); layer.dataset.ffSearchOverlay = 'true'; layer.setAttribute('aria-hidden', 'true');
    layer.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483000!important;overflow:hidden!important;transition:none!important';
    doc.body.append(layer); return this.draw();
  }
  clear(): void { this.range = undefined; this.layer?.remove(); this.layer = undefined; }
  dispose(): void {
    this.clear(); this.lifetime.abort(); this.resize.disconnect();
    if (this.frame) this.root.ownerDocument.defaultView!.cancelAnimationFrame(this.frame); this.frame = 0;
  }
  private draw(): boolean {
    if (!this.range || !this.layer || !this.root.isConnected || !this.range.startContainer.isConnected || !this.root.contains(this.range.startContainer)) { this.clear(); return false; }
    const doc = this.root.ownerDocument;
    const bounds = this.root.getBoundingClientRect();
    const clip = { left: Math.max(0, bounds.left), top: Math.max(0, bounds.top), right: Math.min(doc.defaultView!.innerWidth, bounds.right), bottom: Math.min(doc.defaultView!.innerHeight, bounds.bottom) };
    for (let ancestor = this.root.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const style = doc.defaultView!.getComputedStyle(ancestor), box = ancestor.getBoundingClientRect();
      if (/(hidden|clip|auto|scroll)/.test(style.overflowX)) { clip.left = Math.max(clip.left, box.left); clip.right = Math.min(clip.right, box.right); }
      if (/(hidden|clip|auto|scroll)/.test(style.overflowY)) { clip.top = Math.max(clip.top, box.top); clip.bottom = Math.min(clip.bottom, box.bottom); }
    }
    const fragments = doc.createDocumentFragment(); let count = 0;
    for (const rect of this.range.getClientRects()) {
      const left = Math.max(rect.left, clip.left, 0), top = Math.max(rect.top, clip.top, 0);
      const right = Math.min(rect.right, clip.right, doc.defaultView!.innerWidth), bottom = Math.min(rect.bottom, clip.bottom, doc.defaultView!.innerHeight);
      if (right <= left || bottom <= top) continue;
      const node = doc.createElement('span'); node.style.cssText = `all:initial!important;position:absolute!important;pointer-events:none!important;left:${left}px!important;top:${top}px!important;width:${right - left}px!important;height:${bottom - top}px!important;background:#ffbd2780!important;outline:1px solid #b66b00!important;border-radius:2px!important;transition:none!important`;
      fragments.append(node); if (++count >= 200) break;
    }
    this.layer.replaceChildren(fragments); return count > 0;
  }
}

export function revealRange(range: Range, root: HTMLElement): void {
  const element = range.startContainer.parentElement;
  element?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  // A long block can span many screens; use the actual match rect after revealing its parent.
  for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
    const win = root.ownerDocument.defaultView!, style = win.getComputedStyle(ancestor);
    if (/(auto|scroll)/.test(style.overflowY) && ancestor.scrollHeight > ancestor.clientHeight) {
      const rect = range.getBoundingClientRect(), box = ancestor.getBoundingClientRect();
      if (rect.top < box.top || rect.bottom > box.bottom) ancestor.scrollTop += rect.top - box.top - ancestor.clientHeight / 2;
    }
    if (ancestor === root) break;
  }
  const win = root.ownerDocument.defaultView!, rect = range.getBoundingClientRect();
  if ((root.ownerDocument.scrollingElement?.scrollHeight ?? 0) > win.innerHeight && (rect.top < 0 || rect.bottom > win.innerHeight)) win.scrollBy({ top: rect.top - win.innerHeight / 2, behavior: 'instant' });
}
