import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListSearchOutcome, ListSearchTarget } from '../../src/app/reading-list-search';

const calls = vi.hoisted(() => ({ start: vi.fn(), cancel: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({
  Channel: class { constructor(readonly onmessage: (value: unknown) => void) {} },
  invoke(command: string, args: unknown) {
    return Promise.resolve(command === 'start_list_search' ? calls.start(args) : calls.cancel(args));
  },
}));

import { createListSearchClient } from '../../src/native/list-search-client';

interface Segment {
  request: { requestId: number; pathsOnly: boolean; targets: ListSearchTarget[] };
  events: { onmessage(event: unknown): void };
}
const library = Array.from({ length: 17_000 }, (_, i) => ({ documentId: String(i), registrationId: 'owner' }));
const send = ({ request, events }: Segment, rows: ListSearchOutcome[]) => {
  events.onmessage({ requestId: request.requestId, seq: 1, type: 'results', rows });
  events.onmessage({ requestId: request.requestId, seq: 2, type: 'finished' });
};

describe('reading-list search transport', () => {
  beforeEach(() => { calls.start.mockReset(); calls.cancel.mockReset(); });

  it('covers a library beyond the native request cap and publishes all path results before any source phase', async () => {
    const pathOnlyIds = new Set(['1', '9000', '16999']);
    const modes: boolean[] = [];
    const results = new Map<string, ListSearchOutcome>();
    calls.start.mockImplementation((segment: Segment) => {
      const { pathsOnly, targets } = segment.request;
      modes.push(pathsOnly);
      expect(targets.length).toBeLessThanOrEqual(8192);
      const rows: ListSearchOutcome[] = pathsOnly
        ? targets.filter(target => pathOnlyIds.has(target.documentId)).map(target => ({ documentId: target.documentId, status: 'matched', source: 'path' }))
        : targets.map(target => ({ documentId: target.documentId, status: 'unmatched' }));
      send(segment, rows);
    });
    await createListSearchClient()(['needle'], library, new AbortController().signal, rows => {
      for (const row of rows) {
        expect(results.has(row.documentId)).toBe(false);
        results.set(row.documentId, row);
      }
    });
    expect(modes).toEqual([true, true, true, false, false, false]);
    expect([...results.keys()].slice(0, 3)).toEqual([...pathOnlyIds]);
    expect(results.size).toBe(library.length);
  });

  it('stops before opening another segment after cancellation', async () => {
    const controller = new AbortController();
    calls.start.mockImplementation((segment: Segment) => send(segment, [
      { documentId: '1', status: 'matched', source: 'path' },
    ]));
    await expect(createListSearchClient()(['needle'], library, controller.signal, () => controller.abort())).rejects.toHaveProperty('name', 'AbortError');
    expect(calls.start).toHaveBeenCalledTimes(1);
    expect(calls.cancel).toHaveBeenCalledTimes(1);
  });
});
