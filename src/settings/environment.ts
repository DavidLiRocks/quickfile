import { appI18n } from '../i18n/app';
import type { LocaleLoadState } from '../i18n/service';
import type { SettingsService } from './service';
import { ThemeService } from './theme';
import './theme.css';
const media = typeof matchMedia === 'undefined' ? { matches: false, addEventListener() {}, removeEventListener() {} } : matchMedia('(prefers-color-scheme: dark)');
export const appTheme = new ThemeService('auto', media, typeof document === 'undefined' ? undefined : document.documentElement);
/** Call with native-read settings before constructing AppController/AppShell; unsubscribe at shutdown. */
export function bindSettingsEnvironment(settings: SettingsService, systemLanguages: readonly string[]): () => void {
  void appI18n.configure(settings.get().locale, systemLanguages);
  const apply = () => { appTheme.setPreference(settings.get().theme); appI18n.setPreference(settings.get().locale); };
  apply(); const unsettings = settings.subscribe(apply);
  let ending: ReturnType<typeof setTimeout> | undefined;
  const start = () => { clearTimeout(ending); appI18n.setComposing(true); };
  // Bubble phase queues after EditorHost's composition-end transaction.
  const end = () => { ending = setTimeout(() => appI18n.setComposing(false), 0); };
  if (typeof document !== 'undefined') { document.addEventListener('compositionstart', start); document.addEventListener('compositionend', end); }
  return () => { unsettings(); clearTimeout(ending); if (typeof document !== 'undefined') { document.removeEventListener('compositionstart', start); document.removeEventListener('compositionend', end); } };
}
/** Await after binding and before constructing the first product UI. Failures keep readable English. */
export function readySettingsEnvironment(): Promise<LocaleLoadState> { return appI18n.ready(); }
/** Native activation/OS preference event adapter supplies fresh languages. Never reads main settings in Quick Look. */
export function refreshSystemLanguages(languages: readonly string[]): void { appI18n.refreshSystemLanguages(languages); }
