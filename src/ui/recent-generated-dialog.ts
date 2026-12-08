import { normalizeError, type ReaderError } from '../domain/errors';
import type { BulkProgress } from '../contracts/v03-bulk';
import { appI18n, uiText } from '../i18n/app';
import type { MessageKey } from '../i18n/catalogs';
import type { RecentGeneratedClient } from '../native/recent-generated-client';
import { setButtonIcon } from './icons';
import { errorMessage } from './messages';
import './recent-generated-dialog.css';

export type RecentGeneratedSelection = { kind: 'browse' } | { kind: 'file'; id: string }
  | { kind: 'path'; progress: BulkProgress; cancelled?: true };

type Files = Awaited<ReturnType<RecentGeneratedClient['list']>>;
type Finish = (selection: RecentGeneratedSelection | null) => void;

let dialogSequence = 0;

function button(action: () => void): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button';
  element.addEventListener('click', action);
  return element;
}

function iconButton(action: () => void): HTMLButtonElement {
  const element = button(action);
  element.className = 'icon-button recent-generated-icon';
  return element;
}

export class RecentGeneratedDialog {
  private current?: { result: Promise<RecentGeneratedSelection | null>; finish: Finish };

  constructor(private readonly client: Pick<RecentGeneratedClient, 'list' | 'chooseDirectory' | 'removeDirectory' | 'openPath'>) {}

  get isOpen(): boolean { return this.current !== undefined; }

  close(): void { this.current?.finish(null); }

