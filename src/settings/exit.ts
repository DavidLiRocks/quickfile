import type { FlushResult, SettingsService } from './service';
export type SettingsExitChoice = 'retry' | 'session' | 'cancel';
type Persistence = Pick<SettingsService, 'flush' | 'retry'>;
/** Preference decision only. The caller must still run its existing document draft/close guards. */
export async function flushSettingsForExit(settings: Persistence,
  choose: (result: Exclude<FlushResult, { status: 'saved' }>) => Promise<SettingsExitChoice>,
  preferences: readonly (Persistence | undefined)[] = [],
  waitForPersistence: (run: () => Promise<FlushResult[]>) => Promise<FlushResult[]> = run => run()): Promise<'continue' | 'cancel'> {
  const stores = [settings, ...preferences].filter(store => store !== undefined);
  let results = await waitForPersistence(() => Promise.all(stores.map(store => store.flush())));
  for (;;) {
    const failure = results.find(result => result.status !== 'saved');
    if (!failure) return 'continue';
    const choice = await choose(failure);
    if (choice === 'cancel') return 'cancel';
    if (choice === 'session') return 'continue';
    results = await waitForPersistence(() => Promise.all(stores.map((store, index) =>
      results[index].status === 'saved' ? results[index] : store.retry())));
  }
}
