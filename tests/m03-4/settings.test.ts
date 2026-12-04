import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type AppSettingsV1, type WriteSettingsRequest, type SettingsReadResult } from '../../src/contracts/v03';
import { ReaderFailure, readerError } from '../../src/domain/errors';
import { SettingsService, type SettingsPort } from '../../src/settings/service';
import { nativeSettingsPort } from '../../src/settings/native-port';
const initial = (): SettingsReadResult => ({ value: structuredClone(DEFAULT_SETTINGS), writable: true, diagnostics: [] });
const fail = (code: string) => new ReaderFailure(readerError(code, 'test', { scope: 'session' }));
const tick = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
function deferred<T>() { let resolve!: (value: T) => void, reject!: (cause: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function harness() {
  let disk = initial();
  const calls: { request: WriteSettingsRequest; result: ReturnType<typeof deferred<AppSettingsV1>> }[] = [];
  const port: SettingsPort = { read: async () => structuredClone(disk), write: request => { const result = deferred<AppSettingsV1>(); calls.push({ request, result }); return result.promise; } };
  const service = new SettingsService(port, disk);
  function ack(index: number) { const call = calls[index]; disk = { ...disk, value: { ...call.request.value, revision: call.request.expectedRevision + 1 } }; call.result.resolve(disk.value); }
  return { calls, service, ack, disk: (value: SettingsReadResult) => { disk = value; } };
}
describe('production desired/committed queue', () => {
  it('coalesces rapid selections and never rolls desired back on an older ACK', async () => {
    const h = harness(); h.service.setTheme('dark'); await tick();
    h.service.setTheme('light'); h.service.setLocale('ja'); h.service.setSplit({ mode: 'ratio', sourceRatio: .4 });
    expect(h.calls).toHaveLength(1); expect(h.service.get()).toMatchObject({ theme: 'light', locale: 'ja', revision: 0 });
    h.ack(0); await tick(); expect(h.calls).toHaveLength(2); expect(h.service.get().theme).toBe('light');
    expect(h.calls[1].request).toMatchObject({ expectedRevision: 1, value: { theme: 'light', locale: 'ja', split: { mode: 'ratio', sourceRatio: .4 } } });
    h.ack(1); expect(await h.service.flush()).toEqual({ status: 'saved' }); expect(h.service.snapshot().committed.revision).toBe(2);
  });
  it('keeps a return-to-original intent while a different value is in flight', async () => {
    const h = harness(); h.service.setTheme('dark'); await tick(); h.service.setTheme('auto');
    h.ack(0); await tick(); expect(h.calls[1].request.value.theme).toBe('auto'); h.ack(1); expect(await h.service.flush()).toEqual({ status: 'saved' });
  });
  it('does not write a repeated current value or coalesced net no-op', async () => {
    const h = harness(); h.service.setTheme('auto'); h.service.setSplit({ mode: 'minimum' });
    h.service.setTheme('dark'); h.service.setTheme('auto'); expect(await h.service.flush()).toEqual({ status: 'saved' }); expect(h.calls).toHaveLength(0);
  });
  it('rebases only still-active user fields onto a conflicting disk revision', async () => {
    const h = harness(); h.service.setTheme('dark'); await tick();
    h.disk({ ...initial(), value: { ...DEFAULT_SETTINGS, revision: 8, locale: 'fr', split: { mode: 'ratio', sourceRatio: .7 } } });
    h.calls[0].result.reject(fail('SETTINGS_REVISION')); await tick();
    expect(h.calls[1].request).toMatchObject({ expectedRevision: 8, value: { theme: 'dark', locale: 'fr', split: { mode: 'ratio', sourceRatio: .7 } } });
    expect(h.service.get().locale).toBe('fr'); h.ack(1); await h.service.flush();
  });
  it('continues respecting a field changed again during conflict reread', async () => {
    const h = harness(); h.service.setTheme('dark'); await tick(); h.service.setTheme('light'); h.service.setLocale('ar');
    h.disk({ ...initial(), value: { ...DEFAULT_SETTINGS, revision: 2, locale: 'fr' } }); h.calls[0].result.reject(fail('SETTINGS_REVISION')); await tick();
    expect(h.calls[1].request.value).toMatchObject({ theme: 'light', locale: 'ar' }); h.ack(1); await h.service.flush();
  });
  it('keeps failed choices active and uses a new identity on definite-failure retry', async () => {
    const h = harness(); h.service.setTheme('dark'); await tick(); h.calls[0].result.reject(fail('SETTINGS_WRITE_FAILED'));
    expect((await h.service.flush()).status).toBe('failed'); expect(h.service.get().theme).toBe('dark');
    const retry = h.service.retry(); await tick(); expect(h.calls[1].request.operationId).not.toBe(h.calls[0].request.operationId);
    h.ack(1); expect(await retry).toEqual({ status: 'saved' });
  });
  it('retries an uncertain request unchanged before publishing newer intent', async () => {
    const h = harness(); h.service.setTheme('dark'); await tick(); h.calls[0].result.reject(new Error('lost transport ACK'));
    expect((await h.service.flush()).status).toBe('uncertain'); h.service.setTheme('light'); h.service.setLocale('hi');
    expect(h.calls).toHaveLength(1); const retry = h.service.retry(); await tick();
    expect(h.calls[1].request).toEqual(h.calls[0].request); h.ack(1); await tick();
    expect(h.calls[2].request).toMatchObject({ expectedRevision: 1, value: { theme: 'light', locale: 'hi' } });
    h.ack(2); expect(await retry).toEqual({ status: 'saved' });
  });
  it('treats a malformed acknowledgement as uncertain rather than saved', async () => {
    const h = harness(); h.service.setTheme('dark'); await tick(); h.calls[0].result.resolve({ ...DEFAULT_SETTINGS, revision: 1 });
    expect((await h.service.flush()).status).toBe('uncertain'); expect(h.service.snapshot().committed.revision).toBe(0);
  });
  it('uses readonly future-schema defaults without writing but allows session changes', async () => {
    let writes = 0; const service = new SettingsService({ read: async () => ({ ...initial(), writable: false }), write: async () => { writes++; throw Error(); } }, { ...initial(), writable: false });
    service.setLocale('de'); expect(service.get().locale).toBe('de'); expect((await service.flush()).status).toBe('readonly'); expect(writes).toBe(0);
  });
  it('does not overwrite unknown fields when conflict reread becomes readonly', async () => {
    const h = harness(); h.service.setTheme('dark'); await tick(); h.disk({ ...initial(), writable: false });
    h.calls[0].result.reject(fail('SETTINGS_REVISION')); expect((await h.service.flush()).status).toBe('readonly'); expect(h.calls).toHaveLength(1);
  });
  it('flush includes an intent issued by a subscriber during a saved notification', async () => {
    const h = harness(); let changed = false;
    h.service.subscribe(() => { if (!changed && h.service.snapshot().status === 'saved') { changed = true; h.service.setLocale('id'); } });
    h.service.setTheme('dark'); await tick(); const flush = h.service.flush(); h.ack(0); await tick(); expect(h.calls).toHaveLength(2);
    h.ack(1); expect(await flush).toEqual({ status: 'saved' }); expect(h.service.get().locale).toBe('id');
  });
  it('validates at construction/mutation and freezes returned preferences', () => {
    const h = harness(); expect(Object.isFrozen(h.service.get().split)).toBe(true);
    expect(() => h.service.setSplit({ mode: 'ratio', sourceRatio: NaN })).toThrow();
    expect(() => h.service.setLocale('xx' as never)).toThrow();
  });
  it('loads read failure as readonly diagnostic', async () => {
    const service = await SettingsService.load({ read: async () => { throw Error('unavailable'); }, write: async () => DEFAULT_SETTINGS });
    expect(service.snapshot()).toMatchObject({ status: 'readonly', diagnostics: [{ code: 'SETTINGS_READ_FAILED' }] });
  });
});
it('native adapter uses frozen command IDs and validates both boundaries', async () => {
  const calls: string[] = []; const p = nativeSettingsPort(async command => { calls.push(command); return command === 'read_app_settings' ? initial() : { ...DEFAULT_SETTINGS, revision: 1, theme: 'dark' }; });
  expect((await p.read()).value.revision).toBe(0);
  await p.write({ operationId: crypto.randomUUID(), expectedRevision: 0, value: { schemaVersion: 1, theme: 'dark', locale: 'auto', split: { mode: 'minimum' } } });
  expect(calls).toEqual(['read_app_settings', 'write_app_settings']);
  await expect(nativeSettingsPort(async () => null).read()).rejects.toThrow('IPC_PAYLOAD_INVALID');
});
