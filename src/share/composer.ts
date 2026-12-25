import { shareText, type ShareReason } from './messages';
import { confirmation, exceedsBytes, type Confirmation, type ShareDraft, type ShareFlow, type ShareResult } from './flow';

const resultLabel: Readonly<Record<Exclude<ShareResult['state'], 'rejected'>, ShareReason>> = {
  unknown: 'share.unknown', 'compose-opened': 'composeOpened', sent: 'sent',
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
  private readonly messageLabel = document.createElement('label');
  private readonly message = document.createElement('textarea');
  private readonly status = document.createElement('p');
  private readonly cancel = button();
  private readonly alternate = button();
  private readonly submit = button('share-confirm');
  private shown: Confirmation = {};
  private composing = false;
  private pressed?: Confirmation;
  private suspended = false;
  get isComposing(): boolean { return this.composing; }

  constructor(parent: HTMLElement, id: string, private readonly flow: ShareFlow,
    canConfirm: () => boolean) {
    this.node.className = 'share-dialog';
    this.title.id = `${id}-title`;
    this.node.setAttribute('aria-labelledby', this.title.id);
    const files = document.createElement('dl'), fileRow = document.createElement('dd');
    this.fileNote.className = this.dirty.className = 'share-note';
    fileRow.append(this.file, this.fileNote, this.dirty);
    files.append(this.fileLabel, fileRow);
    this.message.id = `${id}-message`;
    this.message.dir = 'auto';
    this.messageLabel.htmlFor = this.message.id;
    this.status.className = 'share-status';
    this.status.id = `${id}-status`;
    this.status.setAttribute('role', 'status');
    this.submit.setAttribute('aria-describedby', this.status.id);
    const footer = document.createElement('footer');
    footer.append(this.cancel, this.alternate, this.submit);
    this.node.append(this.title, files, this.messageLabel, this.message, this.status, footer);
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
      this.composing = false;
      return;
    }
    if (this.suspended) return;
    const { context, target, stage } = draft;
    this.title.textContent = shareText('share.withTarget', { target: target.name });
    this.fileLabel.textContent = shareText('share.file');
    this.file.textContent = context.name;
    this.fileNote.textContent = shareText('fileAttachment');
    this.dirty.hidden = !context.dirty;
    this.dirty.textContent = shareText('share.diskVersion');
    this.messageLabel.textContent = shareText('share.message');
    this.shown = confirmation(draft);
    const status = this.feedback(draft);
    const busy = stage.state === 'submitting' || stage.state === 'checking';
    const settled = stage.state === 'result' && stage.result.state !== 'rejected';
    this.message.readOnly = busy || settled;
    this.status.textContent = status ? shareText(status) : '';
    this.status.hidden = !status;
    this.cancel.disabled = busy;
    this.cancel.textContent = shareText(settled ? 'common.close' : 'common.cancel');
    this.alternate.hidden = true;
    if (stage.state === 'result' && stage.result.state === 'unknown') {
      this.alternate.hidden = false;
      this.alternate.textContent = shareText('share.checkStatus');
      this.alternate.onclick = () => { void this.flow.checkStatus(); };
    } else if ((stage.state === 'blocked' && stage.retryable) ||
               (stage.state === 'result' && stage.result.state === 'rejected' && stage.result.retryable)) {
      this.alternate.hidden = false;
      this.alternate.textContent = shareText('common.retry');
      this.alternate.onclick = () => { void this.flow.retry(); };
    }
    this.submit.hidden = !this.shown.action;
    this.submit.disabled = this.composing || status === 'messageTooLarge';
    this.submit.textContent = shareText('share.compose');
    if (!this.node.open) { this.node.showModal(); this.message.focus(); }
  }

  private feedback(draft: ShareDraft): ShareReason | undefined {
    const { stage } = draft;
    switch (stage.state) {
      case 'preparing': return 'preparing';
      case 'blocked': return stage.reason;
      case 'submitting': return 'submitting';
      case 'checking': return 'checkingStatus';
      case 'result':
        if (stage.result.state === 'rejected') return stage.result.reason;
        return resultLabel[stage.result.state];
      case 'ready': {
        const limits = this.shown.limits;
        if (limits && exceedsBytes(this.message.value, limits.messageBytes)) return 'messageTooLarge';
        return this.shown.hint;
      }
    }
  }
}
