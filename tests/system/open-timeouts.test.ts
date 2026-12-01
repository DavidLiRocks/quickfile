import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SystemOpenCoordinator, type OpenAcceptance, type OpenDisposition } from '../../src/app/system-open-coordinator';
import type { OpenEventEnvelope, PendingOpenEvents } from '../../src/native/desktop-client';
import { deferred, envelope, ticks } from './helpers';

function fixture() {
  let events = [envelope(1), envelope(2)], navigation = 1, wake = () => {};
  const remove = (id: string) => { events = events.filter(event => event.eventId !== id); };
  const unlisten = vi.fn(), onError = vi.fn();
  const client = {
    onOpenAvailable: vi.fn(async (handler: () => void): Promise<() => void> => { wake = handler; return unlisten; }),
    listPendingOpenEvents: vi.fn(async (): Promise<PendingOpenEvents> => ({ events: [...events], failures: [] })),
    ackOpenEvent: vi.fn(async (id: string, _accepted: boolean): Promise<void> => { remove(id); }),
  };
  const acceptBatch = vi.fn(async (_batch: OpenEventEnvelope['batch'], _options: OpenAcceptance<number>): Promise<OpenDisposition> =>
    ({ status: 'accepted', ownership: 'caller' }));
  const coordinator = new SystemOpenCoordinator({ client, acceptBatch, onError, restored: Promise.resolve(),
    captureNavigationIntent: () => navigation, isNavigationCurrent: token => token === navigation,
    listTimeoutMs: 20, ackTimeoutMs: 20 });
  return { coordinator, client, acceptBatch, unlisten, onError, remove, wake: () => wake(),
    pending: () => events.map(event => event.eventId), push: (event: OpenEventEnvelope) => { events.push(event); },
    navigate: () => { navigation++; },
    accepted: () => acceptBatch.mock.calls.map(([, options]) => options.eventId),
    errors: () => onError.mock.calls.map(([failure]) => failure.error.code) };
}

