import { expect, it, vi } from 'vitest';
import { RendererRegistry } from '../../src/app/renderer-registry';
import { RendererHost } from '../../src/app/renderer-host';
import { TextPreviewHost } from '../../src/app/text-preview-host';
import { defaultViewState, type DocumentEntry } from '../../src/domain/document';
import type { AuthorizedRead, RendererAdapter, RenderContext, TextPreviewAdapter } from '../../src/renderers/contracts';
import { createTextPreviewSearchTarget } from '../../src/search/text-target';
import type { PdfPreviewStatus } from '../../src/search/contracts';
const entry = { id: 'doc', kind: 'pdf', fileRef: {}, viewState: defaultViewState('pdf') } as DocumentEntry;
const surface = () => ({ stage: vi.fn(() => ({}) as HTMLElement), commit: vi.fn(), remove: vi.fn() });
const resources = { own() {}, async dispose() {} };
function baseAdapter(): RendererAdapter {
  return { async prepare() {}, async mount() {}, async restore() {}, capture: () => defaultViewState('pdf'), getOutline: () => [], async navigate() {}, async dispose() {} };
}
const context: RenderContext = { documentId: entry.id, generation: 1, signal: new AbortController().signal, resources, publish() {} };
const read: AuthorizedRead = { resources, async dispose() {}, document: { documentId: entry.id, kind: 'pdf', readToken: 'authorized', sizeBytes: 1, modifiedMs: 0, resourceRootLabel: '', async readRange() { return new ArrayBuffer(1); } } };
it('lazy registry preserves absence of optional methods and forwards actual loaded capabilities with this binding', async () => {
  const registry = new RendererRegistry(); const legacy = baseAdapter(); registry.registerLoader('pdf', async () => legacy);
  const proxy = registry.create('pdf'); expect(proxy.getSearchTarget).toBeUndefined(); expect(proxy.command).toBeUndefined(); await proxy.prepare(read.document, context);
  expect(proxy.command).toBeUndefined(); expect(proxy.subscribePreviewStatus).toBeUndefined(); await proxy.dispose();
  const capable = { ...baseAdapter(), tag: 42, command: vi.fn(async function(this: {tag:number}) { expect(this.tag).toBe(42); return { accepted: true as const }; }), getPreviewStatus() { return { documentId: 'doc', generation: 1, page: 1, pageCount: 3 }; } };
  const next = new RendererRegistry(); next.registerLoader('pdf', async () => capable); const loaded = next.create('pdf'); await loaded.prepare(read.document, context);
  expect(await loaded.command?.({ type: 'next-page' })).toEqual({ accepted: true }); expect(loaded.getPreviewStatus?.()?.pageCount).toBe(3); await loaded.dispose(); expect(loaded.command).toBeUndefined();
});
it.each(['commit', 'failure', 'dispose'] as const)('PDF reload retains committed commands/search/status while pending, then handles %s without stale authority', async outcome => {
  const command = vi.fn(async () => ({ accepted: true as const })), locate = vi.fn(), observers: Array<(status: PdfPreviewStatus | null) => void> = [];
  let ordinal = 0, finishPrepare!: () => void;
  const pendingPrepare = new Promise<void>(resolve => { finishPrepare = resolve; });
  const host = new RendererHost({ source: { open: async () => read }, surface: surface(), onEvent() {}, factory() {
    const currentGeneration = ++ordinal;
    const target = createTextPreviewSearchTarget({ stamp: { documentId: 'doc', rendererGeneration: currentGeneration, bufferRevision: 0, requestId: `pdf-${currentGeneration}` }, text: 'needle', navigate: locate, clear() {} });
    return { ...baseAdapter(), async prepare() {
      if (currentGeneration === 2) { await pendingPrepare; if (outcome === 'failure') throw Error('bad replacement PDF'); }
    }, command, getSearchTarget: () => target,
      getPreviewStatus: () => ({ documentId: 'doc', generation: currentGeneration, page: 2, pageCount: 3 }),
      subscribePreviewStatus(callback) { observers.push(callback); return () => {}; } };
  } });
  const statuses: Array<PdfPreviewStatus | null> = []; host.subscribePreviewStatus(status => statuses.push(status));
  expect(await host.command({ type: 'next-page' })).toMatchObject({ accepted: false }); await host.activate(entry, 1);
  const target = host.getSearchTarget()!, result = await target.search({ text: 'needle', caseSensitive: false, requestId: 'find-1' });
  const reload = host.reload(entry, 2);
  await vi.waitFor(() => expect(ordinal).toBe(2));
  // A same-document candidate cannot revoke the readable committed PDF.
  expect(host.getSearchTarget()).toBe(target);
  expect(host.getPreviewStatus()).toMatchObject({ generation: 2, pageCount: 3 });
  expect(await host.command({ type: 'next-page' })).toEqual({ accepted: true });
  expect(await target.navigate(result, 0)).toMatchObject({ accepted: true }); expect(locate).toHaveBeenCalledOnce();
  if (outcome === 'dispose') await host.dispose();
  finishPrepare(); await reload;
  if (outcome === 'failure') {
    expect(host.getSearchTarget()).toBe(target); expect(host.getPreviewStatus()?.pageCount).toBe(3);
    expect(await host.command({ type: 'next-page' })).toEqual({ accepted: true });
    expect(await target.navigate(result, 0)).toMatchObject({ accepted: true });
  } else {
    expect(await target.navigate(result, 0)).toMatchObject({ accepted: false, reason: 'STALE_RESULT' });
    if (outcome === 'commit') expect(host.getSearchTarget()?.stamp.rendererGeneration).toBe(2);
    else expect(host.getSearchTarget()).toBeNull();
    const oldCount = statuses.length; observers[0]({ documentId: 'doc', generation: 1, page: 3, pageCount: 3 }); expect(statuses).toHaveLength(oldCount);
  }
  await host.dispose(); expect(host.getPreviewStatus()).toBeNull();
  expect(await target.navigate(result, 0)).toMatchObject({ accepted: false, reason: 'STALE_RESULT' });
});
it('text host binds all four preview stamp fields and prevents searching retained stale DOM', async () => {
  const textEntry = { ...entry, kind: 'text', viewState: defaultViewState('text') } as DocumentEntry;
  const clear = vi.fn();
  let navigate = vi.fn();
  const host = new TextPreviewHost({ surface: surface(), onEvent() {}, debounceMs: 0, factory() {
    let target: ReturnType<typeof createTextPreviewSearchTarget>;
    const adapter: TextPreviewAdapter = { async prepareText(input) { target = createTextPreviewSearchTarget({ stamp: input.stamp, text: input.snapshot.text, navigate, clear }); }, async mount() {}, async restore() {}, capture: () => defaultViewState('text'), getOutline: () => [], async navigate() {}, async dispose() {}, getSearchTarget: () => target };
    return adapter;
  } });
  const snapshot = { documentId: 'doc', kind: 'text' as const, language: null, bufferRevision: 1, text: 'needle' };
  await host.activate(textEntry, 1, { snapshot, resources, resourceScopeToken: 'resource' });
  const target = host.getSearchTarget()!, result = await target.search({ text: 'needle', caseSensitive: true, requestId: 'find-1' });
  clear.mockClear();
  const update = host.update({ ...snapshot, bufferRevision: 2 });
  expect(host.getSearchTarget()).toBeNull();
  expect(clear).toHaveBeenCalledOnce();
  target.clear();
  await expect(target.search({ text: 'needle', caseSensitive: true, requestId: 'stale' })).rejects.toMatchObject({ name: 'AbortError' });
  expect(await target.navigate(result, 0)).toMatchObject({ accepted: false, reason: 'STALE_RESULT' });
  expect(navigate).not.toHaveBeenCalled();
  expect(clear).toHaveBeenCalledOnce();
  await update; expect(host.getSearchTarget()?.stamp.bufferRevision).toBe(2); expect(host.getSearchTarget()?.stamp.requestId).not.toBe(target.stamp.requestId); await host.dispose(); navigate = vi.fn();
});
