import { describe, expect, it, vi } from 'vitest';
import type { AuthorizedDocument } from '../../src/renderers/contracts';
import { authorizedRangeSource } from '../../src/renderers/pdf/authorized-source';

describe('borrowed PDF range channel', () => {
  it('only closes its own channel, leaving Host resources and native lease ownership intact', async () => {
    const leaseDispose = vi.fn(); const resourceDispose = vi.fn(); const parent = new AbortController();
    const input = { sizeBytes: 2 * 1024 * 1024, readRange: vi.fn(async (_offset, length) => new ArrayBuffer(length)), dispose: leaseDispose, resources: { dispose: resourceDispose } } as unknown as AuthorizedDocument;
    const source = authorizedRangeSource(input, parent.signal);
    expect((await source.read(0, 262144, new AbortController().signal)).byteLength).toBe(262144);
    await source.close(); await source.close();
    expect(parent.signal.aborted).toBe(false); expect(leaseDispose).not.toHaveBeenCalled(); expect(resourceDispose).not.toHaveBeenCalled();
    await expect(source.read(0, 100, parent.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('does not deliver late bytes after request cancellation or source close', async () => {
    for (const close of [false, true]) {
      let resolve!: (buffer: ArrayBuffer) => void; let readSignal!: AbortSignal;
      const input = { sizeBytes: 100, readRange: (_offset: number, _length: number, signal: AbortSignal) => { readSignal = signal; return new Promise<ArrayBuffer>(r => { resolve = r; }); } } as AuthorizedDocument;
      const parent = new AbortController(); const request = new AbortController(); const source = authorizedRangeSource(input, parent.signal);
      const pending = source.read(0, 100, request.signal);
      if (close) await source.close(); else request.abort();
      expect(readSignal.aborted).toBe(true); resolve(new ArrayBuffer(100));
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' }); await source.close();
    }
  });
  it('checks ranges before IPC, rejects short reads and reacts to an already-aborted parent', async () => {
    const input = { sizeBytes: 100, readRange: vi.fn(async () => new ArrayBuffer(1)) } as unknown as AuthorizedDocument;
    const parent = new AbortController(); const source = authorizedRangeSource(input, parent.signal);
    await expect(source.read(-1, 10, parent.signal)).rejects.toThrow(); expect(input.readRange).not.toHaveBeenCalled();
    await expect(source.read(0, 100, parent.signal)).rejects.toThrow('PDF_RANGE_SHORT_READ'); await source.close();
    parent.abort(); const cancelled = authorizedRangeSource(input, parent.signal);
    await expect(cancelled.read(0, 10, new AbortController().signal)).rejects.toMatchObject({ name: 'AbortError' }); await cancelled.close();
  });
});
