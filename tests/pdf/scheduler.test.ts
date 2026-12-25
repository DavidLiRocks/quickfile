import { describe, expect, it, vi } from 'vitest';
import { canvasSize, PageIndex, PageScheduler, pagePriority, validPageInput } from '../../src/renderers/pdf/page-scheduler';

describe('PDF page geometry and bounded scheduling', () => {
  it('distinguishes a failed renderer from an eviction even if the renderer throws AbortError', async () => {
    const scheduler = new PageScheduler(async () => { throw new DOMException('Worker stopped', 'AbortError'); }, () => {});
    scheduler.update({ first: 1, last: 1, start: 1, end: 1 });
    await expect(scheduler.waitFor(1)).rejects.not.toMatchObject({ name: 'AbortError' });
    await expect(scheduler.waitFor(1)).rejects.not.toMatchObject({ name: 'AbortError' });
    await scheduler.dispose();
  });
  it('preserves anchors through mixed-size correction and both zoom modes', () => {
    const index = new PageIndex(1000, { width: 600, height: 800 }); index.layout(900, { mode: 'fit-width' });
    const anchor = { page: 743, pageRatio: 0.371 };
    expect(index.anchor(index.position(anchor)).page).toBe(anchor.page);
    expect(index.anchor(index.position(anchor)).pageRatio).toBeCloseTo(anchor.pageRatio, 10);
    index.measure(80, { width: 800, height: 400 }); index.measure(743, { width: 400, height: 1200 });
    expect(index.anchor(index.position(anchor)).pageRatio).toBeCloseTo(anchor.pageRatio, 10);
    expect(index.width(80)).toBe(900); expect(index.height(80)).toBe(450);
    index.layout(400, { mode: 'fixed', value: 2 });
    expect(index.width(743)).toBeCloseTo(400 * 2 * 96 / 72);
    expect(index.anchor(index.position(anchor)).page).toBe(743);
    expect(index.anchor(index.top(743) - .4).page).toBe(743);
    expect(index.anchor(-100)).toEqual({ page: 1, pageRatio: 0 });
    expect(index.anchor(1e20)).toEqual({ page: 1000, pageRatio: 1 });
  });
  it('keeps every visible page and at most two neighbors on each side', () => {
    const index = new PageIndex(200, { width: 600, height: 800 }); index.layout(600, { mode: 'fit-width' });
    const window = index.window(index.top(50) + 300, 1400);
    expect(window).toEqual({ first: 50, last: 52, start: 48, end: 54 });
    expect(pagePriority(window, 51)).toEqual([51, 50, 52, 49, 53, 48, 54]);
    expect(index.window(0, 500).start).toBe(1); expect(index.window(index.top(200), 500).end).toBe(200);
  });
  it('enforces allocation limits including rounding and low-resolution huge pages', () => {
    for (const [width, height, dpr] of [[612, 792, 4], [4000, 9000, 2], [100000, 100000, 1], [1e30, .01, 2], [1e300, 1e300, 2], [1321.71, 1500.31, 2]]) {
      const allocation = canvasSize(width, height, dpr);
      expect(allocation.width * allocation.height).toBeLessThanOrEqual(8_000_000);
      expect(allocation.scale).toBeLessThanOrEqual(2); expect(allocation.scale).toBeGreaterThan(0);
      expect(Math.max(allocation.width, allocation.height)).toBeLessThanOrEqual(8192);
    }
    expect(canvasSize(100, 200, 3)).toEqual({ width: 200, height: 400, scale: 2 });
    expect(() => canvasSize(Infinity, 100, 1)).toThrow();
  });
  it('validates input before calling any PDF API', () => {
    for (const value of ['', '0', '201', '1.5', '-1', '1e2', 'Infinity', '2abc']) expect(validPageInput(value, 200)).toBeNull();
    expect(validPageInput(' 200 ', 200)).toBe(200);
  });
  it('serializes cancellation, prioritizes visible pages, and releases evicted layers once', async () => {
    const pending: Array<() => void> = []; let active = 0, peak = 0; const started: number[] = [];
    const release = vi.fn();
    const scheduler = new PageScheduler(async (page, signal) => {
      active++; peak = Math.max(peak, active); started.push(page);
      await new Promise<void>(resolve => pending.push(resolve)); active--; signal.throwIfAborted();
    }, release);
    scheduler.update({ first: 2, last: 2, start: 1, end: 4 });
    const stale = scheduler.waitFor(2).catch(error => error.name);
    await vi.waitFor(() => expect(started).toEqual([2]));
    scheduler.update({ first: 50, last: 50, start: 48, end: 52 });
    expect(await stale).toBe('AbortError'); expect(started).toEqual([2]);
    pending.shift()!(); await vi.waitFor(() => expect(started).toEqual([2, 50]));
    const ready = scheduler.waitFor(50); pending.shift()!(); await ready;
    await vi.waitFor(() => expect(started).toEqual([2, 50, 49]));
    const dispose = scheduler.dispose(); pending.shift()!(); await dispose; await scheduler.dispose();
    expect(peak).toBe(1); expect(scheduler.retainedPages).toEqual([]);
    expect(release.mock.calls.map(([page]) => page).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 48, 49, 50, 51, 52]);
  });
  it('stops a broken worker without dropping an already painted page until disposal', async () => {
    const release = vi.fn();
    const render = vi.fn(async (page: number, signal: AbortSignal) => {
      if (page === 2) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    });
    const scheduler = new PageScheduler(render, release);
    const window = { first: 1, last: 1, start: 1, end: 3 };
    scheduler.update(window);
    await scheduler.waitFor(1);
    await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(2));
    const pending = [2, 3].map(page => expect(scheduler.waitFor(page)).rejects.toMatchObject({ name: 'AbortError' }));
    scheduler.stopPending();
    await Promise.all(pending);
    scheduler.update(window);
    expect(scheduler.retainedPages).toEqual([1]);
    expect(render).toHaveBeenCalledTimes(2);
    await scheduler.dispose();
    expect(release.mock.calls).toEqual([[2], [3], [1]]);
  });
  it('rejects render failures and can retry after eviction without spinning', async () => {
    const render = vi.fn(async () => { throw new Error('broken page'); });
    const scheduler = new PageScheduler(render, () => undefined); const window = { first: 1, last: 1, start: 1, end: 1 };
    scheduler.update(window); await expect(scheduler.waitFor(1)).rejects.toThrow('broken page');
    scheduler.update(window); await Promise.resolve(); expect(render).toHaveBeenCalledTimes(1);
    scheduler.invalidate(); scheduler.update(window); await expect(scheduler.waitFor(1)).rejects.toThrow('broken page');
    expect(render).toHaveBeenCalledTimes(2); await scheduler.dispose();
  });
});
