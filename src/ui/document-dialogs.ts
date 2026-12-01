import type { DirtyDocument, LeaveDecision, LeaveIntent } from '../app/leave-coordinator';
import './reading-workspace.css';

export interface LeaveDialogRequest {
  readonly intent: LeaveIntent;
  readonly dirty: readonly DirtyDocument[];
  readonly names?: (documentId: string) => string;
  readonly saveState?: 'unknown' | 'uncertain' | 'pending';
}
export type ConflictDecision = 'reload' | 'overwrite' | 'cancel';
interface Choice<T extends string> { label: string; value: T; dangerous?: boolean }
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
    if (request.saveState) return this.unresolved({ message: '保存结果尚未确定。请先核对保存结果，再继续此操作。' });
    const names = request.dirty.map(item => request.names?.(item.documentId) ?? item.documentId);
    const plural = names.length > 1;
    const action = request.intent.kind === 'reload' ? '重新加载' : request.intent.kind === 'remove' || request.intent.kind === 'reselect-merge' ? '移除' : '关闭';
    return this.present('保留未保存的修改？', `${names.join('、')} 有未保存的修改。${action}前请选择如何处理。`, [
      { label: plural ? '全部保存并继续' : '保存并继续', value: 'save' },
      { label: plural ? '放弃全部修改' : '放弃修改', value: 'discard', dangerous: true }, { label: '取消', value: 'cancel' },
    ]);
  }
  conflict(request: { readonly documentId: string; readonly displayName?: string }): Promise<ConflictDecision> {
    return this.present('磁盘文件已变化', `${request.displayName ?? request.documentId} 在外部发生了变化。重新加载将丢弃当前修改；覆盖将用当前源文替换磁盘版本。`, [
      { label: '重新加载', value: 'reload', dangerous: true }, { label: '覆盖磁盘文件', value: 'overwrite', dangerous: true }, { label: '取消', value: 'cancel' },
    ]);
  }
  unresolved(request: { readonly displayName?: string; readonly message?: string } = {}): Promise<'cancel'> {
    return this.present('保存结果尚未确定', request.message ?? `${request.displayName ?? '文件'}的保存结果尚未确认。请先核对结果，再继续。`, [{ label: '取消', value: 'cancel' }]);
  }
  close(): void { this.cancel?.(); }
  dispose(): void { this.disposed = true; this.close(); }
  private present<T extends string>(title: string, message: string, choices: readonly Choice<T>[]): Promise<T | 'cancel'> {
    this.close(); if (this.disposed) return Promise.resolve('cancel');
    const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = document.createElement('dialog'); dialog.className = 'rw-dialog';
    const heading = document.createElement('h2'), description = document.createElement('p'), actions = document.createElement('div');
    const id = `rw-dialog-${++dialogSequence}`;
    heading.id = `${id}-title`; heading.textContent = title; description.id = `${id}-message`; description.textContent = message;
    dialog.setAttribute('aria-labelledby', heading.id); dialog.setAttribute('aria-describedby', description.id); actions.className = 'rw-dialog-actions';
    dialog.append(heading, description, actions); this.parent.append(dialog);
    const decision = new Promise<T | 'cancel'>(resolve => {
      let settled = false;
      const finish = (value: T | 'cancel') => {
        if (settled) return; settled = true;
        if (this.cancel === cancel) this.cancel = undefined;
        if (dialog.open) dialog.close(); dialog.remove();
        if (returnFocus?.isConnected && !returnFocus.closest('[inert]')) returnFocus.focus({ preventScroll: true });
        resolve(value);
      };
      const cancel = () => finish('cancel'); this.cancel = cancel;
      for (const choice of choices) {
        const button = document.createElement('button'); button.type = 'button'; button.textContent = choice.label;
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
      try { dialog.showModal(); } catch { cancel(); }
    });
    this.settlement = decision.then(() => {});
    return decision;
  }
}
