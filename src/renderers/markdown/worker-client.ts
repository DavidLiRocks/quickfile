import { abortError, type MarkdownParseService, type MarkdownWorkerResponse } from './model';
import { MarkdownLayoutFailure } from './layout-budget';

/** One parser worker per adapter run. Abort/timeout terminates CPU work, not just its promise. */
export function createMarkdownWorkerParser(createWorker = () => new Worker(new URL('../../workers/markdown.worker.ts', import.meta.url), { type: 'module' })): MarkdownParseService {
  let worker: Worker | undefined; let cancel: (() => void) | undefined; let disposed = false;
  return {
    parse(bytes, stamp, signal) {
      if (disposed || signal.aborted) return Promise.reject(abortError());
      if (worker) return Promise.reject(new Error('MARKDOWN_PARSE_BUSY'));
      return new Promise((resolve, reject) => {
        const current = createWorker(); worker = current;
        let settled = false;
        const finish = (result?: MarkdownWorkerResponse, failure?: unknown) => {
          if (settled) return; settled = true;
          clearTimeout(timer); signal.removeEventListener('abort', onAbort); current.terminate(); worker = undefined; cancel = undefined;
          if (failure) reject(failure);
          else if (result && 'result' in result) resolve(result.result);
          else if (result && 'error' in result && result.error === 'MARKDOWN_LAYOUT_LIMIT' && result.detail
            && Number.isSafeInteger(result.detail.limit) && Number.isSafeInteger(result.detail.actual)
            && result.detail.limit > 0 && result.detail.actual > result.detail.limit) reject(new MarkdownLayoutFailure(result.detail));
          else reject(new Error(result && 'error' in result ? result.error : 'MARKDOWN_PARSE_FAILED'));
        };
        const onAbort = () => finish(undefined, abortError()); cancel = onAbort;
        const timer = setTimeout(() => finish(undefined, new Error('MARKDOWN_PARSE_TIMEOUT')), 15_000);
        signal.addEventListener('abort', onAbort, { once: true });
        current.onerror = () => finish(undefined, new Error('MARKDOWN_PARSE_FAILED'));
        current.onmessage = ({ data }: MessageEvent<MarkdownWorkerResponse>) => {
          if (data.documentId === stamp.documentId && data.generation === stamp.generation) finish(data);
        };
        try { current.postMessage({ ...stamp, bytes }, [bytes]); }
        catch (cause) { finish(undefined, cause); }
      });
    },
    dispose() { if (disposed) return; disposed = true; cancel?.(); worker?.terminate(); worker = undefined; },
  };
}
