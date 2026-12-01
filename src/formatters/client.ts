import { assertFormatSize, FORMAT_LIMITS, sameStamp, type FormatReply, type FormatRequest } from './contracts';

export interface FormatterWorker {
  onmessage: ((event: MessageEvent<FormatReply>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  postMessage(request: FormatRequest): void;
  terminate(): void;
}
interface Pending { request: FormatRequest; resolve: (reply: FormatReply) => void; detach: () => void; timer?: ReturnType<typeof setTimeout> }
export class FormatterClient {
  private worker: FormatterWorker | null = null;
  private active: Pending | null = null;
  private pending: Pending | null = null;
  constructor(private factory: () => FormatterWorker = () => new Worker(new URL('./format.worker.ts', import.meta.url), { type: 'module' })) {}
  format(request: FormatRequest, signal?: AbortSignal): Promise<FormatReply> {
    try { assertFormatSize(request.text); } catch { return Promise.resolve({ stamp: request.stamp, ok: false, code: 'LIMIT', message: 'Input exceeds the text limit' }); }
    if (signal?.aborted) return Promise.resolve({ stamp: request.stamp, ok: false, code: 'CANCELLED', message: 'Cancelled' });
    return new Promise(resolve => {
      if (this.pending) this.finish(this.pending, 'CANCELLED');
      if (this.active) this.finish(this.active, 'CANCELLED');
      const item: Pending = { request, resolve, detach: () => signal?.removeEventListener('abort', abort) };
      const abort = () => this.finish(item, 'CANCELLED');
      signal?.addEventListener('abort', abort, { once: true });
      // Deadline includes queueing, dynamic engine load, WASM initialization and execution.
      item.timer = setTimeout(() => this.finish(item, 'TIMEOUT'), FORMAT_LIMITS.deadlineMs);
      this.pending = item;
      globalThis.queueMicrotask(() => { if (this.pending === item) this.start(item); });
    });
  }
  private start(item: Pending) {
    this.pending = null; this.active = item;
    try {
      const worker = this.worker ??= this.factory();
      worker.onmessage = event => {
        if (this.active !== item || !sameStamp(event.data.stamp, item.request.stamp)) return;
        this.active = null; item.detach(); clearTimeout(item.timer); item.resolve(event.data);
      };
      worker.onerror = () => this.finish(item, 'ENGINE');
      worker.postMessage(item.request);
    } catch { this.finish(item, 'ENGINE'); }
  }
  private finish(item: Pending, code: 'CANCELLED' | 'TIMEOUT' | 'ENGINE') {
    if (this.active !== item && this.pending !== item) return;
    if (this.active === item) { this.worker?.terminate(); this.worker = null; this.active = null; }
    if (this.pending === item) this.pending = null;
    clearTimeout(item.timer); item.detach(); item.resolve({ stamp: item.request.stamp, ok: false, code, message: code });
  }
  dispose(): void {
    if (this.pending) this.finish(this.pending, 'CANCELLED');
    if (this.active) this.finish(this.active, 'CANCELLED');
    this.worker?.terminate(); this.worker = null;
  }
}
