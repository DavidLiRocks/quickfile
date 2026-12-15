import { shareText, type ShareReason } from './messages';
import { confirmation, exceedsBytes, type Confirmation, type ShareDraft, type ShareFlow, type SharePreferenceSource, type ShareResult } from './flow';
import { agentTaskLabel, type AgentQueue } from './agent-queue';

const actionLabel = { compose: 'compose', draft: 'draft', run: 'run' } as const;
const resultLabel: Readonly<Record<Exclude<ShareResult['state'], 'rejected'>, ShareReason>> = {
  unknown: 'unknown', 'compose-opened': 'composeOpened', 'draft-opened': 'draftOpened',
  accepted: 'accepted', sent: 'sent', finished: 'finished', 'execution-failed': 'executionFailed',
};

export function button(className = ''): HTMLButtonElement {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = className;
  return node;
}

export class ShareComposer {
  readonly node = document.createElement('dialog');
  private readonly title = document.createElement('h2');
  private readonly fileLabel = document.createElement('dt');
  private readonly file = document.createElement('bdi');
  private readonly fileNote = document.createElement('p');
  private readonly dirty = document.createElement('p');
  private readonly selectionLabel = document.createElement('dt');
  private readonly selectionRow = document.createElement('dd');
  private readonly selection = document.createElement('pre');
  private readonly messageLabel = document.createElement('label');
  private readonly message = document.createElement('textarea');
  private readonly status = document.createElement('p');
  private readonly reply = document.createElement('div');
  private readonly cancel = button();
  private readonly alternate = button();
  private readonly submit = button('share-confirm');
  private readonly tasks = button();
  private shown: Confirmation = {};
  private composing = false;
  private pressed?: Confirmation;
  private suspended = false;
  get isComposing(): boolean { return this.composing; }

  constructor(parent: HTMLElement, id: string, private readonly flow: ShareFlow,
    private readonly preferences: SharePreferenceSource, canConfirm: () => boolean,
    private readonly queue?: AgentQueue, showTasks?: () => void) {
    this.node.className = 'share-dialog';
    this.title.id = `${id}-title`;
    this.node.setAttribute('aria-labelledby', this.title.id);
    const files = document.createElement('dl'), fileRow = document.createElement('dd');
    this.fileNote.className = this.dirty.className = 'share-note';
    fileRow.append(this.file, this.fileNote, this.dirty);
    this.selection.tabIndex = 0;
    this.selectionRow.append(this.selection);
    files.append(this.fileLabel, fileRow, this.selectionLabel, this.selectionRow);
    this.message.id = `${id}-message`;
    this.message.dir = 'auto';
    this.messageLabel.htmlFor = this.message.id;
    this.status.className = 'share-status';
    this.status.id = `${id}-status`;
    this.status.setAttribute('role', 'status');
    this.reply.className = 'share-reply';
    this.reply.dir = 'auto';
    this.reply.tabIndex = 0;
    this.submit.setAttribute('aria-describedby', this.status.id);
    const footer = document.createElement('footer');
    footer.append(this.cancel, this.tasks, this.alternate, this.submit);
    this.tasks.onclick = () => { if (this.flow.closeDraft()) showTasks?.(); };
    this.node.append(this.title, files, this.messageLabel, this.message, this.status, this.reply, footer);
    this.cancel.onclick = () => this.flow.closeDraft();
    this.node.addEventListener('cancel', event => {
      event.preventDefault();
      if (!this.composing) this.flow.closeDraft();
    });
    this.message.addEventListener('input', () => this.update());
    this.message.addEventListener('compositionstart', () => { this.composing = true; this.update(); });
    this.message.addEventListener('compositionend', () => { this.composing = false; this.update(); });
    this.submit.addEventListener('pointerdown', () => { this.pressed = this.shown; });
    this.submit.addEventListener('pointercancel', () => { this.pressed = undefined; });
    this.submit.onclick = event => {
      const shown = event.detail ? this.pressed ?? this.shown : this.shown;
      this.pressed = undefined;
      if (!this.composing && canConfirm()) void this.flow.confirm(shown, this.message.value);
    };
    parent.append(this.node);
  }

  setSuspended(suspended: boolean): void {
    this.suspended = suspended;
    if (suspended) {
      this.pressed = undefined;
      this.composing = false;
      if (this.node.open) this.node.close();
      return;
    }
    this.update();
  }

