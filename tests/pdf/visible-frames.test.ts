import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { waitForPdfFrames } from './visible-frames';

const canvas = { isConnected: true, closest: () => null } as unknown as HTMLCanvasElement;
let frames: Map<number, FrameRequestCallback>;
function visibility(hidden: boolean) {
  Object.assign(document, { hidden, visibilityState: hidden ? 'hidden' : 'visible' });
  document.dispatchEvent(new Event('visibilitychange'));
}
function takeFrame() {
  const [id, callback] = [...frames][0];
  frames.delete(id);
  return callback;
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', new EventTarget());
  let id = 0;
  frames = new Map();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++id, callback); return id; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  visibility(false);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('visibility interruption invalidates both the first frame and the queued callback', async () => {
  const proof = waitForPdfFrames(canvas, 1000);
  takeFrame()(0);
  const late = takeFrame();
  visibility(true);
  expect(frames.size).toBe(0);
  visibility(false);
  late(1);
  takeFrame()(2);
  expect(frames.size).toBe(1);
  takeFrame()(3);
  await proof;
  visibility(true);
  visibility(false);
  expect(frames.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

test('hidden waits consume the original deadline and cannot resume after timeout', async () => {
  const proof = waitForPdfFrames(canvas, 1000);
  vi.advanceTimersByTime(800);
  visibility(true);
  vi.advanceTimersByTime(200);
  await expect(proof).rejects.toThrow('PDF_PROBE_HIDDEN');
  visibility(false);
  expect(frames.size).toBe(0);
});

test('a suspended visible callback cannot succeed after the deadline', async () => {
  const proof = waitForPdfFrames(canvas, 1000);
  takeFrame()(0);
  const late = takeFrame();
  vi.advanceTimersByTime(1000);
  late(1001);
  await expect(proof).rejects.toThrow('PDF_PROBE_FRAME_TIMEOUT');
  expect(frames.size).toBe(0);
});

test('cancellation and page teardown release waits while animation callbacks are paused', async () => {
  visibility(true);
  const owner = new AbortController();
  const cancelled = waitForPdfFrames(canvas, 1000, owner.signal);
  const closed = waitForPdfFrames(canvas, 1000);
  owner.abort();
  await expect(cancelled).rejects.toThrow('PDF_PROBE_CANCELLED');
  window.dispatchEvent(new Event('pagehide'));
  await expect(closed).rejects.toThrow('PDF_PROBE_CANCELLED');
  visibility(false);
  expect(frames.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});
