import { parseHtmlBytes } from '../renderers/html/parser';
import type { HtmlResourceBytes } from '../renderers/html/model';
const scope = self as unknown as { onmessage: ((event: MessageEvent) => void) | null; postMessage(data: unknown): void };
let session: string | undefined; let requestId = 0;
const pending = new Map<number, { resolve(resource: HtmlResourceBytes): void; reject(cause: Error): void }>();
scope.onmessage = ({ data }) => {
  if (data.type === 'PARSE' && !session) {
    session = data.session;
    void parseHtmlBytes(data.bytes, (reference, base) => new Promise((resolve, reject) => {
      const id = ++requestId; pending.set(id, { resolve, reject }); scope.postMessage({ session, type: 'RESOURCE', id, reference, base });
    }), new AbortController().signal, data.options).then(result => scope.postMessage({ session, type: 'RESULT', result }),
      cause => scope.postMessage({ session, type: 'ERROR', code: cause instanceof Error ? cause.message : 'HTML_PARSE_FAILED' }));
  } else if (data.session === session) {
    const task = pending.get(data.id); if (!task) return; pending.delete(data.id);
    if (data.type === 'RESOURCE_RESULT') task.resolve(data.resource);
    else task.reject(new Error(data.code));
  }
};
