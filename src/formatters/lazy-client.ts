import type { FormatterClient } from './client';
import { FORMAT_LIMITS, type FormatReply, type FormatRequest } from './contracts';

type LoadFailure = 'CANCELLED' | 'TIMEOUT' | 'ENGINE';
type Client = Pick<FormatterClient, 'format' | 'dispose'>;

/** Load the worker client on the first formatting request. */
export class LazyFormatterClient {
  private client?: Client;
  private cancelLoad?: () => void;
  private disposed = false;
  constructor(private readonly load = (): Promise<new () => Client> => import('./client').then(module => module.FormatterClient)) {}

  format(request: FormatRequest, signal?: AbortSignal): Promise<FormatReply> {
    const failure = (code: LoadFailure): FormatReply => ({ stamp: request.stamp, ok: false, code, message: code });
    if (this.disposed || signal?.aborted) return Promise.resolve(failure('CANCELLED'));
    if (this.client) return this.client.format(request, signal);
    this.cancelLoad?.();
    const deadline = performance.now() + FORMAT_LIMITS.deadlineMs;
    return new Promise(resolve => {
      const abort = () => finish('CANCELLED');
      const timer = setTimeout(() => finish('TIMEOUT'), FORMAT_LIMITS.deadlineMs);
      const detach = () => {
        this.cancelLoad = undefined;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
      };
      const finish = (code: LoadFailure) => {
        if (this.cancelLoad !== abort) return;
        detach();
        resolve(failure(code));
      };
      this.cancelLoad = abort;
      signal?.addEventListener('abort', abort, { once: true });
      void this.load().then(FormatterClient => {
        if (this.cancelLoad !== abort) return;
        const remaining = deadline - performance.now();
        if (remaining <= 0) { finish('TIMEOUT'); return; }
        this.client ??= new FormatterClient();
        const reply = this.client.format(request, signal, remaining);
        detach();
        resolve(reply);
      }).catch(() => finish('ENGINE'));
    });
  }

  dispose(): void {
    this.disposed = true;
    this.cancelLoad?.();
    this.client?.dispose();
  }
}
