import { afterEach, expect, it, vi } from 'vitest';
import { TextPreviewHost, type TextPreviewHostEvent } from '../../src/app/text-preview-host';
import { defaultViewState, type DocumentEntry } from '../../src/domain/document';
import type { TextSnapshot } from '../../src/editor/buffers';
import type { RenderContext, ResourceScope, TextPreviewAdapter } from '../../src/renderers/contracts';

const snapshot = (revision = 0, text = 'draft', kind: TextSnapshot['kind'] = 'html'): TextSnapshot => ({ documentId: 'doc', bufferRevision: revision, kind, language: null, text });
const entry = { id: 'doc', kind: 'html', viewState: defaultViewState('html') } as DocumentEntry;
function deferred() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; }
function fixture(prepare?: (input: TextSnapshot, context: RenderContext) => Promise<void>, load?: () => Promise<void>, mount?: (context: RenderContext) => Promise<void>, tryRefresh?: TextPreviewAdapter['tryRefresh']) {
  const events: TextPreviewHostEvent[] = [], adapters: TextPreviewAdapter[] = [], contexts: RenderContext[] = [], surface = { stage: vi.fn(() => ({}) as HTMLElement), commit: vi.fn(), remove: vi.fn() };
  const scriptPermissions: (boolean | undefined)[] = [];
  const parent: ResourceScope = { own: vi.fn(), dispose: vi.fn(async () => {}) };
  const host = new TextPreviewHost({ surface, onEvent: event => events.push(event), factory: async (_kind, context, options) => {
    scriptPermissions.push(options?.allowHtmlScripts);
    contexts.push(context); if (load) await load();
    const adapter: TextPreviewAdapter = { tryRefresh, prepareText: vi.fn(async input => { await prepare?.(input.snapshot, context); }), mount: vi.fn(async () => { await mount?.(context); }), restore: vi.fn(async () => {}), capture: () => defaultViewState('html'), getOutline: () => [], navigate: vi.fn(async () => {}), dispose: vi.fn(async () => {}), setInteractive: vi.fn() };
    adapters.push(adapter); return adapter;
  } });
  return { host, events, adapters, contexts, surface, parent, scriptPermissions,
    activate: (revision = 0, generation = 1, allowHtmlScripts?: boolean) => host.activate(entry, generation,
      { snapshot: snapshot(revision), resources: parent, resourceScopeToken: 'genuine-independent-authority', allowHtmlScripts }) };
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
it('publishes only the restored heading when a staged preview first reports the top of the document', async () => {
  const f = fixture(undefined, undefined, async context => {
    context.publish({ type: 'current-heading', id: 'top' });
    context.publish({ type: 'current-heading', id: 'restored' });
  });
  await f.activate();
  f.contexts[0].publish({ type: 'current-heading', id: 'next' });
  expect(f.events.flatMap(event => event.type === 'renderer' && event.event.type === 'current-heading' ? [event.event.id] : []))
    .toEqual(['restored', 'next']);
  await f.host.dispose();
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
  await f.host.activate({ ...doc, viewState: { ...view, mode: 'preview', syncEnabled: false, splitRatio: .65, zoomPercent: 125 } }, 2, input);
  expect(f.adapters[1].restore).toHaveBeenCalledWith({ ...view, mode: 'preview', syncEnabled: false, splitRatio: .65, zoomPercent: 125,
    sourceLine: 60, preview: { id: 'heading', ratio: .3, fallbackRatio: .4 } });
  await f.host.dispose();
});

it('removes a committed scripted page before rebuilding after revoke or edit', async () => {
  vi.useFakeTimers();
  const f = fixture();
  await f.activate(0, 1, true);
  const first = f.surface.commit.mock.calls[0][0];
  f.host.revokeHtmlScripts();
  expect(f.surface.remove).toHaveBeenCalledWith(first);
  expect(f.contexts[0].signal.aborted).toBe(true);
  expect(f.host.isInteractive('doc', 1)).toBe(false);
  await f.host.reload();
  await f.activate(0, 2, true);
  const second = f.surface.commit.mock.calls[2][0];
  const edit = f.host.update(snapshot(1));
  expect(f.surface.remove).toHaveBeenCalledWith(second);
  expect(f.contexts[2].signal.aborted).toBe(true);
  expect(f.scriptPermissions).toEqual([true, false, true]);
  await vi.advanceTimersByTimeAsync(200); await edit;
  expect(f.scriptPermissions).toEqual([true, false, true, false]);
  await f.host.dispose();
});

it('revoking during scripted mount aborts and removes the stage without discarding the static body', async () => {
  const started = deferred(), finish = deferred();
  const f = fixture(undefined, undefined, async context => {
    if (context.generation === 2) { started.resolve(); await finish.promise; }
  });
  await f.activate(0, 1, false);
  const enabling = f.activate(0, 2, true);
  await started.promise;
  const stage = f.surface.stage.mock.results[1].value;
  f.host.revokeHtmlScripts();
  expect(f.contexts[1].signal.aborted).toBe(true);
  expect(f.surface.remove).toHaveBeenCalledExactlyOnceWith(stage);
  finish.resolve(); await enabling;
  expect(f.surface.commit).toHaveBeenCalledOnce();
  expect(f.adapters[1].dispose).toHaveBeenCalledOnce();
  await f.host.reload();
  expect(f.scriptPermissions).toEqual([false, true, false]);
  await f.host.dispose();
});

it('hands the surface to a verified replacement once and ignores a superseded preparation', async () => {
  const gate = deferred(), started = deferred(), refresh = vi.fn(() => []);
  const f = fixture(async input => {
    if (input.bufferRevision === 1) { started.resolve(); await gate.promise; }
  }, undefined, undefined, refresh);
  const doc = { ...entry, kind: 'markdown', viewState: defaultViewState('markdown') } as DocumentEntry;
  const disk = (revision: number, baseVersion: string) => ({ ...snapshot(revision, 'text', 'markdown'), baseVersion });
  await f.host.activate(doc, 1, { snapshot: disk(0, 'initial'), resources: f.parent, resourceScopeToken: 'scope' });
  const first = f.adapters[0];
  const pending = f.host.update(disk(1, 'lost'), { immediate: true });
  await started.promise;
  await f.host.update(disk(2, 'latest'), { immediate: true });
  gate.resolve(); await pending;
  expect(refresh).toHaveBeenCalledExactlyOnceWith(first, doc.viewState);
  expect(f.adapters[2].mount).not.toHaveBeenCalled();
  expect(f.events.filter(e => e.type === 'ready').map(e => e.stamp.bufferRevision)).toEqual([0, 2]);
  expect(first.dispose).toHaveBeenCalledOnce();
  expect(f.surface.remove).not.toHaveBeenCalled();
  expect(f.surface.stage).toHaveBeenCalledOnce();
  expect(f.host.isInteractive(doc.id, 1)).toBe(true);
  await f.host.clear(2);
  expect(f.surface.remove).toHaveBeenCalledExactlyOnceWith(f.surface.stage.mock.results[0].value);
  await f.host.dispose();
});

it('requires the same activation and a new baseline before offering a surface for refresh', async () => {
  const refresh = vi.fn(() => undefined);
  const f = fixture(undefined, undefined, undefined, refresh);
  const doc = { ...entry, kind: 'markdown', viewState: defaultViewState('markdown') } as DocumentEntry;
  const disk = (revision: number, baseVersion?: string) => ({ ...snapshot(revision, 'text', 'markdown'), baseVersion });
  const activate = (generation: number, revision: number, baseVersion?: string) => f.host.activate(doc, generation,
    { snapshot: disk(revision, baseVersion), resources: f.parent, resourceScopeToken: 'scope' });
  await activate(1, 0);
  await f.host.update(disk(1, 'base'), { immediate: true });
  await f.host.update(disk(2, 'base'), { immediate: true });
  await activate(2, 3, 'reopened');
  expect(refresh).not.toHaveBeenCalled();
  await f.host.update(disk(4, 'external'), { immediate: true });
  expect(refresh).toHaveBeenCalledOnce();
  expect(f.surface.commit).toHaveBeenCalledTimes(5);
  await f.host.dispose();
});
