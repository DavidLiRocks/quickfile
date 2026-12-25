import './style.css';
import { isNative, nativeClient } from './native/client';
import { AppController } from './app/controller';
import { nativeDocumentSource } from './app/native-document-source';
import { rendererRegistry } from './app/renderer-registry';
import { registerPdfRenderer } from './app/product-renderers';
import { createTextNativeClient } from './native/text-client';
import { desktopClient } from './native/desktop-client';
import { invoke } from '@tauri-apps/api/core';
import { createActiveDocumentClient } from './native/active-document-client';
import { createBulkOpenEntry } from './native/bulk-open-client';
import { SettingsService } from './settings/service';
import { nativeSettingsPort } from './settings/native-port';
import type { SharePreferences } from './settings/share-preferences';
import { messageRef } from './i18n/app';
import { bindSettingsEnvironment, readySettingsEnvironment, appTheme, refreshSystemLanguages } from './settings/environment';

// Keep module evaluation synchronous: optional local chunks may import the
// shared shell exports while bootstrap awaits them. All work stays in startup timing.
async function bootstrap():Promise<void>{
const root = document.querySelector<HTMLElement>('#app')!;
const metadata = (window as Window & { __TAURI_INTERNALS__?: { metadata?: { currentWebview?: { label: string } } } }).__TAURI_INTERNALS__?.metadata;
if (metadata?.currentWebview?.label === 'update') {
  const { mountUpdateWindow } = await import('./app/update-window');
  return mountUpdateWindow(root);
}
if (metadata?.currentWebview?.label === 'settings') {
  const { mountSettingsWindow } = await import('./settings/window');
  return mountSettingsWindow(root);
}
const observationEnabled=isNative()&&(await invoke<{enabled:boolean}>('performance_observer_state').catch(()=>({enabled:false}))).enabled;
const performanceObserver=observationEnabled?(await import('./performance/observer')).createPerformanceObserver(():AppController=>app):undefined;
const settings = await SettingsService.load(nativeSettingsPort(invoke));
const macos = isNative() && navigator.platform.startsWith('Mac');
const loadUpdatePreferences = macos ? async () => {
  const { nativeUpdatePreferencesPort, UpdatePreferences } = await import('./settings/update-preferences');
  return new UpdatePreferences(nativeUpdatePreferencesPort(invoke));
} : undefined;
let sharePreferences: Promise<SharePreferences> | undefined;
const loadSharePreferences = isNative() ? () => sharePreferences ??= import('./settings/share-preferences')
  .then(({ nativeSharePreferencesPort, SharePreferences }) => new SharePreferences(nativeSharePreferencesPort(invoke)))
  .catch(cause => { sharePreferences = undefined; throw cause; }) : undefined;
const loadShare = loadSharePreferences && (async () => {
  const [{ createShareClient }, { nativeSharePort }, preferences] = await Promise.all([
    import('./native/share-client'), import('./share/native-port'), loadSharePreferences(),
  ]);
  return { port: nativeSharePort(createShareClient()), preferences };
});
const languages = async (): Promise<string[]> => {
  if (!isNative()) return [...navigator.languages];
  const value = await invoke<unknown>('get_system_languages');
  if (!Array.isArray(value) || value.length > 64 || value.some(tag => typeof tag !== 'string' || tag.length > 128)) throw new Error('IPC_PAYLOAD_INVALID');
  return value as string[];
};
const unsettings = bindSettingsEnvironment(settings, await languages().catch(() => [...navigator.languages]));
const localeReadiness=await readySettingsEnvironment();
const source = nativeDocumentSource(nativeClient, error => app.shell.showError(error));
const app:AppController = new AppController(root, nativeClient, rendererRegistry, source, { settings, settingsRuntime: settings,
  macosTitlebar: macos, appUpdater: macos, loadUpdatePreferences, loadSharePreferences, share: loadShare,
  nativeSettingsWindow: metadata?.currentWebview?.label === 'main',
  observation:performanceObserver?.events,rendererObservation:performanceObserver?.renderer,
  bulk:createBulkOpenEntry(),
  requestWindowClose: isNative() && navigator.platform.startsWith('Win')
    ? async () => (await import('@tauri-apps/api/window')).getCurrentWindow().close()
    : undefined,
  listSearch: macos ? async () => (await import('./native/list-search-client')).createListSearchClient() : undefined,
  recentGenerated: macos ? async () => (await import('./native/recent-generated-client')).createRecentGeneratedClient() : undefined,
  previewHistory: isNative() ? async () => (await import('./native/preview-history-client')).createPreviewHistoryClient() : undefined,
  editing: { textClient: createTextNativeClient(), desktop: desktopClient, activeClient: createActiveDocumentClient() } });
const observer = __QUICKFILE_ACCEPTANCE__ ? (await import('./testing/acceptance-observer')).createAcceptanceObserver() : undefined;
registerPdfRenderer(rendererRegistry, nativeClient, app.commands,
  context => app.isRendererInteractive(context.documentId, context.generation), { ...performanceObserver?.renderer,...observer, showPdfControls: false });
if(localeReadiness.status==='failed')console.warn('QuickFile locale startup',localeReadiness.error);
if (isNative()) {
  // An explicit native appearance also changes what WKWebView reports to matchMedia.
  // Only a preference change should set it, never a system appearance change.
  let preference = appTheme.snapshot().preference;
  const home = await invoke<string | null>('show_main_window', { theme: preference });
  if (home) app.shell.setHomeDirectory(home);
  let pending = Promise.resolve();
  const untheme = appTheme.subscribe(theme => {
    if (theme.preference === preference) return;
    preference = theme.preference;
    pending = pending.then(async () => {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().setTheme(theme.preference === 'auto' ? null : theme.preference);
    }).catch(cause => console.error('QuickFile window theme', cause));
  });
  window.addEventListener('pagehide', untheme, { once: true });
  void app.initialize();
}
else app.shell.showNotice(messageRef('app.desktopOnly'));
const refreshEnvironment = () => { void languages().then(refreshSystemLanguages).catch(() => {}); };
window.addEventListener('focus', refreshEnvironment);
window.addEventListener('pagehide', () => { unsettings(); window.removeEventListener('focus', refreshEnvironment); void app.dispose(); }, { once: true });

}
void bootstrap().catch(cause=>{console.error('QuickFile startup failed',cause);});
