import { describe, expect, it, vi } from 'vitest';
import { SystemOpenCoordinator, type OpenAcceptance, type OpenDisposition } from '../../src/app/system-open-coordinator';
import type { OpenEventEnvelope, PendingOpenEvents } from '../../src/native/desktop-client';
import { deferred, envelope, ticks } from './helpers';

const adopted = { status: 'accepted', ownership: 'caller' } as const;
function fixture(restored: Promise<void> = Promise.resolve()) {
  let events: OpenEventEnvelope[] = [], navigation = 1, wake = () => {};
  const unlisten = vi.fn(), onError = vi.fn(), onFailures = vi.fn();
  const client = {
    onOpenAvailable: vi.fn(async (handler: () => void): Promise<() => void> => { wake = handler; return unlisten; }),
    listPendingOpenEvents: vi.fn(async (): Promise<PendingOpenEvents> => ({ events: [...events], failures: [] })),
    ackOpenEvent: vi.fn(async (eventId: string, _accepted: boolean) => { events = events.filter(e => e.eventId !== eventId); }),
  };
  const acceptBatch = vi.fn(async (_batch: OpenEventEnvelope['batch'], _options: OpenAcceptance<number>): Promise<OpenDisposition> => adopted);
  const coordinator = new SystemOpenCoordinator({ client, restored, acceptBatch, onError, onFailures,
    captureNavigationIntent: () => navigation, isNavigationCurrent: token => token === navigation });
  return { coordinator, client, acceptBatch, onError, onFailures, unlisten, wake: () => wake(),
    events: (next: OpenEventEnvelope[]) => { events = next; }, navigate: () => { navigation++; } };
}
describe('system open single consumer', () => {
  it('installs listener before recovery gate and proactively lists the cold queue after it', async () => {
    const gate = deferred(), listen = deferred<() => void>(), f = fixture(gate.promise);
    f.events([envelope()]); f.client.onOpenAvailable.mockReturnValueOnce(listen.promise);
    const starting = f.coordinator.start(); gate.resolve(); await ticks();
    expect(f.client.listPendingOpenEvents).not.toHaveBeenCalled();
    listen.resolve(f.unlisten); await starting;
    expect(f.acceptBatch).toHaveBeenCalledTimes(1);
    expect(f.client.ackOpenEvent).toHaveBeenCalledExactlyOnceWith('event-1', true);
    expect(f.client.listPendingOpenEvents).toHaveBeenCalledTimes(2);
  });
  it('coalesces wakeups during an empty list without losing the next event or running parallel consumers', async () => {
    const f = fixture(), listing = deferred<PendingOpenEvents>();
    f.client.listPendingOpenEvents.mockReturnValueOnce(listing.promise);
    const starting = f.coordinator.start(); await ticks();
    f.events([envelope()]); f.wake(); f.wake(); listing.resolve({ events: [], failures: [] });
    await starting; await f.coordinator.drain();
    expect(f.acceptBatch).toHaveBeenCalledTimes(1); expect(f.client.ackOpenEvent).toHaveBeenCalledTimes(1);
  });
  it('hands off FIFO batches and partial errors before ACK and guards against later arrows', async () => {
    const f = fixture(), accept = deferred<OpenDisposition>(); f.events([envelope(1), envelope(2)]);
    f.acceptBatch.mockReturnValueOnce(accept.promise);
    const starting = f.coordinator.start(); await ticks();
    const options = f.acceptBatch.mock.calls[0][1]; expect(options.canActivate()).toBe(true);
    expect(f.client.ackOpenEvent).not.toHaveBeenCalled();
    f.navigate(); expect(options.canActivate()).toBe(false); accept.resolve(adopted); await starting;
    expect(f.acceptBatch.mock.calls.map(([b]) => b)).toEqual([envelope(1).batch, envelope(2).batch]);
    expect(f.acceptBatch.mock.calls[1][1].canActivate()).toBe(false);
    expect(f.client.ackOpenEvent.mock.calls.map(([id]) => id)).toEqual(['event-1', 'event-2']);
  });
  it('journals adoption before an uncertain ACK and retries only ACK on replay', async () => {
    const f = fixture(); f.events([envelope()]);
    f.client.ackOpenEvent.mockRejectedValueOnce('IPC_LOST'); await f.coordinator.start();
    expect(f.onError).toHaveBeenCalledTimes(1); expect(f.acceptBatch).toHaveBeenCalledTimes(1);
    await f.coordinator.drain(); expect(f.acceptBatch).toHaveBeenCalledTimes(1);
    expect(f.client.ackOpenEvent.mock.calls).toEqual([['event-1', true], ['event-1', true]]);
  });
  it('handles an ACK that committed natively but lost its reply without re-adopting the missing head', async () => {
    const f = fixture(); f.events([envelope(1)]);
    f.client.ackOpenEvent.mockImplementationOnce(async () => { f.events([envelope(2)]); throw 'IPC_LOST'; });
    await f.coordinator.start(); await f.coordinator.drain();
    expect(f.acceptBatch.mock.calls.map(([, options]) => options.eventId)).toEqual(['event-1', 'event-2']);
    expect(f.client.ackOpenEvent.mock.calls.map(([id]) => id)).toEqual(['event-1', 'event-2']);
  });
  it('does not false-ACK an acceptance failure, malformed receipt, or partial adoption', async () => {
    for (const reply of ['reject', undefined, { status: 'discarded', ownership: 'queue' }]) {
      const f = fixture(); f.events([envelope()]);
      if (reply === 'reject') f.acceptBatch.mockRejectedValueOnce('TRANSFER_FAILED');
      else f.acceptBatch.mockResolvedValueOnce(reply as OpenDisposition);
      await f.coordinator.start(); expect(f.client.ackOpenEvent).not.toHaveBeenCalled();
      expect(f.onError).toHaveBeenCalledTimes(1);
      await f.coordinator.drain(); expect(f.client.ackOpenEvent).toHaveBeenCalledExactlyOnceWith('event-1', true);
    }
  });
  it('allows false ACK only for explicit safe discard and reports queue limits once', async () => {
    const f = fixture(); f.events([envelope()]);
    f.acceptBatch.mockResolvedValueOnce({ status: 'discarded', ownership: 'queue', registrySafe: true });
    f.client.listPendingOpenEvents.mockImplementation(async () => ({ events: [], failures: ['OPEN_QUEUE_LIMIT'] }));
    await f.coordinator.start(); await f.coordinator.drain(); expect(f.onFailures).toHaveBeenCalledTimes(1);
    f.client.listPendingOpenEvents.mockResolvedValueOnce({ events: [envelope()], failures: ['OPEN_QUEUE_LIMIT'] });
    await f.coordinator.drain(); expect(f.client.ackOpenEvent).toHaveBeenCalledExactlyOnceWith('event-1', false);
  });
  it('pauses a close in the middle of adoption and resumes its ACK without adopting twice', async () => {
    const f = fixture(), handoff = deferred<OpenDisposition>(); f.events([envelope(1), envelope(2)]);
    f.acceptBatch.mockReturnValueOnce(handoff.promise);
    const starting = f.coordinator.start(); await ticks(); f.coordinator.pause();
    expect(f.acceptBatch.mock.calls[0][1].canActivate()).toBe(false);
    handoff.resolve(adopted); await starting;
    expect(f.client.ackOpenEvent).not.toHaveBeenCalled(); expect(f.acceptBatch).toHaveBeenCalledTimes(1);
    await f.coordinator.resume(); expect(f.acceptBatch).toHaveBeenCalledTimes(2);
    expect(f.client.ackOpenEvent.mock.calls).toEqual([['event-1', true], ['event-2', true]]);
  });
  it('can pause before recovery and disposes even if listener setup returns late', async () => {
    const f = fixture(); f.events([envelope()]); f.coordinator.pause(); await f.coordinator.start();
    expect(f.client.listPendingOpenEvents).not.toHaveBeenCalled(); await f.coordinator.resume();
    const other = fixture(), listen = deferred<() => void>(); other.client.onOpenAvailable.mockReturnValueOnce(listen.promise);
    const starting = other.coordinator.start(); other.coordinator.dispose(); listen.resolve(other.unlisten); await starting;
    expect(other.unlisten).toHaveBeenCalledTimes(1); expect(other.client.listPendingOpenEvents).not.toHaveBeenCalled();
  });
  it('fails closed if recovery or listening fails', async () => {
    const gate = deferred(), f = fixture(gate.promise); const starting = f.coordinator.start(); gate.reject('RESTORE_FAILED');
    await expect(starting).rejects.toMatchObject({ error: { code: 'RESTORE_FAILED' } });
    expect(f.client.listPendingOpenEvents).not.toHaveBeenCalled();
    const other = fixture(); other.client.onOpenAvailable.mockRejectedValueOnce('LISTEN_FAILED');
    await expect(other.coordinator.start()).rejects.toMatchObject({ error: { code: 'LISTEN_FAILED' } });
    expect(other.client.listPendingOpenEvents).not.toHaveBeenCalled();
  });
  it('preserves navigation priority across the recovery gate, failed handoff retries, and paused later batches', async () => {
    const gate = deferred(), f = fixture(gate.promise); f.events([envelope()]);
    const starting = f.coordinator.start(); await ticks(); f.navigate(); gate.resolve(); await starting;
    expect(f.acceptBatch.mock.calls[0][1].canActivate()).toBe(false);
    const g = fixture(); g.events([envelope()]); g.acceptBatch.mockRejectedValueOnce('TRANSFER_FAILED');
    await g.coordinator.start(); g.navigate(); await g.coordinator.drain();
    expect(g.acceptBatch.mock.calls[1][1].canActivate()).toBe(false);
    const h = fixture(), handoff = deferred<OpenDisposition>(); h.events([envelope(1), envelope(2)]);
    h.acceptBatch.mockReturnValueOnce(handoff.promise); const ready = h.coordinator.start(); await ticks();
    h.coordinator.pause(); handoff.resolve(adopted); await ready; h.navigate(); await h.coordinator.resume();
    expect(h.acceptBatch.mock.calls[1][1].canActivate()).toBe(false);
  });
  it('exposes the latest owner when multiple queued envelopes register the same document', async () => {
    const f = fixture(), first = envelope(1), second = envelope(2);
    const newer = { ...second.batch.successes[0].document, id: first.batch.successes[0].document.id };
    f.events([first, { ...second, batch: { ...second.batch, successes: [{ inputIndex: 0, document: newer }] } }]);
    await f.coordinator.start();
    expect(f.acceptBatch.mock.calls[0][1].latestRegistrations).toEqual([newer]);
    expect(f.client.ackOpenEvent.mock.calls.map(([id]) => id)).toEqual(['event-1', 'event-2']);
  });
  it('keeps a wake arriving during an unsuccessful ACK and retries after that single attempt', async () => {
    const f = fixture(), ack = deferred(); f.events([envelope()]); f.client.ackOpenEvent.mockReturnValueOnce(ack.promise);
    const starting = f.coordinator.start(); await ticks(); f.wake(); ack.reject('IPC_LOST'); await starting;
    expect(f.client.ackOpenEvent).toHaveBeenCalledTimes(2); expect(f.acceptBatch).toHaveBeenCalledTimes(1);
  });
  it('rejects regressed sequence identities and does not let observers change ownership decisions', async () => {
    const f = fixture(); f.events([envelope(2)]); await f.coordinator.start();
    f.onError.mockImplementation(() => { throw new Error('observer'); });
    f.events([envelope(1)]); await f.coordinator.drain();
    expect(f.acceptBatch).toHaveBeenCalledTimes(1); expect(f.client.ackOpenEvent).toHaveBeenCalledTimes(1);
  });
});
