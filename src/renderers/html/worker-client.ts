import { abortHtml, type HtmlDocument, type HtmlParseService, type ResourceLoader, type HtmlParseOptions } from './model';
import { ReaderFailure, readerError } from '../../domain/errors';

export function createHtmlWorkerParser(load: ResourceLoader, options: HtmlParseOptions = {}): HtmlParseService {
  let disposed = false; let cancel: (() => void) | undefined;
  return {
    parse(bytes, signal) {
      if (disposed || signal.aborted) return Promise.reject(abortHtml());
      if (cancel) return Promise.reject(new Error('HTML_PARSE_BUSY'));
      return new Promise<HtmlDocument>((resolve, reject) => {
        const worker = new Worker(new URL('../../workers/html.worker.ts', import.meta.url), { type: 'module' });
        const session = crypto.randomUUID(); let settled = false;
        const finish = (result?: HtmlDocument, error?: unknown) => {
          if (settled) return; settled = true; clearTimeout(timer); signal.removeEventListener('abort', onAbort);
          worker.terminate(); cancel = undefined; error ? reject(error) : resolve(result!);
        };
        const onAbort = () => finish(undefined, abortHtml()); cancel = onAbort;
        const timer = setTimeout(() => finish(undefined, new ReaderFailure(readerError('HTML_PARSE_TIMEOUT', 'html-parse', { retryable: true }))), 30_000);
        signal.addEventListener('abort', onAbort, { once: true });
        worker.onerror = () => finish(undefined, new ReaderFailure(readerError('HTML_PARSE_FAILED', 'html-parse')));
        worker.onmessage = async ({ data }) => {
          if (settled || data?.session !== session) return;
          if (data.type === 'RESULT') finish(data.result);
          else if (data.type === 'ERROR') finish(undefined, new ReaderFailure(readerError(/^[A-Z_]+$/.test(data.code) ? data.code : 'HTML_PARSE_FAILED', 'html-parse')));
          else if (data.type === 'RESOURCE' && Number.isSafeInteger(data.id) && typeof data.reference === 'string'
            && data.reference.length <= 8192 && (data.base === null || typeof data.base === 'string')) {
            try {
              const resource = await load(data.reference, data.base, signal);
              if (!settled) worker.postMessage({ session, type: 'RESOURCE_RESULT', id: data.id, resource }, [resource.bytes]);
            } catch (cause) {
              if (!settled) worker.postMessage({ session, type: 'RESOURCE_ERROR', id: data.id,
                code: cause instanceof ReaderFailure ? cause.error.code : cause instanceof Error && /^[A-Z_]+$/.test(cause.message) ? cause.message : 'RESOURCE_UNAVAILABLE' });
            }
          }
        };
        try { worker.postMessage({ session, type: 'PARSE', bytes, options }, [bytes]); } catch (cause) { finish(undefined, cause); }
      });
    },
    dispose() { if (disposed) return; disposed = true; cancel?.(); },
  };
}
