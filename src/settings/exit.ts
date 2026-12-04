import type { FlushResult, SettingsService } from './service';
export type SettingsExitChoice = 'retry' | 'session' | 'cancel';
/** Preference decision only. The caller must still run its existing document draft/close guards. */
export async function flushSettingsForExit(settings: SettingsService,
  choose: (result: Exclude<FlushResult, { status: 'saved' }>) => Promise<SettingsExitChoice>): Promise<'continue' | 'cancel'> {
  let result = await settings.flush();
  while (result.status !== 'saved') {
    const choice = await choose(result);
    if (choice === 'cancel') return 'cancel';
    if (choice === 'session') return 'continue';
    result = await settings.retry();
  }
  return 'continue';
}