  open(): Promise<RecentGeneratedSelection | null> {
    if (this.current) return this.current.result;

    const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = document.createElement('dialog');
    dialog.className = 'recent-generated-dialog';
    const heading = document.createElement('h2');
    heading.id = `recent-generated-title-${++dialogSequence}`;
    dialog.setAttribute('aria-labelledby', heading.id);

    const header = document.createElement('header');
    header.className = 'recent-generated-header';
    const actions = document.createElement('div');
    actions.className = 'recent-generated-actions';
    const refresh = iconButton(() => { void load(() => this.client.list(), 'recentGenerated.listFailed'); });
    const browse = iconButton(() => { if (!pending && !pathRequest) finish({ kind: 'browse' }); });
    const dismiss = iconButton(() => finish(null));
    actions.append(refresh, browse, dismiss);
    header.append(heading, actions);

    const pathForm = document.createElement('form');
    pathForm.className = 'recent-generated-path-form';
    pathForm.id = `${heading.id}-path`;
    const pathInput = document.createElement('input');
    pathInput.id = `${pathForm.id}-input`;
    pathInput.dir = 'ltr';
    pathInput.required = true;
    pathInput.autocomplete = 'off';
    pathInput.spellcheck = false;
    pathInput.setAttribute('autocapitalize', 'off');
    const pathLabel = document.createElement('label');
    pathLabel.htmlFor = pathInput.id;
    const pathSubmit = document.createElement('button');
    pathSubmit.type = 'submit';
    pathSubmit.className = 'icon-button recent-generated-icon';
    const pathHint = document.createElement('p');
    pathHint.id = `${pathForm.id}-hint`;
    const pathError = document.createElement('p');
    pathError.id = `${pathForm.id}-error`;
    pathError.setAttribute('role', 'alert');
    const pathStatus = document.createElement('p');
    pathStatus.setAttribute('role', 'status');
    pathForm.append(pathLabel, pathInput, pathSubmit, pathHint, pathError, pathStatus);

    const toolbar = document.createElement('div');
    toolbar.className = 'recent-generated-folder-toolbar';
    const folderHeading = document.createElement('h3');
    folderHeading.id = `${heading.id}-folders`;
    const choose = iconButton(() => { void load(() => this.client.chooseDirectory(), 'recentGenerated.chooseFailed'); });
    toolbar.append(folderHeading, choose);
    const folders = document.createElement('ul');
    folders.className = 'recent-generated-folders';
    folders.setAttribute('role', 'list');
    folders.setAttribute('aria-labelledby', folderHeading.id);

    const status = document.createElement('p');
    status.className = 'recent-generated-status';
    status.setAttribute('role', 'status');
    const list = document.createElement('ul');
    list.className = 'recent-generated-list';
    list.setAttribute('role', 'list');

    dialog.append(header, pathForm, toolbar, folders, status, list);

    let listing: Files | null = null;
    let pending = false;
    let error: MessageKey | null = null;
    let pathRequest: Promise<BulkProgress> | undefined;
    let pathFailure: ReaderError | undefined;
    let resolveResult!: (selection: RecentGeneratedSelection | null) => void;
    const result = new Promise<RecentGeneratedSelection | null>(resolve => { resolveResult = resolve; });
    const finish: Finish = selection => {
      if (this.current?.finish !== finish) return;
      this.current = undefined;
      unsubscribe();
      if (dialog.open) dialog.close();
      dialog.remove();
      if (returnFocus?.isConnected && !returnFocus.closest('[inert]')) returnFocus.focus({ preventScroll: true });
      if (!selection && pathRequest) {
        // The IPC may still create a batch after dismissal. Hand it back to
        // the controller for cancellation before releasing the open operation.
        void pathRequest.then(progress => resolveResult({ kind: 'path', progress, cancelled: true }), () => resolveResult(null));
      } else resolveResult(selection);
    };

    const renderPathFeedback = () => {
      const invalidPath = pathFailure?.code === 'OPEN_URL_REJECTED';
      pathHint.hidden = invalidPath;
      pathInput.setAttribute('aria-describedby', invalidPath ? pathError.id : `${pathHint.id} ${pathError.id}`);
      pathInput.setAttribute('aria-invalid', String(!!pathFailure));
      pathError.textContent = invalidPath ? uiText('recentGenerated.pathHint') : pathFailure ? errorMessage(pathFailure) : '';
      pathStatus.textContent = pathRequest ? uiText('recentGenerated.openingPath') : '';
    };

    const restoreControl = (control: HTMLButtonElement | null) => {
      const active = document.activeElement;
      if (!control || (active !== dialog && dialog.contains(active))) return;
      const { directoryId, fileId } = control.dataset;
      const target = directoryId
        ? folders.querySelector<HTMLButtonElement>(`[data-directory-id="${CSS.escape(directoryId)}"]`) ?? choose
        : fileId ? list.querySelector<HTMLButtonElement>(`[data-file-id="${CSS.escape(fileId)}"]`) : control;
      if (target && dialog.contains(target) && !target.disabled && !target.hidden) target.focus({ preventScroll: true });
    };

    const render = () => {
      const active = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
      const { locale, direction } = appI18n.snapshot();
      const directories = listing?.directories ?? [];
      const busy = pending || !!pathRequest;
      dialog.dir = direction;
      heading.textContent = uiText('recentGenerated.title');
      folderHeading.textContent = uiText('recentGenerated.folders');
      setButtonIcon(choose, 'plus', uiText('recentGenerated.addFolder'));
      setButtonIcon(refresh, 'reload', uiText('recentGenerated.refresh'));
      setButtonIcon(browse, 'open', uiText('recentGenerated.browse'));
      setButtonIcon(dismiss, 'remove', uiText('common.close'));
      setButtonIcon(pathSubmit, 'open-path', uiText('recentGenerated.openPath'));
      pathLabel.textContent = uiText('recentGenerated.pathLabel');
      pathHint.textContent = uiText('recentGenerated.pathHint');
      pathInput.readOnly = !!pathRequest;
      pathSubmit.disabled = choose.disabled = refresh.disabled = browse.disabled = busy;
      renderPathFeedback();
      refresh.hidden = !directories.length && !error;
      status.textContent = pending ? uiText('recentGenerated.loading')
        : error ? uiText(error)
        : !listing?.directories.length ? uiText('recentGenerated.chooseHint')
        : listing.incomplete ? uiText('recentGenerated.incomplete')
        : listing.files.length === 0 ? uiText('recentGenerated.empty') : '';

      const folderRows = directories.map(directory => {
        const row = document.createElement('li');
        const path = document.createElement('bdi');
        path.className = 'recent-generated-folder-path';
        path.textContent = path.title = directory.path;
        const remove = iconButton(() => {
          void load(() => this.client.removeDirectory(directory.id), 'recentGenerated.removeFailed');
        });
        remove.dataset.directoryId = directory.id;
        remove.disabled = busy;
        setButtonIcon(remove, 'minus', uiText('recentGenerated.removeFolder', { path: directory.path }));
        row.append(path, remove);
        return row;
      });
      folders.replaceChildren(...folderRows);
      folders.hidden = folderRows.length === 0;

      const folderPaths = new Map(directories.map(({ id, path }) => [id, path]));
      const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
      const rows = (listing?.files ?? []).map(file => {
        const row = document.createElement('li');
        const open = button(() => { if (!pending && !pathRequest) finish({ kind: 'file', id: file.id }); });
        open.className = 'recent-generated-file';
        open.dataset.fileId = file.id;
        open.disabled = busy;
        const label = document.createElement('span');
        label.className = 'recent-generated-file-label';
        const name = document.createElement('bdi');
        name.className = 'recent-generated-file-name';
        name.textContent = name.title = file.name;
        const path = document.createElement('bdi');
        path.className = 'recent-generated-file-path';
        const folder = folderPaths.get(file.directoryId);
        path.textContent = path.title = folder ? `${folder.replace(/\/$/, '')}/${file.relativePath}` : file.relativePath;
        label.append(name, path);
        const time = document.createElement('time');
        time.dateTime = new Date(file.createdMs).toISOString();
        time.textContent = date.format(file.createdMs);
        open.append(label, time);
        row.append(open);
        return row;
      });
      list.replaceChildren(...rows);
      list.hidden = rows.length === 0;
      list.setAttribute('aria-busy', String(pending));
      if (!busy) restoreControl(active);
    };

    const load = async (read: () => Promise<Files | null>, errorMessage: MessageKey) => {
      if (this.current?.finish !== finish || pending || pathRequest) return;
      const focus = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
      pending = true;
      render();
      try {
        const response = await read();
        if (this.current?.finish === finish && response) { listing = response; error = null; }
      } catch (cause) {
        if (this.current?.finish === finish) {
          error = normalizeError(cause, 'recent-generated').code === 'RECENT_DIRECTORY_LIMIT'
            ? 'recentGenerated.folderLimit' : errorMessage;
        }
      } finally {
        if (this.current?.finish === finish) {
          pending = false;
          render();
          restoreControl(focus);
        }
      }
    };

    const submitPath = async () => {
      if (this.current?.finish !== finish || pending || pathRequest) return;
      pathFailure = undefined;
      try {
        pathRequest = this.client.openPath(pathInput.value);
        render();
        const progress = await pathRequest;
        finish({ kind: 'path', progress });
      } catch (cause) {
        if (this.current?.finish === finish) pathFailure = normalizeError(cause, 'open-document-path');
      } finally {
        pathRequest = undefined;
        if (this.current?.finish === finish) {
          render();
          pathInput.focus({ preventScroll: true });
        }
      }
    };
    pathForm.addEventListener('submit', event => { event.preventDefault(); void submitPath(); });
    pathInput.addEventListener('input', () => { if (pathFailure) { pathFailure = undefined; renderPathFeedback(); } });

    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(null); });
    dialog.addEventListener('close', () => finish(null));
    dialog.addEventListener('keydown', event => {
      if (event.key === 'Escape') event.stopPropagation();
      if (event.key !== 'Tab') return;
      const controls = [...dialog.querySelectorAll<HTMLElement>('button:not(:disabled), input')]
        .filter(control => !control.closest('[hidden]'));
      const index = controls.indexOf(document.activeElement as HTMLElement);
      const next = index < 0 ? (event.shiftKey ? controls.length - 1 : 0)
        : (index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
      event.preventDefault();
      controls[next]?.focus();
    });
    list.addEventListener('keydown', event => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const buttons = [...list.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (index === -1) return;
      event.preventDefault();
      event.stopPropagation();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
        : Math.max(0, Math.min(buttons.length - 1, index + (event.key === 'ArrowUp' ? -1 : 1)));
      buttons[next].focus();
    });

    const unsubscribe = appI18n.subscribe(render);
    this.current = { result, finish };
    render();
    document.body.append(dialog);
    try { dialog.showModal(); pathInput.focus(); }
    catch { finish(null); return result; }
    void load(() => this.client.list(), 'recentGenerated.listFailed');
    return result;
  }
}
