import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DocumentStore } from '../../src/app/document-store';
import { ReadingListSearch, type ListSearchRun } from '../../src/app/reading-list-search';

function setup() {
  const store = new DocumentStore();
  const id = 'a'.repeat(64);
  store.dispatch({ type: 'REGISTER_BATCH', at: 1, batch: { failures: [], successes: [{
    inputIndex: 0, document: { id, registrationId: 'owner', fileRef: 'ref', displayName: 'a.md',
      displayPath: '/synthetic/a.md', kind: 'markdown', language: null, fingerprint: { size: 42, modifiedMs: 1 } },
  }] } });
  const run = vi.fn<ListSearchRun>(() => new Promise(() => {}));
  const publish = vi.fn();
  const search = new ReadingListSearch(run, () => store.getSnapshot(), publish);
  return { id, search, run, publish };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => setTimeout(callback, 16));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it('cannot restart a disposed query from a late save, membership update or input', async () => {
  const { id, search, run, publish } = setup();
  search.setInput('first', []);
  await vi.advanceTimersByTimeAsync(250);
  search.dispose();
  expect(run.mock.calls[0][2].aborted).toBe(true);
  publish.mockClear();
  search.diskChanged(id);
  search.membershipChanged();
  search.setInput('late', []);
  await vi.runAllTimersAsync();
  expect(run).toHaveBeenCalledTimes(1);
  expect(publish).not.toHaveBeenCalled();
});

it('discards queued paints and late rows through replacement and clearing', async () => {
  const { id, search, run, publish } = setup();
  const rows = [{ documentId: id, status: 'matched', source: 'content' }] as const;
  search.setInput('old', []);
  await vi.advanceTimersByTimeAsync(250);
  const first = run.mock.calls[0];
  first[3](rows);
  search.setInput('new', []);
  publish.mockClear();
  first[3](rows);
  await vi.advanceTimersByTimeAsync(250);
  expect(publish).not.toHaveBeenCalled();
  const second = run.mock.calls[1];
  second[3](rows);
  search.setInput('', []);
  second[3](rows);
  await vi.runAllTimersAsync();
  expect(publish).toHaveBeenCalledExactlyOnceWith(null);
  expect(first[2].aborted && second[2].aborted).toBe(true);
});
