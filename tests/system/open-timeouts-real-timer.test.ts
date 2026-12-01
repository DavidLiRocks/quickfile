import { expect, it, vi } from 'vitest';
import { SystemOpenCoordinator } from '../../src/app/system-open-coordinator';
import type { OpenEventEnvelope } from '../../src/native/desktop-client';
import { envelope, ticks } from './helpers';

it('RV02-DESKTOP-001: real timers release applied but never-replied ACKs across wake and pause/resume', async () => {
  let events: OpenEventEnvelope[] = [envelope(1), envelope(2)], wake = () => {};
  const accepted: string[] = [], errors: string[] = [], acknowledgements: Array<[string, boolean]> = [];
  const unlisten = vi.fn();
  const coordinator = new SystemOpenCoordinator({
    client: {
      onOpenAvailable: async handler => { wake = handler; return unlisten; },
      listPendingOpenEvents: async () => ({ events: [...events], failures: [] }),
      ackOpenEvent: async (id, accepted) => {
        acknowledgements.push([id, accepted]); events = events.filter(event => event.eventId !== id);
        return new Promise<void>(() => {});
      },
    },
    restored: Promise.resolve(), captureNavigationIntent: () => 1, isNavigationCurrent: () => true,
    acceptBatch: async (_batch, options) => { accepted.push(options.eventId); return { status: 'accepted', ownership: 'caller' }; },
    onError: failure => { errors.push(failure.error.code); }, listTimeoutMs: 20, ackTimeoutMs: 20,
  });
  const starting = coordinator.start(); await ticks(); events.push(envelope(3)); wake();
  coordinator.pause(); const resuming = coordinator.resume(); await starting; await resuming;
  expect(accepted).toEqual(['event-1', 'event-2', 'event-3']); expect(events).toEqual([]);
  expect(acknowledgements).toEqual([['event-1', true], ['event-2', true], ['event-3', true]]);
  expect(errors).toEqual(['OPEN_ACK_TIMEOUT', 'OPEN_ACK_TIMEOUT']);
  coordinator.dispose(); expect(unlisten).toHaveBeenCalledTimes(1);
}, 2_000);
