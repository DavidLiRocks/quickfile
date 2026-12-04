import type { AppSettingsV1 } from '../contracts/v03';
import { LANGUAGE_OPTIONS } from '../i18n/locale';
import type { I18nService } from '../i18n/service';
import { icon, setButtonIcon, type IconName } from '../ui/icons';
import type { SettingsService } from './service';
import './settings.css';

export interface SettingsDialogOptions {
  parent: HTMLElement;
  settings: SettingsService;
  i18n: I18nService;
  /** Adapter shows/activates the main window and awaits FullscreenCoordinator exit first. */
  beforeOpen(): Promise<void>;
  /** Adapter uses this to pause system-open drain and scope native edit commands. */
  modalChanged(open: boolean): void;
  fallbackFocus(): HTMLElement | null;
}
const owners = new WeakMap<HTMLElement, SettingsDialog>();
/** Standalone UI component; app/menu/quit wiring is owned by the startup/controller adapter. */
export class SettingsDialog {
  private readonly node: HTMLDialogElement;
  private readonly title: HTMLHeadingElement;
  private readonly themeLabel: HTMLLabelElement;
  private readonly localeLabel: HTMLLabelElement;
  private readonly themeHint: HTMLParagraphElement;
  private readonly localeHint: HTMLParagraphElement;
  private readonly theme: HTMLSelectElement;
  private readonly locale: HTMLSelectElement;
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
    this.node = make('dialog'); this.node.className = 'qf-settings'; this.node.setAttribute('aria-modal', 'true');
    const heading = make('header'); this.title = make('h2'); this.title.id = `qf-settings-${crypto.randomUUID()}`;
    this.node.setAttribute('aria-labelledby', this.title.id); this.closeButton = make('button'); this.closeButton.type = 'button';
    this.closeButton.className = 'icon-button qf-settings-close';
    this.closeButton.addEventListener('click', () => this.close()); heading.append(this.title, this.closeButton);
    this.themeLabel = make('label'); this.localeLabel = make('label'); this.theme = make('select'); this.locale = make('select');
    this.theme.id = `${this.title.id}-theme`; this.locale.id = `${this.title.id}-locale`;
    this.themeLabel.htmlFor = this.theme.id; this.localeLabel.htmlFor = this.locale.id;
    this.themeHint = make('p'); this.localeHint = make('p'); this.themeHint.id = `${this.theme.id}-hint`; this.localeHint.id = `${this.locale.id}-hint`;
    this.theme.setAttribute('aria-describedby', this.themeHint.id); this.locale.setAttribute('aria-describedby', this.localeHint.id);
    for (const value of ['auto', 'light', 'dark']) { const option = make('option'); option.value = value; this.theme.append(option); }
    const auto = make('option'); auto.value = 'auto'; this.locale.append(auto);
    for (const { value, label } of LANGUAGE_OPTIONS) { const option = make('option'); option.value = value; option.textContent = label; option.lang = value; this.locale.append(option); }
    this.theme.addEventListener('change', () => options.settings.setTheme(this.theme.value as AppSettingsV1['theme']));
    this.locale.addEventListener('change', () => options.settings.setLocale(this.locale.value as AppSettingsV1['locale']));
    this.status = make('output'); this.status.setAttribute('aria-live', 'polite'); this.detail = make('p'); this.retry = make('button'); this.retry.type = 'button';
    this.retry.className = 'qf-settings-retry';
    this.retry.addEventListener('click', () => {
      if (options.i18n.loadState().status === 'failed') void options.i18n.retry();
      if (options.settings.snapshot().status !== 'saved' && options.settings.snapshot().status !== 'pending') void options.settings.retry();
    });
    const body = make('div'); body.className = 'qf-settings-body';
    const group = (name: IconName, label: HTMLLabelElement, hint: HTMLParagraphElement, select: HTMLSelectElement) => {
      const section = make('section'); section.className = 'qf-settings-group';
      label.id = `${select.id}-label`; section.setAttribute('aria-labelledby', label.id);
      const mark = make('span'); mark.className = 'qf-settings-mark'; mark.setAttribute('aria-hidden', 'true'); mark.append(icon(name));
      const content = make('div'); content.className = 'qf-settings-field';
      const control = make('div'); control.className = 'qf-settings-select'; control.append(select, icon('right'));
      content.append(label, hint, control); section.append(mark, content); return section;
    };
    body.append(group('appearance', this.themeLabel, this.themeHint, this.theme), group('language', this.localeLabel, this.localeHint, this.locale));
    const footer = make('footer'); footer.className = 'qf-settings-footer';
    const feedback = make('div'); feedback.className = 'qf-settings-feedback'; feedback.append(this.status, this.detail);
    footer.append(feedback, this.retry); this.node.append(heading, body, footer);
    this.node.addEventListener('cancel', event => { event.preventDefault(); this.close(); });
    this.node.addEventListener('close', () => this.finish());
    this.node.addEventListener('keydown', event => {
      const mod = event.metaKey || event.ctrlKey, key = event.key.toLowerCase();
      if (event.key === 'Escape' || mod && key === 'w') { event.preventDefault(); event.stopImmediatePropagation(); this.close(); return; }
      if (mod && (key === 'z' || key === 'y')) { event.preventDefault(); event.stopImmediatePropagation(); return; }
      if (event.key !== 'Tab') return;
      const controls = [...this.node.querySelectorAll<HTMLElement>('button,select')].filter(node => !node.hidden && !node.hasAttribute('disabled'));
      const current = controls.indexOf(doc.activeElement as HTMLElement), next = (current + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
      event.preventDefault(); controls[next]?.focus();
    }, true);
    options.parent.append(this.node); owners.set(options.parent, this);
    this.cleanup = [options.settings.subscribe(() => this.refresh()), options.i18n.subscribe(() => this.refresh()), options.i18n.subscribeLoad(() => this.refresh())]; this.refresh();
  }
  get isOpen(): boolean { return this.active || !!this.opening; }
  open(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.opening) return this.opening;
    if (this.node.open) { this.theme.focus(); return Promise.resolve(); }
    const epoch = ++this.epoch;
    this.returnFocus = this.node.ownerDocument.activeElement instanceof HTMLElement ? this.node.ownerDocument.activeElement : undefined;
    this.opening = (async () => {
      await this.options.beforeOpen(); if (this.disposed || epoch !== this.epoch) return;
      this.refresh(); this.node.showModal(); this.active = true; this.options.modalChanged(true); this.theme.focus();
    })().finally(() => { this.opening = undefined; });
    return this.opening;
  }
  /** Controller must call before forwarding native close/undo/redo to documents. */
  consumeCommand(command: string): boolean {
    if (!this.active && !this.opening) return false;
    if (command === 'close') { this.close(); return true; }
    return ['undo', 'redo', 'save', 'pin'].includes(command);
  }
  close(): void { this.epoch++; if (this.node.open) this.node.close(); this.finish(); }
  private finish(): void {
    if (!this.active) return;
    this.active = false; this.options.modalChanged(false);
    const previous = this.returnFocus; this.returnFocus = undefined;
    const usable = previous?.isConnected && previous !== this.node.ownerDocument.body && previous !== this.node.ownerDocument.documentElement
      && !previous.closest('[inert],[hidden]') && !previous.hasAttribute('disabled') && previous.getClientRects().length;
    const target = usable ? previous : this.options.fallbackFocus();
    target?.focus({ preventScroll: true });
  }
  private refresh(): void {
    const { i18n, settings } = this.options, state = settings.snapshot(), loading = i18n.loadState();
    this.node.lang = i18n.snapshot().locale; this.node.dir = i18n.snapshot().direction;
    this.title.textContent = i18n.message('settings.title'); setButtonIcon(this.closeButton, 'remove', i18n.message('common.close'));
    this.themeLabel.textContent = i18n.message('settings.theme'); this.localeLabel.textContent = i18n.message('settings.locale');
    this.themeHint.textContent = i18n.message('settings.themeHint'); this.localeHint.textContent = i18n.message('settings.localeHint');
    for (const option of this.theme.options) option.textContent = i18n.message(`settings.${option.value}`);
    const resolved = LANGUAGE_OPTIONS.find(option => option.value === i18n.snapshot().locale)!.label;
    this.locale.options[0].textContent = i18n.message('settings.autoLocale', { language: resolved });
    this.theme.value = state.desired.theme; this.locale.value = state.desired.locale;
    this.status.textContent = i18n.message(loading.status === 'loading' ? 'settings.languageLoading' : state.status === 'saved' ? 'settings.saved' : state.status === 'pending' ? 'settings.pending' : 'settings.unsaved');
    this.status.dataset.state = loading.status === 'failed' ? 'failed' : loading.status === 'loading' ? 'pending' : state.status;
    const diagnostic = state.error ?? state.diagnostics.at(-1);
    this.detail.textContent = loading.status === 'failed' ? i18n.message('settings.languageLoadFailed') : diagnostic ? i18n.message(diagnostic.messageKey) : ''; this.detail.hidden = !this.detail.textContent;
    this.retry.hidden = loading.status !== 'failed' && (state.status === 'saved' || state.status === 'pending');
    this.retry.textContent = i18n.message(loading.status === 'failed' ? 'settings.retryLanguage' : 'common.retry');
  }
  dispose(): void { this.disposed = true; this.close(); for (const clean of this.cleanup) clean(); this.node.remove(); owners.delete(this.options.parent); }
}
