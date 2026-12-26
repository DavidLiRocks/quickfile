import { describe, expect, it, vi } from 'vitest';
import { domRendererSurface, RendererHost, type HostEvent } from '../../src/app/renderer-host';
import { defaultViewState, type DocumentEntry } from '../../src/domain/document';
import type { ReaderError } from '../../src/domain/errors';
import { ReaderFailure, readerError } from '../../src/domain/errors';
import type { AuthorizedRead, DocumentReadContext, RenderContext, RendererAdapter, RendererSurface } from '../../src/renderers/contracts';
import { deferred, register, ticks } from './helpers';

function read(entry: DocumentEntry): AuthorizedRead {
  return {
    document: { documentId: entry.id, kind: entry.kind, readToken: 'lease-' + entry.id, sizeBytes: 10,
      modifiedMs: 0, resourceRootLabel: 'sample', readRange: vi.fn(async () => new ArrayBuffer(0)) },
    resources: { own: vi.fn(), dispose: vi.fn(async () => {}) },
    dispose: vi.fn(async () => {}),
  };
}

function adapter(kind: 'markdown' | 'pdf' = 'markdown') {
  let context: RenderContext | undefined;
  const value = {
    prepare: vi.fn(async (_input, ctx: RenderContext) => { context = ctx; }),
    mount: vi.fn(async () => {}),
    restore: vi.fn(async () => {}),
    capture: vi.fn(() => kind === 'pdf' ? defaultViewState('pdf') : { ...defaultViewState('markdown'), sourceLine: 41 }),
    getOutline: vi.fn(() => [{ id: 'heading', label: 'Heading', level: 1,
      target: { kind: 'markdown' as const, blockId: 'b', sourceLine: 0 }, children: [] }]),
    navigate: vi.fn(async () => {}),
    dispose: vi.fn(async () => {}),
    get context() { return context; },
  } satisfies RendererAdapter & { readonly context?: RenderContext };
  return value;
}

function harness(adapters = [adapter(), adapter(), adapter()]) {
  const entries = register(['A', 'B', 'C']).documents;
  const events: HostEvent[] = [];
  const diagnostics: ReaderError[] = [];
  const reads: AuthorizedRead[] = [];
  let visible: HTMLElement | null = null;
  let ordinal = 0;
  const surface: RendererSurface = {
    stage: vi.fn(() => ({ ordinal: ++ordinal }) as unknown as HTMLElement),
    commit: vi.fn(container => { visible = container; }),
    remove: vi.fn(container => { if (visible === container) visible = null; }),
  };
  const open = vi.fn(async (entry: DocumentEntry, _context: DocumentReadContext) => {
    const authorized = read(entry); reads.push(authorized); return authorized;
  });
  const factory = vi.fn(() => adapters.shift()!);
  const host = new RendererHost({ source: { open }, factory, surface,
    onEvent: event => events.push(event), onDiagnostic: error => diagnostics.push(error) });
  return { host, entries, events, diagnostics, reads, surface, open, factory, get visible() { return visible; } };
}

