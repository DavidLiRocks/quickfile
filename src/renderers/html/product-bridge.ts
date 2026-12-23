import { validHtmlEnvelope, type HtmlFrameEnvelope } from './product-protocol';
import { observeStaticSelection } from './share-selection';
import { observePresentation } from './slide-navigation';
import { LIMITS } from '../../domain/limits';
import { preventWebViewMenu } from '../../shared/context-menu';
export interface BridgeConfig { token: string; generation: number; shareSelection?: boolean }
/** Only the bundled application runner calls this inside the opaque frame. */
export function runHtmlBridge(config: BridgeConfig, validate: typeof validHtmlEnvelope): void {
  const post = (type: HtmlFrameEnvelope['type'], payload: Record<string, unknown>, requestId?: string) =>
    parent.postMessage({ version: 1, sessionToken: config.token, generation: config.generation, type, payload, ...(requestId ? { requestId } : {}) }, '*');
  const clamp = (n: number) => Math.max(0, Math.min(1, n));
  const anchors = [...document.querySelectorAll<HTMLElement>('[data-qf-anchor]')];
  const byId = new Map(anchors.map(element => [element.dataset.qfAnchor!, element]));
  const visible = (element: Element) => {
    // Do this before geometry reads: measuring skipped details descendants can
    // force expensive layout and may expose cached, non-painted rectangles.
    for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
      if (ancestor !== element && ancestor.tagName === 'DETAILS' && !(ancestor as HTMLDetailsElement).open) {
        const summary = [...ancestor.children].find(child => child.tagName === 'SUMMARY');
        if (!summary?.contains(element)) return false;
      }
    }
    const style = getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || ![...element.getClientRects()].some(rect => rect.width > 0 && rect.height > 0)) return false;
    for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
      const ancestorStyle = ancestor === element ? style : getComputedStyle(ancestor);
      if (ancestorStyle.opacity === '0' || ancestorStyle.contentVisibility === 'hidden') return false;
    }
    return true;
  };
  let pointCache: Array<{ element: HTMLElement; top: number }> | undefined;
  const points = () => pointCache ??= anchors.filter(visible).map(element => ({ element, top: Math.max(0, element.getBoundingClientRect().top + scrollY) }))
    .sort((a, b) => a.top - b.top);
  const maxScroll = () => Math.max(0, document.documentElement.scrollHeight - innerHeight);
  type Position = { anchorId: string | null; ratio: number; fallbackRatio: number };
  let restoring: Position | undefined, reading: Position | undefined;
  let viewportWidth = innerWidth;
  let started = false, scrollTimer: ReturnType<typeof setTimeout> | undefined, lastLink = -Infinity;
  let lastLinkId: string | null = null;
  let commandSince = 0, commandCount = 0;
  const presentation = observePresentation(() => {
    pointCache = undefined;
    const requested = restoring?.anchorId ? byId.get(restoring.anchorId) : undefined;
    if (requested && !visible(requested)) restoring = undefined;
    report();
  });
  function report(requestId?: string): void {
    if (!started) return;
    const requested = restoring?.anchorId ? byId.get(restoring.anchorId) : undefined;
    const slide = presentation?.current();
    if (slide && !maxScroll()) {
      reading = undefined;
      // A fixed deck never scrolls. Persist its visible heading instead of the
      // same top-of-document anchor for every page.
      const headingId = requested?.hasAttribute('data-qf-heading') && visible(requested) ? requested.dataset.qfAnchor : slide.dataset.qfAnchor;
      post('POSITION', { anchorId: headingId, ratio: 0, fallbackRatio: 0, headingId }, requestId);
      return;
    }
    const list = points(); let current: typeof list[number] | undefined, index = -1; let headingId: string | null = null;
    for (let i = 0; i < list.length; i++) if (list[i].top <= scrollY + 1) {
      current = list[i]; index = i;
      if (current.element.hasAttribute('data-qf-heading')) headingId = current.element.dataset.qfAnchor!;
    }
    if (requested?.hasAttribute('data-qf-heading') && visible(requested)) headingId = requested.dataset.qfAnchor!;
    // Author margins can put the first heading below y=0; the initial outline
    // should still identify the first section without changing the HTML layout.
    headingId ??= list.find(point => point.element.hasAttribute('data-qf-heading'))?.element.dataset.qfAnchor ?? null;
    const end = index >= 0 ? list.slice(index + 1).find(point => point.top > current!.top)?.top ?? document.documentElement.scrollHeight : 1;
    reading = { anchorId: current?.element.dataset.qfAnchor ?? null,
      ratio: current ? clamp((scrollY - current.top) / Math.max(1, end - current.top)) : 0,
      fallbackRatio: maxScroll() ? clamp(scrollY / maxScroll()) : 0 };
    post('POSITION', { ...reading, headingId }, requestId);
  }
  function apply(anchor: Position, reveal = true): void {
    const element = anchor.anchorId ? byId.get(anchor.anchorId) : undefined;
    // Reveal the target before measuring a hidden slide or collapsed details.
    if (element && reveal) {
      let opened = presentation?.reveal(element) ?? false;
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        if (parent.tagName === 'DETAILS' && !(parent as HTMLDetailsElement).open) { (parent as HTMLDetailsElement).open = true; opened = true; }
      }
      if (opened) pointCache = undefined;
    }
    let y = anchor.fallbackRatio * maxScroll();
    if (element && visible(element)) {
      let list = points(), index = list.findIndex(point => point.element === element);
      if (index < 0) { pointCache = undefined; list = points(); index = list.findIndex(point => point.element === element); }
      if (index >= 0) {
        const top = list[index].top;
        const end = list.slice(index + 1).find(point => point.top > top)?.top ?? document.documentElement.scrollHeight;
        y = top + anchor.ratio * Math.max(1, end - top);
      } else post('DIAGNOSTIC', { code: 'ANCHOR_MISSING' });
    } else if (anchor.anchorId && reveal) post('DIAGNOSTIC', { code: 'ANCHOR_MISSING' });
    scrollTo({ top: Math.min(maxScroll(), Math.max(0, y)), behavior: 'instant' });
  }
  let setSelectionEnabled: ((enabled: boolean) => void) | undefined;
  const receive = (event: MessageEvent) => {
    if (event.source !== parent || !validate(event.data, 'parent') || event.data.sessionToken !== config.token || event.data.generation !== config.generation) return;
    if (event.data.type === 'SHARE_SELECTION') {
      setSelectionEnabled?.(event.data.payload.enabled === true);
      return;
    }
    const now = performance.now(); if (now - commandSince > 1000) { commandSince = now; commandCount = 0; }
    if (++commandCount > 60 || !started) return;
    const data = event.data;
    if (data.type === 'READ_TEXT') {
      // Reply only on the one-use port supplied by the host. A hidden body
      // falls back to textContent in innerText, which would include scripts.
      const port = event.ports[0];
      if (!port) return;
      const body = document.body;
      const hidden = !body || getComputedStyle(body).display === 'none' || getComputedStyle(document.documentElement).display === 'none';
      const text = hidden ? '' : body.innerText;
      port.postMessage(text.length <= LIMITS.clipboardCharacters ? text : null);
      port.close();
      return;
    }
    if (data.type === 'NAVIGATE') {
      restoring = data.payload as unknown as typeof restoring;
      apply(restoring!);
    }
    report(data.requestId);
  };
  addEventListener('message', receive);
  const interrupt = () => { restoring = undefined; };
  for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) addEventListener(type, interrupt, { passive: true });
  addEventListener('scroll', () => {
    if (scrollTimer !== undefined) return;
    scrollTimer = setTimeout(() => { scrollTimer = undefined; report(); }, 50);
  }, { passive: true });
  document.addEventListener('submit', event => event.preventDefault(), true);
  document.addEventListener('contextmenu', preventWebViewMenu);
  const click = (event: MouseEvent) => {
    const element = event.target instanceof Element ? event.target.closest('a') : null;
    if (!element) return;
    event.preventDefault();
    if (event.type !== 'click' || !event.isTrusted || event.button !== 0 || !element.hasAttribute('data-qf-link')) return;
    const now = performance.now(); if (now - lastLink < 250 && lastLinkId === element.getAttribute('data-qf-link')) return; lastLink = now; lastLinkId = element.getAttribute('data-qf-link');
    post('LINK', { linkId: element.getAttribute('data-qf-link') });
  };
  document.addEventListener('click', click, true); document.addEventListener('auxclick', click, true);
  const reflow = () => {
    if (!started || !innerWidth) return;
    const resized = innerWidth !== viewportWidth;
    // Zoom changes the iframe viewport. Resolve the last reading position
    // against the new line wraps without opening details or changing slides.
    if (resized && scrollTimer !== undefined && pointCache) report();
    viewportWidth = innerWidth;
    pointCache = undefined;
    if (resized && reading) {
      restoring = undefined;
      apply(reading, false);
    } else if (restoring) apply(restoring);
    report();
  };
  const toggled = (event: Event) => {
    if (!(event.target instanceof HTMLElement) || event.target.tagName !== 'DETAILS') return;
    pointCache = undefined; if (started) report();
  };
  document.addEventListener('toggle', toggled, true);
  const observer = new ResizeObserver(reflow); observer.observe(document.body);
  addEventListener('pagehide', () => {
    started = false; observer.disconnect(); presentation?.dispose();
    document.removeEventListener('toggle', toggled, true); removeEventListener('message', receive);
    if (scrollTimer !== undefined) clearTimeout(scrollTimer);
  }, { once: true });
  addEventListener('resize', reflow);
  for (const image of document.images) {
    image.addEventListener('load', reflow, { once: true });
    image.addEventListener('error', () => { post('DIAGNOSTIC', { code: 'RESOURCE_DECODE_FAILED' }); reflow(); }, { once: true });
  }
  void document.fonts.ready.then(reflow);
  // No animation-frame or visibility dependency: Host staging is hidden but laid out.
  started = true;
  const textWalker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let hasText = false;
  while (textWalker.nextNode()) {
    const node = textWalker.currentNode, element = node.parentElement;
    if (element && !element.closest('style,script,title') && node.textContent?.trim() && visible(element)) { hasText = true; break; }
  }
  const empty = !hasText && ![...document.images].some(image => image.hasAttribute('src') && visible(image))
    && ![...document.querySelectorAll('svg')].some(svg => visible(svg));
  if (empty) {
    for (const element of [document.documentElement, document.body]) {
      element.hidden = false; element.style.setProperty('display', 'block', 'important'); element.style.setProperty('visibility', 'visible', 'important'); element.style.setProperty('opacity', '1', 'important');
    }
    const message = document.createElement('p'); message.textContent = '没有可见的静态正文，文档可能依赖 JavaScript 生成内容。';
    message.setAttribute('role', 'status');
    message.style.cssText = 'display:block!important;visibility:visible!important;color:#222!important;background:#fff!important;padding:24px!important;font:16px sans-serif!important';
    document.body.append(message);
  }
  if (config.shareSelection && !empty) setSelectionEnabled = observeStaticSelection(payload => post('SELECTION', payload));
  post('READY', { empty }); report();
}