describe('RV02-DESKTOP-001 bounded native queue requests', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it.each([false, true])('verifies an applied hanging ACK without duplicate adoption (additional wake=%s)', async extraWake => {
    const f = fixture(), ack = deferred();
    f.client.ackOpenEvent.mockImplementationOnce(async id => { f.remove(id); return ack.promise; });
    const starting = f.coordinator.start(); await ticks();
    expect(f.accepted()).toEqual(['event-1']);
    if (extraWake) { f.push(envelope(3)); f.wake(); }
    await vi.advanceTimersByTimeAsync(20); await starting;
    expect(f.accepted()).toEqual(extraWake ? ['event-1', 'event-2', 'event-3'] : ['event-1', 'event-2']);
    expect(f.pending()).toEqual([]); expect(f.errors()).toEqual(['OPEN_ACK_TIMEOUT']);
    expect(f.client.ackOpenEvent.mock.calls.filter(([id]) => id === 'event-1')).toEqual([['event-1', true]]);
    ack.reject('LATE_ACK_FAILED'); await ticks(); expect(f.errors()).toEqual(['OPEN_ACK_TIMEOUT']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([false, true])('retries only the unchanged accepted head after an unapplied hanging ACK (additional wake=%s)', async extraWake => {
    const f = fixture(), ack = deferred(); f.client.ackOpenEvent.mockReturnValueOnce(ack.promise);
    const starting = f.coordinator.start(); await ticks();
    if (extraWake) { f.push(envelope(3)); f.wake(); }
    await vi.advanceTimersByTimeAsync(20); await starting;
    expect(f.accepted()).toEqual(extraWake ? ['event-1', 'event-2', 'event-3'] : ['event-1', 'event-2']);
    expect(f.client.ackOpenEvent.mock.calls.filter(([id]) => id === 'event-1')).toEqual([['event-1', true], ['event-1', true]]);
    expect(f.client.ackOpenEvent.mock.calls.every(([, accepted]) => accepted)).toBe(true);
    expect(f.pending()).toEqual([]); expect(f.errors()).toEqual(['OPEN_ACK_TIMEOUT']);
    ack.resolve(); await ticks(); expect(f.acceptBatch).toHaveBeenCalledTimes(extraWake ? 3 : 2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reproduces the review sequence: all ACKs applied with hanging replies, E3 wake, then pause/resume', async () => {
    const f = fixture();
    f.client.ackOpenEvent.mockImplementation(async id => { f.remove(id); return new Promise<void>(() => {}); });
    const starting = f.coordinator.start(); await ticks();
    f.push(envelope(3)); f.wake(); await ticks(); f.coordinator.pause();
    const resuming = f.coordinator.resume();
    await vi.advanceTimersByTimeAsync(100); await starting; await resuming;
    expect(f.accepted()).toEqual(['event-1', 'event-2', 'event-3']); expect(f.pending()).toEqual([]);
    expect(f.client.ackOpenEvent.mock.calls).toEqual([['event-1', true], ['event-2', true], ['event-3', true]]);
    expect(f.errors()).toEqual(['OPEN_ACK_TIMEOUT', 'OPEN_ACK_TIMEOUT']); expect(vi.getTimerCount()).toBe(0);
  });

  it('has a finite retry budget, retains the receipt and allows explicit resume after persistent hangs', async () => {
    const f = fixture(), first = deferred(), second = deferred();
    f.client.ackOpenEvent.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const starting = f.coordinator.start(); await vi.advanceTimersByTimeAsync(40); await starting;
    expect(f.accepted()).toEqual(['event-1']); expect(f.pending()).toEqual(['event-1', 'event-2']);
    expect(f.client.listPendingOpenEvents).toHaveBeenCalledTimes(3); expect(f.client.ackOpenEvent).toHaveBeenCalledTimes(2);
    expect(f.errors()).toEqual(['OPEN_ACK_TIMEOUT', 'OPEN_ACK_TIMEOUT']); expect(vi.getTimerCount()).toBe(0);
    await f.coordinator.resume();
    expect(f.accepted()).toEqual(['event-1', 'event-2']); expect(f.pending()).toEqual([]);
    expect(f.client.ackOpenEvent.mock.calls).toEqual([['event-1', true], ['event-1', true], ['event-1', true], ['event-2', true]]);
    first.reject('LATE_ACK_FAILED'); second.resolve(); await ticks(); expect(f.errors()).toHaveLength(2);
  });

  it('does a final verification after the second hanging ACK, which may have applied', async () => {
    const f = fixture(), first = deferred(), second = deferred();
    f.client.ackOpenEvent.mockReturnValueOnce(first.promise).mockImplementationOnce(async id => { f.remove(id); return second.promise; });
    const starting = f.coordinator.start(); await vi.advanceTimersByTimeAsync(40); await starting;
    expect(f.accepted()).toEqual(['event-1', 'event-2']); expect(f.pending()).toEqual([]);
    expect(f.errors()).toEqual(['OPEN_ACK_TIMEOUT', 'OPEN_ACK_TIMEOUT']); expect(vi.getTimerCount()).toBe(0);
  });

  it('a late confirmed ACK releases its hanging retry without waiting for that retry timeout', async () => {
    const f = fixture(), first = deferred(), second = deferred();
    f.client.ackOpenEvent.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const starting = f.coordinator.start(); await vi.advanceTimersByTimeAsync(20);
    expect(f.client.ackOpenEvent).toHaveBeenCalledTimes(2);
    f.remove('event-1'); first.resolve(); await starting;
    expect(f.accepted()).toEqual(['event-1', 'event-2']); expect(f.pending()).toEqual([]);
    expect(f.errors()).toEqual(['OPEN_ACK_TIMEOUT']); expect(vi.getTimerCount()).toBe(0);
    second.reject('LATE_RETRY_FAILED'); await ticks(); expect(f.errors()).toEqual(['OPEN_ACK_TIMEOUT']);
  });

  it('a late successful ACK wakes an actor that exhausted retries, without another native wake', async () => {
    const f = fixture(), first = deferred(), second = deferred();
    f.client.ackOpenEvent.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const starting = f.coordinator.start(); await vi.advanceTimersByTimeAsync(40); await starting;
    f.navigate(); f.remove('event-1'); first.resolve(); await ticks();
    expect(f.accepted()).toEqual(['event-1', 'event-2']); expect(f.pending()).toEqual([]);
    expect(f.acceptBatch.mock.calls[1][1].canActivate()).toBe(false);
    expect(f.errors()).toHaveLength(2); second.reject('LATE_RETRY_FAILED'); await ticks();
    expect(f.errors()).toHaveLength(2); expect(vi.getTimerCount()).toBe(0);
  });

  it.each([false, true])('bounds a hanging list and ignores its late snapshot (additional wake=%s)', async extraWake => {
    const f = fixture(), listing = deferred<PendingOpenEvents>(); f.client.listPendingOpenEvents.mockReturnValueOnce(listing.promise);
    const starting = f.coordinator.start(); await ticks(); f.navigate(); if (extraWake) f.wake();
    await vi.advanceTimersByTimeAsync(20); await starting;
    if (!extraWake) {
      expect(f.acceptBatch).not.toHaveBeenCalled(); expect(f.errors()).toEqual(['OPEN_LIST_TIMEOUT']);
      await f.coordinator.drain();
    }
    expect(f.accepted()).toEqual(['event-1', 'event-2']); expect(f.pending()).toEqual([]);
    expect(f.acceptBatch.mock.calls.every(([, options]) => !options.canActivate())).toBe(true);
    const calls = f.client.listPendingOpenEvents.mock.calls.length;
    listing.resolve({ events: [envelope(999)], failures: ['OPEN_QUEUE_LIMIT'] }); await ticks();
    expect(f.accepted()).toEqual(['event-1', 'event-2']); expect(f.client.listPendingOpenEvents).toHaveBeenCalledTimes(calls);
    expect(f.errors()).toEqual(['OPEN_LIST_TIMEOUT']); expect(vi.getTimerCount()).toBe(0);
  });

  it('bounds a recovery list failure while retaining the original adoption for a later retry', async () => {
    const f = fixture(), listing = deferred<PendingOpenEvents>(), ack = deferred();
    f.client.listPendingOpenEvents.mockResolvedValueOnce({ events: [envelope(1), envelope(2)], failures: [] }).mockReturnValueOnce(listing.promise);
    f.client.ackOpenEvent.mockReturnValueOnce(ack.promise);
    const starting = f.coordinator.start(); await vi.advanceTimersByTimeAsync(40); await starting;
    expect(f.accepted()).toEqual(['event-1']); expect(f.errors()).toEqual(['OPEN_ACK_TIMEOUT', 'OPEN_LIST_TIMEOUT']);
    await f.coordinator.drain(); expect(f.accepted()).toEqual(['event-1', 'event-2']); expect(f.pending()).toEqual([]);
    listing.reject('LATE_LIST_FAILED'); ack.resolve(); await ticks(); expect(f.errors()).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('pause interrupts an ACK wait immediately; its late success cannot consume the next event until resume', async () => {
    const f = fixture(), ack = deferred(); f.client.ackOpenEvent.mockReturnValueOnce(ack.promise);
    const starting = f.coordinator.start(); await ticks(); f.coordinator.pause(); await starting;
    expect(vi.getTimerCount()).toBe(0); const calls = f.client.listPendingOpenEvents.mock.calls.length;
    f.remove('event-1'); ack.resolve(); await ticks();
    expect(f.accepted()).toEqual(['event-1']); expect(f.client.listPendingOpenEvents).toHaveBeenCalledTimes(calls);
    await f.coordinator.resume(); expect(f.accepted()).toEqual(['event-1', 'event-2']); expect(f.pending()).toEqual([]);
    expect(f.errors()).toEqual([]);
  });

  it('pause interrupts a list wait immediately and resume uses a fresh snapshot with the original navigation', async () => {
    const f = fixture(), listing = deferred<PendingOpenEvents>(); f.client.listPendingOpenEvents.mockReturnValueOnce(listing.promise);
    const starting = f.coordinator.start(); await ticks(); f.coordinator.pause(); await starting; f.navigate();
    expect(vi.getTimerCount()).toBe(0); await f.coordinator.resume();
    expect(f.accepted()).toEqual(['event-1', 'event-2']); expect(f.acceptBatch.mock.calls[0][1].canActivate()).toBe(false);
    listing.reject('LATE_LIST_FAILED'); await ticks(); expect(f.errors()).toEqual([]);
  });

  it.each(['list', 'ack'] as const)('dispose interrupts a pending %s and late callbacks never restart consumption', async boundary => {
    const f = fixture(), listing = deferred<PendingOpenEvents>(), ack = deferred();
    if (boundary === 'list') f.client.listPendingOpenEvents.mockReturnValueOnce(listing.promise);
    else f.client.ackOpenEvent.mockReturnValueOnce(ack.promise);
    const starting = f.coordinator.start(); await ticks(); f.coordinator.dispose(); await starting;
    expect(f.unlisten).toHaveBeenCalledTimes(1); expect(vi.getTimerCount()).toBe(0);
    const lists = f.client.listPendingOpenEvents.mock.calls.length, accepted = f.accepted();
    listing.resolve({ events: [envelope(999)], failures: [] }); f.remove('event-1'); ack.resolve(); f.wake();
    await ticks(); await f.coordinator.resume();
    expect(f.client.listPendingOpenEvents).toHaveBeenCalledTimes(lists); expect(f.accepted()).toEqual(accepted);
    expect(f.errors()).toEqual([]); expect(f.client.ackOpenEvent.mock.calls.every(([, value]) => value)).toBe(true);
  });

  it('does not timeout a legitimate caller ownership dialog or mistake a long wait for rejection', async () => {
    const f = fixture(), handoff = deferred<OpenDisposition>(); f.acceptBatch.mockReturnValueOnce(handoff.promise);
    let settled = false; const starting = f.coordinator.start().then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).toBe(false); expect(f.accepted()).toEqual(['event-1']); expect(f.client.ackOpenEvent).not.toHaveBeenCalled();
    expect(f.errors()).toEqual([]); expect(vi.getTimerCount()).toBe(0);
    handoff.resolve({ status: 'accepted', ownership: 'caller' }); await starting;
    expect(f.accepted()).toEqual(['event-1', 'event-2']); expect(f.pending()).toEqual([]);
  });
});
