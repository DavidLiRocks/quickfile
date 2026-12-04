import { describe, expect, it, vi } from 'vitest';
import { createActiveDocumentClient, observeActiveWatch } from '../../src/native/active-document-client';
import type { Invoke } from '../../src/native/client';
import type { DesktopListen } from '../../src/native/desktop-client';
import type { AdoptProbeRequest, AdoptProbeResult, ProbeRequest, SetActiveWatchRequest, WatchControlState, WatchHandle } from '../../src/contracts/v03';
import { ReaderFailure } from '../../src/domain/errors';

const uuid = () => crypto.randomUUID();
const handle = (epoch = 1): WatchHandle => ({ documentId: 'a'.repeat(64), registrationId: uuid(), activationEpoch: epoch, watchId: uuid() });
const state = (binding: WatchHandle, sequence = 1): WatchControlState => ({ activationEpoch: binding.activationEpoch, snapshot: { binding, sequence, state: 'watching', latestHint: 'changed' } });
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}
async function tick() { await new Promise(resolve => setTimeout(resolve, 0)); }
function bridge() {
  let event: ((event: { payload: unknown }) => void) | undefined;
  let current = state(handle());
  const unlisten = vi.fn(() => { event = undefined; });
  const call = vi.fn(async (_name: string, _args?: Record<string, unknown>): Promise<unknown> => structuredClone(current));
  const subscribe: DesktopListen = vi.fn(async (name, handler) => { expect(name).toBe('quickfile:file-change'); event = handler; return unlisten; });
  return { client: createActiveDocumentClient(call as Invoke, subscribe), call, subscribe, unlisten,
    emit: (payload: unknown) => event?.({ payload }), get: () => current, set: (next: WatchControlState) => { current = next; } };
}
function adopted(expected: WatchHandle): { request: AdoptProbeRequest; result: AdoptProbeResult } {
  const request: AdoptProbeRequest = { operationId: uuid(), expected, probeToken: uuid(), diskRevision: uuid(), observedSequence: 3,
    transferBaseline: { baseVersion: uuid(), previousRegistrationId: expected.registrationId } };
  const result: AdoptProbeResult = { previous: expected, binding: { ...expected, registrationId: uuid(), watchId: uuid() },
    probeToken: request.probeToken, diskRevision: request.diskRevision, lease: { kind: 'text', readToken: uuid(), baseVersion: uuid(), generation: 7, byteLength: 0 }, transferredBaseline: request.transferBaseline!.baseVersion };
  return { request, result };
}

