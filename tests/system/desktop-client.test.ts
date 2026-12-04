import { describe, expect, it, vi } from 'vitest';
import { createDesktopClient, type DesktopListen } from '../../src/native/desktop-client';
import type { Invoke } from '../../src/native/client';
import { ReaderFailure } from '../../src/domain/errors';
import { envelope, nativeState } from './helpers';

describe('desktop IPC facade', () => {
  it('uses exact commands/arguments and preserves partial errors and opaque paths', async () => {
    const event = envelope();
    const call = vi.fn(async (name: string, args?: Record<string, unknown>) => {
      if (name === 'list_pending_open_events') return { events: [event], failures: ['OPEN_URL_REJECTED'] };
      if (name === 'get_reader_fullscreen_state') return nativeState(false);
      if (name === 'set_reader_fullscreen') return nativeState(true, args!.operationId as string);
    });
    const client = createDesktopClient(call as Invoke);
    const result = await client.listPendingOpenEvents();
    expect(result).toEqual({ events: [event], failures: ['OPEN_URL_REJECTED'] });
    expect(Object.isFrozen(result.events[0].batch.successes[0].document)).toBe(true);
    await client.ackOpenEvent(event.eventId, true);
    await client.ackOpenEvent('discard', false);
    await client.getReaderFullscreenState();
    await client.setReaderFullscreen('op', true);
    expect(call.mock.calls).toEqual([
      ['list_pending_open_events', {}], ['ack_open_event', { eventId: event.eventId, accepted: true }],
      ['ack_open_event', { eventId: 'discard', accepted: false }], ['get_reader_fullscreen_state', {}],
      ['set_reader_fullscreen', { operationId: 'op', fullscreen: true }],
    ]);
  });
  it('normalizes native rejection and malformed replies through nativeFailure', async () => {
    const client = createDesktopClient((async () => { throw 'WINDOW_BUSY'; }) as Invoke);
    await expect(client.setReaderFullscreen('op', true)).rejects.toMatchObject({ error: { code: 'WINDOW_BUSY' } });
    const e = envelope();
    const mutations: unknown[] = [null, {}, { events: {}, failures: [] }, { events: [e, e], failures: [] },
      { events: [envelope(2), e], failures: [] }, { events: [{ ...e, sequence: 0.5 }], failures: [] },
      { events: [{ ...e, origin: 'url' }], failures: [] }, { events: [], failures: ['unsafe detail'] },
      { events: [{ ...e, batch: { ...e.batch, successes: [{ inputIndex: 0, document: { ...e.batch.successes[0].document, registrationId: undefined } }] } }], failures: [] },
      { events: [{ ...e, batch: { ...e.batch, successes: [{ inputIndex: 1, document: e.batch.successes[0].document }] } }], failures: [] },
      { events: [{ ...e, batch: { ...e.batch, successes: [{ inputIndex: 0, document: { ...e.batch.successes[0].document, language: 'python' } }] } }], failures: [] },
      { events: [{ ...e, batch: { ...e.batch, failures: [{ inputIndex: 1, error: { code: 'bad' } }] } }], failures: [] },
      { events: Array.from({ length: 129 }, (_, i) => envelope(i)), failures: [] }];
    for (const payload of mutations) {
      const bad = createDesktopClient((async () => payload) as Invoke);
      await expect(bad.listPendingOpenEvents()).rejects.toBeInstanceOf(ReaderFailure);
      await expect(bad.listPendingOpenEvents()).rejects.toMatchObject({ error: { code: 'IPC_PAYLOAD_INVALID' } });
    }
    for (const reply of [nativeState(true, 'another'), { ...nativeState(true, 'op'), confirmed: 1 }, nativeState(false, 'op')]) {
      const bad = createDesktopClient((async () => reply) as Invoke);
      await expect(bad.setReaderFullscreen('op', true)).rejects.toMatchObject({ error: { code: 'IPC_PAYLOAD_INVALID' } });
    }
  });
  it('installs exact listeners, validates events, and returns native cleanup ownership', async () => {
    const listeners = new Map<string, (event: { payload: unknown }) => void>(), unlisten = vi.fn();
    const subscribe: DesktopListen = vi.fn(async (name, handler) => { listeners.set(name, handler); return unlisten; });
    const client = createDesktopClient((async () => {}) as Invoke, subscribe);
    const wake = vi.fn(), state = vi.fn(), error = vi.fn();
    const offWake = await client.onOpenAvailable(wake, error), offState = await client.onFullscreen(state, error);
    listeners.get('quickfile:open-events-available')!({ payload: null });
    listeners.get('quickfile:open-events-available')!({ payload: undefined });
    listeners.get('quickfile:open-events-available')!({ payload: { paths: [] } });
    listeners.get('quickfile:reader-fullscreen-state')!({ payload: nativeState(false) });
    listeners.get('quickfile:reader-fullscreen-state')!({ payload: { actual: true } });
    expect(wake).toHaveBeenCalledTimes(2); expect(state).toHaveBeenCalledExactlyOnceWith(nativeState(false));
    expect(error).toHaveBeenCalledTimes(2);
    offWake(); offState(); expect(unlisten).toHaveBeenCalledTimes(2);
    const failing = createDesktopClient((async () => {}) as Invoke, async () => { throw 'LISTEN_FAILED'; });
    await expect(failing.onFullscreen(state)).rejects.toMatchObject({ error: { code: 'LISTEN_FAILED' } });
  });
});
