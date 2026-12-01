import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMarkdownAdapter } from '../../src/renderers/markdown/adapter';
import { createMarkdownWorkerParser } from '../../src/renderers/markdown/worker-client';
import { parseMarkdownBytes } from '../../src/renderers/markdown/parser';
import type { MarkdownParseService } from '../../src/renderers/markdown/model';
import type { AuthorizedDocument, RenderContext } from '../../src/renderers/contracts';
import { LIMITS } from '../../src/domain/limits';
import { MarkdownLayoutFailure } from '../../src/renderers/markdown/layout-budget';

function context(): RenderContext { return { documentId: 'a', generation: 8, signal: new AbortController().signal, resources: { own() {}, async dispose() {} }, publish: vi.fn() }; }
function input(length = 5): AuthorizedDocument {
  return { documentId: 'a', kind: 'markdown', readToken: 'authorized', sizeBytes: length, modifiedMs: 0, resourceRootLabel: 'Root',
    readRange: vi.fn(async (_offset, count) => new Uint8Array(count).fill(32).buffer) };
}
const service = (): MarkdownParseService => ({ parse: vi.fn(async bytes => parseMarkdownBytes(bytes)), dispose: vi.fn() });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('adapter authorized reads and lifecycle without DOM', () => {
  it('only reads authorized <=1MiB ranges and stamps the actual Host generation', async () => {
    const parser = service(); const adapter = createMarkdownAdapter({ createParser: () => parser });
    const doc = input(LIMITS.readRangeBytes + 23); const ctx = context();
    await adapter.prepare(doc, ctx);
    expect(doc.readRange).toHaveBeenCalledTimes(2);
    expect(vi.mocked(doc.readRange).mock.calls.map(([offset, count]) => [offset, count])).toEqual([[0, LIMITS.readRangeBytes], [LIMITS.readRangeBytes, 23]]);
    expect(parser.parse).toHaveBeenCalledWith(expect.any(ArrayBuffer), { documentId: 'a', generation: 8 }, expect.any(AbortSignal));
    expect(parser.dispose).toHaveBeenCalledTimes(1); await adapter.dispose(); await adapter.dispose();
  });
  it('rejects short reads and wrong identities before parsing', async () => {
    for (const doc of [{ ...input(), documentId: 'wrong' }, { ...input(), readRange: async () => new ArrayBuffer(1) }]) {
      const parser = service(); const adapter = createMarkdownAdapter({ createParser: () => parser });
      await expect(adapter.prepare(doc, context())).rejects.toMatchObject({ error: { code: 'READ_CONTRACT' } });
      expect(parser.parse).not.toHaveBeenCalled(); await adapter.dispose();
    }
  });
  it('does not allocate a parser after a late authorized read returns to a disposed run', async () => {
    let resolve!: (value: ArrayBuffer) => void;
    const parser = service(); const doc = { ...input(), readRange: vi.fn(() => new Promise<ArrayBuffer>(r => { resolve = r; })) };
    const adapter = createMarkdownAdapter({ createParser: () => parser });
    const prepared = adapter.prepare(doc, context()); await adapter.dispose();
    resolve(new ArrayBuffer(5)); await expect(prepared).rejects.toMatchObject({ name: 'AbortError' }); expect(parser.parse).not.toHaveBeenCalled();
  });
  it('aborts in-flight parsing and never publishes stale outlines', async () => {
    let resolve!: (value: ReturnType<typeof parseMarkdownBytes>) => void;
    const parser: MarkdownParseService = { parse: vi.fn(() => new Promise<ReturnType<typeof parseMarkdownBytes>>(r => { resolve = r; })), dispose: vi.fn() };
    const abort = new AbortController(); const ctx = { ...context(), signal: abort.signal };
    const adapter = createMarkdownAdapter({ createParser: () => parser });
    const prepared = adapter.prepare(input(), ctx); await Promise.resolve(); abort.abort();
    resolve(parseMarkdownBytes(new TextEncoder().encode('# stale').buffer));
    await expect(prepared).rejects.toMatchObject({ name: 'AbortError' }); expect(ctx.publish).not.toHaveBeenCalled();
    expect(adapter.getOutline()).toEqual([]); // A late parse must not repopulate disposed ownership.
    expect(parser.dispose).toHaveBeenCalled();
  });
  it('drops prepared document ownership while retained capture and idempotent disposal stay usable', async () => {
    const service: MarkdownParseService = { parse: async () => parseMarkdownBytes(new TextEncoder().encode('# Retained adapter\n\n' + 'body\n\n'.repeat(1000)).buffer), dispose: vi.fn() };
    const adapter = createMarkdownAdapter({ createParser: () => service });
    await adapter.prepare(input(), context());
    expect(adapter.getOutline()).toHaveLength(1);
    const saved = adapter.capture();
    const first = adapter.dispose(); expect(adapter.dispose()).toBe(first); await first;
    expect(adapter.capture()).toEqual(saved); expect(adapter.getOutline()).toEqual([]);
    const owned = adapter as unknown as { parsed?: unknown; input?: unknown; context?: unknown; parser?: unknown; map: { blocks: readonly unknown[] } };
    expect([owned.parsed, owned.input, owned.context, owned.parser]).toEqual([undefined, undefined, undefined, undefined]);
    expect(owned.map.blocks).toEqual([]);
    await expect(adapter.prepare(input(), context())).rejects.toMatchObject({ name: 'AbortError' });
    expect(owned.context).toBeUndefined();
  });
});

