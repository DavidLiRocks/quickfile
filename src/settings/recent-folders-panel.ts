import { normalizeError } from '../domain/errors';
import type { MessageKey } from '../i18n/catalogs';
import type { I18nService } from '../i18n/service';
import type { RecentGeneratedClient, RecentGeneratedDirectory } from '../native/recent-generated-client';
import { setButtonIcon } from '../ui/icons';
import './recent-folders-panel.css';

export type RecentFoldersClient = Pick<RecentGeneratedClient, 'listDirectories' | 'addDirectory' | 'deleteDirectory'>;

export interface RecentFoldersPanel {
  refresh(): void;
  dispose(): void;
}

const loadFailed = 'settings.monitoredFoldersLoadFailed';

export function createRecentFoldersPanel(host: HTMLElement, i18n: I18nService, client: RecentFoldersClient): RecentFoldersPanel {
  const doc = host.ownerDocument;
  const root = doc.createElement('div');
  root.className = 'qf-monitored-folders';
  const toolbar = doc.createElement('div');
  toolbar.className = 'qf-monitored-folders-toolbar';
  const status = doc.createElement('p');
  status.setAttribute('role', 'status');
  const retry = doc.createElement('button');
  retry.type = 'button';
  retry.className = 'icon-button';
  const add = doc.createElement('button');
  add.type = 'button';
  add.className = 'icon-button qf-monitored-folders-add';
  toolbar.append(status, retry, add);

  const list = doc.createElement('ul');
  list.className = 'qf-settings-group qf-monitored-folders-list';
  list.setAttribute('role', 'list');
  root.append(toolbar, list);
  host.append(root);

  let directories: readonly RecentGeneratedDirectory[] | undefined;
  let busy = false;
  let disposed = false;
  let failure: MessageKey | undefined;

  const setBusy = (button: HTMLButtonElement) => button.setAttribute('aria-disabled', String(busy));

  const render = () => {
    const active = doc.activeElement;
    const directoryId = active instanceof HTMLButtonElement && list.contains(active) ? active.dataset.directoryId : undefined;
    const rows = (directories ?? []).map(directory => {
      const row = doc.createElement('li');
      row.className = 'qf-monitored-folders-row';
      const path = doc.createElement('bdi');
      path.textContent = directory.path;
      const remove = doc.createElement('button');
      remove.type = 'button';
      remove.className = 'icon-button';
      remove.dataset.directoryId = directory.id;
      setButtonIcon(remove, 'minus', i18n.message('recentGenerated.removeFolder', { path: directory.path }));
      setBusy(remove);
      remove.addEventListener('click', () => { void run(() => client.deleteDirectory(directory.id), 'recentGenerated.removeFailed'); });
      row.append(path, remove);
      return row;
    });
    setButtonIcon(add, 'plus', i18n.message('recentGenerated.addFolder'));
    setButtonIcon(retry, 'reload', i18n.message('common.retry'));
    retry.hidden = failure !== loadFailed;
    setBusy(add);
    setBusy(retry);
    status.textContent = failure ? i18n.message(failure)
      : busy && !directories ? i18n.message('settings.monitoredFoldersLoading')
      : directories?.length === 0 ? i18n.message('settings.monitoredFoldersEmpty') : '';
    list.setAttribute('aria-label', i18n.message('recentGenerated.folders'));
    list.setAttribute('aria-busy', String(busy));
    list.hidden = rows.length === 0;
    list.replaceChildren(...rows);
    if (!root.getClientRects().length) return;
    if (directoryId) {
      const selector = `button[data-directory-id="${CSS.escape(directoryId)}"]`;
      (list.querySelector<HTMLButtonElement>(selector) ?? add).focus({ preventScroll: true });
    } else if (active === retry && retry.hidden) add.focus({ preventScroll: true });
  };

  async function run(operation: () => Promise<readonly RecentGeneratedDirectory[] | null>, errorKey: MessageKey): Promise<void> {
    if (busy || disposed) return;
    busy = true;
    render();
    try {
      const result = await operation();
      if (disposed) return;
      if (result !== null) {
        directories = result;
        failure = undefined;
      }
    } catch (error) {
      if (!disposed) failure = normalizeError(error, 'recent-folders').code === 'RECENT_DIRECTORY_LIMIT' ? 'recentGenerated.folderLimit' : errorKey;
    } finally {
      busy = false;
      if (!disposed) render();
    }
  }

  const refresh = () => { void run(() => client.listDirectories(), loadFailed); };
  retry.addEventListener('click', refresh);
  add.addEventListener('click', () => { void run(() => client.addDirectory(), 'recentGenerated.chooseFailed'); });
  const unsubscribe = i18n.subscribe(render);
  render();

  return {
    refresh,
    dispose() {
      disposed = true;
      unsubscribe();
      root.remove();
    },
  };
}
