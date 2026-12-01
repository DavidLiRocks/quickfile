import { runHtmlBridge } from './product-bridge';
import { runHtmlSearchBridge } from '../../search/html-bridge';
import { validHtmlEnvelope } from './product-protocol';

/** Classic local IIFE entry; no inline code, eval, application imports or IPC.
 * Only app-generated script attributes carry the bounded bridge configuration. */
const script = document.currentScript;
if (script instanceof HTMLScriptElement) {
  const token = script.getAttribute('data-ff-token') ?? '';
  const generationText = script.getAttribute('data-ff-generation') ?? '';
  const generation = Number(generationText);
  if (/^[a-zA-Z0-9-]{16,128}$/.test(token) && /^\d{1,16}$/.test(generationText) && Number.isSafeInteger(generation)) {
    runHtmlBridge({ token, generation }, validHtmlEnvelope);
    runHtmlSearchBridge({ token, generation });
  }
}