describe('initial PDF snapshot recovery', () => {
  const changed = () => new ReaderFailure(readerError('FILE_CHANGED', 'begin_document_read', { retryable: true }));
  const pdf = (entry: DocumentEntry): DocumentEntry => ({ ...entry, kind: 'pdf', viewState: defaultViewState('pdf') });

  it('recaptures once under the same activation before creating a single renderer', async () => {
    const h = harness([adapter('pdf')]), entry = pdf(h.entries[0]);
    h.open.mockRejectedValueOnce(changed());
    await h.host.activate(entry, 1);
    expect(h.open).toHaveBeenCalledTimes(2);
    for (const [target, context] of h.open.mock.calls) {
      expect(target).toBe(entry);
      expect(context.generation).toBe(1);
      expect(context.signal).toBe(h.open.mock.calls[0][1].signal);
    }
    expect(h.factory).toHaveBeenCalledOnce();
    expect(h.events.map(event => event.type)).toEqual(['ready']);
    await h.host.dispose();
    expect(h.reads[0].dispose).toHaveBeenCalledOnce();
  });

  it('reports the second failure and leaves explicit reload usable', async () => {
    const h = harness([adapter('pdf')]), entry = pdf(h.entries[0]);
    h.open.mockRejectedValueOnce(changed()).mockRejectedValueOnce(changed());
    await h.host.activate(entry, 1);
    expect(h.open).toHaveBeenCalledTimes(2);
    expect(h.factory).not.toHaveBeenCalled();
    expect(h.events).toMatchObject([{ type: 'failed', retainedBody: false, error: { code: 'FILE_CHANGED', retryable: true } }]);
    await h.host.reload(entry, 2);
    expect(h.events.at(-1)).toMatchObject({ type: 'ready', generation: 2 });
    await h.host.dispose();
  });

  it('checks the identity of the new lease and releases a mismatch', async () => {
    const h = harness(), wrong = read(pdf(h.entries[1]));
    h.open.mockRejectedValueOnce(changed()).mockResolvedValueOnce(wrong);
    await h.host.activate(pdf(h.entries[0]), 1);
    await h.host.dispose();
    expect(h.factory).not.toHaveBeenCalled();
    expect(wrong.dispose).toHaveBeenCalledOnce();
    expect(h.events).toMatchObject([{ type: 'failed', error: { code: 'READ_CONTRACT' } }]);
  });

  it('reports a new permission error without retrying it or masking it as a change', async () => {
    const h = harness();
    h.open.mockRejectedValueOnce(changed()).mockRejectedValueOnce(new ReaderFailure(readerError('FILE_FORBIDDEN', 'begin_document_read')));
    await h.host.activate(pdf(h.entries[0]), 1);
    expect(h.open).toHaveBeenCalledTimes(2);
    expect(h.events).toMatchObject([{ type: 'failed', error: { code: 'FILE_FORBIDDEN' } }]);
    await h.host.dispose();
  });

  it.each(['FILE_FORBIDDEN', 'FILE_MISSING', 'FILE_REPLACED', 'FORMAT_INVALID', 'PAGE_LIMIT', 'CANCELLED'])(
    'does not reopen on %s', async code => {
      const h = harness();
      h.open.mockRejectedValueOnce(new ReaderFailure(readerError(code, 'begin_document_read', { retryable: true })));
      await h.host.activate(pdf(h.entries[0]), 1);
      expect(h.open).toHaveBeenCalledOnce();
      expect(h.events).toMatchObject([{ type: 'failed', error: { code } }]);
      await h.host.dispose();
    });

  it('excludes non-PDF reads, non-retryable changes and failures after lease acquisition', async () => {
    const renderer = adapter('pdf'), h = harness([renderer]);
    h.open.mockRejectedValueOnce(changed()).mockRejectedValueOnce(new ReaderFailure(readerError('FILE_CHANGED', 'begin_document_read')));
    await h.host.activate(h.entries[0], 1);
    await h.host.activate(pdf(h.entries[1]), 2);
    renderer.prepare.mockRejectedValueOnce(changed());
    await h.host.activate(pdf(h.entries[2]), 3);
    await h.host.dispose();
    expect(h.open).toHaveBeenCalledTimes(3);
    expect(h.factory).toHaveBeenCalledOnce();
    expect(h.reads[0].dispose).toHaveBeenCalledOnce();
    expect(h.events.map(event => event.type)).toEqual(['failed', 'failed', 'failed']);
  });

  it('never recaptures a reload or historical selection over the committed PDF', async () => {
    const h = harness([adapter('pdf')]), entry = pdf(h.entries[0]);
    await h.host.activate(entry, 1);
    const original = h.visible;
    h.open.mockRejectedValue(changed());
    await h.host.reload(entry, 2);
    await expect(h.host.reload(entry, 3, { historyVersion: 1, signal: new AbortController().signal,
      beforeCommit: async () => {} })).rejects.toMatchObject({ error: { code: 'FILE_CHANGED' } });
    expect(h.open).toHaveBeenCalledTimes(3);
    expect(h.visible).toBe(original);
    await h.host.dispose();
  });

  it('does not retry an explicit reload even without a committed body', async () => {
    const h = harness(), entry = pdf(h.entries[0]);
    h.open.mockRejectedValue(changed());
    await h.host.reload(entry, 1);
    expect(h.open).toHaveBeenCalledOnce();
    expect(h.events).toMatchObject([{ type: 'failed', retainedBody: false, error: { code: 'FILE_CHANGED' } }]);
    await h.host.dispose();
  });

  it('does not start a new capture when the first one has used the retry budget', async () => {
    vi.useFakeTimers();
    try {
      const h = harness(), first = deferred<AuthorizedRead>();
      h.open.mockImplementationOnce(() => first.promise);
      const opening = h.host.activate(pdf(h.entries[0]), 1);
      await vi.advanceTimersByTimeAsync(10_000);
      first.reject(changed()); await opening;
      expect(h.open).toHaveBeenCalledOnce();
      expect(h.events).toMatchObject([{ type: 'failed', error: { code: 'FILE_CHANGED' } }]);
      await h.host.dispose();
    } finally { vi.useRealTimers(); }
  });

  it('does not start a second capture after a switch while the first is pending', async () => {
    const h = harness(), first = deferred<AuthorizedRead>();
    h.open.mockImplementationOnce(() => first.promise);
    const opening = h.host.activate(pdf(h.entries[0]), 1);
    await h.host.activate(h.entries[1], 2);
    first.reject(changed()); await opening;
    expect(h.open).toHaveBeenCalledTimes(2);
    expect(h.events).toMatchObject([{ type: 'ready', generation: 2 }]);
    await h.host.dispose();
  });

  it.each(['switch', 'reload', 'close', 'timeout'])('reclaims a late retry lease after %s', async action => {
    vi.useFakeTimers();
    try {
      const h = harness([adapter(action === 'reload' ? 'pdf' : 'markdown')]), entry = pdf(h.entries[0]), late = deferred<AuthorizedRead>();
      const first = deferred<AuthorizedRead>();
      h.open.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => late.promise);
      const opening = h.host.activate(entry, 1);
      await vi.advanceTimersByTimeAsync(9_000);
      first.reject(changed()); await ticks();
      expect(h.open).toHaveBeenCalledTimes(2);
      if (action === 'switch') await h.host.activate(h.entries[1], 2);
      else if (action === 'reload') await h.host.reload(entry, 2);
      else if (action === 'close') await h.host.cancelInitialPdf();
      else await vi.advanceTimersByTimeAsync(1_000);
      await opening;
      expect(h.open.mock.calls[1][1].signal.aborted).toBe(true);
      const lease = read(entry);
      late.resolve(lease); await ticks();
      expect(lease.dispose).toHaveBeenCalledOnce();
      expect(h.events).toMatchObject(action === 'switch' || action === 'reload' ? [{ type: 'ready', generation: 2 }]
        : action === 'close' ? [] : [{ type: 'failed', error: { code: 'FILE_CHANGED', retryable: true } }]);
      expect(vi.getTimerCount()).toBe(0);
      await h.host.dispose();
    } finally { vi.useRealTimers(); }
  });
});