describe('validated active-document boundary', () => {
  it('rejects malformed outbound payloads before invoking and never accepts paths', async () => {
    const b = bridge();
    await expect(b.client.setActiveWatch({ operationId: uuid(), activationEpoch: 1, binding: { ...handle(), path: '/secret' }, expected: null } as unknown as SetActiveWatchRequest)).rejects.toBeInstanceOf(ReaderFailure);
    await expect(b.client.queryProbe({ operationId: uuid(), documentId: '../secret' })).rejects.toBeInstanceOf(ReaderFailure);
    expect(b.call).not.toHaveBeenCalled();
  });
  it('rejects unknown response fields and inconsistent control epochs', async () => {
    const b = bridge(); b.call.mockResolvedValueOnce({ ...b.get(), path: '/secret' });
    await expect(b.client.getActiveWatchState()).rejects.toBeInstanceOf(ReaderFailure);
    b.call.mockResolvedValueOnce({ ...b.get(), activationEpoch: 9 });
    await expect(b.client.getActiveWatchState()).rejects.toBeInstanceOf(ReaderFailure);
  });
  it('sends a captured request and checks applied operation and binding identity', async () => {
    const b = bridge(), h = handle(4);
    const { watchId: _watch, ...binding } = h;
    const request: SetActiveWatchRequest = { operationId: uuid(), activationEpoch: 4, binding, expected: null };
    const wait = deferred<unknown>(); b.call.mockReturnValueOnce(wait.promise);
    const task = b.client.setActiveWatch(request);
    request.activationEpoch = 99; binding.activationEpoch = 99;
    const sent = b.call.mock.calls[0][1]!.request as SetActiveWatchRequest;
    expect(sent.activationEpoch).toBe(4); expect(sent.binding?.activationEpoch).toBe(4);
    wait.resolve({ operationId: sent.operationId, status: 'applied', control: state(h, 0) });
    await expect(task).resolves.toMatchObject({ status: 'applied' });
    b.call.mockResolvedValueOnce({ operationId: uuid(), status: 'applied', control: state(h, 0) });
    await expect(b.client.setActiveWatch(sent)).rejects.toBeInstanceOf(ReaderFailure);
  });
  it('preserves the displayed revision and forceCandidate request, rejects wrong candidate generation', async () => {
    const b = bridge(), h = handle(); const { result } = adopted(h);
    const request: ProbeRequest = { handle: h, requestId: uuid(), generation: 8, displayedDiskRevision: uuid(), forceCandidate: true };
    b.call.mockResolvedValueOnce({ status: 'candidate', stamp: h, probeToken: result.probeToken, diskRevision: result.diskRevision,
      identityChanged: false, contentSha256: 'c'.repeat(64), expiresInMs: 30000, lease: result.lease });
    await expect(b.client.probe(request)).rejects.toBeInstanceOf(ReaderFailure);
    expect(b.call.mock.calls[0]).toEqual(['probe_active_document', { request }]);
  });
  it('keeps adopt transport loss uncertain and queries an old committed receipt after a switch', async () => {
    const b = bridge(), { request, result } = adopted(handle());
    b.call.mockRejectedValueOnce(new Error('/private/path must not leak'));
    await expect(b.client.adopt(request)).rejects.toMatchObject({ error: { code: 'NATIVE_FAILED' } });
    expect(b.call).toHaveBeenCalledTimes(1);
    b.call.mockResolvedValueOnce({ operationId: request.operationId, documentId: request.expected.documentId, status: 'adopted', result });
    await expect(b.client.queryProbe({ operationId: request.operationId, documentId: request.expected.documentId })).resolves.toMatchObject({ status: 'adopted', result });
    expect(b.call).toHaveBeenCalledTimes(2);
    expect(b.call.mock.calls[1][0]).toBe('get_document_probe_result');
  });
  it('checks adopt previous handle and exact old-baseline ownership transfer', async () => {
    const b = bridge(), { request, result } = adopted(handle());
    b.call.mockResolvedValueOnce({ ...result, transferredBaseline: uuid() });
    await expect(b.client.adopt(request)).rejects.toBeInstanceOf(ReaderFailure);
    b.call.mockResolvedValueOnce({ ...result, previous: { ...result.previous, watchId: uuid() } });
    await expect(b.client.adopt(request)).rejects.toBeInstanceOf(ReaderFailure);
  });
  it('late candidate release only calls the frozen release operation', async () => {
    const b = bridge(), request = { operationId: uuid(), documentId: 'a'.repeat(64), probeToken: uuid() };
    b.call.mockResolvedValueOnce({ ...request, status: 'released' });
    await expect(b.client.release(request)).resolves.toMatchObject({ status: 'released' });
    expect(b.call.mock.calls).toEqual([['release_document_probe', { request }]]);
  });
  it('preserves unknown transfer results and exposes precise baseline-owner recovery', async () => {
    const b = bridge(), query = { operationId: uuid(), documentId: 'a'.repeat(64) };
    b.call.mockResolvedValueOnce({ ...query, status: 'unknown' });
    await expect(b.client.queryTransfer(query)).resolves.toMatchObject({ status: 'unknown' });
    const owner = { documentId: query.documentId, baseVersion: uuid() };
    b.call.mockResolvedValueOnce({ ...owner, ownerRegistrationId: null });
    await expect(b.client.getBaselineOwner(owner)).resolves.toEqual({ ...owner, ownerRegistrationId: null });
    const transfer = { ...query, baseVersion: owner.baseVersion, previousRegistrationId: uuid(), registrationId: uuid() };
    b.call.mockResolvedValueOnce({ ...transfer, registrationId: uuid(), status: 'transferred' });
    await expect(b.client.transferBaseline(transfer)).rejects.toBeInstanceOf(ReaderFailure);
  });
});

