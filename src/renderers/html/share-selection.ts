export const selectionBudget = 64 * 1024;
export const frameSelectionEvent = 'qf-static-html-selection';

export interface FrameSelection {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly text: string | null;
  readonly tooLarge: boolean;
}
export interface FrameSelectionEvent {
  readonly frame: HTMLIFrameElement;
  readonly selection: FrameSelection | null;
  readonly key?: 'Tab' | 'Escape';
}

export function observeStaticSelection(post: (payload: Record<string, unknown>) => void): (enabled: boolean) => void {
  let sequence = 0, timer: ReturnType<typeof setTimeout> | undefined;
  let previous: string | undefined;
  const textEncoder = new TextEncoder();
  function read(): FrameSelection | null {
    const selection = document.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed || !document.body.contains(selection.anchorNode) ||
        !document.body.contains(selection.focusNode)) return null;
    const focus = selection.focusNode instanceof Element ? selection.focusNode : selection.focusNode?.parentElement;
    const anchor = selection.anchorNode instanceof Element ? selection.anchorNode : selection.anchorNode?.parentElement;
    if ([focus, anchor].some(node => node?.closest('input,textarea,select,button,[contenteditable=true]'))) return null;
    const edge = document.createRange();
    edge.setStart(selection.focusNode!, selection.focusOffset);
    const visible = (rect: DOMRect) => rect.height > 0 && rect.right >= 0 && rect.left <= innerWidth && rect.bottom > 0 && rect.top < innerHeight;
    const caret = edge.getBoundingClientRect(), range = selection.getRangeAt(0);
    const rects = visible(caret) ? [] : [...range.getClientRects()].filter(visible);
    const rect = visible(caret) ? caret : range.startContainer === selection.focusNode &&
      range.startOffset === selection.focusOffset ? rects[0] : rects.at(-1);
    if (!rect) return null;
    const text = selection.toString();
    if (!text) return null;
    const tooLarge = text.length > selectionBudget || textEncoder.encode(text).length > selectionBudget;
    return { left: Math.max(0, rect.left), top: Math.max(0, rect.top),
      right: Math.min(innerWidth, rect.right), bottom: Math.min(innerHeight, rect.bottom), text: tooLarge ? null : text, tooLarge };
  }
  function report(key?: 'Tab' | 'Escape'): boolean {
    clearTimeout(timer); timer = undefined;
    const selection = read(), current = JSON.stringify(selection);
    if (key && !selection) return false;
    if (current !== previous || key) {
      previous = current;
      post({ sequence: ++sequence, selection, ...(key ? { key } : {}) });
    }
    return true;
  }
  const schedule = () => { timer ??= setTimeout(() => report(), 150); };
  const keydown = (event: KeyboardEvent) => {
    if (!event.isTrusted || event.isComposing || event.keyCode === 229 || event.shiftKey ||
        event.altKey || event.metaKey || event.ctrlKey || event.defaultPrevented) return;
    if ((event.key === 'Tab' || event.key === 'Escape') && report(event.key)) {
      event.preventDefault();
      if (event.key === 'Escape') document.getSelection()?.removeAllRanges();
    }
  };
  let events: AbortController | undefined;
  function setEnabled(enabled: boolean) {
    if (enabled === !!events) return;
    if (!enabled) {
      events?.abort();
      events = undefined;
      clearTimeout(timer);
      timer = undefined;
      previous = undefined;
      return;
    }
    events = new AbortController();
    const { signal } = events;
    document.addEventListener('selectionchange', schedule, { signal });
    window.addEventListener('scroll', schedule, { capture: true, passive: true, signal });
    window.addEventListener('resize', schedule, { signal });
    window.addEventListener('keydown', keydown, { signal });
  }
  window.addEventListener('pagehide', () => setEnabled(false), { once: true });
  return setEnabled;
}
