import type { BufferStore } from '../editor/buffers';
import { decodeUtf8, validText } from '../editor/eol';
import { appI18n, displayMessage, messageRef, uiText, type MessageRef } from '../i18n/app';
import type { DocumentBinding, DocumentHistoryVersion, TextNativeClient } from '../native/text-client';
import './document-history-popup.css';

const minute = 60_000, hour = 60 * minute, day = 24 * hour;

/** Share the clock and locale formatters across every row of the open menu. */
export function historyTimeFormatter(locale: string, now: number, justNow: string) {
  const relative = new Intl.RelativeTimeFormat(locale, { style: 'short' });
  const monthDay = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' });
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'short' });
  const year = new Date(now).getFullYear();
  return (savedAt: number): string => {
    const age = now - savedAt;
    if (age < minute) return justNow;
    if (age < hour) return relative.format(-Math.floor(age / minute), 'minute');
    if (age < day) return relative.format(-Math.floor(age / hour), 'hour');
    if (age < 7 * day) return relative.format(-Math.floor(age / day), 'day');
    return (new Date(savedAt).getFullYear() === year ? monthDay : date).format(savedAt);
  };
}

export interface DocumentHistoryContext {
  binding: DocumentBinding;
  client: Pick<TextNativeClient, 'listHistory' | 'readHistory'>;
  current(): boolean;
  pdf?: {
    selected: number | null;
    preview(version: number | null, signal: AbortSignal): Promise<void>;
  };
}

export class DocumentHistoryPopup {
  private readonly list = document.createElement('ul');
  private readonly currentLabel = document.createElement('span');
  private readonly status = document.createElement('p');
  private readonly confirm = document.createElement('div');
  private readonly warning = document.createElement('p');
  private readonly proceed = document.createElement('button');
  private readonly cancel = document.createElement('button');
  private readonly retry = document.createElement('button');
  private readonly lifetime = new AbortController();
  private readonly unsubscribe: () => void;
  private selection?: AbortController;
  private refreshTimer?: number;
  private rows: { version: DocumentHistoryVersion; label: HTMLElement; time: HTMLTimeElement }[] = [];
  private message?: MessageRef;

