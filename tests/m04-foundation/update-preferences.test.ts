import { describe, expect, it, vi } from 'vitest';
import contracts from '../fixtures/v04/update-preferences.json';
import legacy from '../fixtures/v04/settings.json';
import { validateContract } from '../../src/contracts/v03';
import { ReaderFailure, readerError } from '../../src/domain/errors';
import { parseSessionSnapshot } from '../../src/session/schema';
import { flushSettingsForExit } from '../../src/settings/exit';
import { isUpdatePreferences, isWriteUpdatePreferencesRequest, nativeUpdatePreferencesPort, UpdatePreferences,
  type UpdatePreferencesV1, type WriteUpdatePreferencesRequest } from '../../src/settings/update-preferences';

const initial = { schemaVersion: 1, revision: 0, autoUpdate: false, connectionMode: 'system' } as const;
const optedIn = { ...initial, revision: 1, autoUpdate: true };
function failure(code: string) {
  return new ReaderFailure(readerError(code, 'update-preferences', { scope: 'session' }));
}

describe('0.4 settings contracts', () => {
  it.each(contracts.snapshots)('validates the shared update snapshot $value', ({ value, valid }) => {
    expect(isUpdatePreferences(value)).toBe(valid);
  });

  it.each(contracts.writes)('validates the shared write request $value', ({ value, valid }) => {
    expect(isWriteUpdatePreferencesRequest(value)).toBe(valid);
  });

  it('accepts 0.3.1 settings and a pinned reading session', () => {
    expect(validateContract('settings', legacy.appSettings)).toBe(true);
    expect(validateContract('settings', { ...legacy.appSettings, autoUpdate: true })).toBe(false);
    expect(parseSessionSnapshot(legacy.session)).toEqual(legacy.session);
  });

  it('validates IPC and only calls the two preference commands', async () => {
    const invoke = vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>()
      .mockResolvedValueOnce(initial).mockResolvedValueOnce(optedIn)
      .mockResolvedValueOnce({ ...initial, autoUpdate: null })
      .mockRejectedValueOnce(failure('SETTINGS_REVISION').error);
    const port = nativeUpdatePreferencesPort(invoke);
    const request = { operationId: crypto.randomUUID(), expectedRevision: 0, autoUpdate: true, connectionMode: 'system' as const };
    await expect(port.read()).resolves.toEqual(initial);
    await expect(port.write(request)).resolves.toEqual(optedIn);
    await expect(port.write({ ...request, operationId: '' })).rejects.toThrow('IPC_PAYLOAD_INVALID');
    await expect(port.read()).rejects.toThrow('IPC_PAYLOAD_INVALID');
    await expect(port.write(request)).rejects.toBeInstanceOf(ReaderFailure);
    expect(invoke.mock.calls).toEqual([
      ['read_update_preferences', undefined],
      ['write_update_preferences', { request }],
      ['read_update_preferences', undefined],
      ['write_update_preferences', { request }],
    ]);
  });
});

