import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthorizedDocument, RenderContext } from '../../src/renderers/contracts';
import type { Bookmark } from '../../src/renderers/pdf/outline';

const runtime = vi.hoisted(() => ({ loading: undefined as unknown, getDocument: vi.fn(), createWorker: vi.fn(),
  workerDispose: vi.fn(), pdfWorkerDestroy: vi.fn(), taskDestroy: vi.fn(), textCleanup: vi.fn(),
  domScopes: [] as Array<{ ownerDocument: object; ownFilterFactory: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> }> }));
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ AnnotationMode: { ENABLE: 1 }, AnnotationType: { LINK: 2 },
  getDocument: (...args: unknown[]) => { runtime.getDocument(...args); return runtime.loading; },
  PDFWorker: { create: ({ port }: { port: Worker }) => { runtime.createWorker(port); return { destroy: runtime.pdfWorkerDestroy }; } },
  TextLayer: class { static cleanup = runtime.textCleanup; }, PDFDataRangeTransport: class {},
}));
vi.mock('../../src/renderers/pdf/worker-policy', () => ({ createPassivePdfWorker: () => ({ worker: new EventTarget(), dispose: runtime.workerDispose }) }));
vi.mock('../../src/renderers/pdf/dom-resources', () => ({ createPdfDomResources: () => {
  const scope = { ownerDocument: {}, ownFilterFactory: vi.fn(), dispose: vi.fn() };
  runtime.domScopes.push(scope); return scope;
} }));
import { createPdfAdapter } from '../../src/renderers/pdf/adapter';

