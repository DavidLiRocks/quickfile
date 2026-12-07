import { afterEach, expect, it, vi } from 'vitest';
import { LazyFormatterClient } from '../../src/formatters/lazy-client';
import type { FormatRequest } from '../../src/formatters/contracts';
import { deferred } from '../domain/helpers';

const request: FormatRequest = {
  stamp: { documentId: 'fixture', rendererGeneration: 1, bufferRevision: 0, requestId: 'format' },
  language: 'json',
  text: '{"x":1}',
};

function holdClient() {
  const gate = deferred<void>();
  const format = vi.fn(async (input: FormatRequest, _signal?: AbortSignal, _timeout?: number) => ({
    stamp: input.stamp, ok: true as const, text: '{ "x": 1 }', durationMs: 1,
  }));
  const load = vi.fn(async () => {
    await gate.promise;
    return class { format = format; dispose() {} };
  });
  return { gate, load, format };
}

afterEach(() => {
  vi.useRealTimers();
});

it('superseding or cancelling before the module loads never starts a worker request', async () => {
  const { gate, load, format } = holdClient();
  const workspace = new LazyFormatterClient(load), preview = new LazyFormatterClient(load);
  expect(load).not.toHaveBeenCalled();
  const signal = new AbortController();
  const stale = workspace.format(request);
  const cancelled = workspace.format(request, signal.signal);
  const discardedPreview = preview.format(request);
  signal.abort();
  preview.dispose();
  for (const result of [stale, cancelled, discardedPreview]) {
    await expect(result).resolves.toMatchObject({ code: 'CANCELLED' });
  }
  gate.resolve();
  await Promise.all(load.mock.results.map(result => result.value));
  expect(format).not.toHaveBeenCalled();
  await expect(workspace.format(request)).resolves.toMatchObject({ ok: true });
  expect(format).toHaveBeenCalledOnce();
  workspace.dispose();
});

it('counts loading against the formatting deadline and discards an expired load', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  const { gate, load, format } = holdClient();
  const client = new LazyFormatterClient(load);
  const expired = client.format(request);
  await vi.advanceTimersByTimeAsync(3000);
  await expect(expired).resolves.toMatchObject({ code: 'TIMEOUT' });
  const retry = client.format(request);
  await vi.advanceTimersByTimeAsync(1000);
  gate.resolve();
  await expect(retry).resolves.toMatchObject({ ok: true });
  expect(format).toHaveBeenCalledExactlyOnceWith(request, undefined, 2000);
  expect(vi.getTimerCount()).toBe(0);
  client.dispose();
});
