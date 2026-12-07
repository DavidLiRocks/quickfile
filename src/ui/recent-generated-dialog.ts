import { appI18n, uiText } from '../i18n/app';
import type { RecentGeneratedClient } from '../native/recent-generated-client';
import './recent-generated-dialog.css';

export type RecentGeneratedSelection = { kind: 'browse' } | { kind: 'file'; id: string };

type Files = Awaited<ReturnType<RecentGeneratedClient['list']>>;
type Request = 'list' | 'choose';
type Finish = (selection: RecentGeneratedSelection | null) => void;

let dialogSequence = 0;

function button(action: () => void): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button';
  element.addEventListener('click', action);
  return element;
}

export class RecentGeneratedDialog {
  private current?: { result: Promise<RecentGeneratedSelection | null>; finish: Finish };

  constructor(private readonly client: Pick<RecentGeneratedClient, 'list' | 'chooseDirectory'>) {}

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

    const toolbar = document.createElement('div');
    toolbar.className = 'recent-generated-toolbar';
    const folder = document.createElement('bdi');
    folder.className = 'recent-generated-folder';
    const choose = button(() => { void load('choose'); });
    const refresh = button(() => { void load('list'); });
    toolbar.append(folder, choose, refresh);

    const status = document.createElement('p');
    status.className = 'recent-generated-status';
    status.setAttribute('role', 'status');
    const list = document.createElement('ul');
    list.className = 'recent-generated-list';
    list.setAttribute('role', 'list');

    const footer = document.createElement('div');
    footer.className = 'recent-generated-actions';
    const browse = button(() => finish({ kind: 'browse' }));
    browse.className = 'recent-generated-browse';
    const dismiss = button(() => finish(null));
    footer.append(dismiss, browse);
    dialog.append(heading, toolbar, status, list, footer);

    let listing: Files | null = null;
    let pending: Request | null = null;
    let error: Request | null = null;
    let resolveResult!: (selection: RecentGeneratedSelection | null) => void;
    const result = new Promise<RecentGeneratedSelection | null>(resolve => { resolveResult = resolve; });
    const finish: Finish = selection => {
      if (this.current?.finish !== finish) return;
      this.current = undefined;
      unsubscribe();
      if (dialog.open) dialog.close();
      dialog.remove();
      if (returnFocus?.isConnected && !returnFocus.closest('[inert]')) returnFocus.focus({ preventScroll: true });
      resolveResult(selection);
    };

    const render = () => {
      const { locale, direction } = appI18n.snapshot();
      dialog.dir = direction;
      heading.textContent = uiText('recentGenerated.title');
      choose.textContent = uiText(listing?.directory ? 'recentGenerated.changeFolder' : 'recentGenerated.chooseFolder');
      refresh.textContent = uiText('recentGenerated.refresh');
      browse.textContent = uiText('recentGenerated.browse');
      dismiss.textContent = uiText('common.cancel');
      folder.textContent = folder.title = listing?.directory ?? '';
      folder.hidden = !listing?.directory;
      refresh.hidden = !listing?.directory && !error;
      choose.disabled = refresh.disabled = pending !== null;
      browse.disabled = pending === 'choose';
      status.textContent = pending ? uiText('recentGenerated.loading')
        : error === 'list' ? uiText('recentGenerated.listFailed')
        : error === 'choose' ? uiText('recentGenerated.chooseFailed')
        : !listing?.directory ? uiText('recentGenerated.chooseHint')
        : listing.incomplete ? uiText('recentGenerated.incomplete')
        : listing.files.length === 0 ? uiText('recentGenerated.empty') : '';

      const focusedRow = document.activeElement instanceof HTMLButtonElement && list.contains(document.activeElement)
        ? document.activeElement.dataset.fileId : undefined;
      const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
      const rows = (listing?.files ?? []).map(file => {
        const row = document.createElement('li');
        const open = button(() => { if (!pending) finish({ kind: 'file', id: file.id }); });
        open.className = 'recent-generated-file';
        open.dataset.fileId = file.id;
        open.disabled = pending !== null;
        const label = document.createElement('span');
        label.className = 'recent-generated-file-label';
        const name = document.createElement('bdi');
        name.className = 'recent-generated-file-name';
        name.textContent = name.title = file.name;
        label.append(name);
        if (file.relativePath !== file.name) {
          const path = document.createElement('bdi');
          path.className = 'recent-generated-file-path';
          path.textContent = path.title = file.relativePath;
          label.append(path);
        }
        const time = document.createElement('time');
        time.dateTime = new Date(file.createdMs).toISOString();
        time.textContent = date.format(file.createdMs);
        open.append(label, time);
        row.append(open);
        return row;
      });
      list.replaceChildren(...rows);
      list.hidden = rows.length === 0;
      list.setAttribute('aria-busy', String(pending !== null));
      if (focusedRow) {
        const next = rows.find(row => (row.firstElementChild as HTMLButtonElement).dataset.fileId === focusedRow);
        (next?.firstElementChild as HTMLButtonElement | undefined)?.focus({ preventScroll: true });
      }
    };

    const load = async (request: Request) => {
      if (this.current?.finish !== finish || pending) return;
      const focus = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
      pending = request;
      render();
      try {
        const response = request === 'choose' ? await this.client.chooseDirectory() : await this.client.list();
        if (this.current?.finish === finish && response) { listing = response; error = null; }
      } catch {
        if (this.current?.finish === finish) { listing = null; error = request; }
      } finally {
        if (this.current?.finish === finish) {
          pending = null;
          render();
          if (focus && dialog.contains(focus) && !focus.hidden && !focus.disabled && !dialog.contains(document.activeElement)) {
            focus.focus({ preventScroll: true });
          }
        }
      }
    };

    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(null); });
    dialog.addEventListener('close', () => finish(null));
    dialog.addEventListener('keydown', event => {
      if (event.key === 'Escape') event.stopPropagation();
      if (event.key !== 'Tab') return;
      const buttons = [...dialog.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
        .filter(button => !button.closest('[hidden]'));
      const first = buttons[0], last = buttons.at(-1);
      if (event.shiftKey && (document.activeElement === first || document.activeElement === heading)) {
        event.preventDefault(); last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first?.focus();
      }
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
    try { dialog.showModal(); heading.focus(); }
    catch { finish(null); return result; }
    void load('list');
    return result;
  }
}
