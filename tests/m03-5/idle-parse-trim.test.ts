import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TextPreviewHost } from '../../src/app/text-preview-host';
import { defaultViewState, type DocumentEntry } from '../../src/domain/document';
import type { IdleTrimTask, TextPreviewAdapter, TextPreviewFactory, RenderContext } from '../../src/renderers/contracts';
import { MarkdownParseResultCache, MARKDOWN_PARSER_EPOCH } from '../../src/renderers/markdown/parse-result-cache';
import type { ParsedMarkdown } from '../../src/renderers/markdown/model';
import { BufferStore } from '../../src/editor/buffers';
const key = (documentId: string, revision = 0) => ({ documentId, revision, baseVersion: 'base', parserEpoch: MARKDOWN_PARSER_EPOCH });
const model = (text = 'x'): ParsedMarkdown => ({ text, lineStarts: [0], chunks: ['<p>x</p>'], blocks: [], headings: [], outline: [], resources: [], diagrams: [] });
const signal = () => new AbortController().signal;
const gate = () => { let resolve!: () => void; const promise = new Promise<void>(r => resolve = r); return { promise, resolve }; };
function fixture() {
  const cache = new MarkdownParseResultCache(), calls: (string | undefined)[][] = [], adapters: TextPreviewAdapter[] = [], contexts: RenderContext[] = [];
  const scheduled: { task: IdleTrimTask; settled: (task: IdleTrimTask) => void }[] = [];
  let generation = 0, parses = 0, prepareGate: ReturnType<typeof gate> | undefined, disposeGate: ReturnType<typeof gate> | undefined, fail = false;
  const factory: TextPreviewFactory = async (_kind, context) => {
    contexts.push(context);
    const adapter: TextPreviewAdapter = {
      async prepareText(input) { if (prepareGate) { const g = prepareGate; prepareGate = undefined; await g.promise; } context.signal.throwIfAborted(); if (fail) throw Error('parse failed'); const id = input.snapshot.documentId;
        if (!cache.lookup(key(id), 'x', context.signal)) { parses++; cache.admit(key(id), 'x', model(), context.signal); } },
      async mount() {}, async restore() {}, capture: () => defaultViewState('markdown'), getOutline: () => [], async navigate() {},
      async dispose() { if (disposeGate) { const g = disposeGate; disposeGate = undefined; await g.promise; } },
    }; adapters.push(adapter); return adapter;
  };
  factory.scheduleIdleTrim = (ids, canTrim, settled) => { const task = cache.scheduleIdleTrim(ids, () => { const ready = canTrim(); if (ready) calls.push([...ids]); return ready; }, settled); if (task) scheduled.push({ task, settled }); return task; };
  factory.dispose = () => cache.dispose();
  const host = new TextPreviewHost({ factory, onEvent() {}, surface: { stage: () => ({}) as HTMLElement, commit() {}, remove() {} } });
  const activate = (id = 'doc') => host.activate({ id, kind: 'markdown', viewState: defaultViewState('markdown') } as DocumentEntry, ++generation,
    { snapshot: { documentId: id, kind: 'markdown', bufferRevision: 0, baseVersion: 'base', language: null, text: 'x' }, resources: { own() {}, async dispose() {} }, resourceScopeToken: 'scope-' + generation });
  return { host, cache, calls, contexts, adapters, scheduled, activate, generation: () => ++generation, parses: () => parses, prepare: (g: ReturnType<typeof gate>) => prepareGate = g, cleanup: (g: ReturnType<typeof gate>) => disposeGate = g, fail: (v: boolean) => fail = v };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
describe('one idle pure-parse trim after stable text lifecycle', () => {
  it.each([
    { ids: [undefined, undefined], expected: [] },
    { ids: ['', undefined], expected: [] },
    { ids: ['4', '4', undefined, ''], expected: ['2', '3', '4'] },
    { ids: ['0', '1', '0', undefined, ''], expected: ['0', '1', '3', '4'] },
  ])('normalizes optional/duplicate/empty IDs in the cache: $ids', ({ ids, expected }) => {
    const cache = new MarkdownParseResultCache();
    for (let i = 0; i < 5; i++) cache.admit(key(String(i)), 'x', model(), signal());
    cache.prepareIdleTrim(ids)();
    expect(cache.size).toBe(expected.length);
    for (let i = 0; i < 5; i++) expect(!!cache.lookup(key(String(i)), 'x', signal())).toBe(expected.includes(String(i)));
    cache.dispose();
  });
  it('forwards a missing committed ID after failed cross-document navigation', async () => {
    const f = fixture();
    for (const id of ['b', 'c', 'd', 'e', 'a']) await f.activate(id);
    f.fail(true); await f.activate('b');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(f.calls).toEqual([['b', undefined]]); expect(f.cache.size).toBe(3);
    for (const id of ['b', 'a', 'e']) expect(f.cache.lookup(key(id), 'x', signal())).toBeDefined();
    await f.host.dispose();
  });
  it('cachetask cancel/dispose makes dequeuedcallback inert and never settles a newer task', async () => {
    const cache = new MarkdownParseResultCache(), spy = vi.spyOn(globalThis, 'setTimeout'), ready = vi.fn(() => true), settled = vi.fn();
    for (let i = 0; i < 5; i++) cache.admit(key(String(i)), 'x', model(), signal());
    const old = cache.scheduleIdleTrim(['4'], ready, settled)!, oldCallback = spy.mock.calls.at(-1)![0] as () => void;
    old(); expect(settled).toHaveBeenCalledExactlyOnceWith(old);
    const current = cache.scheduleIdleTrim(['4'], ready, settled)!; oldCallback(); old(); expect(cache.size).toBe(5); expect(ready).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(20_000); expect(cache.size).toBe(3); expect(settled).toHaveBeenLastCalledWith(current);
    const last = cache.scheduleIdleTrim(['4'], ready, settled)!, callback = spy.mock.calls.at(-1)![0] as () => void; cache.dispose(); callback(); last();
    expect(cache.size).toBe(0); expect(ready).toHaveBeenCalledTimes(1); expect(settled).toHaveBeenCalledTimes(3); expect(vi.getTimerCount()).toBe(0); spy.mockRestore();
  });
  it('host ignores oldsettled and still cancels the exactnew task;completion clears its token', async () => {
    const f = fixture(); await f.activate('a'); const old = f.scheduled[0]; await f.activate('b'); await vi.advanceTimersByTimeAsync(0); const current = f.scheduled[1];
    old.settled(old.task); const release = f.host.holdIdle(); expect(vi.getTimerCount()).toBe(0); release(); expect(f.scheduled).toHaveLength(3);
    current.settled(current.task); await vi.advanceTimersByTimeAsync(20_000); expect(f.calls).toEqual([['b', 'b']]); expect(vi.getTimerCount()).toBe(0);
    const next = f.host.holdIdle(); next(); expect(f.scheduled).toHaveLength(4); await f.host.dispose();
  });
  it('completed callback cannot reuse predicate/notify or oldwatermark after new admission', async () => {
    const cache = new MarkdownParseResultCache(), spy = vi.spyOn(globalThis, 'setTimeout'), ready = vi.fn(() => true), settled = vi.fn();
    for (let i = 0; i < 5; i++) cache.admit(key(String(i)), 'x', model(), signal());
    const task = cache.scheduleIdleTrim(['4'], ready, settled)!, callback = spy.mock.calls.at(-1)![0] as () => void;
    await vi.advanceTimersByTimeAsync(20_000); expect(ready).toHaveBeenCalledTimes(1); expect(settled).toHaveBeenCalledExactlyOnceWith(task);
    cache.admit(key('new'), 'x', model(), signal()); task(); callback(); expect(cache.size).toBe(4); expect(ready).toHaveBeenCalledTimes(1); expect(settled).toHaveBeenCalledTimes(1);
    cache.dispose(); spy.mockRestore();
  });
  it('an already dispatched oldtimer cannot trim or unset the newdebounce/navigation timer', async () => {
    const spy = vi.spyOn(globalThis, 'setTimeout'), f = fixture(); await f.activate('a');
    const old = spy.mock.calls.find(args => args[1] === 20_000)![0] as () => void;
    await vi.advanceTimersByTimeAsync(19_950);
    const changed = f.host.update({ documentId: 'a', kind: 'markdown', language: null, baseVersion: 'base', bufferRevision: 1, text: 'x' });
    old(); expect(f.calls).toHaveLength(0); await vi.advanceTimersByTimeAsync(200); await changed;
    old(); expect(f.calls).toHaveLength(0); await vi.advanceTimersByTimeAsync(19_999); expect(f.calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1); expect(f.calls).toEqual([['a', 'a']]); await f.host.dispose(); old(); expect(f.calls).toHaveLength(1); spy.mockRestore();
  });
  it('does nothing at19s, trims at20s, protects active body and twoMRU', async () => {
    const f = fixture(); for (let i = 0; i < 7; i++) await f.activate(String(i));
    await vi.advanceTimersByTimeAsync(19_000); expect(f.calls).toHaveLength(0); expect(f.cache.size).toBe(7);
    await vi.advanceTimersByTimeAsync(1000); expect(f.calls).toEqual([['6', '6']]); expect(f.cache.size).toBe(3);
    for (const id of ['4', '5', '6']) expect(f.cache.lookup(key(id), 'x', signal())).toBeDefined();
    expect(f.host.isInteractive('6', 7)).toBe(true); await f.host.dispose();
  });
  it('retains four10s-separated20docrounds;idle leaves3;next20 costs17misses', async () => {
    const f = fixture(); await f.activate('0');
    for (let round = 0; round < 4; round++) { for (const i of [...Array.from({ length: 19 }, (_, i) => i + 1), 0]) await f.activate(String(i)); await vi.advanceTimersByTimeAsync(10_000); }
    expect(f.calls).toHaveLength(0); expect(f.parses()).toBe(20); expect(f.cache.size).toBe(20);
    await vi.advanceTimersByTimeAsync(10_000); expect(f.cache.size).toBe(3);
    for (const i of [...Array.from({ length: 19 }, (_, i) => i + 1), 0]) await f.activate(String(i));
    expect(f.parses()).toBe(37); expect(f.cache.size).toBe(20); await f.host.dispose();
  });
  it('newnavigation cancelsoldtimer before asyncsource reads and rearms once settled', async () => {
    const f = fixture(); await f.activate('a'); await vi.advanceTimersByTimeAsync(19_000);
    const release = f.host.holdIdle(); await vi.advanceTimersByTimeAsync(30_000); expect(f.calls).toHaveLength(0);
    await f.activate('b'); release(); await vi.advanceTimersByTimeAsync(19_999); expect(f.calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1); expect(f.calls).toEqual([['b', 'b']]); await f.host.dispose();
  });
  it('waits for oldadaptercleanup;lateworker holds timer until settled withoutpolling', async () => {
    const f = fixture(); await f.activate('a'); const oldCleanup = gate(); f.cleanup(oldCleanup); await f.activate('b');
    await vi.advanceTimersByTimeAsync(25_000); expect(f.calls).toHaveLength(0); oldCleanup.resolve(); await vi.advanceTimersByTimeAsync(19_999); expect(f.calls).toHaveLength(0); await vi.advanceTimersByTimeAsync(1); expect(f.calls).toHaveLength(1);
    const late = gate(); f.prepare(late); const old = f.activate('late'); await Promise.resolve(); await Promise.resolve(); await f.activate('c');
    await vi.advanceTimersByTimeAsync(25_000); expect(f.calls).toHaveLength(1); late.resolve(); await old;
    await vi.advanceTimersByTimeAsync(20_000); expect(f.calls).toHaveLength(2); expect(f.cache.lookup(key('late'), 'x', signal())).toBeUndefined(); await f.host.dispose();
  });
  it('failure protects retainedbody and successfulretry resets deadline', async () => {
    const f = fixture(); await f.activate('a'); f.fail(true); await f.host.update({ documentId: 'a', kind: 'markdown', language: null, text: 'x', baseVersion: 'base', bufferRevision: 1 }, { immediate: true });
    await vi.advanceTimersByTimeAsync(19_000); expect(f.calls).toHaveLength(0); f.fail(false); await f.host.reload();
    await vi.advanceTimersByTimeAsync(19_999); expect(f.calls).toHaveLength(0); await vi.advanceTimersByTimeAsync(1); expect(f.calls).toEqual([['a', 'a']]); await f.host.dispose();
  });
  it('bodyrevisionrequest cancels timer synchronously during debounce', async () => {
    const f = fixture(); await f.activate('a'); await vi.advanceTimersByTimeAsync(19_950);
    const change = f.host.update({ documentId: 'a', kind: 'markdown', language: null, text: 'x', baseVersion: 'base', bufferRevision: 1 });
    await vi.advanceTimersByTimeAsync(199); expect(f.calls).toHaveLength(0); await vi.advanceTimersByTimeAsync(1); await change;
    await vi.advanceTimersByTimeAsync(19_999); expect(f.calls).toHaveLength(0); await vi.advanceTimersByTimeAsync(1); expect(f.calls).toHaveLength(1); await f.host.dispose();
  });
  it('clear is not immediateeviction;stablefinalclear dropsderivedall;newactivation supersedes', async () => {
    const f = fixture(); await f.activate('a'); await f.activate('b'); await f.host.clear(f.generation()); expect(f.cache.size).toBe(2);
    await vi.advanceTimersByTimeAsync(19_000); await f.activate('c'); await vi.advanceTimersByTimeAsync(1000); expect(f.calls).toHaveLength(0);
    await f.host.clear(f.generation()); await vi.advanceTimersByTimeAsync(20_000); expect(f.calls).toEqual([[undefined, undefined]]); expect(f.cache.size).toBe(0); await f.host.dispose();
  });
  it('oldtimer never removes newerentries,replacedrevision or reused graph', async () => {
    const cache = new MarkdownParseResultCache(); for (let i = 0; i < 7; i++) cache.admit(key(String(i)), 'x', model(), signal());
    const trim = cache.prepareIdleTrim(['6']); cache.lookup(key('0'), 'x', signal()); cache.admit(key('1', 1), 'x', model(), signal()); cache.admit(key('new'), 'x', model(), signal()); trim();
    for (const k of [key('6'), key('0'), key('1', 1), key('new')]) expect(cache.lookup(k, 'x', signal())).toBeDefined();
    expect(cache.lookup(key('2'), 'x', signal())).toBeUndefined(); expect(cache.retainedCharge).toBeGreaterThan(0);
    const close = cache.prepareIdleTrim([]); cache.admit(key('newer'), 'x', model(), signal()); close(); expect(cache.size).toBe(1); cache.dispose();
  });
  it('dispose invalidatestimer/heldrelease and clears once without latecallback', async () => {
    const f = fixture(); await f.activate(); const release = f.host.holdIdle(); await f.host.dispose(); release();
    await vi.advanceTimersByTimeAsync(100_000); expect(f.calls).toHaveLength(0); expect(f.cache.size).toBe(0); expect(vi.getTimerCount()).toBe(0);
  });
  it('derivedtrim does not mutate Buffer/Undo/selection/savecapture orbaseline', async () => {
    const f = fixture(), buffers = new BufferStore(); buffers.open({ documentId: 'draft', kind: 'markdown', writable: true, baseVersion: 'native-base', bytes: new TextEncoder().encode('x') });
    buffers.apply('draft', { changes: { from: 1, insert: 'draft' }, selection: { anchor: 3 } }); const pending = buffers.captureSave('draft'), state = buffers.get('draft').state;
    for (let i = 0; i < 5; i++) await f.activate(String(i)); await vi.advanceTimersByTimeAsync(20_000);
    expect(buffers.get('draft').state).toBe(state); expect(buffers.get('draft').dirty).toBe(true); expect(buffers.get('draft').baseVersion).toBe('native-base'); expect(buffers.hasPendingSave('draft')).toBe(true); expect(buffers.matches(buffers.captureVersion('draft'))).toBe(true);
    buffers.releaseSave(pending); expect(buffers.undo('draft').accepted).toBe(true); expect(buffers.get('draft').state.doc.toString()).toBe('x'); expect(buffers.redo('draft').accepted).toBe(true); await f.host.dispose();
  });
});
