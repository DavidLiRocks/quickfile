import { describe, it, expect, vi } from 'vitest';
import { TextSession } from '../../src/app/text-session';
import { ExternalUpdateCoordinator } from '../../src/app/external-update-coordinator';
import type { SaveBeginRequest, TextNativeClient } from '../../src/native/text-client';
import type { ActiveDocumentClient } from '../../src/native/active-document-client';
import type { AdoptProbeResult, ProbeRequest, ProbeResult, SetActiveWatchRequest, WatchControlState, WatchHandle } from '../../src/contracts/v03';
import { defaultViewState, type DocumentEntry } from '../../src/domain/document';
const uuid = () => crypto.randomUUID();
function gate<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(ok => { resolve = ok; }); return { resolve, promise }; }
async function tick() { await new Promise(resolve => setTimeout(resolve, 0)); }
async function setup() {
  const id = 'a'.repeat(64), owner = uuid(), oldBase = uuid();
  const entry: DocumentEntry = { id, registrationId: owner, fileRef: uuid(), displayName: 'a.txt', displayPath: '/fixture/a.txt', kind: 'text', language: null,
    group: 'reading', groupJoinedAt: 0, addedAt: 0, addedSequence: 0, pinnedAt: null, pinOrder: null, lastActivatedAt: 0, lastActivatedOrder: 0,
    status: 'ready', lastError: null, reloadError: null, viewState: defaultViewState('text'), collapsedOutlineIds: new Set() };
  const candidate: Extract<ProbeResult, { status: 'candidate' }> = { status: 'candidate', stamp: { documentId: id, registrationId: owner, activationEpoch: 1, watchId: uuid() },
    probeToken: uuid(), diskRevision: uuid(), identityChanged: true, contentSha256: 'a'.repeat(64), expiresInMs: 30000,
    lease: { kind: 'text', baseVersion: uuid(), readToken: uuid(), generation: 1, byteLength: 3 } };
  const result: AdoptProbeResult = { previous: candidate.stamp, binding: { ...candidate.stamp, registrationId: uuid(), watchId: uuid() },
    probeToken: candidate.probeToken, diskRevision: candidate.diskRevision, lease: candidate.lease, transferredBaseline: oldBase };
  let currentHandle: WatchHandle = candidate.stamp;
  const client = { readTextSnapshot: vi.fn(async () => ({ bytes: new TextEncoder().encode('old text'), lease: { documentId: id, readToken: uuid(), generation: 1,
    sizeBytes: 8, writable: true, baseVersion: oldBase, diskRevision: uuid(), disk: { size: 8, modifiedNs: '0', sha256: '0'.repeat(64) } } })),
    readRange: vi.fn(async () => new TextEncoder().encode('new').buffer), endRead: vi.fn(async () => {}), releaseBaseline: vi.fn(async () => {}),
    beginSave: vi.fn(), querySave: vi.fn(), transferBaseline: vi.fn(), writeSaveChunk: vi.fn(), commitSave: vi.fn(), abortSave: vi.fn() };
  const active = { adopt: vi.fn(async () => result), queryProbe: vi.fn(), getBaselineOwner: vi.fn(async (request: { documentId: string; baseVersion: string }) => ({ ...request, ownerRegistrationId: result.binding.registrationId })), getActiveWatchState: vi.fn() };
  const onOwnerRecovered = vi.fn((_id: string, _previous: string, binding: WatchHandle) => { Object.assign(entry, { registrationId: binding.registrationId }); });
  const session = new TextSession({ client: client as unknown as TextNativeClient, activeClient: active as unknown as ActiveDocumentClient, onOwnerRecovered, entryFor: key => key === id ? entry : undefined });
  await session.ensure(entry, 1);
  const abort = new AbortController();
  const onAdopt = vi.fn((adopted: AdoptProbeResult) => { currentHandle = adopted.binding; Object.assign(entry, { registrationId: adopted.binding.registrationId }); });
  const options = { candidate, observedSequence: 3, signal: abort.signal, isCurrent: (handle: WatchHandle) => handle.watchId === currentHandle.watchId, onAdopt };
  return { id, owner, oldBase, entry, session, client, active, candidate, result, options, abort, onOwnerRecovered };
}
describe('real TextSession external lifecycle', () => {
  it('discards an unchanged probe received after saving the same active document', async () => {
    const h = await setup();
    const before = h.session.displayedDiskRevision(h.id)!;
    const saved = uuid();
    let request: SaveBeginRequest;
    h.client.beginSave.mockImplementation(async (value: SaveBeginRequest) => {
      request = value;
      return { ...value, status: 'pending', saveToken: 'save-token', receivedBytes: 0 };
    });
    h.client.writeSaveChunk.mockImplementation(async (_token: string, offset: number, bytes: Uint8Array) => ({
      ...request, status: 'pending', saveToken: 'save-token', receivedBytes: offset + bytes.length,
    }));
    h.client.commitSave.mockImplementation(async () => ({
      ...request, status: 'committed', baseVersion: uuid(), diskRevision: saved, durabilityWarning: null,
    }));
    const stale = gate<ProbeResult>(), fresh = gate<ProbeResult>();
    let control: WatchControlState = { activationEpoch: 0, snapshot: null };
    const active = {
      onWake: vi.fn(async () => () => {}),
      getActiveWatchState: vi.fn(async () => control),
      setActiveWatch: vi.fn(async (value: SetActiveWatchRequest) => {
        const snapshot = value.binding ? { binding: { ...value.binding, watchId: uuid() }, sequence: 0, state: 'watching' as const, latestHint: null } : null;
        control = { activationEpoch: value.activationEpoch, snapshot };
        return { control, operationId: value.operationId, status: 'applied' as const };
      }),
      probe: vi.fn<(request: ProbeRequest) => Promise<ProbeResult>>().mockReturnValueOnce(stale.promise).mockReturnValueOnce(fresh.promise),
    };
    const onStatus = vi.fn();
    const coordinator = new ExternalUpdateCoordinator({ client: active as unknown as ActiveDocumentClient, session: h.session,
      entryFor: () => h.entry, onAdopt: vi.fn(), onStatus, loadDisk: vi.fn() });
    try {
      coordinator.select(h.entry);
      await vi.waitFor(() => expect(active.probe).toHaveBeenCalledTimes(1));
      const [first] = active.probe.mock.calls[0];
      expect(first.displayedDiskRevision).toBe(before);
      h.session.buffers.apply(h.id, { changes: { from: 0, insert: 'draft ' } });
      await expect(h.session.save(h.id)).resolves.toMatchObject({ status: 'committed', diskRevision: saved });
      stale.resolve({ status: 'unchanged', stamp: first.handle, diskRevision: before, writable: false });
      await vi.waitFor(() => expect(active.probe).toHaveBeenCalledTimes(2));
      const [second] = active.probe.mock.calls[1];
      expect(second.handle).toEqual(first.handle);
      expect(second.displayedDiskRevision).toBe(saved);
      expect(h.session.displayedDiskRevision(h.id)).toBe(saved);
      expect(h.session.buffers.get(h.id)).toMatchObject({ writable: true, dirty: false });
      expect(onStatus).not.toHaveBeenCalledWith(h.id, 'ready');
      fresh.resolve({ status: 'unchanged', stamp: second.handle, diskRevision: saved, writable: true });
      await vi.waitFor(() => expect(onStatus).toHaveBeenCalledWith(h.id, 'ready'));
    } finally {
      await coordinator.dispose();
    }
  });

  it('commits clean bytes and releases the retired baseline through its transferred owner', async () => {
    const h = await setup(); const version = h.session.buffers.captureVersion(h.id);
    expect(await h.session.commitExternal(h.options)).toBe('committed');
    const buffer = h.session.buffers.get(h.id); expect(buffer.state.doc.toString()).toBe('new'); expect(buffer.dirty).toBe(false);
    expect(buffer.baseVersion).toBe(h.candidate.lease.baseVersion); expect(h.session.buffers.matches(version)).toBe(false);
    expect(h.session.buffers.undo(h.id).accepted).toBe(false);
    expect(h.client.releaseBaseline).toHaveBeenCalledExactlyOnceWith({ documentId: h.id, registrationId: h.result.binding.registrationId }, h.oldBase);
  });
  it('input after native CAS keeps dirty bytes, undo and original base while adopting owner', async () => {
    const h = await setup(), pending = gate<AdoptProbeResult>(); h.active.adopt.mockReturnValueOnce(pending.promise);
    const task = h.session.commitExternal(h.options); await tick(); expect(h.active.adopt).toHaveBeenCalledOnce();
    h.session.buffers.apply(h.id, { changes: { from: 0, insert: 'typed ' } }); pending.resolve(h.result);
    expect(await task).toBe('changed'); const buffer = h.session.buffers.get(h.id);
    expect(buffer.state.doc.toString()).toBe('typed old text'); expect(buffer.baseVersion).toBe(h.oldBase); expect(buffer.dirty).toBe(true);
    expect(h.options.onAdopt).toHaveBeenCalledOnce();
    expect(h.client.releaseBaseline).toHaveBeenCalledWith({ documentId: h.id, registrationId: h.result.binding.registrationId }, h.candidate.lease.baseVersion);
    expect(h.client.releaseBaseline).not.toHaveBeenCalledWith(expect.anything(), h.oldBase);
    expect(h.session.buffers.undo(h.id).accepted).toBe(true);
  });
  it('input during content read prevents native adopt entirely', async () => {
    const h = await setup(), pending = gate<ArrayBuffer>(); h.client.readRange.mockReturnValueOnce(pending.promise);
    const task = h.session.commitExternal(h.options); await tick(); h.session.buffers.apply(h.id, { changes: { from: 0, insert: 'typed ' } });
    pending.resolve(new TextEncoder().encode('new').buffer); expect(await task).toBe('changed'); expect(h.active.adopt).not.toHaveBeenCalled();
  });
  it('dirty needs exact discard token, IME and save reservations defer', async () => {
    const h = await setup(); h.session.buffers.apply(h.id, { changes: { from: 0, insert: 'draft ' } });
    expect(await h.session.commitExternal(h.options)).toBe('conflict');
    const discard = h.session.buffers.captureVersion(h.id);
    const reserved = h.session.buffers.captureSave(h.id); expect(await h.session.commitExternal({ ...h.options, discard })).toBe('deferred'); h.session.buffers.releaseSave(reserved);
    h.session.buffers.beginComposition(h.id); expect(await h.session.commitExternal({ ...h.options, discard })).toBe('deferred'); h.session.buffers.endComposition(h.id);
    expect(await h.session.commitExternal({ ...h.options, discard })).toBe('committed');
  });
  it('lost adopt ACK recovers exact receipt and then applies guarded buffer commit', async () => {
    const h = await setup(); h.active.adopt.mockRejectedValueOnce(new Error('transport'));
    h.active.queryProbe.mockResolvedValueOnce({ status: 'adopted', result: h.result });
    expect(await h.session.commitExternal(h.options)).toBe('committed'); expect(h.active.adopt).toHaveBeenCalledOnce();
    expect(h.client.releaseBaseline).toHaveBeenCalledExactlyOnceWith({ documentId: h.id, registrationId: h.result.binding.registrationId }, h.oldBase);
  });
  it('unknown adopt outcome freezes saves and does not release possibly owned old baseline', async () => {
    const h = await setup(); h.active.adopt.mockRejectedValueOnce(new Error('transport')); h.active.queryProbe.mockResolvedValueOnce({ status: 'unknown' });
    await expect(h.session.commitExternal(h.options)).rejects.toThrow('BASELINE_UNCERTAIN');
    await expect(h.session.save(h.id)).rejects.toThrow('BASELINE_UNCERTAIN'); expect(h.client.releaseBaseline).not.toHaveBeenCalled();
    h.active.queryProbe.mockResolvedValueOnce({ status: 'adopted', result: h.result });
    expect(await h.session.recoverExternalOwnership(h.id)).toBe(true);
    expect(h.session.buffers.get(h.id).baseVersion).toBe(h.oldBase); expect(h.session.buffers.get(h.id).state.doc.toString()).toBe('old text');
    expect(h.client.releaseBaseline).toHaveBeenCalledWith({ documentId: h.id, registrationId: h.result.binding.registrationId }, h.candidate.lease.baseVersion);
  });
  it('switch after native adoption restores old-task owner but never publishes new text', async () => {
    const h = await setup(), pending = gate<AdoptProbeResult>(); h.active.adopt.mockReturnValueOnce(pending.promise);
    const task = h.session.commitExternal(h.options); await tick(); h.abort.abort(); pending.resolve(h.result);
    expect(await task).toBe('changed'); expect(h.session.buffers.get(h.id).state.doc.toString()).toBe('old text'); expect(h.options.onAdopt).toHaveBeenCalledOnce();
  });

  it.each(['adopted', 'unknown', 'query-unavailable'] as const)('recovery via %s releases only the exact unused candidate owner and is repeatable', async status => {
    const h = await setup(); h.active.adopt.mockRejectedValueOnce(new Error('lost ACK')); h.active.queryProbe.mockResolvedValue({ status: 'unknown' });
    await expect(h.session.commitExternal(h.options)).rejects.toThrow('BASELINE_UNCERTAIN');
    h.session.buffers.apply(h.id, { changes: { from: 0, insert: 'draft ' } });
    if (status === 'adopted') h.active.queryProbe.mockResolvedValue({ status, result: h.result });
    if (status === 'query-unavailable') h.active.queryProbe.mockRejectedValue(new Error('offline receipt'));
    const candidateOwner = uuid(); // Old base and candidate can have different actual owners.
    h.active.getBaselineOwner.mockImplementation(async request => ({ ...request, ownerRegistrationId: request.baseVersion === h.oldBase ? h.result.binding.registrationId : candidateOwner }));
    h.active.getActiveWatchState.mockResolvedValue({ snapshot: { binding: h.result.binding } });
    expect(await Promise.all([h.session.recoverExternalOwnership(h.id), h.session.recoverExternalOwnership(h.id)])).toEqual([true, true]);
    expect(await h.session.recoverExternalOwnership(h.id)).toBe(true);
    expect(h.client.endRead).toHaveBeenCalledExactlyOnceWith(h.candidate.lease.readToken);
    expect(h.client.releaseBaseline).toHaveBeenCalledExactlyOnceWith({ documentId: h.id, registrationId: candidateOwner }, h.candidate.lease.baseVersion);
    expect(h.session.hasUncertainOwnership(h.id)).toBe(false);
    expect(h.session.buffers.get(h.id).baseVersion).toBe(h.oldBase);
    expect(h.session.buffers.get(h.id).state.doc.toString()).toBe('draft old text');
    expect(h.session.buffers.undo(h.id).accepted).toBe(true);
  });

  it.each(['endRead', 'releaseBaseline'] as const)('retains cleanup ownership after %s ACK loss and retries idempotently', async failed => {
    const h = await setup(); h.active.adopt.mockRejectedValueOnce(new Error('lost ACK')); h.active.queryProbe.mockResolvedValue({ status: 'unknown' });
    await expect(h.session.commitExternal(h.options)).rejects.toThrow('BASELINE_UNCERTAIN');
    h.active.getActiveWatchState.mockResolvedValue({ snapshot: { binding: h.result.binding } });
    h.client[failed].mockRejectedValueOnce(new Error('lost cleanup ACK'));
    await expect(h.session.recoverExternalOwnership(h.id)).rejects.toThrow('BASELINE_UNCERTAIN');
    expect(h.session.hasUncertainOwnership(h.id)).toBe(true);
    await expect(h.session.save(h.id)).rejects.toThrow('BASELINE_UNCERTAIN');
    expect(h.client.endRead).toHaveBeenCalledWith(h.candidate.lease.readToken);
    expect(h.client.releaseBaseline).toHaveBeenCalledWith({ documentId: h.id, registrationId: h.result.binding.registrationId }, h.candidate.lease.baseVersion);
    expect(await h.session.recoverExternalOwnership(h.id)).toBe(true);
    expect(h.client.endRead).toHaveBeenCalledTimes(2); expect(h.client.releaseBaseline).toHaveBeenCalledTimes(2);
    expect(h.client.releaseBaseline).not.toHaveBeenCalledWith(expect.anything(), h.oldBase);
  });

  it('does not lose cleanup when candidate owner query fails or a later registration tries ordinary adoption', async () => {
    const h = await setup(); h.active.adopt.mockRejectedValueOnce(new Error('lost ACK')); h.active.queryProbe.mockResolvedValue({ status: 'unknown' });
    await expect(h.session.commitExternal(h.options)).rejects.toThrow('BASELINE_UNCERTAIN');
    h.active.getActiveWatchState.mockResolvedValue({ snapshot: { binding: h.result.binding } });
    h.active.getBaselineOwner.mockImplementation(async request => {
      if (request.baseVersion === h.candidate.lease.baseVersion) throw new Error('query failed');
      return { ...request, ownerRegistrationId: h.result.binding.registrationId };
    });
    await expect(h.session.recoverExternalOwnership(h.id)).rejects.toThrow('query failed');
    await expect(h.session.adopt({ ...h.entry, registrationId: uuid() })).rejects.toThrow('BASELINE_UNCERTAIN');
    expect(h.session.hasUncertainOwnership(h.id)).toBe(true);
    expect(h.client.endRead).not.toHaveBeenCalled(); expect(h.client.releaseBaseline).not.toHaveBeenCalled();
    h.active.getBaselineOwner.mockImplementation(async request => ({ ...request, ownerRegistrationId: h.result.binding.registrationId }));
    expect(await h.session.recoverExternalOwnership(h.id)).toBe(true);
  });

  it('late owner recovery after a selection abort cannot release the original base', async () => {
    const h = await setup(); h.active.adopt.mockRejectedValueOnce(new Error('lost ACK')); h.active.queryProbe.mockResolvedValue({ status: 'unknown' });
    await expect(h.session.commitExternal(h.options)).rejects.toThrow('BASELINE_UNCERTAIN');
    const query = gate<{ documentId: string; baseVersion: string; ownerRegistrationId: string }>();
    h.active.getBaselineOwner.mockImplementationOnce(() => query.promise);
    const recovery = h.session.recoverExternalOwnership(h.id); await tick(); h.abort.abort();
    h.active.getActiveWatchState.mockResolvedValue({ snapshot: { binding: h.result.binding } });
    query.resolve({ documentId: h.id, baseVersion: h.oldBase, ownerRegistrationId: h.result.binding.registrationId });
    expect(await recovery).toBe(true);
    expect(h.client.releaseBaseline).not.toHaveBeenCalledWith(expect.anything(), h.oldBase);
    expect(h.session.buffers.get(h.id).baseVersion).toBe(h.oldBase);
    expect(h.client.endRead).toHaveBeenCalledExactlyOnceWith(h.candidate.lease.readToken);
  });

  it('missing old owner and unrelated current owner keep recovery blocked without guessed cleanup', async () => {
    const h = await setup(); h.active.adopt.mockRejectedValueOnce(new Error('lost ACK')); h.active.queryProbe.mockResolvedValue({ status: 'unknown' });
    await expect(h.session.commitExternal(h.options)).rejects.toThrow('BASELINE_UNCERTAIN');
    h.active.getBaselineOwner.mockResolvedValueOnce({ documentId: h.id, baseVersion: h.oldBase, ownerRegistrationId: null } as never);
    expect(await h.session.recoverExternalOwnership(h.id)).toBe(false);
    h.active.getBaselineOwner.mockResolvedValueOnce({ documentId: h.id, baseVersion: h.oldBase, ownerRegistrationId: uuid() });
    h.active.getActiveWatchState.mockResolvedValue({ snapshot: null });
    expect(await h.session.recoverExternalOwnership(h.id)).toBe(false);
    expect(h.session.hasUncertainOwnership(h.id)).toBe(true);
    expect(h.client.endRead).not.toHaveBeenCalled(); expect(h.client.releaseBaseline).not.toHaveBeenCalled();
  });

  it('an absent candidate baseline ends only its read without inferring a committed adopt', async () => {
    const h = await setup(); h.active.adopt.mockRejectedValueOnce(new Error('unknown delivery')); h.active.queryProbe.mockResolvedValue({ status: 'unknown' });
    await expect(h.session.commitExternal(h.options)).rejects.toThrow('BASELINE_UNCERTAIN');
    h.active.getBaselineOwner.mockImplementation(async request => ({ ...request, ownerRegistrationId: request.baseVersion === h.oldBase ? h.owner : null } as never));
    expect(await h.session.recoverExternalOwnership(h.id)).toBe(true);
    expect(h.client.endRead).toHaveBeenCalledExactlyOnceWith(h.candidate.lease.readToken);
    expect(h.client.releaseBaseline).not.toHaveBeenCalled(); expect(h.options.onAdopt).not.toHaveBeenCalled();
    expect(h.session.buffers.get(h.id).baseVersion).toBe(h.oldBase);
  });

  it('transfer-only uncertainty recovers without inventing candidate cleanup', async () => {
    const h = await setup(); Object.assign(h.entry, { registrationId: h.result.binding.registrationId });
    Object.assign(h.active, { transferBaseline: vi.fn(async () => { throw Error('lost transfer ACK'); }), queryTransfer: vi.fn(async () => ({ status: 'unknown' })) });
    await expect(h.session.adopt(h.entry)).rejects.toThrow('BASELINE_UNCERTAIN');
    h.active.queryProbe.mockResolvedValue({ status: 'unknown' });
    expect(await h.session.recoverExternalOwnership(h.id)).toBe(true);
    expect(h.active.getBaselineOwner).toHaveBeenCalledExactlyOnceWith({ documentId: h.id, baseVersion: h.oldBase });
    expect(h.client.endRead).not.toHaveBeenCalled(); expect(h.client.releaseBaseline).not.toHaveBeenCalled();
  });

  it('late adopted receipt cannot roll ownership back after the retained baseline moved again', async () => {
    const h = await setup(); h.active.adopt.mockRejectedValueOnce(new Error('lost ACK')); h.active.queryProbe.mockResolvedValue({ status: 'unknown' });
    await expect(h.session.commitExternal(h.options)).rejects.toThrow('BASELINE_UNCERTAIN');
    h.active.queryProbe.mockResolvedValue({ status: 'adopted', result: h.result });
    const current = { ...h.result.binding, registrationId: uuid(), watchId: uuid() };
    h.active.getBaselineOwner.mockImplementation(async request => ({ ...request, ownerRegistrationId: request.baseVersion === h.oldBase ? current.registrationId : h.result.binding.registrationId }));
    h.active.getActiveWatchState.mockResolvedValue({ snapshot: { binding: current } });
    expect(await h.session.recoverExternalOwnership(h.id)).toBe(true);
    expect(h.options.onAdopt).not.toHaveBeenCalled(); expect(h.entry.registrationId).toBe(current.registrationId);
    expect(h.client.releaseBaseline).toHaveBeenCalledExactlyOnceWith({ documentId: h.id, registrationId: h.result.binding.registrationId }, h.candidate.lease.baseVersion);
    expect(h.session.buffers.get(h.id).baseVersion).toBe(h.oldBase);
  });
});
