import { expect, it, vi } from 'vitest';
import { I18nService } from '../../src/i18n/service';
import { TextPreviewHost } from '../../src/app/text-preview-host';
import { createTextProductRendererFactory } from '../../src/app/text-product-renderers';
import { createTextLinePreview } from '../../src/renderers/text-preview';
import { FormatterClient, type FormatterWorker } from '../../src/formatters/client';
import type { FormatRequest } from '../../src/formatters/contracts';
import { defaultViewState, type DocumentEntry } from '../../src/domain/document';
import type { RenderContext, TextPreviewFactory } from '../../src/renderers/contracts';

const client = { async resolveResource(): Promise<never> { throw new Error('NO_RESOURCE'); }, async readResource(): Promise<never> { throw new Error('NO_RESOURCE'); }, async registerLink() { return { linkId: 'link', kind: 'external' as const }; }, async issueLinkGesture() { return 'gesture'; }, async resolveDocumentLink(): Promise<never> { throw new Error('NO_LINK'); }, async openExternalLink() {} };
const surface = () => ({ stage: vi.fn(() => ({}) as HTMLElement), commit: vi.fn(), remove: vi.fn() });
const resources = { own() {}, async dispose() {} };
const stamp = { documentId: 'doc', rendererGeneration: 1, bufferRevision: 0, requestId: 'request-1' };
const context = (): RenderContext => ({ documentId: 'doc', generation: 1, signal: new AbortController().signal, resources, publish() {} });
it('product factory is exclusively claimed by one host and is unavailable after final disposal', async () => {
  const factory = createTextProductRendererFactory({ client });
  const first = new TextPreviewHost({ factory, surface: surface(), onEvent() {} });
  expect(() => new TextPreviewHost({ factory, surface: surface(), onEvent() {} })).toThrow('TEXT_PREVIEW_FACTORY_ALREADY_OWNED');
  await first.clear(1); await first.dispose();
  expect(() => new TextPreviewHost({ factory, surface: surface(), onEvent() {} })).toThrow('TEXT_PREVIEW_FACTORY_ALREADY_OWNED');
  await expect(factory('text', context())).rejects.toMatchObject({ name: 'AbortError' });
});
it('host preserves factory services through clear and invokes the final disposer once without waiting for a late loader', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const adapter = { async prepareText() {}, async mount() {}, async restore() {}, capture: () => defaultViewState('text'), getOutline: () => [], async navigate() {}, dispose: vi.fn(async () => {}) };
  const factory: TextPreviewFactory = Object.assign(async () => { await gate; return adapter; }, { claimHost: vi.fn(), dispose: vi.fn(async () => {}) });
  const host = new TextPreviewHost({ factory, surface: surface(), onEvent() {} });
  const entry = { id: 'doc', kind: 'text', viewState: defaultViewState('text') } as DocumentEntry;
  const opening = host.activate(entry, 1, { resources, resourceScopeToken: 'resource', snapshot: { documentId: 'doc', kind: 'text', language: null, text: 'draft', bufferRevision: 0 } });
  await host.clear(2); expect(factory.dispose).not.toHaveBeenCalled();
  const disposal = host.dispose(); expect(host.dispose()).toBe(disposal); await disposal; expect(factory.dispose).toHaveBeenCalledOnce();
  release(); await opening; expect(adapter.dispose).toHaveBeenCalledOnce(); expect(factory.dispose).toHaveBeenCalledOnce();
});
it('a revision adapter aborts its own task and never disposes a borrowed completed formatter', async () => {
  const dispose = vi.fn(), format = vi.fn(async (request: FormatRequest, _signal?: AbortSignal) => ({ stamp: request.stamp, ok: true as const, text: request.text, durationMs: 0 }));
  const adapter = createTextLinePreview({ formatter: { format, dispose } as Pick<FormatterClient, 'format'>,
    themeProvider: { snapshot: () => ({ effective: 'light', epoch: 0 }), subscribe: () => () => {} },
    i18n: new I18nService({ languages: ['en'] }) });
  const run = context(); await adapter.prepareText({ stamp, resourceScopeToken: 'resource', snapshot: { documentId: 'doc', kind: 'code', language: 'json', text: '{"x":1}', bufferRevision: 0 } }, run);
  const taskSignal = format.mock.calls[0][1]!; await adapter.dispose(); expect(taskSignal.aborted).toBe(true); expect(dispose).not.toHaveBeenCalled();
});
it('completed FormatterClient requests reuse the same worker after previous request signals abort', async () => {
  class TestWorker implements FormatterWorker {
    onmessage: FormatterWorker['onmessage'] = null; onerror: FormatterWorker['onerror'] = null;
    terminate = vi.fn(); postMessage = vi.fn();
  }
  const workers: TestWorker[] = [], formatter = new FormatterClient(() => { const worker = new TestWorker(); workers.push(worker); return worker; });
  for (let revision = 0; revision < 5; revision++) {
    const controller = new AbortController(), request: FormatRequest = { stamp: { ...stamp, bufferRevision: revision, requestId: `revision-${revision}` }, language: 'json', text: '{"x":1}' };
    const task = formatter.format(request, controller.signal); await Promise.resolve();
    workers[0].onmessage!({ data: { stamp: request.stamp, ok: true, text: '{\n  "x": 1\n}', durationMs: 1 } } as MessageEvent);
    expect(await task).toMatchObject({ ok: true, stamp: request.stamp }); controller.abort();
    expect(workers).toHaveLength(1); expect(workers[0].terminate).not.toHaveBeenCalled();
  }
  formatter.dispose(); expect(workers[0].terminate).toHaveBeenCalledOnce();
});
