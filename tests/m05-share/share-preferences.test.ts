import { describe, expect, it, vi } from 'vitest';
import contracts from '../fixtures/v05/share-preferences.json';
import { ReaderFailure, readerError } from '../../src/domain/errors';
import { flushSettingsForExit } from '../../src/settings/exit';
import {
  isSharePreferences, isWriteSharePreferencesRequest, nativeSharePreferencesPort, SharePreferences,
  type SharePreferencesV1, type WriteSharePreferencesRequest,
} from '../../src/settings/share-preferences';

const initial = { schemaVersion: 1, revision: 0, enabled: true, executeImmediately: true } as const;
const disabled = { ...initial, revision: 1, executeImmediately: false };
const enabledAgain = { ...initial, revision: 2 };
const failure = (code: string) => new ReaderFailure(readerError(code, 'share-preferences', { scope: 'session' }));
function writeGate() {
  let resolve!: (value: SharePreferencesV1) => void;
  const promise = new Promise<SharePreferencesV1>(done => { resolve = done; });
  return { promise, resolve };
}

describe('Share with IPC', () => {
  it.each(contracts.snapshots)('validates snapshot $value', ({ value, valid }) => {
    expect(isSharePreferences(value)).toBe(valid);
  });

  it.each(contracts.writes)('validates write $value', ({ value, valid }) => {
    expect(isWriteSharePreferencesRequest(value)).toBe(valid);
  });

  it('uses the two preference commands and rejects malformed data', async () => {
    const invoke = vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>()
      .mockResolvedValueOnce(initial).mockResolvedValueOnce(disabled)
      .mockResolvedValueOnce({ ...initial, extra: true })
      .mockRejectedValueOnce(failure('SETTINGS_REVISION').error);
    const port = nativeSharePreferencesPort(invoke);
    const request = { operationId: crypto.randomUUID(), expectedRevision: 0, enabled: true, executeImmediately: false };
    await expect(port.read()).resolves.toEqual(initial);
    await expect(port.write(request)).resolves.toEqual(disabled);
    await expect(port.write({ ...request, expectedRevision: -1 })).rejects.toThrow('IPC_PAYLOAD_INVALID');
    await expect(port.read()).rejects.toThrow('IPC_PAYLOAD_INVALID');
    await expect(port.write(request)).rejects.toMatchObject({ error: { code: 'SETTINGS_REVISION' } });
    expect(invoke.mock.calls).toEqual([
      ['read_share_preferences', undefined], ['write_share_preferences', { request }],
      ['read_share_preferences', undefined], ['write_share_preferences', { request }],
    ]);
  });
});