class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage?: (event: MessageEvent) => void; onerror?: () => void;
  postMessage = vi.fn(); terminate = vi.fn();
  constructor() { FakeWorker.instances.push(this); }
}
describe('worker ownership', () => {
  it('preserves layout complexity details through the worker and document failure boundary', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const p = createMarkdownWorkerParser(); const task = p.parse(new ArrayBuffer(0), { documentId: 'a', generation: 8 }, new AbortController().signal);
    const worker = FakeWorker.instances.at(-1)!;
    worker.onmessage!({ data: { documentId: 'a', generation: 8, error: 'MARKDOWN_LAYOUT_LIMIT', detail: { limit: 8192, actual: 8193 } } } as MessageEvent);
    await expect(task).rejects.toMatchObject({ message: 'MARKDOWN_LAYOUT_LIMIT', detail: { limit: 8192, actual: 8193 } });
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    const adapter = createMarkdownAdapter({ createParser: () => ({ parse: async () => { throw new MarkdownLayoutFailure({ limit: 8192, actual: 8193 }); }, dispose() {} }) });
    await expect(adapter.prepare(input(), context())).rejects.toMatchObject({ error: { code: 'MARKDOWN_LAYOUT_LIMIT', retryable: false, detail: { limit: 8192, actual: 8193 } } });
    await adapter.dispose();
  });
  it('transfers bytes, rejects stale generation responses and terminates after completion', async () => {
    vi.stubGlobal('Worker', FakeWorker); const parser = createMarkdownWorkerParser();
    const bytes = new TextEncoder().encode('# x').buffer; const stamp = { documentId: 'a', generation: 8 };
    const promise = parser.parse(bytes, stamp, new AbortController().signal); const worker = FakeWorker.instances.at(-1)!;
    expect(worker.postMessage).toHaveBeenCalledWith({ ...stamp, bytes }, [bytes]);
    const result = parseMarkdownBytes(bytes);
    worker.onmessage!({ data: { ...stamp, generation: 7, result } } as MessageEvent);
    expect(worker.terminate).not.toHaveBeenCalled();
    worker.onmessage!({ data: { ...stamp, result } } as MessageEvent);
    expect(await promise).toEqual(result); expect(worker.terminate).toHaveBeenCalledTimes(1); parser.dispose();
  });
  it('terminates CPU work on abort, dispose and timeout', async () => {
    vi.stubGlobal('Worker', FakeWorker); vi.useFakeTimers();
    for (const mode of ['abort', 'dispose', 'timeout']) {
      const parser = createMarkdownWorkerParser(); const abort = new AbortController();
      const promise = parser.parse(new ArrayBuffer(0), { documentId: 'a', generation: 8 }, abort.signal);
      const worker = FakeWorker.instances.at(-1)!;
      const rejected = expect(promise).rejects.toThrow(mode === 'timeout' ? 'MARKDOWN_PARSE_TIMEOUT' : 'cancelled');
      if (mode === 'abort') abort.abort(); else if (mode === 'dispose') { parser.dispose(); parser.dispose(); } else await vi.advanceTimersByTimeAsync(15_000);
      await rejected; expect(worker.terminate).toHaveBeenCalledTimes(1); parser.dispose();
    }
  });
});