describe('authoritative wake/query observation', () => {
  it('subscribes before initial query and resume forces dispatch with unchanged sequence', async () => {
    const b = bridge(), onState = vi.fn(), onError = vi.fn();
    b.call.mockImplementation(async () => { expect(b.subscribe).toHaveBeenCalledOnce(); return structuredClone(b.get()); });
    const observation = await observeActiveWatch(b.client, onState, onError);
    expect(onState.mock.calls[0][1]).toBe('initial');
    await observation.recheck(); expect(onState.mock.calls[1][1]).toBe('resume');
    expect(onError).not.toHaveBeenCalled(); observation.dispose(); expect(b.unlisten).toHaveBeenCalledOnce();
  });
  it('one query and one pending flag bound a 10000-hint storm', async () => {
    const b = bridge(), onState = vi.fn(), onError = vi.fn();
    const observation = await observeActiveWatch(b.client, onState, onError);
    const wait = deferred<unknown>(); b.call.mockReturnValueOnce(wait.promise);
    b.emit({ binding: b.get().snapshot!.binding, sequence: 2 });
    for (let i = 0; i < 10000; i++) b.emit({ binding: b.get().snapshot!.binding, sequence: i });
    expect(b.call).toHaveBeenCalledTimes(2); // initial + one in flight
    const next = state(b.get().snapshot!.binding, 2); b.set(next); wait.resolve(next); await tick();
    expect(b.call).toHaveBeenCalledTimes(3); // a single coalesced follow-up
    expect(onState).toHaveBeenCalledTimes(2); expect(onError).not.toHaveBeenCalled(); observation.dispose();
  });
  it('invalid, old and forged high-sequence hints cannot create or advance authority', async () => {
    const b = bridge(), onState = vi.fn(), onError = vi.fn();
    const observation = await observeActiveWatch(b.client, onState, onError);
    b.emit({ binding: b.get().snapshot!.binding, sequence: 4, path: '/secret' });
    await tick(); expect(b.call).toHaveBeenCalledTimes(1);
    b.emit({ binding: handle(), sequence: Number.MAX_SAFE_INTEGER }); await tick();
    expect(onState).toHaveBeenCalledTimes(1);
    b.set(state(b.get().snapshot!.binding, 2));
    b.emit({ binding: b.get().snapshot!.binding, sequence: 2 }); await tick();
    expect(onState.mock.calls[1][0].snapshot.sequence).toBe(2); observation.dispose();
  });
  it('a lower epoch/sequence query never rolls state backward', async () => {
    const b = bridge(), current = handle(3), onState = vi.fn(); b.set(state(current, 7));
    const observation = await observeActiveWatch(b.client, onState, vi.fn());
    b.set(state(current, 6)); await observation.recheck();
    b.set(state(handle(2), 99)); await observation.recheck();
    expect(onState).toHaveBeenCalledTimes(1); observation.dispose();
  });
  it('disposal releases listener and discards a late query without starting pending work', async () => {
    const b = bridge(), onState = vi.fn(); const observation = await observeActiveWatch(b.client, onState, vi.fn());
    const wait = deferred<unknown>(); b.call.mockReturnValueOnce(wait.promise);
    const task = observation.recheck(); b.emit({ binding: b.get().snapshot!.binding, sequence: 2 }); observation.dispose();
    wait.resolve(state(handle(8))); await task; await tick();
    expect(onState).toHaveBeenCalledTimes(1); expect(b.call).toHaveBeenCalledTimes(2); expect(b.unlisten).toHaveBeenCalledOnce();
  });
  it('abort during async subscription releases the late listener and never queries', async () => {
    const wait = deferred<() => void>(), unlisten = vi.fn(), call = vi.fn(), abort = new AbortController();
    const client = createActiveDocumentClient(call as Invoke, async () => wait.promise);
    const task = observeActiveWatch(client, vi.fn(), vi.fn(), abort.signal);
    const rejected = expect(task).rejects.toMatchObject({ name: 'AbortError' });
    abort.abort(); wait.resolve(unlisten); await rejected;
    expect(unlisten).toHaveBeenCalledOnce(); expect(call).not.toHaveBeenCalled();
  });
  it('failed initial query rejects and releases the listener', async () => {
    const b = bridge(); b.call.mockRejectedValueOnce('WATCH_UNAVAILABLE');
    await expect(observeActiveWatch(b.client, vi.fn(), vi.fn())).rejects.toBeInstanceOf(ReaderFailure);
    expect(b.unlisten).toHaveBeenCalledOnce();
  });
});
