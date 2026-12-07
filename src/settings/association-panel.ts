import type { I18nService } from '../i18n/service';
import { nativeAssociationPort, type AssociationCatalog, type AssociationHandler, type AssociationPort,
  type AssociationReport, type AssociationRow } from './association-client';
import { associationMessages } from './association-messages';
import './association-panel.css';

interface Choice {
  rowId: string;
  revision: string;
  selected: string;
  handlers?: readonly AssociationHandler[];
  failed?: boolean;
}

export class AssociationPanel {
  private readonly root: HTMLElement;
  private readonly list: HTMLElement;
  private readonly refreshButton: HTMLButtonElement;
  private readonly notice: HTMLElement;
  private readonly live: HTMLElement;
  private readonly prefix = crypto.randomUUID();
  private readonly cleanLocale: () => void;
  private unlisten?: () => void;
  private catalog?: AssociationCatalog;
  private readonly localReports = new Map<string, AssociationReport & { catalogRevision: string }>();
  private readonly announcements = new Map<string, string>();
  private choice?: Choice;
  private scope?: AbortSignal;
  private disposed = false;
  private loading = false;
  private failed = false;
  private refreshId = 0;

  constructor(parent: HTMLElement, private readonly i18n: I18nService, private readonly port: AssociationPort = nativeAssociationPort) {
    const doc = parent.ownerDocument;
    this.root = doc.createElement('div');
    this.root.className = 'qf-associations';
    this.notice = doc.createElement('p');
    this.notice.setAttribute('role', 'status');
    this.live = doc.createElement('span');
    this.live.className = 'qf-associations-live';
    this.live.setAttribute('aria-live', 'polite');
    this.live.setAttribute('aria-atomic', 'true');
    this.refreshButton = this.button('', 'refresh', this.readCatalog);
    this.list = doc.createElement('ul');
    this.list.setAttribute('role', 'list');
    this.root.append(this.refreshButton, this.notice, this.live, this.list);
    parent.append(this.root);
    this.cleanLocale = i18n.subscribe(() => this.render());
    void port.subscribe(this.readCatalog).then(unlisten => {
      if (this.disposed) unlisten();
      else this.unlisten = unlisten;
    }).catch(() => { /* Window activation and Refresh provide readback if events are unavailable. */ });
    this.render();
  }

  refresh(context: { reason: 'shown' | 'window-focus'; signal: AbortSignal }): void {
    if (this.disposed || context.signal.aborted) return;
    this.scope = context.signal;
    if (context.reason === 'shown') this.choice = undefined;
    this.readCatalog();
  }

  dispose(): void {
    this.disposed = true;
    this.choice = undefined;
    this.scope = undefined;
    this.cleanLocale();
    this.unlisten?.();
    this.root.remove();
  }

  private get active(): boolean {
    return !!this.scope && !this.scope.aborted && !this.disposed;
  }

  private readonly readCatalog = (): void => {
    const signal = this.scope;
    if (!signal || signal.aborted || this.disposed) return;
    const refreshId = ++this.refreshId;
    this.loading = true;
    this.failed = false;
    if (!this.catalog) this.render();
    void this.port.list().then(catalog => {
      if (signal.aborted || this.disposed || refreshId !== this.refreshId) return;
      const choice = this.choice;
      if (choice && (choice.revision !== catalog.catalogRevision
        || !catalog.rows.some(row => row.rowId === choice.rowId && !row.restriction && !row.pending))) this.choice = undefined;
      this.catalog = catalog;
      this.loading = false;
      this.render();
    }, () => {
      if (signal.aborted || this.disposed || refreshId !== this.refreshId) return;
      this.loading = false;
      this.failed = true;
      this.choice = undefined;
      this.render();
    });
  };

  private button(text: string, control: string, action: () => void): HTMLButtonElement {
    const button = this.root.ownerDocument.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.dataset.associationControl = control;
    button.addEventListener('click', action);
    return button;
  }

  private openChoice(row: AssociationRow): void {
    if (!this.catalog || !this.active) return;
    const choice: Choice = { rowId: row.rowId, revision: this.catalog.catalogRevision, selected: '' };
    this.choice = choice;
    this.render('choices-close', row.rowId);
    void this.port.handlers(choice.rowId, choice.revision).then(handlers => {
      if (!this.active || this.choice !== choice) return;
      choice.handlers = handlers;
      const active = this.root.ownerDocument.activeElement;
      if (active instanceof HTMLElement && active.dataset.associationControl === 'choices-close'
        && active.closest<HTMLElement>('[data-association-row]')?.dataset.associationRow === choice.rowId) {
        this.render('select', choice.rowId);
      } else {
        this.render();
      }
    }, () => {
      if (!this.active || this.choice !== choice) return;
      choice.failed = true;
      this.render();
      this.readCatalog();
    });
  }

