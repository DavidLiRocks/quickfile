import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { AppSettingsV1 } from '../contracts/v03';
import type { I18nService, LocaleLoadState, LocaleSnapshot } from '../i18n/service';
import type { SettingsDialogOptions, SettingsSection } from './dialog';
import type { SettingsState } from './service';
import type { SharePreferences } from './share-preferences';
import type { UpdateConnectionMode, UpdatePreferences } from './update-preferences';

export interface SettingsView {
  id: number;
  title: string;
  content: {
    section?: SettingsSection;
    sequence: number;
    locale: LocaleSnapshot['locale'];
    languageStatus: LocaleLoadState['status'];
    settings: SettingsState;
    update?: ReturnType<UpdatePreferences['snapshot']>;
    share?: ReturnType<SharePreferences['snapshot']>;
  };
}

export type SettingsAction =
  | { type: 'theme'; value: AppSettingsV1['theme'] }
  | { type: 'locale'; value: AppSettingsV1['locale'] }
  | { type: 'autoUpdate' | 'share' | 'execute'; value: boolean }
  | { type: 'connection'; value: UpdateConnectionMode }
  | { type: 'retry' | 'refreshUpdate' | 'retryUpdate' | 'refreshShare' | 'retryShare' | 'close' };

/** The original services live in the reader even after the window closes.
 * Serialize publications so an old read or acknowledgement cannot overtake an open. */
export class SettingsWindowHost {
  private id = 0;
  private sequence = 0;
  private section?: SettingsSection;
  private pending = Promise.resolve();
  private readonly cleanup: (() => void)[] = [];

  private constructor(private readonly settings: SettingsDialogOptions['settings'], private readonly i18n: I18nService,
    private readonly update?: UpdatePreferences, private readonly share?: SharePreferences) {}

  static async create(settings: SettingsDialogOptions['settings'], i18n: I18nService, update?: UpdatePreferences, share?: SharePreferences) {
    const host = new SettingsWindowHost(settings, i18n, update, share);
    const sync = () => { if (host.id) void host.publish(false); };
    const unlisten = await listen<SettingsAction>('quickfile:settings-action', event => {
      const action = event.payload;
      switch (action.type) {
        case 'theme': return settings.setTheme(action.value);
        case 'locale': return settings.setLocale(action.value);
        case 'retry':
          if (i18n.loadState().status === 'failed') void i18n.retry();
          if (!['saved', 'pending'].includes(settings.snapshot().status)) void settings.retry();
          return;
        case 'autoUpdate': return void update?.setAutoUpdate(action.value);
        case 'connection': return void update?.setConnectionMode(action.value);
        case 'refreshUpdate': return void update?.refresh();
        case 'retryUpdate': return void update?.retry();
        case 'share': return void share?.setEnabled(action.value);
        case 'execute': return void share?.setExecuteImmediately(action.value);
        case 'refreshShare': return void share?.refresh();
        case 'retryShare': return void share?.retry();
      }
    });
    try {
      host.cleanup.push(await listen<number>('quickfile:settings-dismissed', event => {
        if (host.id === event.payload) host.id = 0;
      }));
    } catch (error) {
      unlisten();
      throw error;
    }
    host.cleanup.push(unlisten, settings.subscribe(sync), i18n.subscribeLoad(sync));
    if (update) host.cleanup.push(update.subscribe(sync));
    if (share) host.cleanup.push(share.subscribe(sync));
    return host;
  }

  private publish(activate: boolean): Promise<void> {
    const view: SettingsView | null = this.id ? {
      id: this.id, title: this.i18n.message('settings.title'),
      content: {
        sequence: ++this.sequence, section: this.section, locale: this.i18n.snapshot().locale,
        languageStatus: this.i18n.loadState().status,
        settings: this.settings.snapshot(), update: this.update?.snapshot(), share: this.share?.snapshot(),
      },
    } : null;
    const task = this.pending.then(() => invoke<void>('publish_settings_window', { view, activate }));
    this.pending = task.catch(error => console.error('QuickFile settings window', error));
    return task;
  }

  open(section?: SettingsSection): Promise<void> {
    this.id = ++this.sequence;
    this.section = section;
    return this.publish(true);
  }
  close(): void { this.id = 0; void this.publish(false); }
  dispose(): void { for (const unsubscribe of this.cleanup) unsubscribe(); }
}
