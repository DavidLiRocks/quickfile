import { normalizeError, type ReaderError } from '../domain/errors';
import type { BulkProgress } from '../contracts/v03-bulk';
import { appI18n, uiText } from '../i18n/app';
import type { RecentGeneratedClient } from '../native/recent-generated-client';
import { setButtonIcon } from './icons';
import { errorMessage } from './messages';
import './recent-generated-dialog.css';

export type RecentGeneratedSelection = { kind: 'browse' } | { kind: 'file'; id: string }
  | { kind: 'settings' } | { kind: 'path'; progress: BulkProgress; cancelled?: true };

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

  constructor(private readonly client: Pick<RecentGeneratedClient, 'list' | 'openPath'>,
    private readonly canOpenSettings: boolean) {}

  get isOpen(): boolean { return this.current !== undefined; }

  close(): void { this.current?.finish(null); }

  open(): Promise<RecentGeneratedSelection | null> {
    if (this.current) return this.current.result;

    const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = document.createElement('dialog');
    dialog.className = 'recent-generated-dialog';
    const heading = document.createElement('h2');
    heading.id = `recent-generated-title-${++dialogSequence}`;
    heading.tabIndex = -1;
    dialog.setAttribute('aria-labelledby', heading.id);

    const header = document.createElement('header');
    header.className = 'recent-generated-header';
    const actions = document.createElement('div');
    actions.className = 'recent-generated-actions';
    const refresh = iconButton(() => { void load(); });
    const browse = iconButton(() => { if (!pending && !pathRequest) finish({ kind: 'browse' }); });
    const pathToggle = iconButton(() => setPathExpanded(pathForm.hasAttribute('hidden')));
    const dismiss = iconButton(() => finish(null));
    actions.append(refresh, browse, pathToggle, dismiss);
    header.append(heading, actions);

    const pathForm = document.createElement('form');
    pathForm.className = 'recent-generated-path-form';
    pathForm.id = `${heading.id}-path`;
    pathForm.hidden = true;
    pathToggle.setAttribute('aria-controls', pathForm.id);
    pathToggle.setAttribute('aria-expanded', 'false');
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

    const status = document.createElement('p');
    status.className = 'recent-generated-status';
    status.setAttribute('role', 'status');
    const settings = button(() => finish({ kind: 'settings' }));
    settings.className = 'recent-generated-settings';
    const list = document.createElement('ul');
    list.className = 'recent-generated-list';
    list.setAttribute('role', 'list');
    list.setAttribute('aria-labelledby', heading.id);

    dialog.append(header, pathForm, status, settings, list);

    let listing: Files | null = null;
    let pending = false;
    let listFailed = false;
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

    const setPathExpanded = (expanded: boolean) => {
      pathForm.hidden = !expanded;
      pathToggle.setAttribute('aria-expanded', String(expanded));
      (expanded ? pathInput : pathToggle).focus({ preventScroll: true });
    };

    const restoreControl = (control: HTMLButtonElement | null) => {
      const active = document.activeElement;
      if (!control || (active !== dialog && dialog.contains(active))) return;
      const { fileId } = control.dataset;
      const target = fileId ? list.querySelector<HTMLButtonElement>(`[data-file-id="${CSS.escape(fileId)}"]`) : control;
      if (target && dialog.contains(target) && !target.disabled && !target.hidden) target.focus({ preventScroll: true });
    };

    const render = () => {
      const active = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
      const { locale, direction } = appI18n.snapshot();
      const directories = listing?.directories ?? [];
      const busy = pending || !!pathRequest;
      const unconfigured = !!listing && !listFailed && directories.length === 0;
      const unavailable = directories.filter(folder => folder.unavailable).map(folder => folder.path);
      dialog.dir = direction;
      heading.textContent = uiText('recentGenerated.title');
      setButtonIcon(refresh, 'reload', uiText('recentGenerated.refresh'));
      setButtonIcon(browse, 'open', uiText('recentGenerated.browse'));
      setButtonIcon(pathToggle, 'open-path', uiText('recentGenerated.openByPath'));
      setButtonIcon(dismiss, 'remove', uiText('common.close'));
      setButtonIcon(pathSubmit, direction === 'rtl' ? 'left' : 'right', uiText('recentGenerated.openPath'));
      pathLabel.textContent = uiText('recentGenerated.pathLabel');
      pathHint.textContent = uiText('recentGenerated.pathHint');
      pathInput.readOnly = !!pathRequest;
      pathToggle.disabled = !!pathRequest;
      pathSubmit.disabled = refresh.disabled = browse.disabled = busy;
      settings.textContent = uiText('recentGenerated.openMonitoredFolders');
      settings.hidden = !this.canOpenSettings || listFailed || (!unconfigured && !unavailable.length);
      settings.disabled = busy;
      renderPathFeedback();
      status.textContent = pending ? uiText('recentGenerated.loading')
        : listFailed ? uiText('recentGenerated.listFailed')
        : !listing ? ''
        : !directories.length ? uiText('recentGenerated.unconfigured')
        : unavailable.length ? uiText('recentGenerated.unavailable', { folders: appI18n.list(unavailable) })
        : listing.limitReached ? uiText('recentGenerated.scanLimit')
        : listing.incomplete ? uiText('recentGenerated.incomplete')
        : listing.files.length === 0 ? uiText('recentGenerated.empty') : '';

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

    const load = async () => {
      if (this.current?.finish !== finish || pending || pathRequest) return;
      const focus = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
      pending = true;
      render();
      try {
        const response = await this.client.list();
        if (this.current?.finish === finish) { listing = response; listFailed = false; }
      } catch {
        if (this.current?.finish === finish) listFailed = true;
      } finally {
        if (this.current?.finish === finish) {
          pending = false;
          render();
          restoreControl(focus);
        }
      }
    };

    const submitPath = async () => {
      if (this.current?.finish !== finish || pathForm.hidden || pending || pathRequest) return;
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
      if (event.key === 'Escape') {
        event.stopPropagation();
        if (!event.defaultPrevented && !event.isComposing && !pathRequest && !pathForm.hidden
          && (pathForm.contains(document.activeElement) || document.activeElement === pathToggle)) {
          event.preventDefault();
          setPathExpanded(false);
        }
      }
      if (event.key !== 'Tab') return;
      const controls = [...dialog.querySelectorAll<HTMLElement>('button:not(:disabled), input')]
        .filter(control => !control.closest('[hidden]'));
      const index = controls.indexOf(document.activeElement as HTMLElement);
      const next = index < 0 ? (event.shiftKey ? controls.length - 1 : 0)
        : (index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
      event.preventDefault();
      controls[next]?.focus();
    });
    dialog.addEventListener('keydown', event => {
      const { key } = event;
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)
        || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
        || event.isComposing || event.keyCode === 229) return;
      const active = document.activeElement;
      if (!header.contains(active) && !list.contains(active)) return;
      const buttons = [...list.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
      if (!buttons.length) return;
      const index = buttons.indexOf(active as HTMLButtonElement);
      const last = buttons.length - 1;
      const next = key === 'Home' ? 0
        : key === 'End' || (key === 'ArrowUp' && index < 0) ? last
        : Math.max(0, Math.min(last, index + (key === 'ArrowUp' ? -1 : 1)));
      event.preventDefault();
      event.stopPropagation();
      buttons[next].focus();
    });

    const unsubscribe = appI18n.subscribe(render);
    this.current = { result, finish };
    render();
    document.body.append(dialog);
    try { dialog.showModal(); heading.focus({ preventScroll: true }); }
    catch { finish(null); return result; }
    void load();
    return result;
  }
}
