import { afterEach, expect, it, vi } from 'vitest';
import { TextPreviewHost, type TextPreviewHostEvent } from '../../src/app/text-preview-host';
import { defaultViewState, type DocumentEntry } from '../../src/domain/document';
import type { TextSnapshot } from '../../src/editor/buffers';
import type { RenderContext, ResourceScope, TextPreviewAdapter } from '../../src/renderers/contracts';

const snapshot = (revision = 0, text = 'draft', kind: TextSnapshot['kind'] = 'html'): TextSnapshot => ({ documentId: 'doc', bufferRevision: revision, kind, language: null, text });
const entry = { id: 'doc', kind: 'html', viewState: defaultViewState('html') } as DocumentEntry;
function deferred() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; }
function fixture(prepare?: (input: TextSnapshot, context: RenderContext) => Promise<void>, load?: () => Promise<void>) {
  const events: TextPreviewHostEvent[] = [], adapters: TextPreviewAdapter[] = [], contexts: RenderContext[] = [], surface = { stage: vi.fn(() => ({}) as HTMLElement), commit: vi.fn(), remove: vi.fn() };
  const parent: ResourceScope = { own: vi.fn(), dispose: vi.fn(async () => {}) };
  const host = new TextPreviewHost({ surface, onEvent: event => events.push(event), factory: async (_kind, context) => {
    contexts.push(context); if (load) await load();
    const adapter: TextPreviewAdapter = { prepareText: vi.fn(async input => { await prepare?.(input.snapshot, context); }), mount: vi.fn(async () => {}), restore: vi.fn(async () => {}), capture: () => defaultViewState('html'), getOutline: () => [], navigate: vi.fn(async () => {}), dispose: vi.fn(async () => {}), setInteractive: vi.fn() };
    adapters.push(adapter); return adapter;
  } });
  return { host, events, adapters, contexts, surface, parent, activate: (revision = 0) => host.activate(entry, 1, { snapshot: snapshot(revision), resources: parent, resourceScopeToken: 'genuine-independent-authority' }) };
}
afterEach(() => vi.useRealTimers());
it('uses a cancellable 200ms debounce, complete stamps, and a borrowed independent resource scope', async () => {
  vi.useFakeTimers(); const f = fixture(); await f.activate(); const first = f.host.update(snapshot(1)); const second = f.host.update(snapshot(2)); await first;
  await vi.advanceTimersByTimeAsync(199); expect(f.adapters).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1); await second;
  expect(f.adapters).toHaveLength(2); expect(f.events.filter(e => e.type === 'ready').map(e => e.stamp.bufferRevision)).toEqual([0, 2]);
  const stamps = f.events.filter(e => e.type === 'pending').map(e => e.stamp);
  expect(stamps.every(s => s.documentId === 'doc' && s.rendererGeneration === 1 && !!s.requestId)).toBe(true);
  expect(new Set(stamps.map(s => s.requestId)).size).toBe(3);
  await f.host.dispose(); expect(f.parent.dispose).not.toHaveBeenCalled();
});
it('discards a late prepare and ignores its outline/diagnostics even at the same revision', async () => {
  const gate = deferred(); let runs = 0;
  const f = fixture(async (_input, context) => { if (++runs === 1) { await gate.promise; context.publish({ type: 'diagnostic', error: { code: 'OLD', scope: 'document', messageKey: 'old', retryable: false, operationId: 'old' } }); } });
  const old = f.activate(); await Promise.resolve(); await Promise.resolve();
  await f.host.reload(); gate.resolve(); await old;
  expect(f.surface.commit).toHaveBeenCalledOnce(); expect(f.adapters[0].dispose).toHaveBeenCalledOnce();
  expect(f.events.some(e => e.type === 'renderer' && e.event.type === 'diagnostic')).toBe(false);
  expect(f.events.filter(e => e.type === 'ready')).toHaveLength(1); await f.host.dispose();
});
it('retains the old body on failure but disables obsolete outline navigation and interaction', async () => {
  const f = fixture(async input => { if (input.bufferRevision === 1) throw new Error('bad draft'); }); await f.activate();
  const next = f.host.update(snapshot(1)); expect(f.host.isInteractive('doc', 1)).toBe(false);
  await f.host.navigate({ kind: 'html', anchorId: 'old' }); expect(f.adapters[0].navigate).not.toHaveBeenCalled();
  await f.host.reload(); await next;
  expect(f.events.at(-1)).toMatchObject({ type: 'failed', stamp: { bufferRevision: 1 }, retainedBody: true, renderedRevision: 0 });
  expect(f.surface.commit).toHaveBeenCalledOnce(); expect(f.host.capture()?.kind).toBe('html'); await f.host.dispose();
});
it('clears pending timers, releases staged/late allocations, and runs child cleanup without touching parent', async () => {
  vi.useFakeTimers(); const gate = deferred(); const f = fixture(undefined, () => gate.promise); const opening = f.activate();
  const release = vi.fn(); f.contexts[0].resources.own(release);
  await f.host.clear(2); gate.resolve(); await opening;
  expect(release).toHaveBeenCalledOnce(); expect(f.adapters[0].dispose).toHaveBeenCalledOnce(); expect(f.surface.commit).not.toHaveBeenCalled();
  expect(f.parent.dispose).not.toHaveBeenCalled(); await f.host.dispose();
});
it('rejects mismatched snapshot identity and non-increasing environment generations', async () => {
  const f = fixture(); await f.activate();
  expect(() => f.host.update({ ...snapshot(), documentId: 'other' })).toThrow('TEXT_PREVIEW_CONTRACT');
  expect(() => f.activate()).toThrow(RangeError); await f.host.dispose();
});
it('suppresses events from a retained body after a new request before preparation starts', async () => {
  vi.useFakeTimers(); const f = fixture(); await f.activate(); const pending = f.host.update(snapshot(1));
  const count = f.events.length; f.contexts[0].publish({ type: 'outline', outline: [] }); expect(f.events).toHaveLength(count);
  await f.host.clear(2); await pending; expect(f.adapters).toHaveLength(1); await f.host.dispose();
});
it('keeps captured positions while applying the latest workspace preferences on a same-document rebuild', async () => {
  const f = fixture(), view = defaultViewState('markdown');
  const doc = { ...entry, kind: 'markdown', viewState: view } as DocumentEntry;
  const input = { snapshot: snapshot(0, '# Heading', 'markdown'), resources: f.parent, resourceScopeToken: 'scope' };
  await f.host.activate(doc, 1, input);
  f.adapters[0].capture = () => ({ ...view, mode: 'split', sourceLine: 60, preview: { id: 'heading', ratio: .3, fallbackRatio: .4 } });
  await f.host.activate({ ...doc, viewState: { ...view, mode: 'preview', syncEnabled: false, splitRatio: .65 } }, 2, input);
  expect(f.adapters[1].restore).toHaveBeenCalledWith({ ...view, mode: 'preview', syncEnabled: false, splitRatio: .65,
    sourceLine: 60, preview: { id: 'heading', ratio: .3, fallbackRatio: .4 } });
  await f.host.dispose();
});