  private apply(row: AssociationRow, choice: Choice): void {
    if (!this.active || this.choice !== choice || this.catalog?.catalogRevision !== choice.revision
      || !choice.handlers?.some(handler => handler.handlerId === choice.selected)) return;
    const request = { rowId: row.rowId, catalogRevision: choice.revision, handlerId: choice.selected,
      operationId: crypto.randomUUID(), expectedHandler: row.current?.handlerId ?? null };
    this.choice = undefined;
    this.localReports.set(row.rowId, { operationId: request.operationId, status: 'waiting',
      catalogRevision: request.catalogRevision });
    this.render('row', row.rowId);
    const save = (report: AssociationReport): void => {
      const local = this.localReports.get(row.rowId);
      if (local?.operationId !== report.operationId) return;
      this.localReports.set(row.rowId, { ...report, catalogRevision: local.catalogRevision });
      if (this.active) {
        this.render();
        this.readCatalog();
      }
    };
    void this.port.set(request).then(save, () => save({ operationId: request.operationId, status: 'failed' }));
  }

  private report(row: AssociationRow): AssociationReport | null {
    const local = this.localReports.get(row.rowId);
    // A completion event may be delivered before the command response.
    if (!local || row.activity?.operationId === local.operationId) {
      if (row.activity && row.activity.status !== 'waiting' && row.activity.status !== 'pending') {
        this.localReports.delete(row.rowId);
      }
      return row.activity;
    }
    if ((local.status === 'waiting' || local.status === 'pending') && !row.pending
      && this.catalog?.catalogRevision !== local.catalogRevision) {
      this.localReports.delete(row.rowId);
      return row.activity;
    }
    return local;
  }

  private render(focusControl?: string, focusRow?: string): void {
    const doc = this.root.ownerDocument;
    const active = doc.activeElement instanceof HTMLElement ? doc.activeElement : undefined;
    const focusedRow = focusRow ?? active?.closest<HTMLElement>('[data-association-row]')?.dataset.associationRow;
    const focusedControl = focusControl ?? active?.dataset.associationControl;
    const locale = this.i18n.snapshot().locale;
    const t = associationMessages(locale);
    this.root.lang = locale.startsWith('zh') ? locale : 'en';
    this.refreshButton.textContent = t.refresh;
    this.notice.textContent = this.failed ? t.loadFailed : this.loading && !this.catalog ? t.loading : '';
    this.notice.hidden = !this.notice.textContent;
    const items: HTMLElement[] = [];
    let announced = '';
    for (const [index, row] of (this.catalog?.rows ?? []).entries()) {
      const item = doc.createElement('li');
      item.dataset.associationRow = row.rowId;
      item.dataset.associationControl = 'row';
      item.tabIndex = -1;
      const title = doc.createElement('h3');
      title.id = `${this.prefix}-${index}-title`;
      item.setAttribute('aria-labelledby', title.id);
      const extensions = row.extensions.map(extension => `.${extension}`);
      title.textContent = row.filenames.length ? row.filenames.join(' · ') : extensions.join(' · ');
      const description = doc.createElement('p');
      description.textContent = row.name;
      const current = doc.createElement('p');
      const currentApp = doc.createElement('bdi');
      currentApp.textContent = row.current ? this.label(row.current, false) : t.noDefault;
      current.append(`${t.defaultApp} · `, currentApp);
      item.append(title);
      if (row.name) item.append(description);
      if (!row.filenames.length) item.append(current);
      if (row.rolesDiffer && !row.restriction) {
        const roles = doc.createElement('p');
        roles.textContent = t.roles;
        item.append(roles);
      }
      const scope = doc.createElement('p');
      scope.id = `${title.id}-scope`;
      if (row.restriction) {
        scope.textContent = `${t[row.restriction]} ${t.finderHelp}`;
      } else {
        const tags = [...new Set([...row.systemExtensions.map(extension => `.${extension}`), ...extensions])];
        scope.textContent = t.scope.replace('{extensions}', tags.join(', '));
      }
      item.append(scope);
      const report = this.report(row);
      if (report) {
        const key = `${report.operationId}:${report.status}`;
        if (this.active && this.announcements.get(row.rowId) !== key) {
          this.announcements.set(row.rowId, key);
          announced += `${title.textContent}. ${t[report.status]} `;
        }
        const status = doc.createElement('p');
        status.textContent = t[report.status];
        item.append(status);
      }
      if (!row.restriction && !row.pending && !this.failed && report?.status !== 'waiting' && report?.status !== 'pending') {
        if (this.choice?.rowId === row.rowId) {
          item.append(this.renderChoice(row, this.choice, title.id, scope.id));
        } else {
          const choose = this.button(t.chooser, 'choose', () => this.openChoice(row));
          choose.id = `${title.id}-choose`;
          choose.setAttribute('aria-labelledby', `${choose.id} ${title.id}`);
          choose.setAttribute('aria-describedby', scope.id);
          item.append(choose);
        }
      }
      items.push(item);
    }
    this.list.replaceChildren(...items);
    if (announced) this.live.textContent = announced.trim();
    if (focusedRow && this.active) {
      const row = items.find(item => item.dataset.associationRow === focusedRow);
      const control = row?.querySelector<HTMLElement>(`[data-association-control="${focusedControl}"]`);
      const target = control && !control.hasAttribute('disabled') ? control
        : (focusControl === 'select' ? row?.querySelector<HTMLElement>('[data-association-control="choices-close"]') : undefined)
          ?? row?.querySelector<HTMLElement>('[data-association-control="choose"]') ?? row ?? this.refreshButton;
      target.focus({ preventScroll: true });
    }
  }

