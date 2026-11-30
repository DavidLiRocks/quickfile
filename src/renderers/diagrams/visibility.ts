export function diagramScrollRoot(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node && node !== element.ownerDocument.body; node = node.parentElement) {
    if (/(?:auto|scroll|hidden|clip)/.test(getComputedStyle(node).overflowY)) return node;
  }
  return null;
}
export function diagramVisibility(element: HTMLElement, root: HTMLElement | null): { visible: boolean; near: boolean; distance: number } {
  const win = element.ownerDocument.defaultView!;
  const rect = element.getBoundingClientRect();
  let top = 0, left = 0, right = win.innerWidth, bottom = win.innerHeight;
  // Include outer clipping ancestors as well as the nearest scrolling pane.
  for (let node = root; node; node = node.parentElement) {
    if (!/(?:auto|scroll|hidden|clip)/.test(getComputedStyle(node).overflowY + getComputedStyle(node).overflowX)) continue;
    const bounds = node.getBoundingClientRect();
    top = Math.max(top, bounds.top); bottom = Math.min(bottom, bounds.bottom);
    left = Math.max(left, bounds.left); right = Math.min(right, bounds.right);
  }
  const shown = rect.width > 0 && rect.height > 0 && bottom > top && right > left && getComputedStyle(element).visibility !== 'hidden';
  const horizontal = rect.right > left && rect.left < right;
  return {
    visible: shown && horizontal && rect.bottom > top && rect.top < bottom,
    near: shown && horizontal && rect.bottom > top - 256 && rect.top < bottom + 256,
    distance: Math.max(0, top - rect.bottom, rect.top - bottom),
  };
}

/** IntersectionObserver tracks geometry, not inherited CSS visibility. Host staging
 * can publish the same node without moving it, so also observe its ancestor chain.
 * Refreshing the chain and measuring are batched, with no continuous polling.
 */
export function observeDiagramVisibilityChanges(elements: () => Iterable<HTMLElement>, changed: () => void): { refresh(): void; dispose(): void } {
  let disposed = false, refreshQueued = false, frame = 0;
  const schedule = () => {
    if (disposed || frame) return;
    frame = requestAnimationFrame(() => { frame = 0; if (!disposed) changed(); });
  };
  const observer = new MutationObserver(records => {
    if (records.some(record => record.type === 'childList')) refresh();
    schedule();
  });
  const refresh = () => {
    if (disposed || refreshQueued) return;
    refreshQueued = true;
    queueMicrotask(() => {
      refreshQueued = false; if (disposed) return;
      observer.disconnect();
      const seen = new Set<HTMLElement>();
      for (const element of elements()) for (let ancestor: HTMLElement | null = element; ancestor; ancestor = ancestor.parentElement) {
        if (seen.has(ancestor)) break;
        seen.add(ancestor);
        observer.observe(ancestor, { attributes: true, attributeFilter: ['style', 'class', 'hidden', 'inert'], childList: true });
      }
      // Also handles publication/reparenting that happened before observation began.
      schedule();
    });
  };
  return {
    refresh,
    dispose() { disposed = true; observer.disconnect(); if (frame) cancelAnimationFrame(frame); frame = 0; },
  };
}
