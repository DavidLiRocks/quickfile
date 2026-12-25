import { describe, it, expect, vi } from 'vitest';
import { RendererHost, type HostEvent } from '../../src/app/renderer-host';
import type { AuthorizedRead, RenderContext, RendererAdapter } from '../../src/renderers/contracts';
import { defaultViewState, type DocumentEntry } from '../../src/domain/document';
import type { PdfPreviewStatus, PreviewCapabilities } from '../../src/search/contracts';
import { createPreviewSearchTarget } from '../../src/search/target';
import { register, deferred, ticks } from '../domain/helpers';
function adapter() {
  let context!: RenderContext, enabled = true;
  const listeners = new Set<(s: PdfPreviewStatus) => void>();
  const view = { ...defaultViewState('pdf'), page: 2 };
  const status = () => ({ documentId: context.documentId, generation: context.generation, page: view.page, pageCount: 6 });
  let target: ReturnType<typeof createPreviewSearchTarget>;
  const value = {
    prepare: vi.fn(async (_: unknown, ctx: RenderContext) => { context = ctx; target = createPreviewSearchTarget({
      stamp: { documentId: ctx.documentId, rendererGeneration: ctx.generation, bufferRevision: 0, requestId: 'pdf' }, scope: 'pdf', signal: ctx.signal, isCurrent: () => enabled,
      collect: async () => ({ locations: [{ kind: 'pdf', page: 2, textItem: 0, offset: 0, endTextItem: 0, endOffset: 3 }], status: 'ok', truncated: false, searchedUnits: 1, totalUnits: 1 }),
      locate: async () => ({ accepted: true }), clearHighlight: () => {},
    }); }),
    mount: vi.fn(async () => {}), restore: vi.fn(async () => {}), capture: () => ({ ...view }),
    getOutline: () => [{ id: 'p2', label: 'author', level: 1, target: { kind: 'pdf' as const, page: 2, x: null, y: null }, children: [] }],
    navigate: vi.fn(async () => { if (!enabled) throw Error('disabled'); }), dispose: vi.fn(async () => {}),
    setInteractive: vi.fn((next: boolean) => { enabled = next; }), getSearchTarget: () => target,
    getPreviewStatus: status, subscribePreviewStatus: (listener: (s: PdfPreviewStatus | null) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    command: vi.fn(async () => { if (!enabled) return { accepted: false as const, reason: 'UNAVAILABLE' }; view.page++; for (const listener of listeners) listener(status()); return { accepted: true as const }; }),
  } satisfies RendererAdapter & PreviewCapabilities & { setInteractive(enabled: boolean): void };
  return value;
}
function harness() {
  const entry = { ...register(['A']).documents[0], kind: 'pdf', viewState: defaultViewState('pdf') } as DocumentEntry;
  const aa = adapter(), bb = adapter(), cc = adapter(), adapters = [aa, bb, cc], events: HostEvent[] = [], statuses: (PdfPreviewStatus | null)[] = [];
  const read = (): AuthorizedRead => ({ document: { documentId: entry.id, kind: 'pdf', readToken: crypto.randomUUID(), sizeBytes: 10, modifiedMs: 0, resourceRootLabel: '', readRange: async () => new ArrayBuffer(0) }, resources: { own: () => {}, dispose: async () => {} }, dispose: vi.fn(async () => {}) });
  const host = new RendererHost({ source: { open: async () => read() }, factory: () => adapters.shift()!,
    surface: { stage: () => ({}) as HTMLElement, commit: () => {}, remove: () => {} }, onEvent: event => events.push(event) });
  host.subscribePreviewStatus(status => { statuses.push(status); });
  return { host, entry, aa, bb, cc, read, events, statuses };
}
describe('retained PDF capabilities during candidate preparation and failure', () => {
  it('commits bookmarks that arrive while a replacement is being adopted without publishing them early', async () => {
    const h = harness(); await h.host.activate(h.entry, 1);
    const outline = [{ ...h.bb.getOutline()[0]!, label: 'new version' }];
    await h.host.reloadCandidate(h.entry, 2, h.read(), async () => {
      h.bb.prepare.mock.calls[0]![1].publish({ type: 'outline', outline });
      expect(h.events.some(event => event.generation === 2)).toBe(false);
    }, new AbortController().signal);
    expect(h.events.at(-1)).toMatchObject({ type: 'ready', generation: 2, outline });
    await h.host.dispose();
  });
  it('keeps old navigation, commands, search, outline authority and status through failed candidate', async () => {
    const h = harness(); await h.host.activate(h.entry, 1);
    const search = h.host.getSearchTarget()!, result = await search.search({ text: 'old', caseSensitive: false, requestId: 'old' });
    const prepare = deferred<void>(); h.bb.prepare.mockImplementationOnce(async () => { await prepare.promise; });
    const candidate = h.host.reloadCandidate(h.entry, 2, h.read(), async () => {}, new AbortController().signal);
    const rejected = expect(candidate).rejects.toThrow('bad PDF'); await ticks();
    expect(h.host.isInteractive(h.entry.id, 2)).toBe(true); expect(h.host.isRendererInteractive(h.entry.id, 1)).toBe(true);
    expect(h.host.isRendererInteractive(h.entry.id, 2)).toBe(false);
    expect(h.host.getSearchTarget()).toBe(search); expect(await search.navigate(result, 0)).toEqual({ accepted: true });
    expect(await h.host.command({ type: 'zoom-in' })).toEqual({ accepted: true });
    await h.host.navigate({ kind: 'pdf', page: 2, x: null, y: null }); expect(h.aa.navigate).toHaveBeenCalledOnce();
    prepare.reject(Error('bad PDF')); await rejected;
    expect(h.host.getSearchTarget()).toBe(search); expect(await search.navigate(result, 0)).toEqual({ accepted: true });
    expect(await h.host.command({ type: 'go-to-page', page: 2 })).toEqual({ accepted: true });
    expect(h.statuses.at(-1)).toMatchObject({ documentId: h.entry.id, generation: 2 });
    expect(h.host.capture()?.kind).toBe('pdf'); expect(h.aa.dispose).not.toHaveBeenCalled();
    await h.host.reloadCandidate(h.entry, 3, h.read(), async () => {}, new AbortController().signal);
    expect(h.host.isRendererInteractive(h.entry.id, 1)).toBe(false); expect(h.host.isRendererInteractive(h.entry.id, 3)).toBe(true);
    expect(await search.navigate(result, 0)).toMatchObject({ accepted: false, reason: 'STALE_RESULT' });
    expect(h.aa.dispose).toHaveBeenCalledOnce(); await h.host.dispose();
  });
  it('a late failed candidate cannot restore an old run after another body has committed', async () => {
    const h = harness(); await h.host.activate(h.entry, 1);
    const pending = deferred<void>(); h.bb.prepare.mockImplementationOnce(async () => { await pending.promise; });
    const old = h.host.reloadCandidate(h.entry, 2, h.read(), async () => {}, new AbortController().signal);
    const rejected = expect(old).rejects.toThrow('late'); await ticks();
    await h.host.reloadCandidate(h.entry, 3, h.read(), async () => {}, new AbortController().signal);
    pending.reject(Error('late')); await rejected;
    expect(h.host.isRendererInteractive(h.entry.id, 1)).toBe(false); expect(h.host.isInteractive(h.entry.id, 3)).toBe(true);
    expect(h.aa.setInteractive.mock.calls).toEqual([[false], [true]]); // Only its original staging/commit, never re-enabled.
    expect(h.events.filter(e => e.type === 'failed')).toHaveLength(0);
    expect(await h.host.command({ type: 'zoom-in' })).toEqual({ accepted: true }); await h.host.dispose();
  });
});
