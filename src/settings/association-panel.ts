import { bundle } from '../../src-tauri/tauri.macos.conf.json';
import type { I18nService } from '../i18n/service';
import { setButtonIcon } from '../ui/icons';
import { nativeAssociationPort, type AssociationCatalog, type AssociationHandler, type AssociationPort,
  type AssociationReport, type AssociationRow, type HtmlFolderRules } from './association-client';
import { associationMessages } from './association-messages';
import './association-panel.css';

interface Choice {
  rowId: string;
  handlerId: string;
  preview: boolean;
}

const unsupportedTypes = new Set<AssociationRow['restriction']>(['unknownType', 'broadType', 'differentFormat', 'filenameOnly']);

// A development build need not be registered with Finder. Limit previews to
// declared types, but source the actual applications from macOS.
function previewable(row: AssociationRow): boolean {
  return row.restriction === 'installedReleaseRequired' && bundle.fileAssociations.some(({ contentTypes, ext }) => contentTypes
    ? contentTypes.some(type => type === row.contentType)
    : ext.some(extension => row.extensions.includes(extension)));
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
  private handlers = new Map<string, readonly AssociationHandler[] | null>();
  private readonly quickFileTypes = new Set<string>();
  private choice?: Choice;
  private scope?: AbortSignal;
  private disposed = false;
  private loading = false;
  private failed = false;
  private refreshId = 0;
  private htmlRules?: HtmlFolderRules;
  private htmlPreview?: boolean;
  private htmlBusy = false;
  private htmlReadFailed = false;
  private htmlActionFailed = false;
  private htmlReadId = 0;
  private htmlTimer?: ReturnType<typeof setTimeout>;

  constructor(parent: HTMLElement, private readonly i18n: I18nService, private readonly port: AssociationPort = nativeAssociationPort) {
    const doc = parent.ownerDocument;
    this.root = doc.createElement('div');
    this.root.className = 'qf-associations';
    this.notice = doc.createElement('p');
    this.notice.id = `${this.prefix}-notice`;
    this.notice.className = 'qf-associations-notice';
    this.notice.setAttribute('role', 'status');
    this.live = doc.createElement('span');
    this.live.className = 'qf-associations-live';
    this.live.setAttribute('aria-live', 'polite');
    this.live.setAttribute('aria-atomic', 'true');
    this.refreshButton = this.button('', 'refresh', this.readCatalog);
    this.refreshButton.className = 'qf-associations-refresh';
    const toolbar = doc.createElement('div');
    toolbar.className = 'qf-associations-toolbar';
    toolbar.append(this.notice, this.refreshButton);
    this.list = doc.createElement('ul');
    this.list.className = 'qf-settings-group';
    this.list.setAttribute('role', 'list');
    this.root.append(toolbar, this.live, this.list);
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
    clearTimeout(this.htmlTimer);
    this.root.remove();
  }

  private get active(): boolean {
    return !!this.scope && !this.scope.aborted && !this.disposed;
  }

  private readonly readCatalog = (): void => {
    const signal = this.scope;
    if (!signal || signal.aborted || this.disposed) return;
    const refreshId = ++this.refreshId;
    if (this.choice?.preview) this.choice = undefined;
    this.htmlPreview = undefined;
    void this.readHtmlRules();
    this.loading = true;
    this.failed = false;
    if (!this.catalog) this.render();
    const current = () => !signal.aborted && !this.disposed && refreshId === this.refreshId;
    void this.port.list().then(async catalog => {
      if (!current()) return;
      if (this.catalog?.catalogRevision !== catalog.catalogRevision) {
        this.choice = undefined;
        this.handlers.clear();
      }
      this.catalog = catalog;
      this.render();
      const browsable = catalog.rows.filter(row => (!row.restriction || previewable(row))
        && (!row.pending || !this.quickFileTypes.has(row.rowId)));
      const handlers = await Promise.all(browsable.map(async ({ rowId }) => {
        try {
          return [rowId, await this.port.handlers(rowId, catalog.catalogRevision)] as const;
        } catch {
          return [rowId, null] as const;
        }
      }));
      if (!current()) return;
      this.handlers = new Map(handlers);
      for (const [rowId, options] of handlers) {
        if (options?.some(handler => handler.quickFile)) this.quickFileTypes.add(rowId);
        else if (options) this.quickFileTypes.delete(rowId);
      }
      this.loading = false;
      if (this.choice && !this.selectedHandler(this.choice)) this.choice = undefined;
      this.render();
    }, () => {
      if (!current()) return;
      this.loading = false;
      this.failed = true;
      this.choice = undefined;
      this.render();
    });
  };

  private button(text: string, control: string, action?: () => void): HTMLButtonElement {
    const button = this.root.ownerDocument.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.dataset.associationControl = control;
    if (action) button.addEventListener('click', action);
    else button.disabled = true;
    return button;
  }

  private appendApply(item: HTMLElement, title: HTMLElement, select: HTMLSelectElement,
    label: string, details: string, action?: () => void): void {
    const detail = this.appendDetail(item, details, title.id);
    const description = action ? detail.id : `${this.notice.id} ${detail.id}`;
    const apply = this.button(label, 'apply', action);
    apply.setAttribute('aria-label', `${label} ${title.textContent}`);
    apply.setAttribute('aria-describedby', description);
    select.setAttribute('aria-describedby', description);
    item.append(apply);
  }

  private async readHtmlRules(): Promise<void> {
    clearTimeout(this.htmlTimer);
    if (!this.active || this.htmlBusy) return;
    const request = ++this.htmlReadId;
    try {
      const state = await this.port.readHtmlFolders();
      if (!this.active || request !== this.htmlReadId) return;
      const changed = this.htmlReadFailed || JSON.stringify(state) !== JSON.stringify(this.htmlRules);
      if (state.writable || state.enabled !== this.htmlRules?.enabled) this.htmlPreview = undefined;
      this.htmlRules = state;
      this.htmlReadFailed = false;
      if (changed) this.render();
      if ((state.enabled && state.folders.length > 0) || state.processing || state.pendingRestore > 0) {
        this.htmlTimer = setTimeout(() => void this.readHtmlRules(), 2000);
      }
    } catch {
      if (!this.active || request !== this.htmlReadId) return;
      this.htmlPreview = undefined;
      this.htmlReadFailed = true;
      this.render();
    }
  }

  private async changeHtmlRules(action: () => Promise<HtmlFolderRules>, focus = 'html-mode'): Promise<void> {
    if (!this.active || this.htmlBusy || !this.htmlRules?.writable) return;
    ++this.htmlReadId;
    this.htmlBusy = true;
    this.htmlActionFailed = false;
    this.render(focus, 'public.html');
    try {
      this.htmlRules = await action();
    } catch {
      this.htmlActionFailed = true;
    } finally {
      this.htmlBusy = false;
      if (this.active) {
        this.render(focus, 'public.html');
        void this.readHtmlRules();
      }
    }
  }

  private renderHtmlRules(item: HTMLElement, title: HTMLElement, t: ReturnType<typeof associationMessages>): void {
    const doc = item.ownerDocument;
    const rules = this.htmlRules;
    const select = doc.createElement('select');
    select.dataset.associationControl = 'html-mode';
    select.setAttribute('aria-labelledby', title.id);
    for (const [value, name] of [['system', t.htmlSystem], ['quickfile', 'QuickFile']]) {
      const option = doc.createElement('option');
      option.value = value;
      option.textContent = name;
      select.append(option);
    }
    select.value = (this.htmlPreview ?? rules?.enabled) ? 'quickfile' : 'system';
    select.disabled = this.htmlBusy || this.htmlReadFailed || !rules;
    select.addEventListener('change', () => {
      const enabled = select.value === 'quickfile';
      if (!rules?.writable) {
        this.choice = undefined;
        this.htmlPreview = enabled === rules?.enabled ? undefined : enabled;
        this.render('html-mode', 'public.html');
        return;
      }
      void this.changeHtmlRules(() => this.port.setHtmlFolderMode(enabled));
    });
    const control = doc.createElement('div');
    control.className = 'qf-settings-select';
    control.append(select);
    item.append(control);
    if (this.htmlActionFailed || this.htmlReadFailed) this.appendDetail(item, t.htmlFolderFailed);
    if (!rules) return;
    if (!rules.writable) select.setAttribute('aria-describedby', this.notice.id);
    if (this.htmlPreview !== undefined) {
      const current = t.previewCurrent.replace('{app}', rules.enabled ? 'QuickFile' : t.htmlSystem);
      this.appendApply(item, title, select, t.apply, this.htmlPreview ? `${current} ${t.htmlFolderHelp}` : current);
      if (this.htmlPreview) {
        const add = this.button(t.htmlAddFolder, 'html-add');
        add.setAttribute('aria-describedby', this.notice.id);
        item.append(add);
      }
      return;
    }
    const watching = rules.enabled && rules.folders.length > 0;
    const hasWork = watching || rules.pendingRestore > 0 || rules.processing;
    if (rules.writable && hasWork && rules.service !== 'enabled') {
      if (watching && !rules.processing && rules.service === 'unavailable') {
        this.appendDetail(item, t.htmlFolderConfirmed.replace('{count}', String(rules.confirmed)));
      }
      const message = rules.service === 'requiresApproval' ? t.htmlBackgroundApproval : t.htmlBackgroundUnavailable;
      this.appendDetail(item, message).setAttribute('role', 'status');
      if (rules.service !== 'requiresApproval') {
        const retry = this.button(this.i18n.message('common.retry'), 'html-retry', () => {
          void this.changeHtmlRules(() => this.port.retryHtmlFolderAgent(), 'html-retry');
        });
        retry.disabled = this.htmlBusy;
        item.append(retry);
      }
      if (rules.service === 'requiresApproval' || rules.service === 'inactive') {
        item.append(this.button(t.htmlBackgroundSettings, 'html-background', () => {
          void this.port.openHtmlBackgroundSettings().catch(() => {
            this.htmlActionFailed = true;
            if (this.active) this.render();
          });
        }));
      }
    } else if (watching) {
      const message = rules.processing ? t.htmlFolderProcessing : t.htmlFolderConfirmed;
      this.appendDetail(item, message.replace('{count}', String(rules.confirmed))).setAttribute('role', 'status');
    } else if (rules.processing) {
      this.appendDetail(item, t.htmlFolderRestoring).setAttribute('role', 'status');
    }
    if (rules.failures > 0) this.appendDetail(item, t.htmlFolderFailures.replace('{count}', String(rules.failures)));
    if (rules.pendingRestore > 0) this.appendDetail(item, t.htmlFolderPendingRestore.replace('{count}', String(rules.pendingRestore)));
    if (!rules.enabled) return;
    this.appendDetail(item, t.htmlFolderHelp);
    const folders = doc.createElement('div');
    folders.className = 'qf-html-folders';
    for (const [index, folder] of rules.folders.entries()) {
      const row = doc.createElement('div');
      const name = doc.createElement('span');
      name.dir = 'auto';
      name.textContent = folder;
      const remove = this.button(t.htmlRemoveFolder, `html-remove-${index}`, () => {
        void this.changeHtmlRules(() => this.port.removeHtmlFolder(folder), 'html-add');
      });
      remove.setAttribute('aria-label', `${t.htmlRemoveFolder} ${folder}`);
      remove.disabled = this.htmlBusy || !rules.writable;
      row.append(name, remove);
      folders.append(row);
    }
    if (rules.folders.length) item.append(folders);
    const add = this.button(t.htmlAddFolder, 'html-add', () => {
      void this.changeHtmlRules(() => this.port.addHtmlFolder(), 'html-add');
    });
    add.disabled = this.htmlBusy || !rules.writable;
    item.append(add);
  }

  private selectedHandler(choice: Choice): AssociationHandler | undefined {
    return this.handlers.get(choice.rowId)?.find(handler => !handler.current && handler.handlerId === choice.handlerId);
  }

  private apply(row: AssociationRow, choice: Choice): void {
    if (!this.active || row.restriction || choice.preview || this.choice !== choice || !this.catalog || !this.selectedHandler(choice)) return;
    const request = { rowId: row.rowId, catalogRevision: this.catalog.catalogRevision, handlerId: choice.handlerId,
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
    if (this.refreshButton.title !== t.refresh) setButtonIcon(this.refreshButton, 'reload', t.refresh);
    const items: HTMLElement[] = [];
    let announced = '';
    const markdownFirst = (row: AssociationRow) => row.extensions.includes('md') || row.extensions.includes('markdown') ? 0 : 1;
    const catalogRows = this.catalog?.rows ?? [];
    const rows = catalogRows.filter(row => !unsupportedTypes.has(row.restriction)
      && (row.restriction === 'htmlFolderRules' || row.current?.quickFile || this.quickFileTypes.has(row.rowId) || previewable(row)))
      .sort((a, b) => markdownFirst(a) - markdownFirst(b));
    this.notice.textContent = this.failed ? t.loadFailed : this.loading && !rows.length ? t.loading : '';
    if (this.catalog && !this.failed) {
      if (this.htmlRules?.writable === false || catalogRows.some(row => row.restriction === 'installedReleaseRequired')) {
        this.notice.textContent = t.installedReleaseRequired;
      } else if (!this.loading && !rows.length) {
        this.notice.textContent = [...this.handlers.values()].includes(null) ? t.candidateFailed : t.noQuickFileTypes;
      }
    }
    this.notice.hidden = !this.notice.textContent;
    this.list.hidden = !rows.length;
    for (const [index, row] of rows.entries()) {
      const item = doc.createElement('li');
      item.dataset.associationRow = row.rowId;
      item.dataset.associationControl = 'row';
      item.tabIndex = -1;
      const title = doc.createElement('span');
      title.className = 'qf-association-type';
      title.dir = 'auto';
      title.id = `${this.prefix}-${index}-title`;
      item.setAttribute('aria-labelledby', title.id);
      const extensions = row.extensions.map(extension => `.${extension}`);
      title.textContent = row.filenames.length ? row.filenames.join(' · ') : extensions.join(' · ');
      if (row.restriction === 'htmlFolderRules') {
        item.append(title);
        this.renderHtmlRules(item, title, t);
        items.push(item);
        continue;
      }
      const report = this.report(row);
      const preview = previewable(row);
      const locked = (!!row.restriction && !preview) || row.pending || this.failed
        || report?.status === 'waiting' || report?.status === 'pending';
      const handlers = this.handlers.get(row.rowId);
      const choice = !locked && this.choice?.rowId === row.rowId && this.selectedHandler(this.choice) ? this.choice : undefined;
      const select = doc.createElement('select');
      select.dataset.associationControl = 'select';
      select.setAttribute('aria-label', `${t.defaultApp} ${title.textContent}`);
      select.dir = 'auto';
      const option = (value: string, label: string) => {
        const node = doc.createElement('option');
        node.value = value;
        node.textContent = label;
        return node;
      };
      const current = row.current ? this.label(row.current) : t.noDefault;
      select.append(option('', current));
      const priority = (handler: AssociationHandler): number => handler.quickFile ? 0 : handler.previous ? 1 : 2;
      const alternates = (handlers ?? []).filter(handler => !handler.current)
        .sort((a, b) => priority(a) - priority(b) || a.name.localeCompare(b.name, locale));
      for (const handler of alternates) select.append(option(handler.handlerId, this.label(handler)));
      select.disabled = locked || !alternates.length;
      select.value = choice?.handlerId ?? '';
      select.title = select.selectedOptions[0].textContent ?? '';
      select.addEventListener('change', () => {
        this.htmlPreview = undefined;
        this.choice = select.value ? { rowId: row.rowId, handlerId: select.value, preview } : undefined;
        this.render('select', row.rowId);
      });
      const control = doc.createElement('div');
      control.className = 'qf-settings-select';
      control.append(select);
      item.append(title, control);
      if (report) {
        const key = `${report.operationId}:${report.status}`;
        if (this.active && this.announcements.get(row.rowId) !== key) {
          this.announcements.set(row.rowId, key);
          announced += `${title.textContent}. ${t[report.status]} `;
        }
        this.appendDetail(item, t[report.status]);
      }
      if (preview) select.setAttribute('aria-describedby', this.notice.id);
      if (row.restriction && !preview) {
        select.setAttribute('aria-describedby', this.appendDetail(item, `${t[row.restriction]} ${t.finderHelp}`, title.id).id);
      } else if (!locked && !alternates.length) {
        const status = handlers === null ? t.candidateFailed : handlers ? t.noCandidates : t.candidateLoading;
        const detail = this.appendDetail(item, status, title.id);
        select.setAttribute('aria-describedby', preview ? `${this.notice.id} ${detail.id}` : detail.id);
      } else if (choice) {
        const tags = [...new Set([...row.systemExtensions.map(extension => `.${extension}`), ...extensions])];
        const details = [t.scope.replace('{extensions}', tags.join(', '))];
        if (preview) details.unshift(t.previewCurrent.replace('{app}', () => current));
        if (row.rolesDiffer) details.push(t.roles);
        this.appendApply(item, title, select, t.apply, details.join(' '), preview ? undefined : () => this.apply(row, choice));
      }
      items.push(item);
    }
    this.list.replaceChildren(...items);
    if (announced) this.live.textContent = announced.trim();
    if (focusedRow && this.active) {
      const row = items.find(item => item.dataset.associationRow === focusedRow);
      const control = row?.querySelector<HTMLElement>(`[data-association-control="${focusedControl}"]`);
      const target = control && !control.hasAttribute('disabled') ? control
        : row?.querySelector<HTMLElement>('select:not(:disabled)') ?? row ?? this.refreshButton;
      target.focus({ preventScroll: true });
    }
  }

  private appendDetail(item: HTMLElement, text: string, title?: string): HTMLParagraphElement {
    const detail = item.ownerDocument.createElement('p');
    if (title) detail.id = `${title}-detail`;
    detail.textContent = text;
    item.append(detail);
    return detail;
  }

  private label(handler: AssociationHandler): string {
    return [handler.name, handler.location].filter(Boolean).join(' · ');
  }
}

export function createFileAssociationsPanel(host: HTMLElement, i18n: I18nService): AssociationPanel {
  return new AssociationPanel(host, i18n);
}
