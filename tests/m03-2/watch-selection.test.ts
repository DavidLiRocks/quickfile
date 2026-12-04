import { describe, it, expect, vi } from 'vitest';
import { ExternalUpdateCoordinator } from '../../src/app/external-update-coordinator';
import type { ActiveDocumentClient } from '../../src/native/active-document-client';
import type { ProbeRequest, ProbeResult, SetActiveWatchRequest, SetWatchResult, WatchControlState, WatchHandle } from '../../src/contracts/v03';
import { sameWatch } from '../../src/contracts/v03';
import { defaultViewState, type DocumentEntry } from '../../src/domain/document';
import type { TextSession } from '../../src/app/text-session';
const uuid = () => crypto.randomUUID();
const entry = (letter: string): DocumentEntry => ({ id: letter.repeat(64), registrationId: uuid(), fileRef: uuid(), displayName: letter, displayPath: '/fixture/' + letter,
  kind: 'text', language: null, group: 'reading', groupJoinedAt: 0, addedAt: 0, addedSequence: 0, pinnedAt: null, pinOrder: null,
  lastActivatedAt: 0, lastActivatedOrder: 0, status: 'ready', lastError: null, reloadError: null, viewState: defaultViewState('text'), collapsedOutlineIds: new Set() });
async function until(action: () => boolean) { for (let i = 0; i < 50; i++) { if (action()) return; await new Promise(resolve => setTimeout(resolve, 0)); } throw Error('test timeout'); }
function gate<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
function setup(blocked = true) {
  const a = entry('a'), b = entry('b'), c = entry('c'), entries = [a, b, c];
  let state: WatchControlState = { activationEpoch: 0, snapshot: null };
  let fail = '', loseSet = '', loseStop: 'none' | 'before' | 'after' = 'none';
  const receipts = new Map<string, SetWatchResult>(), statuses: { id: string; status: string }[] = [];
  const client = {
    onWake: vi.fn(async () => () => {}),
    getActiveWatchState: vi.fn(async () => structuredClone(state)),
    probe: vi.fn(async (request: ProbeRequest): Promise<ProbeResult> => ({ status: 'unchanged', stamp: request.handle, diskRevision: uuid() })),
    setActiveWatch: vi.fn(async (request: SetActiveWatchRequest): Promise<SetWatchResult> => {
      if (receipts.has(request.operationId)) return structuredClone(receipts.get(request.operationId)!);
      if (!request.binding && loseStop === 'before') { loseStop = 'none'; throw Error('stop not delivered'); }
      const matched = request.binding || (request.expected && state.snapshot && sameWatch(request.expected, state.snapshot.binding));
      if (request.activationEpoch > state.activationEpoch && matched) {
        if (request.binding?.documentId === fail) throw Error('WATCH_UNAVAILABLE');
        state = { activationEpoch: request.activationEpoch, snapshot: request.binding ? {
          binding: { ...request.binding, watchId: uuid() }, sequence: 0, state: 'watching', latestHint: null,
        } : null };
      }
      const result: SetWatchResult = { operationId: request.operationId, status: state.activationEpoch === request.activationEpoch ? 'applied' : 'stale', control: structuredClone(state) };
      receipts.set(request.operationId, result);
      if (request.binding?.documentId === loseSet) { loseSet = ''; throw Error('set ACK lost'); }
      if (!request.binding && loseStop === 'after') { loseStop = 'none'; throw Error('stop ACK lost'); }
      return result;
    }),
  };
  const coordinator = new ExternalUpdateCoordinator({ client: client as unknown as ActiveDocumentClient,
    session: { externalBlocked: () => blocked, displayedDiskRevision: () => null, observeUnchangedRevision: () => true } as unknown as TextSession,
    entryFor: id => entries.find(e => e.id === id),
    onAdopt: () => {}, onStatus: (id, status) => { statuses.push({ id, status }); }, loadDisk: async () => {} });
  return { coordinator, client, a, b, c, statuses, get: () => state, replace: (binding: WatchHandle) => { state = { activationEpoch: binding.activationEpoch, snapshot: { binding, sequence: 0, state: 'watching', latestHint: null } }; },
    fail: (id: string) => { fail = id; }, loseSet: (id: string) => { loseSet = id; }, loseStop: (when: typeof loseStop) => { loseStop = when; } };
}
describe('failed selection retires only an obsolete native binding', () => {
  it.each(['none', 'before', 'after'] as const)('cleans A after B resolver failure with stop loss=%s using full-handle CAS', async lost => {
    const h = setup(); h.coordinator.select(h.a); await until(() => h.get().snapshot?.binding.documentId === h.a.id);
    const old = structuredClone(h.get().snapshot!.binding); h.fail(h.b.id); h.loseStop(lost); h.coordinator.select(h.b);
    await until(() => h.statuses.some(s => s.id === h.b.id && s.status === 'unavailable'));
    expect(h.get().snapshot).toBeNull();
    const stops = h.client.setActiveWatch.mock.calls.map(([r]) => r).filter(r => !r.binding);
    expect(stops.length).toBe(lost === 'before' ? 2 : 1);
    for (const stop of stops) { expect(stop.expected).toEqual(old); expect(stop.activationEpoch).toBe(old.activationEpoch + 1); }
    if (lost === 'before') expect(stops[1]).toEqual(stops[0]);
    await h.coordinator.dispose();
  });
  it.each(['a', 'c'] as const)('a later %s selection wins over a delayed B failure query', async target => {
    const h = setup(); h.coordinator.select(h.a); await until(() => h.get().snapshot?.binding.documentId === h.a.id);
    const delayed = gate<WatchControlState>(); h.client.getActiveWatchState.mockImplementationOnce(() => delayed.promise);
    h.fail(h.b.id); h.coordinator.select(h.b);
    await until(() => h.client.setActiveWatch.mock.calls.some(([r]) => r.binding?.documentId === h.b.id));
    h.coordinator.select(h[target]); delayed.resolve(structuredClone(h.get()));
    await until(() => h.get().snapshot?.binding.documentId === h[target].id && h.get().snapshot!.binding.activationEpoch > 1);
    expect(h.client.setActiveWatch.mock.calls.filter(([r]) => !r.binding)).toHaveLength(0);
    await h.coordinator.dispose();
  });
  it('does not retire a newer external C binding observed after the failed selection', async () => {
    const h = setup(); h.coordinator.select(h.a); await until(() => h.get().snapshot?.binding.documentId === h.a.id);
    const delayed = gate<WatchControlState>(); h.client.getActiveWatchState.mockImplementationOnce(() => delayed.promise);
    h.fail(h.b.id); h.coordinator.select(h.b);
    await until(() => h.client.setActiveWatch.mock.calls.some(([r]) => r.binding?.documentId === h.b.id));
    const newer = { documentId: h.c.id, registrationId: h.c.registrationId!, activationEpoch: 50, watchId: uuid() }; h.replace(newer); delayed.resolve(structuredClone(h.get()));
    await until(() => h.statuses.some(s => s.id === h.b.id && s.status === 'unavailable'));
    expect(h.get().snapshot?.binding).toEqual(newer); expect(h.client.setActiveWatch.mock.calls.filter(([r]) => !r.binding)).toHaveLength(0);
    await h.coordinator.dispose(); expect(h.get().snapshot?.binding).toEqual(newer);
  });
  it('recovers a committed set ACK without stopping the desired B', async () => {
    const h = setup(); h.coordinator.select(h.a); await until(() => h.get().snapshot?.binding.documentId === h.a.id);
    h.loseSet(h.b.id); h.coordinator.select(h.b); await until(() => h.statuses.some(s => s.id === h.b.id && s.status === 'deferred'));
    expect(h.get().snapshot?.binding.documentId).toBe(h.b.id);
    expect(h.client.setActiveWatch.mock.calls.filter(([r]) => !r.binding)).toHaveLength(0); await h.coordinator.dispose(); expect(h.get().snapshot).toBeNull();
  });
  it('a fresh retry after B parent recovers can bind B and then C', async () => {
    const h = setup(); h.coordinator.select(h.a); await until(() => h.get().snapshot?.binding.documentId === h.a.id);
    h.fail(h.b.id); h.coordinator.select(h.b); await until(() => h.statuses.some(s => s.id === h.b.id && s.status === 'unavailable'));
    h.fail(''); h.coordinator.resume(); await until(() => h.get().snapshot?.binding.documentId === h.b.id);
    h.coordinator.select(h.c); await until(() => h.get().snapshot?.binding.documentId === h.c.id); await h.coordinator.dispose();
  });
  it('no-selection stop also recovers a lost ACK via authoritative query', async () => {
    const h = setup(); h.coordinator.select(h.a); await until(() => h.get().snapshot?.binding.documentId === h.a.id);
    h.loseStop('after'); h.coordinator.select(undefined); await until(() => h.get().snapshot === null);
    await h.coordinator.dispose(); expect(h.get().snapshot).toBeNull();
  });
});

it('ignores an unavailable probe reply from the old activation after rapidly switching away', async () => {
  const h = setup(false);
  const delayed = gate<ProbeResult>();
  h.client.probe.mockImplementationOnce(() => delayed.promise);
  h.coordinator.select(h.a);
  await until(() => h.client.probe.mock.calls.length === 1);
  const [{ handle }] = h.client.probe.mock.calls[0];
  h.coordinator.select(h.b);
  await until(() => h.statuses.some(status => status.id === h.b.id && status.status === 'ready'));
  delayed.resolve({ status: 'unavailable', stamp: handle, error: {
    code: 'FILE_CHANGED', scope: 'document', messageKey: 'error.file_changed', retryable: true, operationId: uuid(),
  } });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(h.statuses).not.toContainEqual({ id: h.a.id, status: 'unavailable' });
  expect(h.get().snapshot?.binding.documentId).toBe(h.b.id);
  await h.coordinator.dispose();
});
