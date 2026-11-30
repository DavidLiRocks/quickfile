import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthorizedDocument, RenderContext } from '../../src/renderers/contracts';

const runtime = vi.hoisted(() => ({ loading: undefined as unknown, getDocument: vi.fn(), createWorker: vi.fn(),
  workerDispose: vi.fn(), pdfWorkerDestroy: vi.fn(), taskDestroy: vi.fn(), textCleanup: vi.fn() }));
vi.mock('pdfjs-dist', () => ({ AnnotationMode: { ENABLE: 1 }, AnnotationType: { LINK: 2 },
  getDocument: (...args: unknown[]) => { runtime.getDocument(...args); return runtime.loading; },
  PDFWorker: { create: () => { runtime.createWorker(); return { destroy: runtime.pdfWorkerDestroy }; } },
  TextLayer: class { static cleanup = runtime.textCleanup; }, PDFDataRangeTransport: class {},
}));
vi.mock('../../src/renderers/pdf/worker-policy', () => ({ createPassivePdfWorker: () => ({ worker: {}, dispose: runtime.workerDispose }) }));
import { createPdfAdapter } from '../../src/renderers/pdf/adapter';

function fixture() {
  const abort = new AbortController();
  const resources = { own: vi.fn(), dispose: vi.fn(async () => undefined) };
  const context: RenderContext = { documentId: 'pdf', generation: 4, signal: abort.signal, resources, publish: vi.fn() };
  const input: AuthorizedDocument = { documentId: 'pdf', kind: 'pdf', readToken: 'borrowed', sizeBytes: 1024 * 1024,
    modifiedMs: 1, resourceRootLabel: 'fixture', readRange: vi.fn(async (_offset, length) => new ArrayBuffer(length)) };
  const first = { getViewport: () => ({ width: 600, height: 800 }), cleanup: vi.fn() };
  const pdf = { numPages: 3, getPage: vi.fn(async () => first), getOutline: vi.fn(async () => []) };
  const task = { promise: Promise.resolve(pdf), destroy: runtime.taskDestroy, onPassword: undefined as undefined | (() => void) };
  runtime.loading = task; return { abort, context, input, first, pdf, task };
}
beforeEach(() => {
  vi.clearAllMocks(); runtime.taskDestroy.mockResolvedValue(undefined);
  vi.stubGlobal('window', { location: { href: 'http://localhost/tests/pdf/fixture.html' } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('PDF adapter preparation lifecycle', () => {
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
    const { input, context } = fixture(); const adapter = createPdfAdapter(); await adapter.prepare(input, context);
    runtime.taskDestroy.mockImplementation(() => new Promise(() => undefined)); vi.useFakeTimers();
    const disposing = adapter.dispose(); await vi.advanceTimersByTimeAsync(500); await disposing;
    expect(runtime.workerDispose).toHaveBeenCalledTimes(1); expect(runtime.pdfWorkerDestroy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('turns a stalled loading RPC into an explicit recoverable timeout and stops the worker', async () => {
    const { input, context, task } = fixture(); task.promise = new Promise(() => undefined); vi.useFakeTimers();
    const adapter = createPdfAdapter(); const pending = adapter.prepare(input, context);
    const assertion = expect(pending).rejects.toMatchObject({ error: { code: 'PDF_TIMEOUT', retryable: true } });
    await vi.advanceTimersByTimeAsync(30_000); await assertion;
    expect(runtime.workerDispose).toHaveBeenCalledTimes(1); expect(vi.getTimerCount()).toBe(0);
  });
});