describe('SharePreferences', () => {
  it('requires confirmed opt-in, hides immediately on opt-out and keeps the execution preference', async () => {
    const off = { ...initial, enabled: false };
    const on = { ...initial, revision: 1 };
    const gate = writeGate();
    const write = vi.fn().mockReturnValueOnce(gate.promise).mockResolvedValueOnce({ ...off, revision: 2 });
    const store = new SharePreferences({ read: async () => off, write });
    expect(store.snapshot().active).toBe(false);
    await store.refresh();
    expect(store.snapshot()).toMatchObject({ enabled: false, active: false, runRevision: undefined });
    const enabling = store.setEnabled(true);
    expect(store.snapshot()).toMatchObject({ enabled: true, active: false, runRevision: undefined });
    gate.resolve(on);
    await enabling;
    expect(store.snapshot()).toMatchObject({ active: true, runRevision: 1 });
    const disabling = store.setEnabled(false);
    expect(store.snapshot()).toMatchObject({ enabled: false, active: false, runRevision: undefined });
    await disabling;
    expect(store.snapshot()).toMatchObject({ active: false, executeImmediately: true, runRevision: undefined });
  });

  it('retries only the selected field and never enables sharing after a failed write', async () => {
    const off = { ...initial, enabled: false };
    const read = vi.fn().mockResolvedValueOnce(off).mockResolvedValueOnce({ ...disabled, enabled: false });
    const write = vi.fn().mockRejectedValueOnce(failure('SETTINGS_REVISION')).mockResolvedValueOnce({ ...disabled, revision: 2 });
    const store = new SharePreferences({ read, write });
    await store.refresh();
    await store.setEnabled(true);
    expect(store.snapshot()).toMatchObject({ status: 'write-failed', active: false });
    await store.retry();
    expect(write.mock.calls[1][0]).toMatchObject({ expectedRevision: 1, enabled: true, executeImmediately: false });
    expect(store.snapshot()).toMatchObject({ active: true, executeImmediately: false, runRevision: undefined });
  });

  it('disables runs immediately on opt-out and waits for the confirmed revision on opt-in', async () => {
    const off = writeGate();
    const on = writeGate();
    const write = vi.fn<(_request: WriteSharePreferencesRequest) => Promise<SharePreferencesV1>>()
      .mockReturnValueOnce(off.promise).mockReturnValueOnce(on.promise);
    const store = new SharePreferences({ read: async () => initial, write });
    const changes = vi.fn(() => store.snapshot());
    const unsubscribe = store.subscribe(changes);
    expect(store.snapshot().runRevision).toBeUndefined();
    await store.refresh();
    expect(store.snapshot().runRevision).toBe(0);

    const optOut = store.setExecuteImmediately(false);
    expect(changes.mock.results.at(-1)?.value).toMatchObject({
      status: 'saving', executeImmediately: false, confirmed: initial, runRevision: undefined,
    });
    expect(store.refresh()).toBe(optOut);
    expect(store.setExecuteImmediately(true)).toBe(optOut);
    const flushed = vi.fn();
    void store.flush().then(flushed);
    await Promise.resolve();
    expect(flushed).not.toHaveBeenCalled();
    off.resolve(disabled);
    await optOut;
    expect(store.snapshot()).toMatchObject({ status: 'ready', executeImmediately: false, confirmed: disabled });

    const optIn = store.setExecuteImmediately(true);
    expect(store.snapshot()).toMatchObject({
      status: 'saving', executeImmediately: true, confirmed: disabled, runRevision: undefined,
    });
    on.resolve(enabledAgain);
    await optIn;
    expect(store.snapshot().runRevision).toBe(2);
    unsubscribe();
    changes.mockClear();
    await store.refresh();
    expect(changes).not.toHaveBeenCalled();
  });

  it('reloads the latest revision before explicit retry after a conflict', async () => {
    const newer = { ...initial, revision: 8 };
    const retried = { ...disabled, revision: 9 };
    const read = vi.fn<() => Promise<SharePreferencesV1>>().mockResolvedValueOnce(initial).mockResolvedValueOnce(newer);
    const write = vi.fn<(_request: WriteSharePreferencesRequest) => Promise<SharePreferencesV1>>()
      .mockRejectedValueOnce(failure('SETTINGS_REVISION')).mockResolvedValueOnce(retried);
    const store = new SharePreferences({ read, write });
    await store.refresh();
    await store.setExecuteImmediately(false);
    expect(store.snapshot()).toMatchObject({
      status: 'write-failed', executeImmediately: false, confirmed: initial, errorCode: 'SETTINGS_REVISION', runRevision: undefined,
    });
    expect(write).toHaveBeenCalledTimes(1);
    await expect(store.retry()).resolves.toEqual({ status: 'saved' });
    expect(store.snapshot().confirmed).toEqual(retried);
    const requests = write.mock.calls.map(([request]) => request);
    expect(requests.map(request => request.expectedRevision)).toEqual([0, 8]);
    expect(requests[0].operationId).not.toBe(requests[1].operationId);
  });

  it('reconciles a lost write reply via readback without writing again', async () => {
    const read = vi.fn<() => Promise<SharePreferencesV1>>().mockResolvedValueOnce(disabled).mockResolvedValueOnce(enabledAgain);
    const write = vi.fn().mockRejectedValue(new Error('transport closed'));
    const store = new SharePreferences({ read, write });
    await store.refresh();
    await store.setExecuteImmediately(true);
    expect(store.snapshot().runRevision).toBeUndefined();
    await expect(store.flush()).resolves.toEqual({ status: 'uncertain' });
    await expect(store.retry()).resolves.toEqual({ status: 'saved' });
    expect(store.snapshot().runRevision).toBe(2);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid receipts and stops offering runs on loading and read failures', async () => {
    const read = vi.fn<() => Promise<SharePreferencesV1>>()
      .mockResolvedValueOnce(initial).mockRejectedValueOnce(failure('SHARE_PREFERENCES_CORRUPT'))
      .mockResolvedValueOnce(initial);
    const write = vi.fn().mockResolvedValue({ ...disabled, revision: 0 });
    const store = new SharePreferences({ read, write });
    await store.refresh();
    const refresh = store.refresh();
    expect(store.snapshot()).toMatchObject({ status: 'loading', runRevision: undefined });
    await refresh;
    expect(store.snapshot()).toMatchObject({ status: 'read-failed', executeImmediately: undefined, confirmed: undefined, runRevision: undefined });
    await store.retry();
    expect(store.snapshot().runRevision).toBe(0);
    await store.setExecuteImmediately(false);
    expect(store.snapshot()).toMatchObject({ status: 'write-failed', errorCode: 'SETTINGS_UNCERTAIN', runRevision: undefined });
  });

  it('uses the existing settings exit choice for pending saves without retrying saved stores', async () => {
    const read = vi.fn<() => Promise<SharePreferencesV1>>().mockResolvedValue(initial);
    const write = vi.fn().mockRejectedValueOnce(failure('SETTINGS_WRITE_FAILED')).mockResolvedValueOnce(disabled);
    const store = new SharePreferences({ read, write });
    const settings = { flush: vi.fn(async () => ({ status: 'saved' } as const)), retry: vi.fn() };
    await store.refresh();
    await store.setExecuteImmediately(false);
    await expect(flushSettingsForExit(settings, async () => 'cancel', [undefined, store])).resolves.toBe('cancel');
    expect(store.snapshot().status).toBe('write-failed');
    await expect(flushSettingsForExit(settings, async () => 'retry', [undefined, store])).resolves.toBe('continue');
    expect(store.snapshot().confirmed).toEqual(disabled);
    expect(settings.retry).not.toHaveBeenCalled();
  });
});