describe('UpdatePreferences', () => {
  it('holds the confirmed value and the settings flush until the write acknowledges', async () => {
    let resolve!: (value: UpdatePreferencesV1) => void;
    const pending = new Promise<UpdatePreferencesV1>(done => { resolve = done; });
    const port = { read: vi.fn(async () => initial), write: vi.fn(async () => pending) };
    const store = new UpdatePreferences(port);
    await store.refresh();
    const write = store.setAutoUpdate(true);
    expect(store.snapshot()).toMatchObject({ status: 'saving', confirmed: initial });
    expect(store.refresh()).toBe(write);
    expect(store.setAutoUpdate(true)).toBe(write);
    const flushed = vi.fn();
    void store.flush().then(flushed);
    await Promise.resolve();
    expect(flushed).not.toHaveBeenCalled();

    resolve(optedIn);
    await expect(store.flush()).resolves.toEqual({ status: 'saved' });
    expect(store.snapshot()).toEqual({ status: 'ready', confirmed: optedIn });
    expect(port.write).toHaveBeenCalledTimes(1);
  });

  it.each(['retry', 'switch'] as const)('recovers a lost disable reply by rereading when using %s', async action => {
    const port = {
      read: vi.fn<() => Promise<UpdatePreferencesV1>>().mockResolvedValueOnce(optedIn)
        .mockResolvedValueOnce({ ...optedIn, revision: 2, autoUpdate: false }),
      write: vi.fn(async () => { throw new Error('lost reply'); }),
    };
    const store = new UpdatePreferences(port);
    await store.refresh();
    await store.setAutoUpdate(false);
    expect(store.snapshot()).toMatchObject({ status: 'write-failed', confirmed: optedIn });
    await expect(store.flush()).resolves.toEqual({ status: 'uncertain' });
    if (action === 'retry') await expect(store.retry()).resolves.toEqual({ status: 'saved' });
    else await store.setAutoUpdate(false);
    expect(store.snapshot().confirmed?.autoUpdate).toBe(false);
    expect(port.write).toHaveBeenCalledTimes(1);
  });

  it('preserves a pending intent across a read failure and retries against the latest revision', async () => {
    const port = {
      read: vi.fn<() => Promise<UpdatePreferencesV1>>().mockResolvedValueOnce(initial)
        .mockRejectedValueOnce(failure('UPDATE_PREFERENCES_CORRUPT')).mockResolvedValueOnce({ ...initial, revision: 2 }),
      write: vi.fn<(request: WriteUpdatePreferencesRequest) => Promise<UpdatePreferencesV1>>()
        .mockRejectedValueOnce(failure('SETTINGS_REVISION')).mockResolvedValueOnce({ ...optedIn, revision: 3 }),
    };
    const store = new UpdatePreferences(port);
    await store.refresh();
    await store.setAutoUpdate(true);
    await store.refresh();
    expect(store.snapshot()).toEqual({ status: 'read-failed', errorCode: 'UPDATE_PREFERENCES_CORRUPT' });
    await expect(store.retry()).resolves.toEqual({ status: 'saved' });
    expect(store.snapshot().confirmed?.revision).toBe(3);
    expect(port.write.mock.calls.map(([request]) => request.expectedRevision)).toEqual([0, 2]);
    expect(port.write.mock.calls[0][0].operationId).not.toBe(port.write.mock.calls[1][0].operationId);
  });

  it('retains the confirmed setting after a stale or invalid reply', async () => {
    const store = new UpdatePreferences({ read: async () => initial, write: async () => ({ ...optedIn, revision: 0 }) });
    await store.refresh();
    await store.setAutoUpdate(true);
    expect(store.snapshot()).toEqual({ status: 'write-failed', confirmed: initial, errorCode: 'SETTINGS_UNCERTAIN' });
  });

  it('uses the current disk value after reopening and allows ordinary exit after a read-only failure', async () => {
    const port = { read: vi.fn<() => Promise<UpdatePreferencesV1>>().mockRejectedValueOnce(failure('SETTINGS_VERSION'))
      .mockResolvedValueOnce(initial).mockResolvedValueOnce(optedIn), write: vi.fn() };
    const store = new UpdatePreferences(port);
    await store.refresh();
    expect(store.snapshot().status).toBe('read-failed');
    await expect(store.flush()).resolves.toEqual({ status: 'saved' });
    await store.refresh();
    expect(store.snapshot().confirmed).toEqual(initial);
    await store.refresh();
    expect(store.snapshot().confirmed).toEqual(optedIn);
  });

  it('routes an unconfirmed update write through the existing settings exit choice', async () => {
    const store = new UpdatePreferences({ read: async () => initial,
      write: vi.fn<(request: WriteUpdatePreferencesRequest) => Promise<UpdatePreferencesV1>>()
        .mockRejectedValueOnce(failure('SETTINGS_WRITE_FAILED')).mockResolvedValueOnce(optedIn) });
    await store.refresh();
    await store.setAutoUpdate(true);
    const settings = { flush: vi.fn(async () => ({ status: 'saved' } as const)), retry: vi.fn() };
    await expect(flushSettingsForExit(settings, async () => 'cancel', [store])).resolves.toBe('cancel');
    await expect(flushSettingsForExit(settings, async () => 'session', [store])).resolves.toBe('continue');
    expect(store.snapshot().status).toBe('write-failed');
    await expect(flushSettingsForExit(settings, async () => 'retry', [store])).resolves.toBe('continue');
    expect(store.snapshot().confirmed).toEqual(optedIn);
    expect(settings.retry).not.toHaveBeenCalled();
  });

  it('persists connectionMode changes and preserves autoUpdate', async () => {
    const port = {
      read: vi.fn<() => Promise<UpdatePreferencesV1>>().mockResolvedValueOnce(optedIn),
      write: vi.fn<(request: WriteUpdatePreferencesRequest) => Promise<UpdatePreferencesV1>>()
        .mockResolvedValueOnce({ ...optedIn, revision: 2, connectionMode: 'direct' })
        .mockResolvedValueOnce({ ...optedIn, revision: 3, autoUpdate: false, connectionMode: 'direct' }),
    };
    const store = new UpdatePreferences(port);
    await store.refresh();
    await store.setConnectionMode('system');
    expect(port.write).not.toHaveBeenCalled();
    await store.setConnectionMode('direct');
    expect(store.snapshot()).toEqual({
      status: 'ready',
      confirmed: { ...optedIn, revision: 2, connectionMode: 'direct' },
    });
    await store.setAutoUpdate(false);
    expect(store.snapshot().confirmed).toEqual({
      schemaVersion: 1,
      revision: 3,
      autoUpdate: false,
      connectionMode: 'direct',
    });
  });
});