  private renderChoice(row: AssociationRow, choice: Choice, title: string, scope: string): HTMLElement {
    const doc = this.root.ownerDocument;
    const t = associationMessages(this.i18n.snapshot().locale);
    const controls = doc.createElement('div');
    controls.className = 'qf-association-choices';
    const close = this.button(t.closeChooser, 'choices-close', () => {
      this.choice = undefined;
      this.render('choose', row.rowId);
    });
    if (choice.handlers?.some(handler => !handler.current)) {
      const label = doc.createElement('label');
      label.id = `${title}-label`;
      const select = doc.createElement('select');
      select.id = `${title}-select`;
      select.dataset.associationControl = 'select';
      select.setAttribute('aria-labelledby', `${label.id} ${title}`);
      select.setAttribute('aria-describedby', scope);
      label.htmlFor = select.id;
      label.textContent = t.application;
      const placeholder = doc.createElement('option');
      placeholder.value = '';
      placeholder.textContent = t.placeholder;
      select.append(placeholder);
      const priority = (handler: AssociationHandler): number => handler.quickFile ? 0 : handler.previous ? 1 : 2;
      for (const handler of [...choice.handlers].sort((a, b) => priority(a) - priority(b))) {
        const option = doc.createElement('option');
        option.value = handler.handlerId;
        option.disabled = handler.current;
        option.textContent = this.label(handler, true);
        select.append(option);
      }
      select.value = choice.selected;
      const apply = this.button(t.apply, 'apply', () => this.apply(row, choice));
      apply.id = `${title}-apply`;
      apply.setAttribute('aria-labelledby', `${apply.id} ${title}`);
      apply.setAttribute('aria-describedby', scope);
      apply.disabled = !choice.selected;
      select.addEventListener('change', () => { choice.selected = select.value; apply.disabled = !select.value; });
      controls.append(label, select, apply);
      if (!choice.handlers.some(handler => handler.quickFile)) {
        const note = doc.createElement('p');
        note.textContent = t.quickFileUnavailable;
        controls.append(note);
      }
    } else {
      const status = doc.createElement('p');
      status.setAttribute('role', 'status');
      status.textContent = choice.failed ? t.candidateFailed : choice.handlers ? t.noCandidates : t.candidateLoading;
      controls.append(status);
    }
    controls.append(close);
    return controls;
  }

  private label(handler: AssociationHandler, showRole: boolean): string {
    const t = associationMessages(this.i18n.snapshot().locale);
    const description = [handler.name, handler.location];
    if (handler.quickFile) description.push(t.installed);
    if (showRole && handler.previous) description.push(t.previous);
    if (showRole && handler.current) description.push(t.current);
    return description.filter(Boolean).join(' · ');
  }
}

export function createFileAssociationsPanel(host: HTMLElement, i18n: I18nService): AssociationPanel {
  return new AssociationPanel(host, i18n);
}
