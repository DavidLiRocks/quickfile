import { PDFDataRangeTransport } from 'pdfjs-dist/legacy/build/pdf.mjs';
export interface RangeSource { size: number; read(offset: number, length: number, signal: AbortSignal): Promise<ArrayBuffer>; close(): Promise<void> }
export class NativeRangeTransport extends PDFDataRangeTransport {
  readonly metrics = { requests: 0, bytes: 0, maxInflightBytes: 0, maxResponseBytes: 0, initialBytes: 0, cacheHits: 0, cacheBytes: 0, cancelled: false };
  private controller = new AbortController();
  private queue: Array<() => Promise<void>> = [];
  private active = 0; private inflight = 0; private failure: ((e: unknown) => void) | undefined;
  private closed: Promise<void> | undefined;
  private cache = new Map<string, Uint8Array>();
  constructor(private source: RangeSource, initial: Uint8Array) {
    super(source.size, initial, false);
    this.metrics.initialBytes = initial.byteLength;
  }
  onFailure(handler: (error: unknown) => void): void { this.failure = handler; }
  requestDataRange(begin: number, end: number): void {
    if (this.controller.signal.aborted) return;
    if (!Number.isSafeInteger(begin) || !Number.isSafeInteger(end) || begin < 0 || end <= begin || end > this.source.size) {
      this.fail(new Error('PDF_RANGE_INVALID')); return;
    }
    this.queue.push(async () => {
      // PDF.js may request a merged range > IPC's 1 MiB. Preserve exact range semantics.
      const response = new Uint8Array(end-begin);
      this.metrics.maxResponseBytes = Math.max(this.metrics.maxResponseBytes,response.byteLength);
      for(let offset = begin; offset < end; offset += 1024*1024) {
        const length = Math.min(1024*1024, end-offset);
        const key = `${offset}:${length}`;
        const cached = this.cache.get(key);
        if (cached) { this.cache.delete(key); this.cache.set(key,cached); this.metrics.cacheHits++; response.set(cached,offset-begin); continue; }
        this.controller.signal.throwIfAborted(); this.inflight += length;
        this.metrics.maxInflightBytes = Math.max(this.metrics.maxInflightBytes, this.inflight);
        try {
          const bytes = await this.source.read(offset,length,this.controller.signal);
          this.controller.signal.throwIfAborted();
          if (bytes.byteLength !== length) throw new Error('PDF_RANGE_SHORT_READ');
          this.metrics.requests++; this.metrics.bytes += bytes.byteLength;
          const copy = new Uint8Array(bytes.slice(0));
          const previous=this.cache.get(key);
          if(previous) this.metrics.cacheBytes-=previous.byteLength;
          this.cache.set(key,copy); this.metrics.cacheBytes += copy.byteLength;
          while (this.metrics.cacheBytes > 8*1024*1024) {
            const oldest = this.cache.keys().next().value!;
            this.metrics.cacheBytes -= this.cache.get(oldest)!.byteLength; this.cache.delete(oldest);
          }
          response.set(new Uint8Array(bytes),offset-begin);
        } finally { this.inflight -= length; }
      }
      this.controller.signal.throwIfAborted(); this.onDataRange(begin,response);
    }); this.pump();
  }
  private pump(): void {
    while(this.active < 2 && this.queue.length && !this.controller.signal.aborted) {
      this.active++;
      void this.queue.shift()!().catch(e => { if(!this.controller.signal.aborted) this.fail(e); }).finally(() => { this.active--; this.pump(); });
    }
  }
  private fail(error: unknown): void { this.abort(); this.failure?.(error); }
  abort(): void {
    this.metrics.cancelled = true; this.controller.abort(); this.queue = [];
    this.cache.clear(); this.metrics.cacheBytes = 0;
    this.closed ??= Promise.resolve().then(() => this.source.close());
    // PDF.js calls abort synchronously; disposal remains the owner of close errors.
    void this.closed.catch(() => undefined);
  }
  async dispose(): Promise<void> { this.abort(); await this.closed; }
}
