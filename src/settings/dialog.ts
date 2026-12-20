import type { AppSettingsV1 } from '../contracts/v03';
import { LANGUAGE_OPTIONS } from '../i18n/locale';
import type { I18nService, LocaleLoadState } from '../i18n/service';
import { icon, setButtonIcon } from '../ui/icons';
import { createRecentFoldersPanel, type RecentFoldersClient, type RecentFoldersPanel } from './recent-folders-panel';
import { createSharePreferencesPanel } from './share-preferences-panel';
import type { SharePreferences } from './share-preferences';
import type { SettingsService } from './service';
import type { UpdateConnectionMode, UpdatePreferences } from './update-preferences';
import './settings.css';

export interface FileAssociationsPanel {
  /** The signal scopes readback to this refresh. A submitted system change has its own lifecycle. */
  refresh(context: { reason: 'shown' | 'window-focus'; signal: AbortSignal }): void;
  dispose(): void;
}

export type CreateFileAssociationsPanel = (host: HTMLElement, i18n: I18nService) => FileAssociationsPanel;

export interface SettingsDialogOptions {
  parent: HTMLElement;
  settings: Pick<SettingsService, 'snapshot' | 'subscribe' | 'setTheme' | 'setLocale'> & { retry(): void };
  i18n: I18nService;
  updatePreferences?: Pick<UpdatePreferences, 'snapshot' | 'subscribe'> & {
    setAutoUpdate(value: boolean): void;
    setConnectionMode(value: UpdateConnectionMode): void;
    retry(): void;
    refresh(): void;
  };
  sharePreferences?: Pick<SharePreferences, 'snapshot' | 'subscribe'> & {
    setEnabled(value: boolean): void;
    setExecuteImmediately(value: boolean): void;
    retry(): void;
    refresh(): void;
  };
  requestWindowClose?: () => void;
  readerLanguageStatus?: () => LocaleLoadState['status'];
  createFileAssociationsPanel?: CreateFileAssociationsPanel;
  recentFoldersClient?: RecentFoldersClient;
  /** Adapter shows/activates the main window and awaits FullscreenCoordinator exit first. */
  beforeOpen(): Promise<void>;
  /** Adapter uses this to pause system-open drain and scope native edit commands. */
  modalChanged(open: boolean): void;
  fallbackFocus(): HTMLElement | null;
}
const owners = new WeakMap<HTMLElement, SettingsDialog>();
const focusable = 'button, input, select, textarea, a[href], summary, [tabindex], [contenteditable]:not([contenteditable=false])';
const sections = [
  { id: 'general', label: 'settings.general', icon: 'settings' },
  { id: 'file-associations', label: 'settings.fileAssociations', icon: 'open-path' },
  { id: 'monitored-folders', label: 'recentGenerated.folders', icon: 'open' },
  { id: 'share-with', label: 'settings.shareWith', icon: 'share' },
] as const;
export type SettingsSection = (typeof sections)[number]['id'];
/** Standalone UI component; app/menu/quit wiring is owned by the startup/controller adapter. */
export class SettingsDialog {
  private readonly node: HTMLDialogElement;
  private readonly title: HTMLHeadingElement;
  private readonly themeLabel: HTMLHeadingElement;
  private readonly languageHeading: HTMLHeadingElement;
  private readonly updatesHeading: HTMLHeadingElement;
  private readonly localeLabel: HTMLLabelElement;
  private readonly themeHint: HTMLParagraphElement;
  private readonly localeHint: HTMLParagraphElement;
  private readonly themes: HTMLInputElement[];
  private readonly locale: HTMLSelectElement;
  private readonly tabs: HTMLButtonElement[];
  private readonly sections: readonly (typeof sections)[number][];
  private readonly panelTitles: HTMLHeadingElement[];
  private readonly panels: HTMLElement[];
  private readonly associations?: FileAssociationsPanel;
  private readonly recentFolders?: RecentFoldersPanel;
  private readonly sharePreferencesPanel?: ReturnType<typeof createSharePreferencesPanel>;
  private associationRefresh?: AbortController;
  private readonly associationsUnavailable?: HTMLParagraphElement;
  private selectedTab = 0;
  private readonly autoUpdate: HTMLInputElement;
  private readonly autoUpdateLabel: HTMLLabelElement;
  private readonly autoUpdateHint: HTMLParagraphElement;
  private readonly updateConnection: HTMLSelectElement;
  private readonly updateConnectionLabel: HTMLLabelElement;
  private readonly updateConnectionHint: HTMLParagraphElement;
  private readonly updateStatus: HTMLParagraphElement;
  private readonly updateRetry: HTMLButtonElement;
  private readonly status: HTMLOutputElement;
  private readonly detail: HTMLParagraphElement;
  private readonly retry: HTMLButtonElement;
  private readonly closeButton: HTMLButtonElement;
  private readonly cleanup: (() => void)[];
  private opening?: Promise<void>;
  private returnFocus?: HTMLElement;
  private disposed = false;
  private epoch = 0;
  private active = false;
  constructor(private readonly options: SettingsDialogOptions) {
    if (owners.has(options.parent)) throw new Error('Settings dialog already exists');
    const doc = options.parent.ownerDocument, make = <K extends keyof HTMLElementTagNameMap>(tag: K) => doc.createElement(tag);
    this.node = make('dialog'); this.node.className = 'qf-settings';
    if (options.requestWindowClose) this.node.classList.add('qf-settings-window');
    else this.node.setAttribute('aria-modal', 'true');
    const heading = make('header'); this.title = make('h2'); this.title.id = `qf-settings-${crypto.randomUUID()}`;
    this.node.setAttribute('aria-labelledby', this.title.id); this.closeButton = make('button'); this.closeButton.type = 'button';
    this.closeButton.className = 'icon-button qf-settings-close';
    this.closeButton.addEventListener('click', () => this.close()); heading.append(this.closeButton, this.title);
    if (options.requestWindowClose) {
      this.closeButton.hidden = this.title.hidden = true;
      heading.setAttribute('data-tauri-drag-region', '');
    }
    this.themeLabel = make('h4'); this.languageHeading = make('h4'); this.updatesHeading = make('h4');
    this.themeLabel.id = `${this.title.id}-theme`;
    this.themeHint = make('p'); this.themeHint.id = `${this.themeLabel.id}-hint`;
    const themes = make('div');
    themes.className = 'qf-settings-group qf-settings-themes';
    themes.setAttribute('role', 'radiogroup');
    themes.setAttribute('aria-labelledby', this.themeLabel.id);
    themes.setAttribute('aria-describedby', this.themeHint.id);
    this.themes = (['light', 'dark', 'auto'] as const).map(value => {
      const card = make('label');
      const input = make('input');
      input.type = 'radio'; input.name = this.themeLabel.id; input.value = value;
      input.addEventListener('change', () => { if (input.checked) options.settings.setTheme(value); });
      const preview = make('span');
      preview.className = 'qf-theme-preview';
      preview.setAttribute('aria-hidden', 'true');
      for (const mode of value === 'auto' ? ['light', 'dark'] : [value]) {
        const reader = make('span');
        reader.className = `qf-theme-reader qf-theme-${mode}`;
        reader.append(make('span'), make('span'));
        preview.append(reader);
      }
      card.append(input, preview, make('span'));
      themes.append(card);
      return input;
    });
    themes.append(this.themeHint);
    this.localeLabel = make('label'); this.locale = make('select');
    this.locale.id = `${this.title.id}-locale`;
    this.localeLabel.htmlFor = this.locale.id;
    this.localeHint = make('p'); this.localeHint.id = `${this.locale.id}-hint`;
    this.locale.setAttribute('aria-describedby', this.localeHint.id);
    const auto = make('option'); auto.value = 'auto'; this.locale.append(auto);
    for (const { value, label } of LANGUAGE_OPTIONS) { const option = make('option'); option.value = value; option.textContent = label; option.lang = value; this.locale.append(option); }
    this.locale.addEventListener('change', () => options.settings.setLocale(this.locale.value as AppSettingsV1['locale']));
    this.autoUpdate = make('input');
    this.autoUpdate.type = 'checkbox';
    this.autoUpdate.className = 'qf-settings-switch';
    this.autoUpdate.id = `${this.title.id}-auto-update`;
    this.autoUpdate.setAttribute('role', 'switch');
    this.autoUpdateLabel = make('label');
    this.autoUpdateLabel.htmlFor = this.autoUpdate.id;
    this.autoUpdateHint = make('p');
    this.autoUpdateHint.id = `${this.autoUpdate.id}-hint`;
    this.autoUpdate.setAttribute('aria-describedby', this.autoUpdateHint.id);
    this.autoUpdate.addEventListener('click', event => {
      if (this.autoUpdate.getAttribute('aria-disabled') === 'true') event.preventDefault();
    });
    this.autoUpdate.addEventListener('change', () => {
      void options.updatePreferences?.setAutoUpdate(this.autoUpdate.checked);
      this.refreshUpdatePreferences();
    });
    this.updateConnection = make('select');
    this.updateConnection.id = `${this.title.id}-update-connection`;
    this.updateConnectionLabel = make('label');
    this.updateConnectionLabel.htmlFor = this.updateConnection.id;
    this.updateConnectionHint = make('p');
    this.updateConnectionHint.id = `${this.updateConnection.id}-hint`;
    this.updateConnection.setAttribute('aria-describedby', this.updateConnectionHint.id);
    for (const value of ['system', 'direct'] as const) {
      const option = make('option');
      option.value = value;
      this.updateConnection.append(option);
    }
    this.updateConnection.addEventListener('change', () => {
      if (this.updateConnection.getAttribute('aria-disabled') === 'true') {
        this.updateConnection.value = options.updatePreferences?.snapshot().confirmed?.connectionMode ?? 'system';
        return;
      }
      void options.updatePreferences?.setConnectionMode(this.updateConnection.value as UpdateConnectionMode);
      this.refreshUpdatePreferences();
    });
    this.updateStatus = make('p');
    this.updateStatus.className = 'qf-settings-update-status';
    this.updateStatus.setAttribute('role', 'status');
    this.updateRetry = make('button');
    this.updateRetry.className = 'qf-settings-retry';
    this.updateRetry.type = 'button';
    this.updateRetry.addEventListener('click', () => {
      if (this.updateRetry.getAttribute('aria-disabled') !== 'true') void options.updatePreferences?.retry();
    });
    this.status = make('output'); this.status.setAttribute('aria-live', 'polite'); this.detail = make('p'); this.retry = make('button'); this.retry.type = 'button';
    this.retry.className = 'qf-settings-retry';
    this.retry.addEventListener('click', () => {
      if (options.i18n.loadState().status === 'failed') void options.i18n.retry();
      if (options.readerLanguageStatus?.() === 'failed' ||
          options.settings.snapshot().status !== 'saved' && options.settings.snapshot().status !== 'pending') void options.settings.retry();
    });
    const row = (label: HTMLLabelElement, hint: HTMLParagraphElement, control: HTMLElement) => {
      const field = make('div'); field.className = 'qf-settings-row';
      const text = make('div');
      text.append(label, hint);
      field.append(text, control);
      return field;
    };
    const selectControl = (select: HTMLSelectElement) => {
      const control = make('div'); control.className = 'qf-settings-select'; control.append(select); return control;
    };
    const tablist = make('div');
    tablist.className = 'qf-settings-tabs';
    tablist.setAttribute('role', 'tablist');
    tablist.setAttribute('aria-orientation', 'vertical');
    const sidebar = make('div');
    sidebar.className = 'qf-settings-sidebar';
    sidebar.append(heading, tablist);
    this.sections = sections.filter(({ id }) => (id !== 'monitored-folders' || options.recentFoldersClient)
      && (id !== 'share-with' || options.sharePreferences));
    this.panels = this.sections.map(section => {
      const panel = make('div');
      panel.className = 'qf-settings-body';
      panel.id = `${this.title.id}-${section.id}`;
      panel.setAttribute('role', 'tabpanel');
      return panel;
    });
    this.panelTitles = this.panels.map(panel => {
      const title = make('h3');
      title.className = 'qf-settings-section-title';
      if (options.requestWindowClose) title.setAttribute('data-tauri-drag-region', '');
      panel.append(title);
      return title;
    });
    this.tabs = this.panels.map((panel, index) => {
      const tab = make('button');
      tab.type = 'button';
      tab.id = `${panel.id}-tab`;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-controls', panel.id);
      panel.setAttribute('aria-labelledby', tab.id);
      tab.dataset.section = this.sections[index].id;
      const badge = make('span');
      badge.className = 'qf-settings-badge';
      badge.append(icon(this.sections[index].icon));
      tab.append(badge, make('span'));
      tab.addEventListener('click', () => this.selectTab(index, true));
      tablist.append(tab);
      return tab;
    });
    const [general, associations, recentFolders] = this.panels;
    const footer = make('footer'); footer.className = 'qf-settings-footer';
    const feedback = make('div'); feedback.className = 'qf-settings-feedback'; feedback.append(this.status, this.detail);
    footer.append(feedback, this.retry);
    const language = make('div'), updates = make('div');
    language.className = updates.className = 'qf-settings-group';
    language.append(row(this.localeLabel, this.localeHint, selectControl(this.locale)));
    updates.append(row(this.autoUpdateLabel, this.autoUpdateHint, this.autoUpdate),
      row(this.updateConnectionLabel, this.updateConnectionHint, selectControl(this.updateConnection)));
    const updateFeedback = make('div');
    updateFeedback.className = 'qf-settings-preference-result';
    updateFeedback.append(this.updateStatus, this.updateRetry);
    general.append(this.themeLabel, themes, this.languageHeading, language, footer,
      this.updatesHeading, updates, updateFeedback);
    if (options.createFileAssociationsPanel) {
      this.associations = options.createFileAssociationsPanel(associations, options.i18n);
    } else {
      this.associationsUnavailable = make('p');
      associations.tabIndex = 0;
      associations.append(this.associationsUnavailable);
    }
    if (options.recentFoldersClient) {
      this.recentFolders = createRecentFoldersPanel(recentFolders, options.i18n, options.recentFoldersClient);
    }
    if (options.sharePreferences) {
      const sharePanel = this.panels[this.sections.findIndex(({ id }) => id === 'share-with')];
      this.sharePreferencesPanel = createSharePreferencesPanel(sharePanel, options.i18n, options.sharePreferences);
    }
    this.node.append(sidebar, ...this.panels);
    this.selectTab(0);
    this.node.addEventListener('cancel', event => { event.preventDefault(); this.close(); });
    this.node.addEventListener('close', () => { if (!this.node.open) this.finish(); });
    tablist.addEventListener('keydown', event => {
      if (!this.tabs.some(tab => tab === event.target) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const forward = this.node.dir === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
      const backward = this.node.dir === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
      let next = this.selectedTab;
      switch (event.key) {
        case 'Home': next = 0; break;
        case 'End': next = this.tabs.length - 1; break;
        case forward:
        case 'ArrowDown': next = (next + 1) % this.tabs.length; break;
        case backward:
        case 'ArrowUp': next = (next + this.tabs.length - 1) % this.tabs.length; break;
        default: return;
      }
      event.preventDefault();
      this.selectTab(next, true);
    });
    this.node.addEventListener('keydown', event => {
      const mod = event.metaKey || event.ctrlKey, key = event.key.toLowerCase();
      if (event.key === 'Escape' || mod && key === 'w') {
        event.preventDefault(); event.stopImmediatePropagation();
        if (options.requestWindowClose) options.requestWindowClose(); else this.close();
        return;
      }
      if (mod && (key === 'z' || key === 'y')) { event.preventDefault(); event.stopImmediatePropagation(); return; }
      if (event.key !== 'Tab') return;
      const controls = [...this.node.querySelectorAll<HTMLElement>(focusable)]
        .filter(node => !node.closest('[hidden],[inert]') && !node.matches(':disabled') && node.getClientRects().length
          && doc.defaultView?.getComputedStyle(node).visibility === 'visible'
          && !node.matches('input[type=radio]:not(:checked)')
          && (node.tabIndex >= 0 || node.isContentEditable && !node.hasAttribute('tabindex')));
      const current = controls.indexOf(doc.activeElement as HTMLElement);
      const next = current < 0 ? (event.shiftKey ? controls.length - 1 : 0)
        : (current + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
      event.preventDefault(); controls[next]?.focus();
    }, true);
    options.parent.append(this.node); owners.set(options.parent, this);
    const activated = () => this.refreshAssociations('window-focus');
    doc.defaultView?.addEventListener('focus', activated);
    this.cleanup = [options.settings.subscribe(() => this.refresh()), options.i18n.subscribe(() => this.refresh()),
      options.i18n.subscribeLoad(() => this.refresh()), () => doc.defaultView?.removeEventListener('focus', activated)];
    if (options.updatePreferences) this.cleanup.push(options.updatePreferences.subscribe(() => this.refreshUpdatePreferences()));
    if (this.sharePreferencesPanel) this.cleanup.push(this.sharePreferencesPanel.dispose);
    this.refresh();
  }
  get isOpen(): boolean { return this.active || !!this.opening; }
  open(section?: SettingsSection): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.opening) return this.opening;
    const index = this.sections.findIndex(({ id }) => id === section);
    if (this.node.open) {
      if (index >= 0) this.selectTab(index);
      this.focusSelected();
      return Promise.resolve();
    }
    const epoch = ++this.epoch;
    this.returnFocus = this.node.ownerDocument.activeElement instanceof HTMLElement ? this.node.ownerDocument.activeElement : undefined;
    const task = (async () => {
      try { await this.options.beforeOpen(); }
      catch (cause) { if (epoch === this.epoch) throw cause; return; }
      if (this.disposed || epoch !== this.epoch) return;
      this.selectTab(Math.max(0, index));
      this.refresh();
      if (this.options.requestWindowClose) this.node.show(); else this.node.showModal();
      this.active = true; this.options.modalChanged(true); this.focusSelected();
      this.refreshSelectedSection();
      void this.options.updatePreferences?.refresh();
    })().finally(() => { if (this.opening === task) this.opening = undefined; });
    this.opening = task;
    return task;
  }
  /** Controller must call before forwarding native close/undo/redo to documents. */
  consumeCommand(command: string): boolean {
    if (!this.active && !this.opening) return false;
    if (command === 'close') { this.close(); return true; }
    return ['undo', 'redo', 'save', 'pin'].includes(command);
  }
  close(): void {
    this.epoch++;
    const opening = this.opening;
    this.opening = undefined;
    if (!this.active && opening) {
      this.returnFocus = undefined;
      this.options.modalChanged(false);
    }
    if (this.node.open) this.node.close();
    this.finish();
  }
  private finish(): void {
    if (!this.active) return;
    this.associationRefresh?.abort();
    this.associationRefresh = undefined;
    this.active = false; this.options.modalChanged(false);
    const previous = this.returnFocus; this.returnFocus = undefined;
    const usable = previous?.isConnected && previous !== this.node.ownerDocument.body && previous !== this.node.ownerDocument.documentElement
      && !previous.closest('[inert],[hidden]') && !previous.hasAttribute('disabled') && previous.getClientRects().length;
    const target = usable ? previous : this.options.fallbackFocus();
    target?.focus({ preventScroll: true });
  }
  private focusSelected(): void {
    (this.selectedTab === 0 ? this.themes.find(input => input.checked) : this.tabs[this.selectedTab])?.focus({ preventScroll: true });
  }
  private selectTab(index: number, focus = false): void {
    const changed = this.selectedTab !== index;
    this.selectedTab = index;
    this.tabs.forEach((tab, position) => {
      const selected = position === index;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      this.panels[position].hidden = !selected;
    });
    if (focus) this.tabs[index].focus();
    if (!changed) return;
    if (index !== 1) {
      this.associationRefresh?.abort();
      this.associationRefresh = undefined;
    }
    this.refreshSelectedSection();
  }
  private refreshSelectedSection(): void {
    if (!this.active) return;
    const section = this.sections[this.selectedTab].id;
    if (section === 'file-associations') this.refreshAssociations('shown');
    if (section === 'monitored-folders') this.recentFolders?.refresh();
    if (section === 'share-with') void this.options.sharePreferences?.refresh();
  }
  private refreshAssociations(reason: 'shown' | 'window-focus'): void {
    if (!this.active || this.selectedTab !== 1 || !this.associations) return;
    this.associationRefresh?.abort();
    const refresh = new AbortController();
    this.associationRefresh = refresh;
    this.associations.refresh({ reason, signal: refresh.signal });
  }
  private refreshUpdatePreferences(): void {
    const { i18n, updatePreferences } = this.options;
    const state = updatePreferences?.snapshot();
    const saving = state?.status === 'saving';
    const reading = state?.status === 'loading';
    const failed = state?.status === 'read-failed' || state?.status === 'write-failed';
    const confirmed = state?.confirmed;
    this.autoUpdate.checked = confirmed?.autoUpdate ?? false;
    this.autoUpdate.disabled = !confirmed;
    this.autoUpdate.setAttribute('aria-disabled', String(this.autoUpdate.disabled || saving || reading));
    this.autoUpdateLabel.textContent = i18n.message('settings.autoUpdate');
    this.autoUpdateHint.textContent = i18n.message('settings.autoUpdateHint');
    this.updateConnection.value = confirmed?.connectionMode ?? 'system';
    this.updateConnection.disabled = !confirmed;
    this.updateConnection.setAttribute('aria-disabled', String(this.updateConnection.disabled || saving || reading));
    this.updateConnectionLabel.textContent = i18n.message('settings.updateConnection');
    this.updateConnectionHint.textContent = i18n.message('settings.updateConnectionHint');
    this.updateConnection.options[0].textContent = i18n.message('settings.updateConnectionSystem');
    this.updateConnection.options[1].textContent = i18n.message('settings.updateConnectionDirect');
    const statusKey = saving ? 'settings.updatePreferencesSaving' : reading ? 'settings.updatePreferencesReading'
      : state?.status === 'write-failed' ? 'settings.updatePreferencesWriteFailed'
      : state?.status === 'read-failed' ? (state.errorCode === 'UPDATE_PREFERENCES_CORRUPT' ? 'error.update_preferences_corrupt'
        : state.errorCode === 'SETTINGS_VERSION' ? 'error.settings_version' : 'settings.updatePreferencesReadFailed') : undefined;
    const status = statusKey ? i18n.message(statusKey) : '';
    if (this.updateStatus.textContent !== status) this.updateStatus.textContent = status;
    const retryFocused = this.node.ownerDocument.activeElement === this.updateRetry;
    const busy = saving || reading;
    const showRetry = failed || busy && retryFocused;
    if (!showRetry && retryFocused) this.autoUpdate.focus();
    this.updateRetry.hidden = !showRetry;
    this.updateRetry.setAttribute('aria-disabled', String(!!busy));
    this.updateRetry.textContent = i18n.message('common.retry');
  }
  private refresh(): void {
    const { i18n, settings } = this.options, state = settings.snapshot();
    const languageFailed = i18n.loadState().status === 'failed' || this.options.readerLanguageStatus?.() === 'failed';
    const languageLoading = i18n.loadState().status === 'loading' || this.options.readerLanguageStatus?.() === 'loading';
    this.node.lang = i18n.snapshot().locale; this.node.dir = i18n.snapshot().direction;
    this.title.textContent = i18n.message('settings.title'); setButtonIcon(this.closeButton, 'remove', i18n.message('common.close'));
    this.tabs.forEach((tab, index) => {
      const label = i18n.message(this.sections[index].label);
      tab.lastElementChild!.textContent = label;
      this.panelTitles[index].textContent = label;
    });
    this.tabs[0].parentElement?.setAttribute('aria-label', i18n.message('settings.title'));
    if (this.associationsUnavailable) this.associationsUnavailable.textContent = i18n.message('settings.fileAssociationsUnavailable');
    this.refreshUpdatePreferences();
    this.sharePreferencesPanel?.render();
    this.themeLabel.textContent = i18n.message('settings.theme');
    this.languageHeading.textContent = i18n.message('settings.locale');
    this.updatesHeading.textContent = i18n.message('settings.updates');
    this.localeLabel.textContent = i18n.message('settings.interfaceLanguage');
    this.themeHint.textContent = i18n.message('settings.themeHint'); this.localeHint.textContent = i18n.message('settings.localeHint');
    for (const input of this.themes) {
      input.parentElement!.lastElementChild!.textContent = i18n.message(`settings.${input.value}`);
      input.checked = input.value === state.desired.theme;
    }
    const resolved = LANGUAGE_OPTIONS.find(option => option.value === i18n.snapshot().locale)!.label;
    this.locale.options[0].textContent = i18n.message('settings.autoLocale', { language: resolved });
    this.locale.value = state.desired.locale;
    this.status.textContent = i18n.message(languageLoading ? 'settings.languageLoading' : state.status === 'saved' ? 'settings.saved' : state.status === 'pending' ? 'settings.pending' : 'settings.unsaved');
    this.status.dataset.state = languageFailed ? 'failed' : languageLoading ? 'pending' : state.status;
    const diagnostic = state.error ?? state.diagnostics.at(-1);
    this.detail.textContent = languageFailed ? i18n.message('settings.languageLoadFailed') : diagnostic ? i18n.message(diagnostic.messageKey) : ''; this.detail.hidden = !this.detail.textContent;
    this.retry.hidden = !languageFailed && (state.status === 'saved' || state.status === 'pending');
    this.retry.textContent = i18n.message(languageFailed ? 'settings.retryLanguage' : 'common.retry');
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true; this.close();
    for (const clean of this.cleanup) clean();
    try { this.recentFolders?.dispose(); this.associations?.dispose(); }
    finally { this.node.remove(); owners.delete(this.options.parent); }
  }
}
