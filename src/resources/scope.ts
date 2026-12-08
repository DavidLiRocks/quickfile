import { readerError, ReaderFailure, type ReaderError } from '../domain/errors';
import { assertReadRange, LIMITS } from '../domain/limits';
import type { NativeClient } from '../native/client';
import type { ResourceScope } from '../renderers/contracts';
import type { ResolvedResource } from './contracts';

interface ResourceJob {
  readonly promise: Promise<ResolvedResource>;
  readonly abort: AbortController;
  consumers: number;
  settled: boolean;
}

export class NativeResourceScope implements ResourceScope {
  private disposed = false;
  private disposal?: Promise<void>;
  private readonly cleanups: Array<() => void | Promise<void>> = [];
  private readonly cache = new Map<string, ResourceJob>();
  private bytes = 0;
  private readonly reservations = new Set<string>();
  private readonly urls = new Map<string, { url: string; cacheKey: string; refs: number; revoked: boolean }>();

  constructor(private readonly client: NativeClient, private readonly readToken: string,
    private readonly signal: AbortSignal, private readonly diagnose: (error: ReaderError) => void) {}

  own(cleanup: () => void | Promise<void>): void {
    if (this.disposed) { void Promise.resolve().then(cleanup).catch(() => this.cleanupError()); }
    else this.cleanups.push(cleanup);
  }

  resolve(relativeUrl: string, baseResourceId: string | null = null, signal = this.signal): Promise<ResolvedResource> {
    this.check(signal);
    if (relativeUrl.slice(0, 5).toLowerCase() === 'data:') return this.inline(relativeUrl, signal);
    return this.client.resolveResource(this.readToken, relativeUrl, baseResourceId).then(descriptor => {
      this.check(signal);
      let cached = this.cache.get(descriptor.resourceId);
      if (!cached) {
        this.reserve(descriptor.sizeBytes, descriptor.resourceId);
        cached = this.job(descriptor.resourceId, sharedSignal => this.load(descriptor.resourceId, descriptor.mime, descriptor.role, descriptor.sizeBytes, sharedSignal, async (offset, length) => {
          assertReadRange(offset, length, descriptor.sizeBytes);
          return this.client.readResource(descriptor.resourceToken, offset, length, sharedSignal);
        }));
      }
      return this.join(descriptor.resourceId, cached, signal);
    });
  }

  async acquireImage(relativeUrl: string, signal: AbortSignal): Promise<Readonly<{
    url: string; decodedNodes: number; dispose(): void;
  }>> {
    const resource = await this.resolve(relativeUrl, null, signal);
    if (resource.role !== 'image') throw new ReaderFailure(readerError('RESOURCE_TYPE', 'resource-image', { scope: 'resource' }));
    const handle = this.urls.get(resource.resourceId);
    if (!handle || handle.revoked) throw new DOMException('Resource disposed', 'AbortError');
    handle.refs += 1;
    let released = false;
    return { url: resource.url, decodedNodes: resource.decodedNodes, dispose: () => {
      if (released) return; released = true;
      handle.refs -= 1;
      if (!handle.refs && !handle.revoked) {
        handle.revoked = true; URL.revokeObjectURL(handle.url);
        this.urls.delete(resource.resourceId); this.cache.delete(handle.cacheKey);
      }
    } };
  }

