import { installReportPrint } from './report-print';
import { runHtmlBridge } from './product-bridge';
import { runHtmlSearchBridge } from '../../search/html-bridge';
import { validHtmlEnvelope } from './product-protocol';

/** Classic local IIFE entry; no inline code, eval, application imports or IPC.
 * Only app-generated script attributes carry the bounded bridge configuration. */
const script = document.currentScript;
if (script instanceof HTMLScriptElement) {
  const token = script.getAttribute('data-qf-token') ?? '';
  const generationText = script.getAttribute('data-qf-generation') ?? '';
  const generation = Number(generationText);
  if (/^[a-zA-Z0-9-]{16,128}$/.test(token) && /^\d{1,16}$/.test(generationText) && Number.isSafeInteger(generation)) {
    if (script.dataset.qfPrint === 'true') installReportPrint(token, generation);
    const start = () => { runHtmlBridge({ token, generation }, validHtmlEnvelope); runHtmlSearchBridge({ token, generation }); };
    if (script.dataset.qfScripted === 'true') {
      for (const link of document.querySelectorAll<HTMLLinkElement>('link[data-qf-stylesheet]')) {
        link.href = link.dataset.qfStylesheet!;
        delete link.dataset.qfStylesheet;
      }
      // React can commit after its deferred entry returns. Observe actual content,
      // independent of animation frames (the host may be staging offscreen).
      let started = false;
      const ready = () => {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) if (walker.currentNode.textContent?.trim() && !walker.currentNode.parentElement?.closest('script,style,noscript')) return true;
        return !!document.querySelector('img,canvas,svg');
      };
      const finish = () => { if (started) return; started = true; clearTimeout(timer); observer.disconnect(); start(); };
      const observer = new MutationObserver(() => { if (ready()) finish(); });
      const timer = setTimeout(finish, 5000);
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      addEventListener('pagehide', () => { clearTimeout(timer); observer.disconnect(); }, { once: true });
      if (ready()) finish();
    } else start();
  }
}