  constructor(private readonly popup: HTMLElement, private readonly buffers: BufferStore, private readonly context: DocumentHistoryContext,
    private readonly options: { reposition(): void; rejected(reason: string): MessageRef; applied(message?: MessageRef): void }) {
    this.list.className = 'rw-history-versions';
    this.addRow(null, this.currentLabel);
    this.list.addEventListener('keydown', event => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const buttons = [...this.list.querySelectorAll('button')];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
    });
    this.status.className = 'rw-history-status';
    this.status.setAttribute('role', 'status');
    this.confirm.className = 'rw-history-confirm';
    this.confirm.setAttribute('role', 'group');
    this.warning.id = `${popup.id}-draft-warning`;
    this.confirm.setAttribute('aria-labelledby', this.warning.id);
    this.confirm.hidden = this.retry.hidden = true;
    this.proceed.type = this.cancel.type = this.retry.type = 'button';
    this.confirm.append(this.warning, this.cancel, this.proceed);
    this.retry.addEventListener('click', () => { void this.load(); });
    popup.append(this.status, this.confirm, this.list, this.retry);
    this.unsubscribe = appI18n.subscribe(() => { this.relabel(); this.options.reposition(); });
    this.relabel();
    void this.load();
  }

  private selected(): number | null | undefined {
    if (this.context.pdf) return this.context.pdf.selected;
    const id = this.context.binding.documentId;
    return this.buffers.has(id) ? this.buffers.selectedHistoryVersion(id) : undefined;
  }

  private addRow(version: number | null, ...content: HTMLElement[]): void {
    const item = document.createElement('li'), button = document.createElement('button');
    button.type = 'button';
    if (version === this.selected()) button.setAttribute('aria-current', 'true');
    button.append(...content);
    button.addEventListener('click', () => { void this.preview(version, button); });
    item.append(button);
    this.list.append(item);
  }

  private relabel(): void {
    this.currentLabel.textContent = uiText('documentHistory.current');
    for (const { version, label } of this.rows) {
      label.textContent = uiText('documentHistory.version', { version: version.version });
    }
    this.refreshTimes();
    this.retry.textContent = uiText('common.retry');
    this.warning.textContent = uiText('documentHistory.draftWarning');
    this.proceed.textContent = uiText('documentHistory.previewDraft');
    this.cancel.textContent = uiText('common.cancel');
    this.status.textContent = this.message ? displayMessage(this.message) : '';
  }

  private refreshTimes(): void {
    if (!this.rows.length) return;
    const { locale } = appI18n.snapshot();
    const format = historyTimeFormatter(locale, Date.now(), uiText('documentHistory.justNow'));
    const full = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' });
    for (const { version, time } of this.rows) {
      time.textContent = format(version.savedAtMs);
      time.title = full.format(version.savedAtMs);
    }
  }

  private setStatus(message?: MessageRef): void {
    this.message = message;
    this.status.hidden = !message;
    this.status.textContent = message ? displayMessage(message) : '';
    this.options.reposition();
  }

  private async load(): Promise<void> {
    const signal = this.lifetime.signal;
    if (document.activeElement === this.retry) this.popup.focus({ preventScroll: true });
    this.retry.hidden = true;
    this.setStatus(messageRef('documentHistory.loading'));
    try {
      if (!this.context.current()) return;
      const { versions } = await this.context.client.listHistory(this.context.binding);
      if (signal.aborted || !this.context.current()) return;
      if (!Array.isArray(versions) || versions.some(value => !value || !Number.isSafeInteger(value.version) ||
        value.version < 1 || !Number.isSafeInteger(value.byteLength) || value.byteLength < 0 ||
        !Number.isSafeInteger(value.savedAtMs) || Math.abs(value.savedAtMs) > 8.64e15)) throw new Error('IPC_PAYLOAD_INVALID');
      for (const version of [...versions].sort((a, b) => b.savedAtMs - a.savedAtMs || b.version - a.version)) {
        const label = document.createElement('span'), time = document.createElement('time');
        time.dateTime = new Date(version.savedAtMs).toISOString();
        this.rows.push({ version, label, time });
        this.addRow(version.version, label, time);
      }
      this.relabel();
      if (versions.length) this.refreshTimer = window.setInterval(() => this.refreshTimes(), minute);
      this.setStatus(versions.length ? undefined : messageRef('documentHistory.empty'));
      if (document.activeElement === this.popup) {
        const target = this.selected() === null && versions.length ? 'li:nth-child(2) button' : 'button';
        this.list.querySelector<HTMLButtonElement>(target)?.focus({ preventScroll: true });
      }
    } catch {
      if (signal.aborted || !this.context.current()) return;
      this.retry.hidden = false;
      this.setStatus(messageRef('documentHistory.loadFailed'));
      if (document.activeElement === this.popup) this.retry.focus({ preventScroll: true });
    } finally {
      if (!signal.aborted) this.popup.removeAttribute('aria-busy');
    }
  }

  private async preview(version: number | null, button: HTMLButtonElement): Promise<void> {
    this.selection?.abort();
    const selection = this.selection = new AbortController();
    const signal = selection.signal;
    // Pointer activation does not focus buttons in every WebKit configuration.
    button.focus({ preventScroll: true });
    const { binding, client } = this.context, id = binding.documentId;
    const current = () => !signal.aborted && this.context.current();
    if (!current()) return;
    try {
      if (this.context.pdf) {
        if (version !== this.context.pdf.selected) {
          this.setStatus(messageRef('documentHistory.reading'));
          await this.context.pdf.preview(version, signal);
        }
        if (current()) this.options.applied();
        return;
      }
      if (!this.buffers.has(id)) return;
      if (this.buffers.isComposing(id)) { this.setStatus(this.options.rejected('COMPOSING')); return; }
      const expected = this.buffers.captureVersion(id);
      const selected = this.selected();
      if (version === selected) { this.options.applied(); return; }
      if (selected === undefined && !await this.confirmDraft(signal, button)) return;
      if (!current()) return;
      if (!this.buffers.matches(expected)) { this.setStatus(this.options.rejected('CONTENT_CHANGED')); return; }
      if (version === null) {
        const result = this.buffers.applyHistoryText(expected);
        if (result.accepted) this.options.applied();
        else this.setStatus(this.options.rejected(result.reason));
        return;
      }
      this.setStatus(messageRef('documentHistory.reading'));
      const { text } = await client.readHistory({ ...binding, version });
      if (!current()) return;
      if (typeof text !== 'string' || !validText(text)) throw new Error('IPC_PAYLOAD_INVALID');
      const limit = this.buffers.limits.documentBytes;
      const bytes = text.length <= limit ? new TextEncoder().encode(text) : undefined;
      if (!bytes || bytes.length > limit) { this.setStatus(this.options.rejected('DOCUMENT_LIMIT')); return; }
      const result = this.buffers.applyHistoryText(expected, { ...decodeUtf8(bytes), byteLength: bytes.length, version });
      if (result.accepted) this.options.applied(this.buffers.get(id).dirty
        ? messageRef('documentHistory.applied', { version }) : messageRef('documentHistory.matches'));
      else this.setStatus(this.options.rejected(result.reason));
    } catch {
      if (current()) this.setStatus(messageRef('documentHistory.readFailed'));
    }
  }

  private confirmDraft(signal: AbortSignal, trigger: HTMLButtonElement): Promise<boolean> {
    this.confirm.hidden = false;
    this.setStatus();
    this.cancel.focus({ preventScroll: true });
    return new Promise(resolve => {
      const finish = (allow: boolean) => {
        this.proceed.onclick = this.cancel.onclick = null;
        signal.removeEventListener('abort', abort);
        this.confirm.hidden = true;
        if (!signal.aborted) {
          trigger.focus({ preventScroll: true });
          this.setStatus();
        }
        resolve(allow);
      };
      const abort = () => finish(false);
      this.proceed.onclick = () => finish(true);
      this.cancel.onclick = abort;
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  dispose(): void {
    window.clearInterval(this.refreshTimer);
    this.lifetime.abort();
    this.selection?.abort();
    this.unsubscribe();
    this.popup.replaceChildren();
  }
}