  private async load(id: string, mime: string, role: ResolvedResource['role'], size: number, signal: AbortSignal,
    read: (offset: number, length: number) => Promise<ArrayBuffer>, cacheKey = id): Promise<ResolvedResource> {
    const parts: ArrayBuffer[] = [];
    for (let offset = 0; offset < size; offset += LIMITS.readRangeBytes) {
      this.check(signal);
      parts.push(await read(offset, Math.min(LIMITS.readRangeBytes, size - offset)));
    }
    this.check(signal);
    let blob = new Blob(parts, { type: mime });
    let decodedNodes = 1;
    if (mime === 'image/svg+xml') {
      const { default: DOMPurify } = await import('dompurify');
      const source = new TextDecoder('utf-8', { fatal: true }).decode(await blob.arrayBuffer());
      let safe: string;
      try {
        safe = DOMPurify.sanitize(source, { USE_PROFILES: { svg: true, svgFilters: true },
          FORBID_TAGS: ['script', 'style', 'foreignObject', 'image', 'a', 'animate', 'animateMotion', 'animateTransform', 'set'] });
      } finally { DOMPurify.removed.length = 0; }
      const document = new DOMParser().parseFromString(safe, 'image/svg+xml');
      if (document.querySelector('parsererror') || document.documentElement.localName !== 'svg') {
        throw new ReaderFailure(readerError('RESOURCE_TYPE', 'resource-svg', { scope: 'resource' }));
      }
      for (const element of document.querySelectorAll('*')) {
        for (const attribute of [...element.attributes]) {
          const name = attribute.localName.toLowerCase(), value = attribute.value.trim();
          if (name === 'style' || (name === 'href' && !/^#[a-zA-Z_][\w:.-]*$/.test(value))
            || (['fill', 'stroke', 'filter', 'clip-path', 'mask', 'marker-start', 'marker-mid', 'marker-end'].includes(name)
              && !/^(?:none|currentColor|[a-zA-Z]+|#[\da-fA-F]{3,8}|url\(#[a-zA-Z_][\w:.-]*\))$/.test(value))) {
            element.removeAttributeNode(attribute);
          }
        }
      }
      decodedNodes = document.querySelectorAll('*').length;
      if (decodedNodes > LIMITS.renderedNodes) this.budget();
      blob = new Blob([new XMLSerializer().serializeToString(document)], { type: mime });
    }
    this.check(signal);
    const url = URL.createObjectURL(blob);
    const handle = { url, cacheKey, refs: 0, revoked: false };
    this.urls.set(id, handle);
    this.own(() => { if (!handle.revoked) { handle.revoked = true; URL.revokeObjectURL(url); } this.urls.delete(id); });
    return Object.freeze({ resourceId: id, url, mime, role, sizeBytes: size, decodedNodes });
  }

  private inline(url: string, signal: AbortSignal): Promise<ResolvedResource> {
    const id = url;
    const existing = this.cache.get(id);
    if (existing) return this.join(id, existing, signal);
    const job = this.job(id, async sharedSignal => {
      const { parseDataImage } = await import('./data-image');
      this.check(sharedSignal);
      const { mime, bytes } = parseDataImage(url);
      this.reserve(bytes.byteLength, id);
      return this.load(crypto.randomUUID(), mime, 'image', bytes.byteLength, sharedSignal,
        async (offset, length) => bytes.slice(offset, offset + length).buffer, id);
    });
    return this.join(id, job, signal);
  }

  private job(key: string, load: (signal: AbortSignal) => Promise<ResolvedResource>): ResourceJob {
    const abort = new AbortController();
    const job: ResourceJob = { abort, consumers: 0, settled: false,
      promise: Promise.resolve().then(() => load(abort.signal)) };
    this.cache.set(key, job);
    void job.promise.then(() => { job.settled = true; }, () => {
      job.settled = true;
      if (this.cache.get(key) === job) this.cache.delete(key);
    });
    return job;
  }

  private join(key: string, job: ResourceJob, signal: AbortSignal): Promise<ResolvedResource> {
    this.check(signal);
    job.consumers += 1;
    return new Promise((resolve, reject) => {
      let finished = false;
      const finish = (action: () => void) => {
        if (finished) return;
        finished = true; signal.removeEventListener('abort', cancel); job.consumers -= 1;
        if (!job.consumers && !job.settled) {
          if (this.cache.get(key) === job) this.cache.delete(key);
          job.abort.abort();
        }
        action();
      };
      const cancel = () => finish(() => reject(new DOMException('Resource request cancelled', 'AbortError')));
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
      void job.promise.then(resource => {
        try { this.check(signal); finish(() => resolve(resource)); }
        catch (cause) { finish(() => reject(cause)); }
      }, cause => finish(() => reject(cause)));
    });
  }

  private reserve(size: number, id: string): void {
    if (this.reservations.has(id)) return;
    if (!Number.isSafeInteger(size) || size < 0 || size > LIMITS.resourceBytes || this.bytes + size > LIMITS.documentResourceBytes) this.budget();
    this.bytes += size;
    this.reservations.add(id);
  }
  private budget(): never { throw new ReaderFailure(readerError('RESOURCE_BUDGET', 'resource-load', { scope: 'resource' })); }
  private check(signal: AbortSignal): void {
    signal.throwIfAborted(); this.signal.throwIfAborted();
    if (this.disposed) throw new DOMException('Resource scope disposed', 'AbortError');
  }
  private cleanupError(): void { this.diagnose(readerError('CLEANUP_FAILED', 'resource-dispose', { scope: 'resource' })); }

  dispose(): Promise<void> {
    if (this.disposal) return this.disposal;
    this.disposed = true;
    for (const job of this.cache.values()) job.abort.abort();
    this.cache.clear();
    this.disposal = Promise.resolve().then(async () => {
      for (const cleanup of this.cleanups.splice(0).reverse()) {
        try { await cleanup(); } catch { this.cleanupError(); }
      }
    });
    return this.disposal;
  }
}
