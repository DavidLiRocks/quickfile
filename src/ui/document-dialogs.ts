import { appI18n, uiText, displayMessage, type MessageRef } from '../i18n/app';
import type { DirtyDocument, LeaveDecision, LeaveIntent } from '../app/leave-coordinator';
import './reading-workspace.css';

export interface LeaveDialogRequest {
  readonly intent: LeaveIntent;
  readonly dirty: readonly DirtyDocument[];
  readonly names?: (documentId: string) => string;
  readonly saveState?: 'unknown' | 'uncertain' | 'pending';
}
export type ConflictDecision = 'reload' | 'overwrite' | 'cancel';
type LiveText = string | (() => string);
interface Choice<T extends string> { label: LiveText; value: T; dangerous?: boolean }
let dialogSequence = 0;

/** Decisions only. The caller keeps all version credentials and executes data actions. */
export class DocumentDialogs {
  private cancel?: () => void;
  private disposed = false;
  private settlement: Promise<void> = Promise.resolve();
  constructor(private readonly parent: HTMLElement = document.body) {}
  get pending(): boolean { return !!this.cancel; }
  /** Observe the current human decision without closing it or interpreting the choice. */
  whenSettled(): Promise<void> { return this.settlement; }
  leave(request: LeaveDialogRequest): Promise<LeaveDecision> {
    if (request.saveState) return this.unresolved();
    const names = request.dirty.map(item => request.names?.(item.documentId) ?? item.documentId);
    const plural = names.length > 1;
    const unresolved = request.dirty.some(item => item.unresolvedSave);
    return this.present(() => uiText(unresolved ? 'dialog.uncertainTitle' : 'dialog.dirtyTitle'),
      () => uiText(unresolved ? 'dialog.uncertainLeaveMessage' : 'dialog.dirtyMessage', { names: appI18n.list(names) }), [
      { label: () => uiText(plural ? 'dialog.saveAll' : 'dialog.saveContinue'), value: 'save' },
      { label: () => uiText(plural ? 'dialog.discardAll' : 'dialog.discard'), value: 'discard', dangerous: true }, { label: () => uiText('common.cancel'), value: 'cancel' },
    ]);
  }
  conflict(request: { readonly documentId: string; readonly displayName?: string }): Promise<ConflictDecision> {
    return this.present(() => uiText('dialog.conflictTitle'), () => uiText('dialog.conflictMessage', { name: request.displayName ?? request.documentId }), [
      { label: () => uiText('common.reload'), value: 'reload', dangerous: true }, { label: () => uiText('dialog.overwrite'), value: 'overwrite', dangerous: true }, { label: () => uiText('common.cancel'), value: 'cancel' },
    ]);
  }
  enableHtmlScripts(name: string): Promise<'enable' | 'cancel'> {
    return this.present(() => uiText('preview.enableHtmlScripts'), () => uiText('dialog.htmlScriptsMessage', { name }), [
      { label: () => uiText('preview.enableHtmlScripts'), value: 'enable' },
      { label: () => uiText('common.cancel'), value: 'cancel' },
    ]);
  }
  unresolved(request: { readonly displayName?: string; readonly message?: string | MessageRef } = {}): Promise<'cancel'> {
    return this.present(() => uiText('dialog.uncertainTitle'), () => request.message ? displayMessage(request.message) : uiText('dialog.uncertainMessage'), [{ label: () => uiText('common.cancel'), value: 'cancel' }]);
  }
  close(): void { this.cancel?.(); }
  dispose(): void { this.disposed = true; this.close(); }
  private present<T extends string>(title: LiveText, message: LiveText, choices: readonly Choice<T>[]): Promise<T | 'cancel'> {
    this.close(); if (this.disposed) return Promise.resolve('cancel');
    const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = document.createElement('dialog'); dialog.className = 'rw-dialog';
    const heading = document.createElement('h2'), description = document.createElement('p'), actions = document.createElement('div');
    const id = `rw-dialog-${++dialogSequence}`;
    const text = (value: LiveText) => typeof value === 'function' ? value() : value;
    heading.id = `${id}-title`; heading.textContent = text(title); description.id = `${id}-message`; description.textContent = text(message);
    dialog.setAttribute('aria-labelledby', heading.id); dialog.setAttribute('aria-describedby', description.id); actions.className = 'rw-dialog-actions';
    dialog.append(heading, description, actions); this.parent.append(dialog);
    const relabel = () => { heading.textContent = text(title); description.textContent = text(message); dialog.dir = appI18n.snapshot().direction;
      [...actions.querySelectorAll('button')].forEach((button, index) => { button.textContent = text(choices[index].label); }); };
    const unlocale = appI18n.subscribe(relabel);
    const decision = new Promise<T | 'cancel'>(resolve => {
      let settled = false;
      const finish = (value: T | 'cancel') => {
        if (settled) return; settled = true;
        if (this.cancel === cancel) this.cancel = undefined; unlocale();
        if (dialog.open) dialog.close(); dialog.remove();
        if (returnFocus?.isConnected && !returnFocus.closest('[inert]')) returnFocus.focus({ preventScroll: true });
        resolve(value);
      };
      const cancel = () => finish('cancel'); this.cancel = cancel;
      for (const choice of choices) {
        const button = document.createElement('button'); button.type = 'button'; button.textContent = text(choice.label);
        if (choice.dangerous) button.classList.add('rw-danger');
        if (choice.value === 'cancel') button.autofocus = true;
        button.addEventListener('click', () => finish(choice.value)); actions.append(button);
      }
      dialog.addEventListener('cancel', event => { event.preventDefault(); cancel(); });
      // A programmatic close/unknown returnValue never authorizes discard or overwrite.
      dialog.addEventListener('close', cancel);
      dialog.addEventListener('keydown', event => {
        if (event.key !== 'Tab') return;
        const buttons = [...actions.querySelectorAll('button')], first = buttons[0], last = buttons.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      });
      relabel(); try { dialog.showModal(); } catch { cancel(); }
    });
    this.settlement = decision.then(() => {});
    return decision;
  }
}
