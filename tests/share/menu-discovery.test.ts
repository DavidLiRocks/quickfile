import { describe, expect, it, vi } from 'vitest';
import { discoverForMenu } from '../../src/share/menu-discovery';

type Result = { scanId: string; targets: string[]; failures: string[] };

describe('share menu discovery', () => {
  it('queries on every opening and keeps installed targets alongside failures', async () => {
    const scan = vi.fn<(input: { scanId: string }, signal: AbortSignal) => Promise<Result>>()
      .mockResolvedValueOnce({ scanId: 'first', targets: [], failures: [] })
      .mockResolvedValueOnce({ scanId: 'second', targets: ['codex'], failures: ['wechat'] })
      .mockResolvedValueOnce({ scanId: 'third', targets: [], failures: [] });
    const opening = (id: string) => discoverForMenu(scan, new AbortController().signal, () => id);

    expect((await opening('first')).targets).toEqual([]);
    expect(await opening('second')).toEqual({
      scanId: 'second', targets: ['codex'], failures: ['wechat'],
    });
    expect((await opening('third')).targets).toEqual([]);
    expect(scan.mock.calls.map(([request]) => request.scanId)).toEqual(['first', 'second', 'third']);
  });

  it('ends a closed menu’s wait before a late reply and accepts the reopened menu’s scan', async () => {
    const old = new AbortController();
    const fresh = new AbortController();
    let resolveLate!: (result: Result) => void;
    const late = new Promise<Result>(resolve => { resolveLate = resolve; });
    const scan = vi.fn<(input: { scanId: string }, signal: AbortSignal) => Promise<Result>>()
      .mockReturnValueOnce(late)
      .mockResolvedValueOnce({ scanId: 'new', targets: ['wechat'], failures: [] });
    const previous = discoverForMenu(scan, old.signal, () => 'old');
    await Promise.resolve();
    old.abort();
    await expect(previous).rejects.toMatchObject({ name: 'AbortError' });
    await expect(discoverForMenu(scan, fresh.signal, () => 'new')).resolves.toMatchObject({
      targets: ['wechat'],
    });
    resolveLate({ scanId: 'old', targets: ['codex'], failures: [] });
    expect(scan.mock.calls.map(([, signal]) => signal)).toEqual([old.signal, fresh.signal]);
  });

  it('rejects an unrelated scan ID and skips an already closed menu', async () => {
    const scan = vi.fn().mockResolvedValue({ scanId: 'other', targets: [], failures: [] });
    await expect(discoverForMenu(scan, new AbortController().signal, () => 'expected')).rejects.toThrow('scan ID');

    await expect(discoverForMenu(scan, AbortSignal.abort(), () => 'never')).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(scan).toHaveBeenCalledTimes(1);
  });
});
