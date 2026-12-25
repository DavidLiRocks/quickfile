import { LIMITS } from '../../domain/limits';

/** The opaque frame cannot open modals. Capture the report while its own
 * beforeprint changes are in effect, then restore the live reading view. */
export function installReportPrint(sessionToken: string, generation: number): void {
  let gesture: WeakRef<Event> | undefined;
  const remember = (event: Event) => { if (event.isTrusted) gesture = new WeakRef(event); };
  addEventListener('click', remember, true);
  addEventListener('keydown', remember, true);
  window.print = () => {
    if (!gesture?.deref()?.eventPhase || !navigator.userActivation?.isActive) return;
    gesture = undefined;
    try {
      dispatchEvent(new Event('beforeprint'));
      const root = document.documentElement.cloneNode(true) as HTMLElement;
      for (const node of root.querySelectorAll('script,meta,base,link,iframe,object,embed')) node.remove();
      for (const image of root.querySelectorAll('img[loading]')) image.removeAttribute('loading');
      const html = root.outerHTML;
      if (html.length > LIMITS.resourceBytes || new TextEncoder().encode(html).length > LIMITS.resourceBytes) {
        parent.postMessage({ version: 1, sessionToken, generation, type: 'DIAGNOSTIC', payload: { code: 'RESOURCE_BUDGET' } }, '*');
        return;
      }
      parent.postMessage({ version: 1, sessionToken, generation, type: 'PRINT', payload: { html } }, '*');
    } finally {
      dispatchEvent(new Event('afterprint'));
    }
  };
}
