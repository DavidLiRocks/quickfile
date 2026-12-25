import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMarkdownAdapter } from '../../src/renderers/markdown/adapter';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
describe('offscreen Markdown preparation', () => {
  it.each([
    { visibilityState: 'hidden', taskOnly: false },
    { visibilityState: 'visible', taskOnly: true },
  ])('yields offscreen work in a $visibilityState document and cancels the pending task', async ({ visibilityState, taskOnly }) => {
    vi.useFakeTimers(); vi.stubGlobal('document', { visibilityState });
    const close = vi.fn(); let deliver: (() => void) | undefined;
    class Channel {
      port1 = { close, onmessage: undefined as (() => void) | undefined };
      port2 = { close, postMessage: () => { deliver = () => this.port1.onmessage?.(); } };
    }
    vi.stubGlobal('MessageChannel', Channel);
    const frame = vi.fn(); vi.stubGlobal('requestAnimationFrame', frame);
    const adapter = createMarkdownAdapter(), next = adapter as unknown as { nextFrame(taskOnly: boolean): Promise<void> };
    const pending = next.nextFrame(taskOnly); expect(frame).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
    deliver!(); await pending; expect(close).toHaveBeenCalledTimes(2);
    const aborted = expect(next.nextFrame(taskOnly)).rejects.toMatchObject({ name: 'AbortError' });
    await adapter.dispose(); await aborted; expect(close).toHaveBeenCalledTimes(4);
  });
  it('makes progress with suspended animation frames and cancels both wakeups', async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    vi.stubGlobal('requestAnimationFrame', vi.fn(() => 17)); vi.stubGlobal('cancelAnimationFrame', cancel);
    const adapter = createMarkdownAdapter();
    const next = adapter as unknown as { nextFrame(): Promise<void> };
    let completed = false;
    const pending = next.nextFrame().then(() => { completed = true; });
    await vi.advanceTimersByTimeAsync(31); expect(completed).toBe(false);
    await vi.advanceTimersByTimeAsync(1); await pending;
    expect(completed).toBe(true); expect(cancel).toHaveBeenCalledWith(17); expect(vi.getTimerCount()).toBe(0);
    const aborted = expect(next.nextFrame()).rejects.toMatchObject({ name: 'AbortError' });
    await adapter.dispose(); await aborted; expect(vi.getTimerCount()).toBe(0);
  });
});
