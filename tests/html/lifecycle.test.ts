import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHtmlAdapter } from '../../src/renderers/html/adapter';
import { createHtmlWorkerParser } from '../../src/renderers/html/worker-client';
import { createNativeHtmlResourceService, createNativeHtmlLinkIntentService, createNativeHtmlWebPageService } from '../../src/renderers/html/services';
import type { HtmlDocument, HtmlParseService } from '../../src/renderers/html/model';
import type { AuthorizedDocument, RenderContext } from '../../src/renderers/contracts';
import { LIMITS } from '../../src/domain/limits';
const result: HtmlDocument = { html: '<html><head></head><body><p>test</p></body></html>', outline: [], links: [], anchors: [], diagnostics: [], nodes: 10, resourceBytes: 0 };
const input = (size = 5): AuthorizedDocument => ({ documentId: 'a', kind: 'html', readToken: 'private', sizeBytes: size, modifiedMs: 0, resourceRootLabel: 'root', readRange: vi.fn(async (_offset, count) => new ArrayBuffer(count)) });
const context = (): RenderContext => ({ documentId: 'a', generation: 9, signal: new AbortController().signal, resources: { own() {}, async dispose() {} }, publish: vi.fn() });
const parser = (): HtmlParseService => ({ parse: vi.fn(async () => result), dispose: vi.fn() });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
describe('authorized adapter lifecycle', () => {
  it('passes explicit script permission only when an isolated page service is available', async () => {
    const webPages = { create: vi.fn() };
    for (const options of [{ webPages }, { allowScripts: true }, { webPages, allowScripts: true }]) {
      const createParser = vi.fn(() => parser());
      const adapter = createHtmlAdapter({ ...options, createParser });
      await adapter.prepare(input(), context());
      expect(createParser).toHaveBeenCalledWith(expect.any(Function), {
        allowLocalScripts: !!options.webPages, allowScripts: !!options.webPages && options.allowScripts === true,
        allowRemoteResources: !!options.webPages && options.allowScripts === true,
      });
      await adapter.dispose();
    }
    expect(webPages.create).not.toHaveBeenCalled();
  });
  it('uses <=1MiB authorized ranges and releases its parser exactly once', async () => {
    const service = parser(), adapter = createHtmlAdapter({ createParser: () => service }), doc = input(LIMITS.readRangeBytes + 11);
    await adapter.prepare(doc, context());
    expect(vi.mocked(doc.readRange).mock.calls.map(([offset, length]) => [offset, length])).toEqual([[0, LIMITS.readRangeBytes], [LIMITS.readRangeBytes, 11]]);
    await adapter.dispose(); await adapter.dispose(); expect(service.dispose).toHaveBeenCalledTimes(1);
  });
  it('rejects short reads before parsing', async () => {
    const service = parser(), adapter = createHtmlAdapter({ createParser: () => service });
    await expect(adapter.prepare({ ...input(), readRange: async () => new ArrayBuffer(1) }, context())).rejects.toMatchObject({ error: { code: 'FILE_CHANGED' } });
    expect(service.parse).not.toHaveBeenCalled();
  });
  it('immediately cancels a stalled read and never allocates a late parser', async () => {
    let complete!: (bytes: ArrayBuffer) => void;
    const service = parser(), adapter = createHtmlAdapter({ createParser: () => service });
    const task = adapter.prepare({ ...input(), readRange: () => new Promise(resolve => { complete = resolve; }) }, context());
    const rejected = expect(task).rejects.toMatchObject({ name: 'AbortError' });
    await adapter.dispose(); await rejected; complete(new ArrayBuffer(5)); await Promise.resolve();
    expect(service.parse).not.toHaveBeenCalled();
  });
  it('releases a late link lease after cancellation without publishing', async () => {
    let complete!: (lease: { commandId: string; dispose(): void }) => void;
    const dispose = vi.fn(), ctx = context(), service = { ...parser(), parse: vi.fn(async () => ({ ...result, links: [{ id: 'qf-l-1', reference: 'next.html' }] })) };
    const adapter = createHtmlAdapter({ createParser: () => service, links: { register: () => new Promise(resolve => { complete = resolve; }), activate() {} } });
    const task = adapter.prepare(input(), ctx); const rejected = expect(task).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(complete).toBeTypeOf('function'));
    await adapter.dispose(); complete({ commandId: 'command', dispose }); await rejected;
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1)); expect(ctx.publish).not.toHaveBeenCalled();
  });
});
class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage?: (event: MessageEvent) => void; onerror?: () => void;
  postMessage = vi.fn(); terminate = vi.fn();
  constructor() { FakeWorker.instances.push(this); }
}
describe('worker ownership and isolation', () => {
  it('transfers document bytes, rejects stale sessions, terminates after a valid result', async () => {
    vi.stubGlobal('Worker', FakeWorker); const p = createHtmlWorkerParser(async () => { throw new Error('unused'); }); const bytes = new ArrayBuffer(3);
    const task = p.parse(bytes, new AbortController().signal), worker = FakeWorker.instances.at(-1)!;
    const session = worker.postMessage.mock.calls[0][0].session;
    expect(worker.postMessage.mock.calls[0][1]).toEqual([bytes]);
    worker.onmessage!({ data: { session: 'stale', type: 'RESULT', result } } as MessageEvent); expect(worker.terminate).not.toHaveBeenCalled();
    worker.onmessage!({ data: { session, type: 'RESULT', result } } as MessageEvent); expect(await task).toEqual(result);
    expect(worker.terminate).toHaveBeenCalledTimes(1); p.dispose();
  });
  it('hard-terminates parse work on abort, dispose and timeout', async () => {
    vi.stubGlobal('Worker', FakeWorker); vi.useFakeTimers();
    for (const mode of ['abort', 'dispose', 'timeout']) {
      const p = createHtmlWorkerParser(async () => { throw new Error('unused'); }), controller = new AbortController();
      const task = p.parse(new ArrayBuffer(0), controller.signal), worker = FakeWorker.instances.at(-1)!;
      const rejected = expect(task).rejects.toBeDefined();
      if (mode === 'abort') controller.abort(); else if (mode === 'dispose') p.dispose(); else await vi.advanceTimersByTimeAsync(30_000);
      await rejected; expect(worker.terminate).toHaveBeenCalledTimes(1); p.dispose();
    }
  });
});
describe('landed NativeClient adapters', () => {
  it('hands extracted script sources to the native page lease and revokes its preview ID', async () => {
    const client = { createHtmlPreview: vi.fn(async () => 'preview-id'), closeHtmlPreview: vi.fn(async () => {}) };
    const service = createNativeHtmlWebPageService(client), html = '<script src="__qf_inline_0.js"></script>';
    const scripts = ['document.title = "报告";'];
    const lease = await service.create({ documentId: 'a', resourceScopeToken: 'scope' }, html, scripts, true);
    expect(client.createHtmlPreview).toHaveBeenCalledWith('scope', html, scripts, true);
    expect(lease.url).toMatch(/\/preview-id\/__document__\.html$/);
    expect(lease.url).not.toContain('scope');
    await lease.dispose(); expect(client.closeHtmlPreview).toHaveBeenCalledWith('preview-id');
  });
  it('binds macOS printing to the interactive preview ID without exposing a resource token', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh)' });
    const printHtmlPreview = vi.fn(async () => {});
    const service = createNativeHtmlWebPageService({
      createHtmlPreview: async () => 'report-id', closeHtmlPreview: async () => {}, printHtmlPreview,
    });
    const scope = { documentId: 'a', resourceScopeToken: 'private' };
    const passive = await service.create(scope, 'report');
    expect(passive.print).toBeUndefined();
    const live = await service.create(scope, 'report', [], true);
    await live.print?.('snapshot');
    expect(printHtmlPreview).toHaveBeenCalledWith('report-id', 'snapshot');
    await live.dispose();
    await passive.dispose();
  });
  it('retains the CSS resourceId base and reads bounded exact binary ranges', async () => {
    const readResource = vi.fn(async (_token: string, _offset: number, count: number) => new ArrayBuffer(count));
    const resolveResource = vi.fn(async () => ({ resourceId: 'css-child', resourceToken: 'opaque-resource', role: 'style' as const, mime: 'text/css', sizeBytes: LIMITS.readRangeBytes + 7 }));
    const service = createNativeHtmlResourceService({ resolveResource, readResource });
    await service.read(input(), '../child.css', 'trusted-css-base', new AbortController().signal);
    expect(resolveResource).toHaveBeenCalledWith('private', '../child.css', 'trusted-css-base');
    expect(readResource.mock.calls.map(([_token, offset, count]) => [offset, count])).toEqual([[0, LIMITS.readRangeBytes], [LIMITS.readRangeBytes, 7]]);
  });
  it('registers without opening; only activation obtains a native gesture; disposal invalidates commands', async () => {
    const client = { registerLink: vi.fn(async () => ({ linkId: 'native-link', kind: 'external' as const })), issueLinkGesture: vi.fn(async () => 'gesture'), openExternalLink: vi.fn(async () => {}), resolveDocumentLink: vi.fn() };
    const service = createNativeHtmlLinkIntentService(client, vi.fn()), controller = new AbortController();
    const lease = await service.register(input(), 'https://example.com', controller.signal);
    expect(client.openExternalLink).not.toHaveBeenCalled(); await service.activate(lease.commandId, controller.signal);
    expect(client.openExternalLink).toHaveBeenCalledWith('private', 'native-link', 'gesture');
    await lease.dispose(); await expect(service.activate(lease.commandId, controller.signal)).rejects.toThrow('TOKEN_EXPIRED');
  });
});

describe('structured resource diagnostic handoff', () => {
  it('publishes each concrete reference once and exposes the full reason via the injected callback', async () => {
    const diagnostic = { code: 'INVALID_UTF8', reference: 'https://filtered.invalid/image.png', baseResourceId: null, reason: '资源不是有效 UTF-8' };
    const service = { ...parser(), parse: vi.fn(async () => ({ ...result, diagnostics: [diagnostic.code], resourceDiagnostics: [diagnostic] })) };
    const onResourceDiagnostic = vi.fn(), ctx = context();
    const adapter = createHtmlAdapter({ createParser: () => service, onResourceDiagnostic });
    await adapter.prepare(input(), ctx);
    expect(onResourceDiagnostic).toHaveBeenCalledWith(diagnostic);
    const notices = vi.mocked(ctx.publish).mock.calls.map(([event]) => event).filter(event => event.type === 'diagnostic');
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ error: { code: 'INVALID_UTF8', scope: 'resource', detail: { resourceLabel: diagnostic.reference } } });
    await adapter.dispose();
  });
});
