import type { BufferStore } from '../editor/buffers';
import { decodeUtf8, validText } from '../editor/eol';
import { appI18n, displayMessage, messageRef, uiText, type MessageRef } from '../i18n/app';
import type { DocumentBinding, DocumentHistoryVersion, TextNativeClient } from '../native/text-client';
import './document-history-popup.css';

export interface DocumentHistoryContext {
  binding: DocumentBinding;
  client: Pick<TextNativeClient, 'listHistory' | 'readHistory'>;
  current(): boolean;
}

export class DocumentHistoryPopup {
  private readonly list = document.createElement('ul');
  private readonly status = document.createElement('p');
  private readonly confirm = document.createElement('div');
  private readonly warning = document.createElement('p');
  private readonly proceed = document.createElement('button');
  private readonly cancel = document.createElement('button');
  private readonly retry = document.createElement('button');
  private readonly lifetime = new AbortController();
  private readonly unsubscribe: () => void;
  private selection?: AbortController;
  private rows: { version: DocumentHistoryVersion; label: HTMLElement; time: HTMLTimeElement }[] = [];
  private message?: MessageRef;

  constructor(private readonly popup: HTMLElement, private readonly buffers: BufferStore, private readonly context: DocumentHistoryContext,
    private readonly options: { reposition(): void; rejected(reason: string): MessageRef; applied(message: MessageRef): void }) {
    this.list.className = 'rw-history-versions';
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

  private relabel(): void {
    const dates = new Intl.DateTimeFormat(appI18n.snapshot().locale, { dateStyle: 'medium', timeStyle: 'medium' });
    for (const { version, label, time } of this.rows) {
      label.textContent = uiText('documentHistory.version', { version: version.version });
      time.textContent = dates.format(version.savedAtMs);
    }
    this.retry.textContent = uiText('common.retry');
    this.warning.textContent = uiText('documentHistory.draftWarning');
    this.proceed.textContent = uiText('documentHistory.previewDraft');
    this.cancel.textContent = uiText('common.cancel');
    this.status.textContent = this.message ? displayMessage(this.message) : '';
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
        value.version < 0 || !Number.isSafeInteger(value.byteLength) || value.byteLength < 0 ||
        !Number.isSafeInteger(value.savedAtMs) || Math.abs(value.savedAtMs) > 8.64e15)) throw new Error('IPC_PAYLOAD_INVALID');
      for (const version of [...versions].sort((a, b) => b.savedAtMs - a.savedAtMs || b.version - a.version)) {
        const item = document.createElement('li'), button = document.createElement('button');
        const label = document.createElement('span'), time = document.createElement('time');
        time.dateTime = new Date(version.savedAtMs).toISOString();
        button.type = 'button';
        button.append(label, time);
        button.addEventListener('click', () => { void this.preview(version.version, button); });
        this.rows.push({ version, label, time });
        item.append(button);
        this.list.append(item);
      }
      this.relabel();
      this.setStatus(versions.length ? undefined : messageRef('documentHistory.empty'));
      if (document.activeElement === this.popup) this.list.querySelector('button')?.focus({ preventScroll: true });
    } catch {
      if (signal.aborted || !this.context.current()) return;
      this.retry.hidden = false;
      this.setStatus(messageRef('documentHistory.loadFailed'));
      if (document.activeElement === this.popup) this.retry.focus({ preventScroll: true });
    } finally {
      if (!signal.aborted) this.popup.removeAttribute('aria-busy');
    }
  }

  private async preview(version: number, button: HTMLButtonElement): Promise<void> {
    this.selection?.abort();
    const selection = this.selection = new AbortController();
    const signal = selection.signal;
    // Pointer activation does not focus buttons in every WebKit configuration.
    button.focus({ preventScroll: true });
    const { binding, client } = this.context, id = binding.documentId;
    const current = () => !signal.aborted && this.context.current();
    if (!current() || !this.buffers.has(id)) return;
    if (this.buffers.isComposing(id)) { this.setStatus(this.options.rejected('COMPOSING')); return; }
    const expected = this.buffers.captureVersion(id);
    try {
      if (this.buffers.get(id).dirty && !await this.confirmDraft(signal, button)) return;
      if (!current()) return;
      if (!this.buffers.matches(expected)) { this.setStatus(this.options.rejected('CONTENT_CHANGED')); return; }
      this.setStatus(messageRef('documentHistory.reading'));
      const { text } = await client.readHistory({ ...binding, version });
      if (!current()) return;
      if (typeof text !== 'string' || !validText(text)) throw new Error('IPC_PAYLOAD_INVALID');
      const limit = this.buffers.limits.documentBytes;
      const bytes = text.length <= limit ? new TextEncoder().encode(text) : undefined;
      if (!bytes || bytes.length > limit) { this.setStatus(this.options.rejected('DOCUMENT_LIMIT')); return; }
      const result = this.buffers.applyHistoryText(expected, { ...decodeUtf8(bytes), byteLength: bytes.length });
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
    this.lifetime.abort();
    this.selection?.abort();
    this.unsubscribe();
    this.popup.replaceChildren();
  }
}
