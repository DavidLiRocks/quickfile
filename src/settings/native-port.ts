import { validateContract, type AppSettingsV1, type SettingsReadResult, type WriteSettingsRequest } from '../contracts/v03';
import { ReaderFailure } from '../domain/errors';
import type { SettingsPort } from './service';

/** Adapter injected by startup; only the two frozen M0 command IDs are reachable. */
export function nativeSettingsPort(invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>): SettingsPort {
  async function call(command: string, args?: Record<string, unknown>): Promise<unknown> {
    try { return await invoke(command, args); }
    catch (cause) { if (validateContract('error', cause)) throw new ReaderFailure(cause); throw cause; }
  }
  return {
    async read(): Promise<SettingsReadResult> {
      const result = await call('read_app_settings');
      if (!validateContract('settingsRead', result)) throw new TypeError('IPC_PAYLOAD_INVALID'); return result;
    },
    async write(request: WriteSettingsRequest): Promise<AppSettingsV1> {
      if (!validateContract('writeSettings', request)) throw new TypeError('IPC_PAYLOAD_INVALID');
      const result = await call('write_app_settings', { request });
      if (!validateContract('settings', result)) throw new TypeError('IPC_PAYLOAD_INVALID'); return result;
    },
  };
}
