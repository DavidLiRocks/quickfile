import { afterEach, describe, expect, it, vi } from 'vitest';
import { abortable, settleWithin } from '../../src/renderers/pdf/task-lifetime';
afterEach(() => vi.useRealTimers());
describe('PDF task lifetime', () => {
  it('releases a waiting caller immediately and consumes a late rejected RPC', async () => {
    const abort = new AbortController(); let reject!: (cause: unknown) => void;
    const rpc = new Promise<number>((_, r) => { reject = r; }); const waiting = abortable(rpc, abort.signal);
    abort.abort(); await expect(waiting).rejects.toMatchObject({ name: 'AbortError' }); reject(new Error('late worker result'));
    await Promise.resolve();
  });
  it('preserves values and errors and handles a signal that was already cancelled', async () => {
    const abort = new AbortController(); expect(await abortable(Promise.resolve(7), abort.signal)).toBe(7);
    await expect(abortable(Promise.reject(new Error('rpc failed')), abort.signal)).rejects.toThrow('rpc failed');
    abort.abort(); await expect(abortable(Promise.resolve(8), abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('bounds the grace period and removes timers after early settlement', async () => {
    vi.useFakeTimers(); await settleWithin(Promise.resolve(), 500); expect(vi.getTimerCount()).toBe(0);
    const stalled = settleWithin(new Promise(() => undefined), 500); await vi.advanceTimersByTimeAsync(500); await stalled;
    expect(vi.getTimerCount()).toBe(0);
  });
});