describe('RendererHost generations and ownership', () => {
  it('cancels an initial PDF before a delayed read returns and releases its late lease once', async () => {
    const h = harness();
    const entry: DocumentEntry = { ...h.entries[0], kind: 'pdf', viewState: defaultViewState('pdf') };
    const late = deferred<AuthorizedRead>();
    h.open.mockImplementationOnce(() => late.promise);
    const opening = h.host.activate(entry, 1);
    const cleanup = h.host.cancelInitialPdf();
    expect(cleanup).toBeDefined();
    await cleanup;
    expect(h.host.cancelInitialPdf()).toBeUndefined();
    await h.host.dispose();
    const lease = read(entry);
    late.resolve(lease);
    await opening;
    expect(lease.dispose).toHaveBeenCalledOnce();
    expect(h.factory).not.toHaveBeenCalled();
    expect(h.events).toEqual([]);
  });

  it('leaves a committed PDF and its replacement intact during initial-load cancellation', async () => {
    const h = harness([adapter('pdf'), adapter('pdf')]);
    const entry: DocumentEntry = { ...h.entries[0], kind: 'pdf', viewState: defaultViewState('pdf') };
    await h.host.activate(entry, 1);
    const body = h.visible;
    const replacing = h.host.reload(entry, 2);
    expect(h.host.cancelInitialPdf()).toBeUndefined();
    expect(h.visible).toBe(body);
    await replacing;
    expect(h.events.at(-1)).toMatchObject({ type: 'ready', generation: 2 });
    await h.host.dispose();
    for (const lease of h.reads) expect(lease.dispose).toHaveBeenCalledOnce();
    expect(h.diagnostics).toEqual([]);
  });

  it('rejects out-of-order lease successes and failures without creating stale adapters', async () => {
    const h = harness();
    const first = deferred<AuthorizedRead>();
    const second = deferred<AuthorizedRead>();
    h.open.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
    const a = h.host.activate(h.entries[0], 1);
    const b = h.host.activate(h.entries[1], 2);
    await h.host.activate(h.entries[2], 3);
    const lateRead = read(h.entries[0]);
    first.resolve(lateRead);
    second.reject(new Error('private file path should never appear'));
    await Promise.all([a, b]);
    expect(h.factory).toHaveBeenCalledTimes(1);
    expect(h.events.filter(event => event.type === 'ready').map(event => event.documentId)).toEqual(['C']);
    expect(h.events.filter(event => event.type === 'failed')).toEqual([]);
    expect(lateRead.dispose).toHaveBeenCalledTimes(1);
    await h.host.dispose();
  });

  it('cancels A→B→C during prepare and ignores both late success and late error', async () => {
    const aa = adapter(), bb = adapter(), cc = adapter();
    const prepareA = deferred<void>(), prepareB = deferred<void>();
    aa.prepare.mockImplementation(async (_input, ctx) => { Object.defineProperty(aa, 'context', { value: ctx }); await prepareA.promise; });
    bb.prepare.mockImplementation(async (_input, ctx) => { Object.defineProperty(bb, 'context', { value: ctx }); await prepareB.promise; });
    const h = harness([aa, bb, cc]);
    const a = h.host.activate(h.entries[0], 1); await ticks();
    const b = h.host.activate(h.entries[1], 2); await ticks();
    await h.host.activate(h.entries[2], 3);
    expect(aa.context!.signal.aborted).toBe(true);
    expect(bb.context!.signal.aborted).toBe(true);
    aa.context!.publish({ type: 'view', viewState: defaultViewState('markdown') });
    prepareA.resolve(); prepareB.reject(new Error('late parse'));
    await Promise.all([a, b]); await ticks();
    expect(aa.mount).not.toHaveBeenCalled();
    expect(bb.mount).not.toHaveBeenCalled();
    expect(aa.dispose).toHaveBeenCalledTimes(1);
    expect(bb.dispose).toHaveBeenCalledTimes(1);
    expect(h.events.filter(event => event.type === 'ready').map(event => event.documentId)).toEqual(['C']);
    expect(h.events.some(event => event.type === 'failed' || event.type === 'renderer')).toBe(false);
    await h.host.dispose();
  });

  it.each(['mount', 'restore'] as const)('does not commit when switched during %s', async phase => {
    const aa = adapter(), bb = adapter();
    const gate = deferred<void>();
    aa[phase].mockImplementation(async () => { await gate.promise; });
    const h = harness([aa, bb]);
    const a = h.host.activate(h.entries[0], 1); await ticks();
    expect(aa[phase]).toHaveBeenCalledOnce();
    await h.host.activate(h.entries[1], 2);
    gate.resolve(); await a;
    expect(h.surface.commit).toHaveBeenCalledTimes(1);
    expect(h.events.filter(event => event.type === 'ready').map(event => event.documentId)).toEqual(['B']);
    await h.host.dispose();
  });

  it('retains old body on reload error, restores latest captured position, then replaces on retry', async () => {
    const aa = adapter(), broken = adapter(), good = adapter();
    const gate = deferred<void>();
    broken.prepare.mockImplementation(async () => { await gate.promise; });
    const h = harness([aa, broken, good]);
    await h.host.activate(h.entries[0], 1);
    const oldBody = h.visible;
    const reload = h.host.reload(h.entries[0], 2); await ticks();
    expect(h.visible).toBe(oldBody);
    expect(aa.dispose).not.toHaveBeenCalled();
    gate.reject(new Error('reload failed')); await reload; await ticks();
    expect(h.visible).toBe(oldBody);
    expect(h.events.at(-1)).toMatchObject({ type: 'failed', generation: 2, retainedBody: true });
    expect(broken.dispose).toHaveBeenCalledOnce();
    await h.host.reload(h.entries[0], 3); await ticks();
    expect(good.restore).toHaveBeenCalledWith(expect.objectContaining({ sourceLine: 41 }));
    expect(h.visible).not.toBe(oldBody);
    expect(aa.dispose).toHaveBeenCalledOnce();
    expect(h.events.at(-1)).toMatchObject({ type: 'ready', generation: 3 });
    await h.host.dispose();
  });

  it('keeps reading position changes made while reload restore is in flight', async () => {
    const old = adapter(), replacement = adapter();
    const restore = deferred<void>();
    replacement.restore.mockImplementationOnce(async () => { await restore.promise; });
    const h = harness([old, replacement]);
    await h.host.activate(h.entries[0], 1);
    const reload = h.host.reload(h.entries[0], 2); await ticks();
    expect(replacement.restore).toHaveBeenCalledTimes(1);
    old.capture.mockReturnValue({ ...defaultViewState('markdown'), sourceLine: 80 });
    old.context!.publish({ type: 'view', viewState: old.capture() });
    expect(h.events.at(-1)).toMatchObject({ type: 'renderer', generation: 2, event: { viewState: { sourceLine: 80 } } });
    restore.resolve(); await reload;
    expect(replacement.restore).toHaveBeenCalledTimes(2);
    expect(replacement.restore.mock.calls[1]).toMatchObject([{ sourceLine: 80 }]);
    await h.host.dispose();
  });

  it('discards an earlier reload failure after a later reload has committed', async () => {
    const old = adapter(), late = adapter(), newest = adapter();
    const gate = deferred<void>();
    late.prepare.mockImplementation(async () => { await gate.promise; });
    const h = harness([old, late, newest]);
    await h.host.activate(h.entries[0], 1);
    const earlier = h.host.reload(h.entries[0], 2); await ticks();
    await h.host.reload(h.entries[0], 3);
    const latestBody = h.visible;
    gate.reject(new Error('old reload failed')); await earlier;
    old.context!.publish({ type: 'diagnostic', error: readerError('OLD', 'late') });
    expect(h.visible).toBe(latestBody);
    expect(h.events.filter(event => event.type === 'ready').map(event => event.generation)).toEqual([1, 3]);
    expect(h.events.some(event => event.type === 'failed' || event.type === 'renderer')).toBe(false);
    await ticks();
    expect(old.dispose).toHaveBeenCalledTimes(1);
    expect(late.dispose).toHaveBeenCalledTimes(1);
    await h.host.dispose();
  });

  it('does not reinstate a reload after switching to another document', async () => {
    const old = adapter(), late = adapter(), other = adapter();
    const gate = deferred<void>();
    late.prepare.mockImplementation(async () => { await gate.promise; });
    const h = harness([old, late, other]);
    await h.host.activate(h.entries[0], 1);
    const reload = h.host.reload(h.entries[0], 2); await ticks();
    await h.host.activate(h.entries[1], 3);
    gate.resolve(); await reload;
    expect(h.events.filter(event => event.type === 'ready').map(event => event.documentId)).toEqual(['A', 'B']);
    expect(late.mount).not.toHaveBeenCalled();
    expect(old.context!.signal.aborted).toBe(true);
    await h.host.dispose();
  });

  it('buffers preparation diagnostics until commit and drops discarded candidate notices', async () => {
    const first = adapter(), second = adapter();
    const gate = deferred<void>();
    first.prepare.mockImplementation(async (_input, context) => {
      context.publish({ type: 'diagnostic', error: readerError('STALE_RESOURCE', 'first') });
      await gate.promise;
    });
    second.prepare.mockImplementation(async (_input, context) => {
      context.publish({ type: 'diagnostic', error: readerError('RESOURCE_MISSING', 'second') });
    });
    const h = harness([first, second]);
    const a = h.host.activate(h.entries[0], 1); await ticks();
    expect(h.events).toHaveLength(0);
    await h.host.activate(h.entries[1], 2);
    gate.resolve(); await a;
    expect(h.events).toMatchObject([
      { type: 'ready', documentId: 'B', generation: 2 },
      { type: 'renderer', documentId: 'B', generation: 2, event: { error: { code: 'RESOURCE_MISSING' } } },
    ]);
    await h.host.dispose();
  });

  it('keeps one committed body through overlapping reloads and ignores the older reload failure', async () => {
    const aa = adapter(), first = adapter(), second = adapter();
    const gate = deferred<void>();
    first.prepare.mockImplementation(async () => { await gate.promise; });
    const h = harness([aa, first, second]);
    await h.host.activate(h.entries[0], 1);
    const old = h.host.reload(h.entries[0], 2); await ticks();
    await h.host.reload(h.entries[0], 3);
    gate.reject(new Error('old reload error')); await old;
    expect(h.events.filter(event => event.type === 'failed')).toEqual([]);
    expect(h.events.filter(event => event.type === 'ready').map(event => event.generation)).toEqual([1, 3]);
    await h.host.dispose();
  });

  it('clears during reload, captures previous state and cannot resurrect after close', async () => {
    const aa = adapter(), candidate = adapter();
    const gate = deferred<void>();
    candidate.restore.mockImplementation(async () => { await gate.promise; });
    const h = harness([aa, candidate]);
    await h.host.activate(h.entries[0], 1);
    const reload = h.host.reload(h.entries[0], 2); await ticks();
    h.host.clear(3);
    expect(h.visible).toBeNull();
    gate.resolve(); await reload; await ticks();
    expect(h.events.filter(event => event.type === 'captured')).toEqual([
      expect.objectContaining({ documentId: 'A', viewState: expect.objectContaining({ sourceLine: 41 }) }),
    ]);
    expect(h.events.filter(event => event.type === 'ready')).toHaveLength(1);
    expect(aa.dispose).toHaveBeenCalledOnce();
    expect(candidate.dispose).toHaveBeenCalledOnce();
    await h.host.dispose();
  });

  it('disposes idempotently before open settles, then releases a late lease', async () => {
    const h = harness();
    const gate = deferred<AuthorizedRead>();
    h.open.mockImplementationOnce(() => gate.promise);
    const activation = h.host.activate(h.entries[0], 1);
    const disposal = h.host.dispose();
    expect(h.host.dispose()).toBe(disposal);
    await disposal;
    const late = read(h.entries[0]);
    gate.resolve(late); await activation;
    expect(late.dispose).toHaveBeenCalledOnce();
    expect(h.factory).not.toHaveBeenCalled();
    expect(h.events).toEqual([]);
  });

  it('continues releasing the lease when adapter cleanup throws and keeps exception text private', async () => {
    const aa = adapter();
    aa.dispose.mockRejectedValue(new Error('/secret/path/contents'));
    const h = harness([aa]);
    await h.host.activate(h.entries[0], 1);
    await h.host.dispose();
    expect(h.reads[0].dispose).toHaveBeenCalledOnce();
    expect(h.diagnostics).toHaveLength(1);
    expect(JSON.stringify(h.diagnostics)).not.toContain('/secret');
  });

  it('rejects nonincreasing generations and mismatched leases, and does not open missing references', async () => {
    const h = harness();
    await h.host.activate({ ...h.entries[0], fileRef: null }, 1);
    expect(h.open).not.toHaveBeenCalled();
    expect(() => h.host.clear(1)).toThrow(RangeError);
    h.open.mockResolvedValueOnce(read(h.entries[1]));
    await h.host.activate(h.entries[0], 2);
    expect(h.factory).not.toHaveBeenCalled();
    expect(h.events.at(-1)).toMatchObject({ type: 'failed', error: { code: 'READ_CONTRACT' } });
    await h.host.dispose();
  });

  it('refreshes staged iframe bounds for one paint without reparenting or altering inline height', () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
    const frame = {
      clientHeight: 600,
      style: { height: '100%', maxHeight: '' },
    };
    const container = {
      inert: false,
      style: { cssText: '' },
      querySelectorAll: vi.fn((selector: string) => selector === 'iframe' ? [frame] : []),
      remove: vi.fn(),
    };
    const root = {
      childNodes: [] as unknown[],
      ownerDocument: { createElement: vi.fn(() => container) },
      append: vi.fn((node: unknown) => { root.childNodes.push(node); }),
    };
    const surface = domRendererSurface(root as unknown as HTMLElement);
    const staged = surface.stage();
    expect(container.inert).toBe(true);
    surface.commit(staged);
    expect(container.inert).toBe(false);
    expect(container.style.cssText).toBe('');
    expect(root.append).toHaveBeenCalledTimes(1);
    expect(frame.style.height).toBe('100%');
    frames.shift()!(0);
    expect(frame.style.maxHeight).toBe('calc(100% - 1px)');
    frames.shift()!(16);
    expect(frame.style.maxHeight).toBe('');
    expect(frame.style.height).toBe('100%');
    vi.unstubAllGlobals();
  });
});