  update(): void {
    const draft = this.flow.draft;
    if (!draft) {
      if (this.node.open) this.node.close();
      this.message.value = '';
      this.selection.textContent = '';
      this.reply.textContent = '';
      this.reply.hidden = true;
      this.composing = false;
      return;
    }
    if (this.suspended) return;
    const { context, target, stage } = draft;
    this.title.textContent = shareText('withTarget', { target: target.name });
    this.fileLabel.textContent = shareText('file');
    this.file.textContent = context.name;
    const fileOnly = target.id === 'wechat';
    this.messageLabel.hidden = this.message.hidden = fileOnly;
    const fileNote = target.group === 'message' ? 'fileAttachment' : this.queue ? 'agentCopy' : 'filePath';
    this.fileNote.textContent = shareText(fileOnly ? 'wechatFileOnly' : fileNote);
    this.dirty.hidden = !context.dirty;
    this.dirty.textContent = shareText('diskVersion');
    this.selectionLabel.hidden = this.selectionRow.hidden = context.selection === undefined;
    this.selectionLabel.textContent = shareText('selection');
    if (this.selection.textContent !== (context.selection ?? '')) this.selection.textContent = context.selection ?? '';
    this.messageLabel.textContent = shareText('message');
    this.shown = confirmation(draft, this.preferences.snapshot());
    const task = stage.state === 'queued' ? this.queue?.tasks().find(item => item.request.operationId === stage.operationId) : undefined;
    const status = task ? agentTaskLabel(task) : this.feedback(draft);
    const busy = stage.state === 'submitting' || stage.state === 'checking';
    const settled = stage.state === 'queued' || stage.state === 'result' && stage.result.state !== 'rejected';
    this.message.readOnly = busy || settled;
    this.status.textContent = status ? shareText(status) : '';
    this.status.hidden = !status;
    const reply = task?.reply ?? (stage.state === 'result' && stage.result.state === 'finished' ? stage.result.reply : undefined);
    this.reply.hidden = !reply;
    this.reply.setAttribute('role', 'region');
    this.reply.setAttribute('aria-label', shareText(task ? 'agentReply' : 'codexReply'));
    if (this.reply.textContent !== (reply ?? '')) this.reply.textContent = reply ?? '';
    this.cancel.disabled = busy;
    this.cancel.textContent = shareText(settled ? 'common.close' : 'common.cancel');
    this.tasks.hidden = stage.state !== 'queued';
    this.tasks.textContent = shareText('agentTasks');
    this.alternate.hidden = true;
    if (stage.state === 'result' && (stage.result.state === 'unknown' || stage.result.state === 'accepted')) {
      this.alternate.hidden = false;
      this.alternate.textContent = shareText('checkStatus');
      this.alternate.onclick = () => { void this.flow.checkStatus(); };
    } else if (task?.state === 'failed' || (stage.state === 'blocked' && stage.retryable) ||
               (stage.state === 'result' && stage.result.state === 'rejected' && stage.result.retryable)) {
      this.alternate.hidden = false;
      this.alternate.textContent = shareText('common.retry');
      this.alternate.onclick = () => { void this.flow.retry(); };
    } else if (this.shown.hint === 'preferencesUnavailable') {
      this.alternate.hidden = false;
      this.alternate.textContent = shareText('common.retry');
      this.alternate.onclick = () => { void this.preferences.retry(); };
    }
    this.submit.hidden = !this.shown.action;
    this.submit.disabled = this.composing || status === 'selectionTooLarge' || status === 'messageTooLarge';
    const action = this.shown.action;
    if (action) {
      const label = this.queue && action !== 'compose' ? action === 'draft' ? 'queueDraft' : 'queueRun' : actionLabel[action];
      this.submit.textContent = shareText(fileOnly ? 'wechatOpen' : label);
    }
    if (!this.node.open) {
      this.node.showModal();
      (fileOnly ? this.cancel : this.message).focus();
    }
  }

  private feedback(draft: ShareDraft): ShareReason | undefined {
    const { stage, context, target } = draft;
    switch (stage.state) {
      case 'queued': return 'queuedTask';
      case 'preparing': return 'preparing';
      case 'blocked': return stage.reason;
      case 'submitting': return 'submitting';
      case 'checking': return 'checkingStatus';
      case 'result':
        if (stage.result.state === 'rejected') return stage.result.reason;
        if (target.id === 'wechat' && stage.result.state === 'compose-opened') return 'wechatHandoff';
        if (target.id === 'codex' && stage.result.state === 'accepted') return 'codexRunning';
        return resultLabel[stage.result.state];
      case 'ready': {
        const limits = this.shown.limits;
        if (limits && context.selection !== undefined && exceedsBytes(context.selection, limits.selectionBytes)) return 'selectionTooLarge';
        if (limits && exceedsBytes(this.message.value, limits.messageBytes)) return 'messageTooLarge';
        return this.shown.hint ?? (target.id === 'codex' && this.shown.action === 'run'
          ? this.queue ? 'codexHistory' : 'codexPermissions' : undefined);
      }
    }
  }
}
