import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { appI18n } from '../i18n/app';
import { createRecentGeneratedClient } from '../native/recent-generated-client';
import { createFileAssociationsPanel } from './association-panel';
import { SettingsDialog } from './dialog';
import { appTheme } from './environment';
import type { SettingsAction, SettingsView } from './window-host';

export async function mountSettingsWindow(root: HTMLElement): Promise<void> {
  let current: SettingsView | undefined;
  let dialog: SettingsDialog | undefined;
  const mac = navigator.platform.startsWith('Mac');
  const subscribers = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    subscribers.add(listener);
    return () => { subscribers.delete(listener); };
  };
  const send = (action: SettingsAction) => {
    void invoke('settings_window_action', { action }).catch(error => console.error('QuickFile settings action', error));
  };
  const requestWindowClose = () => send({ type: 'close' });
  function createDialog() {
    return new SettingsDialog({
      parent: root, i18n: appI18n, requestWindowClose,
      readerLanguageStatus: () => current!.content.languageStatus,
      beforeOpen: async () => {}, modalChanged() {}, fallbackFocus: () => null,
      settings: {
        subscribe, snapshot: () => current!.content.settings,
        setTheme: value => send({ type: 'theme', value }),
        setLocale: value => send({ type: 'locale', value }),
        retry: () => send({ type: 'retry' }),
      },
      updatePreferences: current!.content.update && {
        subscribe, snapshot: () => current!.content.update!,
        setAutoUpdate: value => send({ type: 'autoUpdate', value }),
        setConnectionMode: value => send({ type: 'connection', value }),
        retry: () => send({ type: 'retryUpdate' }),
        refresh: () => send({ type: 'refreshUpdate' }),
      },
      sharePreferences: current!.content.share && {
        subscribe, snapshot: () => current!.content.share!,
        setEnabled: value => send({ type: 'share', value }),
        setExecuteImmediately: value => send({ type: 'execute', value }),
        retry: () => send({ type: 'retryShare' }),
        refresh: () => send({ type: 'refreshShare' }),
      },
      createFileAssociationsPanel: mac ? createFileAssociationsPanel : undefined,
      recentFoldersClient: mac ? createRecentGeneratedClient() : undefined,
    });
  }

  let shown = 0;
  let dismissed = 0;
  async function receive(view: SettingsView | null) {
    if (!view) {
      dismissed = current?.id ?? dismissed;
      shown = 0;
      dialog?.close();
      return;
    }
    if (view.id <= dismissed || current && current.content.sequence >= view.content.sequence) return;
    current = view;
    const { settings, locale, section } = view.content;
    appTheme.setPreference(settings.desired.theme);
    const ready = appI18n.configure(settings.desired.locale, [locale]);
    for (const refresh of subscribers) refresh();
    if (shown === view.id) return;
    await ready;
    if (current !== view || shown === view.id || view.id <= dismissed) return;
    shown = view.id;
    dialog ??= createDialog();
    await dialog.open(section);
    if (shown === view.id) await invoke('show_settings_window', { id: view.id });
  }
  // A click on otherwise empty window chrome can move focus outside the panel.
  window.addEventListener('keydown', event => {
    if (!event.defaultPrevented && (event.key === 'Escape' || (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'w')) {
      event.preventDefault();
      requestWindowClose();
    }
  });
  await listen<SettingsView | null>('quickfile:settings-window', event => void receive(event.payload));
  await receive(await invoke<SettingsView | null>('read_settings_window'));
}
