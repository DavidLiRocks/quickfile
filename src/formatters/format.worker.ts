import { formatText } from './engine';
import { type FormatReply, type FormatRequest, FORMAT_LIMITS } from './contracts';

globalThis.onmessage = async (event: MessageEvent<FormatRequest>) => {
  const request = event.data, start = performance.now();
  let reply: FormatReply;
  try { reply = { stamp: request.stamp, ok: true, text: await formatText(request.language, request.text), durationMs: performance.now() - start }; }
  catch (error) {
    const message = String(error).slice(0, FORMAT_LIMITS.diagnosticBytes / 4);
    const engineFailure = error instanceof TypeError || error instanceof WebAssembly.CompileError || error instanceof WebAssembly.LinkError || error instanceof WebAssembly.RuntimeError;
    reply = { stamp: request.stamp, ok: false, code: engineFailure ? 'ENGINE' : message.includes('UNSUPPORTED_STRUCTURE') ? 'UNSUPPORTED_STRUCTURE' : message.includes('LIMIT') ? 'LIMIT' : 'SYNTAX', message };
  }
  globalThis.postMessage(reply);
};
