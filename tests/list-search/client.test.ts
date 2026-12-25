import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListSearchOutcome, ListSearchTarget } from '../../src/app/reading-list-search';

const calls = vi.hoisted(() => ({ start: vi.fn(), append: vi.fn(), cancel: vi.fn(), extract: vi.fn(), dispose: vi.fn(), finish: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({
  Channel: class { constructor(readonly onmessage: (value: unknown) => void) {} },
  invoke(command: string, args: unknown) {
    switch (command) {
      case 'start_list_search': return Promise.resolve(calls.start(args));
      case 'append_list_search_targets': return Promise.resolve(calls.append(args));
      case 'cancel_list_search': return Promise.resolve(calls.cancel(args));
      case 'finish_list_search_pdf': return Promise.resolve(calls.finish(args) ?? 'accepted');
      default: return Promise.resolve('accepted');
    }
  },
}));
vi.mock('../../src/renderers/pdf/list-search', () => ({
  PdfSearchExtraction: class { extract = calls.extract; dispose = calls.dispose; },
}));

import { createListSearchClient } from '../../src/native/list-search-client';

interface Start {
  request: { requestId: number; targetCount: number; targets: ListSearchTarget[] };
  events: { onmessage(event: unknown): void };
}
interface Append { requestId: number; offset: number; targets: ListSearchTarget[] }
const library = Array.from({ length: 17_000 }, (_, i) => ({ documentId: String(i), registrationId: 'owner' }));

describe('reading-list search transport', () => {
  beforeEach(() => { vi.resetAllMocks(); });

  it('covers the full library in bounded pull batches under one native request', async () => {
    const pathIds = new Set(['1', '9000', '16999']);
    const offsets: number[] = [];
    const received: string[] = [];
    const outcomes = new Map<string, ListSearchOutcome>();
    let requestId: number, sequence = 0, sink: Start['events'];
    const send = (event: object) => sink.onmessage({ requestId, seq: ++sequence, ...event });
    const receive = (targets: ListSearchTarget[]) => {
      expect(targets.length).toBeLessThanOrEqual(8192);
      received.push(...targets.map(target => target.documentId));
      send({ type: 'results', rows: targets.filter(target => pathIds.has(target.documentId))
        .map(({ documentId }) => ({ documentId, status: 'matched', source: 'path' })) });
      if (received.length < library.length) send({ type: 'targetsNeeded', offset: received.length });
      else {
        send({ type: 'results', rows: library.filter(target => !pathIds.has(target.documentId))
          .map(({ documentId }) => ({ documentId, status: 'unmatched' })) });
        send({ type: 'textFinished' });
        send({ type: 'finished' });
      }
    };
    calls.start.mockImplementation(({ request, events }: Start) => {
      expect(request.targetCount).toBe(library.length);
      requestId = request.requestId;
      sink = events;
      receive(request.targets);
    });
    calls.append.mockImplementation((batch: Append) => {
      expect(batch.requestId).toBe(requestId);
      expect(batch.offset).toBe(received.length);
      offsets.push(batch.offset);
      receive(batch.targets);
    });
    await createListSearchClient()(['needle'], library, new AbortController().signal, rows => {
      for (const row of rows) {
        expect(outcomes.has(row.documentId)).toBe(false);
        outcomes.set(row.documentId, row);
      }
    });
    expect(calls.start).toHaveBeenCalledTimes(1);
    expect(offsets).toEqual([8192, 16_384]);
    expect(received).toEqual(library.map(target => target.documentId));
    expect([...outcomes.keys()].slice(0, 3)).toEqual([...pathIds]);
    expect(outcomes.size).toBe(library.length);
  });

  it('delivers tail text while an early PDF remains open and waits for the PDF before finishing', async () => {
    let finishExtraction!: (status: 'complete') => void;
    calls.extract.mockReturnValue(new Promise<'complete'>(resolve => { finishExtraction = resolve; }));
    let requestId: number, sequence = 0, sink: Start['events'];
    const send = (event: object) => sink.onmessage({ requestId, seq: ++sequence, ...event });
    calls.start.mockImplementation(({ request, events }: Start) => {
      expect(request.targetCount).toBe(8193);
      expect(request.targets).toHaveLength(8192);
      requestId = request.requestId;
      sink = events;
      send({ type: 'targetsNeeded', offset: 8192 });
    });
    calls.append.mockImplementation((batch: Append) => {
      expect(batch).toEqual({ requestId, offset: 8192, targets: [library[8192]] });
      send({ type: 'pdf', documentId: '0', leaseId: 'held', sizeBytes: 1 });
    });
    const published = vi.fn();
    const finished = vi.fn();
    const done = createListSearchClient()(['needle'], library.slice(0, 8193), new AbortController().signal, published)
      .then(finished);
    await vi.waitFor(() => expect(calls.extract).toHaveBeenCalledTimes(1));
    const tail = { documentId: '8192', status: 'matched', source: 'content' };
    send({ type: 'results', rows: [tail] });
    send({ type: 'textFinished' });
    await Promise.resolve();
    expect(published).toHaveBeenCalledWith([tail]);
    expect(finished).not.toHaveBeenCalled();
    expect(calls.dispose).not.toHaveBeenCalled();

    finishExtraction('complete');
    send({ type: 'results', rows: [{ documentId: '0', status: 'unmatched' }] });
    send({ type: 'finished' });
    await done;
    expect(finished).toHaveBeenCalledTimes(1);
    expect(calls.dispose).toHaveBeenCalledTimes(1);
  });

  it('releases the PDF queue when an obsolete finish acknowledgement is still pending', async () => {
    const client = createListSearchClient();
    calls.extract.mockResolvedValue('complete');
    let acknowledge!: () => void;
    calls.finish.mockImplementationOnce(() => new Promise(resolve => { acknowledge = () => resolve('accepted'); }));
    calls.start.mockImplementation(({ request, events }: Start) => {
      events.onmessage({ requestId: request.requestId, seq: 1, type: 'pdf', documentId: '0',
        leaseId: String(request.requestId), sizeBytes: 1 });
    });
    const start = (signal: AbortSignal) => client(['search'], library.slice(0, 1), signal, vi.fn());
    const old = new AbortController();
    const first = start(old.signal);
    await vi.waitFor(() => expect(calls.finish).toHaveBeenCalledOnce());
    old.abort();
    await expect(first).rejects.toHaveProperty('name', 'AbortError');
    const current = new AbortController();
    const second = start(current.signal);
    try {
      await vi.waitFor(() => expect(calls.finish).toHaveBeenCalledTimes(2));
    } finally {
      acknowledge();
      current.abort();
      await expect(second).rejects.toHaveProperty('name', 'AbortError');
    }
  });

  it('ignores a late target request and results after cancelling the query', async () => {
    const controller = new AbortController();
    const published = vi.fn();
    let start: Start | undefined;
    calls.start.mockImplementation((value: Start) => { start = value; });
    const done = createListSearchClient()(['needle'], library, controller.signal, published);
    const { request, events } = start!;
    controller.abort();
    events.onmessage({ requestId: request.requestId, seq: 1, type: 'targetsNeeded', offset: 8192 });
    events.onmessage({ requestId: request.requestId, seq: 2, type: 'results', rows: [
      { documentId: '8192', status: 'matched', source: 'content' },
    ] });
    await expect(done).rejects.toHaveProperty('name', 'AbortError');
    expect(calls.append).not.toHaveBeenCalled();
    expect(published).not.toHaveBeenCalled();
    expect(calls.cancel).toHaveBeenCalledExactlyOnceWith({ requestId: request.requestId });
  });
});
