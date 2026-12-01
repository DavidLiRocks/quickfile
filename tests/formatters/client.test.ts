import { afterEach, expect, it, vi } from 'vitest';
import { FormatterClient, type FormatterWorker } from '../../src/formatters/client';
import { type FormatRequest } from '../../src/formatters/contracts';
const request = (id: string): FormatRequest => ({ stamp: { documentId: 'a', rendererGeneration: 1, bufferRevision: 1, requestId: id }, language: 'python', text: 'x=1' });
class FakeWorker implements FormatterWorker { onmessage = null; onerror = null; terminate = vi.fn(); postMessage = vi.fn(); }
afterEach(() => vi.useRealTimers());
it('terminates the underlying worker at the 3s deadline, then can restart', async () => {
  vi.useFakeTimers(); const workers: FakeWorker[] = []; const client = new FormatterClient(() => { const worker = new FakeWorker(); workers.push(worker); return worker; });
  const result = client.format(request('1')); await Promise.resolve(); await vi.advanceTimersByTimeAsync(3000);
  expect(await result).toMatchObject({ ok: false, code: 'TIMEOUT' }); expect(workers[0].terminate).toHaveBeenCalledOnce();
  const abort = new AbortController(); const next = client.format(request('2'), abort.signal); await Promise.resolve(); abort.abort();
  expect(await next).toMatchObject({ code: 'CANCELLED' }); expect(workers).toHaveLength(2); expect(workers[1].terminate).toHaveBeenCalledOnce(); client.dispose();
});
it('keeps one latest pending request and aborts the active task on supersession', async () => {
  const workers: FakeWorker[] = []; const client = new FormatterClient(() => { const worker = new FakeWorker(); workers.push(worker); return worker; });
  const first = client.format(request('1')); const second = client.format(request('2')); await Promise.resolve();
  expect(await first).toMatchObject({ code: 'CANCELLED' }); expect(workers).toHaveLength(1);
  const third = client.format(request('3')); await Promise.resolve(); expect(await second).toMatchObject({ code: 'CANCELLED' }); expect(workers[0].terminate).toHaveBeenCalledOnce();
  client.dispose(); expect(await third).toMatchObject({ code: 'CANCELLED' });
});