function fixture() {
  const abort = new AbortController();
  const resources = { own: vi.fn(), dispose: vi.fn(async () => undefined) };
  const context: RenderContext = { documentId: 'pdf', generation: 4, signal: abort.signal, resources, publish: vi.fn() };
  const input: AuthorizedDocument = { documentId: 'pdf', kind: 'pdf', readToken: 'borrowed', sizeBytes: 1024 * 1024,
    modifiedMs: 1, resourceRootLabel: 'fixture', readRange: vi.fn(async (_offset, length) => new ArrayBuffer(length)) };
  const first = { getViewport: () => ({ width: 600, height: 800 }), cleanup: vi.fn() };
  const pdf = { numPages: 3, getPage: vi.fn(async () => first), getOutline: vi.fn(async (): Promise<Bookmark[]> => []), filterFactory: { destroy: vi.fn() } };
  const task = { promise: Promise.resolve(pdf), destroy: runtime.taskDestroy, onPassword: undefined as undefined | (() => void) };
  runtime.loading = task; return { abort, context, input, first, pdf, task };
}
beforeEach(() => {
  vi.clearAllMocks(); runtime.taskDestroy.mockResolvedValue(undefined);
  runtime.domScopes.length = 0;
  vi.stubGlobal('window', { location: { href: 'http://localhost/tests/pdf/fixture.html' } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('PDF adapter preparation lifecycle', () => {
  it('prepares the first page without waiting for bookmarks and ignores late results after disposal', async () => {
    const { input, context, pdf } = fixture();
    let finish!: () => void;
    pdf.getOutline.mockImplementationOnce(() => new Promise<Bookmark[]>(resolve => { finish = () => resolve([]); }));
    const adapter = createPdfAdapter();
    const prepared = vi.fn();
    const pending = adapter.prepare(input, context).then(prepared);
    try {
      await vi.waitFor(() => expect(pdf.getOutline).toHaveBeenCalledOnce());
      expect(prepared).toHaveBeenCalledOnce();
      await adapter.dispose();
    } finally {
      finish(); await pending; await adapter.dispose();
    }
    expect(context.publish).not.toHaveBeenCalled();
  });
  it('makes a late bookmark available while the document is still current', async () => {
    const { input, context, pdf } = fixture();
    let finish!: () => void;
    pdf.getOutline.mockImplementationOnce(() => new Promise<Bookmark[]>(resolve => {
      finish = () => resolve([{ title: 'Late bookmark', dest: [1, { name: 'Fit' }] }]);
    }));
    const adapter = createPdfAdapter();
    const pending = adapter.prepare(input, context);
    await vi.waitFor(() => expect(pdf.getOutline).toHaveBeenCalledOnce());
    finish(); await pending;
    await vi.waitFor(() => expect(adapter.getOutline()[0]).toMatchObject({ label: 'Late bookmark', target: { page: 2 } }));
    await adapter.dispose();
  });
  it('releases its task/worker idempotently and never disposes the borrowed Host scope', async () => {
    const { input, context, first } = fixture(); const adapter = createPdfAdapter();
    await adapter.prepare(input, context); expect(first.cleanup).toHaveBeenCalledTimes(1);
    const captured = adapter.capture(); expect(captured).toEqual({ kind: 'pdf', page: 1, pageRatio: 0, zoom: { mode: 'fit-width' } });
    const firstDispose = adapter.dispose(); expect(adapter.dispose()).toBe(firstDispose); await firstDispose;
    expect(runtime.taskDestroy).toHaveBeenCalledTimes(1); expect(runtime.workerDispose).toHaveBeenCalledTimes(1);
    expect(runtime.pdfWorkerDestroy).toHaveBeenCalledTimes(1); expect(context.resources.dispose).not.toHaveBeenCalled(); expect(context.resources.own).not.toHaveBeenCalled();
    expect(adapter.capture()).toEqual(captured);
  });
  it('handles a noncooperative first read finishing after disposal without allocating a worker', async () => {
    const { input, context } = fixture(); let resolve!: (bytes: ArrayBuffer) => void; let signal!: AbortSignal;
    const delayed = { ...input, readRange: vi.fn((_offset, _length, readSignal: AbortSignal) => { signal = readSignal; return new Promise<ArrayBuffer>(r => { resolve = r; }); }) };
    const adapter = createPdfAdapter(); const pending = adapter.prepare(delayed, context);
    await adapter.dispose(); expect(signal.aborted).toBe(true); resolve(new ArrayBuffer(262144));
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' }); expect(runtime.createWorker).not.toHaveBeenCalled(); expect(runtime.getDocument).not.toHaveBeenCalled();
  });
  it('cancels on Host abort during loading and releases late page allocations through document destruction', async () => {
    const { input, context, abort, pdf, task } = fixture(); let resolve!: (value: typeof pdf) => void;
    task.promise = new Promise(r => { resolve = r; }); const adapter = createPdfAdapter(); const pending = adapter.prepare(input, context);
    await vi.waitFor(() => expect(runtime.getDocument).toHaveBeenCalledTimes(1)); abort.abort(); await adapter.dispose(); resolve(pdf);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' }); expect(pdf.getPage).not.toHaveBeenCalled(); expect(runtime.workerDispose).toHaveBeenCalledTimes(1);
  });
  it('rejects encrypted and oversized PDFs explicitly, before rendering any page', async () => {
    const { input, context, pdf, task } = fixture(); task.promise = new Promise(() => undefined);
    const adapter = createPdfAdapter(); const pending = adapter.prepare(input, context);
    await vi.waitFor(() => expect(task.onPassword).toBeTypeOf('function')); task.onPassword!();
    await expect(pending).rejects.toMatchObject({ error: { code: 'PDF_ENCRYPTED', retryable: true } });
    expect(pdf.getPage).not.toHaveBeenCalled(); expect(runtime.workerDispose).toHaveBeenCalledTimes(1);
    const fresh = fixture(); await expect(createPdfAdapter().prepare({ ...fresh.input, sizeBytes: 100 * 1024 * 1024 + 1 }, fresh.context))
      .rejects.toMatchObject({ error: { code: 'FILE_TOO_LARGE' } }); expect(fresh.input.readRange).not.toHaveBeenCalled();
  });
  it('maps malformed input to a recoverable document failure and fails closed after disposal', async () => {
    const { input, context, task } = fixture();
    task.promise = Promise.reject(Object.assign(new Error('sensitive parser message'), { name: 'InvalidPDFException' }));
    const adapter = createPdfAdapter(); await expect(adapter.prepare(input, context)).rejects.toMatchObject({ error: { code: 'FORMAT_INVALID', retryable: true } });
    expect(runtime.workerDispose).toHaveBeenCalledTimes(1); expect(context.publish).not.toHaveBeenCalled();
    await adapter.dispose(); await expect(adapter.prepare(input, context)).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('hard-terminates an unresponsive worker instead of waiting forever for its Terminate acknowledgement', async () => {
    const { input, context, pdf } = fixture(); const adapter = createPdfAdapter(); await adapter.prepare(input, context);
    const scope = runtime.domScopes[0];
    expect(runtime.getDocument).toHaveBeenCalledWith(expect.objectContaining({ ownerDocument: scope.ownerDocument }));
    expect(scope.ownFilterFactory).toHaveBeenCalledWith(pdf.filterFactory);
    runtime.taskDestroy.mockImplementation(() => new Promise(() => undefined)); vi.useFakeTimers();
    const disposing = adapter.dispose(); await vi.advanceTimersByTimeAsync(500); await disposing;
    expect(runtime.workerDispose).toHaveBeenCalledTimes(1); expect(runtime.pdfWorkerDestroy).toHaveBeenCalledTimes(1);
    expect(scope.dispose).toHaveBeenCalledTimes(1);
    expect(scope.dispose.mock.invocationCallOrder[0]).toBeGreaterThan(runtime.workerDispose.mock.invocationCallOrder[0]);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('releases task-specific DOM resources even if graceful or hard worker cleanup throws', async () => {
    const { input, context } = fixture(); const adapter = createPdfAdapter(); await adapter.prepare(input, context);
    runtime.taskDestroy.mockImplementationOnce(() => { throw new Error('destroy threw'); });
    runtime.pdfWorkerDestroy.mockImplementationOnce(() => { throw new Error('worker cleanup threw'); });
    runtime.workerDispose.mockImplementationOnce(() => { throw new Error('native worker cleanup threw'); });
    await expect(adapter.dispose()).resolves.toBeUndefined();
    expect(runtime.domScopes[0].dispose).toHaveBeenCalledTimes(1);
  });
  it('keeps DOM scopes distinct for retained and failed same-document reload candidates', async () => {
    const retained = fixture(); const old = createPdfAdapter(); await old.prepare(retained.input, retained.context);
    const oldScope = runtime.domScopes[0];
    const candidate = fixture(); candidate.pdf.getOutline.mockRejectedValueOnce(new Error('broken outline'));
    candidate.pdf.numPages = 1001;
    await expect(createPdfAdapter().prepare(candidate.input, { ...candidate.context, generation: 5 }))
      .rejects.toMatchObject({ error: { code: 'PAGE_LIMIT' } });
    const failedScope = runtime.domScopes[1]; expect(failedScope).not.toBe(oldScope);
    expect(failedScope.ownFilterFactory).toHaveBeenCalledWith(candidate.pdf.filterFactory);
    expect(failedScope.dispose).toHaveBeenCalledTimes(1); expect(oldScope.dispose).not.toHaveBeenCalled();
    expect(old.capture().page).toBe(1); await old.dispose(); expect(oldScope.dispose).toHaveBeenCalledTimes(1);
  });
  it('captures a late public filter factory in the original closed scope', async () => {
    const { input, context, task, pdf } = fixture(); let resolve!: (value: typeof pdf) => void;
    task.promise = new Promise(r => { resolve = r; });
    const adapter = createPdfAdapter(); const pending = adapter.prepare(input, context);
    const cancelled = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(runtime.getDocument).toHaveBeenCalledTimes(1));
    await adapter.dispose(); await cancelled; resolve(pdf); await Promise.resolve();
    expect(runtime.domScopes[0].dispose).toHaveBeenCalledTimes(1);
    expect(runtime.domScopes[0].ownFilterFactory).toHaveBeenCalledWith(pdf.filterFactory);
  });
  it.each(['error', 'messageerror'])('fails a stalled worker on %s without waiting for the stage timeout', async type => {
    const { input, context, task } = fixture();
    task.promise = new Promise(() => undefined);
    const observe = vi.fn();
    const adapter = createPdfAdapter({ observe });
    const pending = adapter.prepare(input, context);
    const failure = expect(pending).rejects.toMatchObject({ error: { code: 'PDF_LOAD_FAILED', retryable: true } });
    await vi.waitFor(() => expect(runtime.getDocument).toHaveBeenCalledOnce());
    const worker = runtime.createWorker.mock.calls[0][0] as EventTarget;
    worker.dispatchEvent(new Event(type));
    await failure;
    expect(runtime.taskDestroy).toHaveBeenCalledOnce();
    expect(runtime.workerDispose).toHaveBeenCalledOnce();
    expect(observe).toHaveBeenCalledWith({ stage: 'worker', status: 'error' });
    expect(observe).toHaveBeenCalledWith({ stage: 'destroy', status: 'ok' });
    const count = observe.mock.calls.length;
    worker.dispatchEvent(new Event(type));
    expect(observe).toHaveBeenCalledTimes(count);
  });
  it('propagates a range failure after document loading even when getPage and destroy never settle', async () => {
    const { input, context, pdf } = fixture();
    pdf.getPage.mockImplementationOnce(() => new Promise(() => undefined));
    runtime.taskDestroy.mockImplementationOnce(() => new Promise(() => undefined));
    const adapter = createPdfAdapter();
    const readRange = vi.fn(input.readRange).mockResolvedValueOnce(new ArrayBuffer(262144))
      .mockRejectedValueOnce(new Error('private range error'));
    vi.useFakeTimers();
    const failure = expect(adapter.prepare({ ...input, readRange }, context)).rejects.toMatchObject({
      error: { code: 'PDF_READ_FAILED', retryable: true },
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(pdf.getPage).toHaveBeenCalledWith(1);
    const { range } = runtime.getDocument.mock.calls[0][0];
    range.requestDataRange(262144, 524288);
    await vi.advanceTimersByTimeAsync(501);
    expect(runtime.workerDispose).toHaveBeenCalledOnce();
    await failure;
    expect(runtime.taskDestroy).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    expect(context.publish).not.toHaveBeenCalled();
  });
  it('isolates trace errors from loading, cancellation and resource release', async () => {
    const { input, context } = fixture();
    const observe = vi.fn(() => { throw new Error('observer unavailable'); });
    const adapter = createPdfAdapter({ observe });
    await adapter.prepare(input, context);
    await adapter.dispose();
    expect(observe).toHaveBeenCalledWith({ stage: 'range', status: 'ok', offset: 0, length: 262144 });
    expect(runtime.taskDestroy).toHaveBeenCalledOnce();
    expect(runtime.workerDispose).toHaveBeenCalledOnce();
  });
  it('turns a stalled loading RPC into an explicit recoverable timeout and stops the worker', async () => {
    const { input, context, task } = fixture(); task.promise = new Promise(() => undefined); vi.useFakeTimers();
    const adapter = createPdfAdapter(); const pending = adapter.prepare(input, context);
    const assertion = expect(pending).rejects.toMatchObject({ error: { code: 'PDF_TIMEOUT', retryable: true } });
    await vi.advanceTimersByTimeAsync(30_000); await assertion;
    expect(runtime.workerDispose).toHaveBeenCalledTimes(1); expect(vi.getTimerCount()).toBe(0);
  });
});
