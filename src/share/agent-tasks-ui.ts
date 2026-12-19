import { agentTaskDone, agentTaskLabel, canCancelAgentTask, type AgentQueue, type AgentTask } from './agent-queue';
import { button } from './composer';
import { shareText, type ShareReason } from './messages';

export class AgentTasksUI {
  readonly trigger = button('agent-tasks-trigger');
  readonly dialog = document.createElement('dialog');
  private readonly title = document.createElement('h2');
  private readonly list = document.createElement('ul');
  private readonly empty = document.createElement('p');
  private readonly close = button();
  private readonly notice = document.createElement('span');
  private readonly rows = new Map<string, { task: AgentTask; node: HTMLLIElement }>();
  private renderedTitle?: string;

  constructor(toolbar: HTMLElement, overlay: HTMLElement, id: string, private readonly queue: AgentQueue) {
    this.trigger.setAttribute('aria-haspopup', 'dialog');
    this.trigger.onclick = () => this.show();
    this.notice.className = 'agent-tasks-notice';
    this.notice.setAttribute('role', 'status');
    this.dialog.className = 'share-dialog agent-tasks-dialog';
    this.title.id = id;
    this.dialog.setAttribute('aria-labelledby', id);
    this.close.onclick = () => this.hide();
    this.dialog.addEventListener('cancel', event => { event.preventDefault(); this.hide(); });
    const footer = document.createElement('footer');
    footer.append(this.close);
    this.dialog.append(this.title, this.empty, this.list, footer);
    toolbar.prepend(this.trigger);
    overlay.append(this.dialog, this.notice);
    this.render();
  }

  show(): void {
    if (this.dialog.open) return;
    this.dialog.showModal();
    this.close.focus();
  }

  hide(restoreFocus = true): boolean {
    if (!this.dialog.open) return false;
    this.dialog.close();
    if (restoreFocus && !this.trigger.hidden) this.trigger.focus({ preventScroll: true });
    return true;
  }

  dispose(): void { this.trigger.remove(); this.dialog.remove(); this.notice.remove(); }

  render(): void {
    const tasks = this.queue.tasks();
    const attention = tasks.some(task => ['blocked', 'unknown', 'save-unknown'].includes(task.state));
    const label = shareText('agentTasks');
    const localeChanged = label !== this.renderedTitle;
    this.renderedTitle = label;
    this.trigger.hidden = !tasks.length && !this.dialog.open;
    this.trigger.textContent = label;
    this.trigger.classList.toggle('needs-attention', attention);
    const notice = attention ? shareText('taskNeedsAttention') : '';
    this.trigger.title = notice;
    if (this.notice.textContent !== notice) this.notice.textContent = notice;
    this.title.textContent = label;
    this.empty.hidden = tasks.length > 0;
    this.empty.textContent = shareText('tasksEmpty');
    this.close.textContent = shareText('common.close');
    const active = document.activeElement as HTMLElement | null;
    for (const task of tasks) {
      const id = task.request.operationId;
      const row = this.rows.get(id);
      if (row?.task === task && !localeChanged) continue;
      const node = this.row(task);
      this.rows.set(id, { task, node });
      if (row) {
        const focused = row.node.contains(active);
        const action = focused ? active?.dataset.action : undefined;
        const outputOpen = row.node.querySelector('details')?.open;
        row.node.replaceWith(node);
        const output = node.querySelector('details');
        if (output && outputOpen) output.open = true;
        if (focused) {
          const replacement = [...node.querySelectorAll('button')].find(control => control.dataset.action === action && !control.disabled);
          (replacement ?? node).focus({ preventScroll: true });
        }
      } else this.list.append(node);
    }
    const ids = new Set(tasks.map(task => task.request.operationId));
    for (const [id, { node }] of this.rows) {
      if (ids.has(id)) continue;
      if (node.contains(active)) this.close.focus({ preventScroll: true });
      node.remove();
      this.rows.delete(id);
    }
  }

  private row(task: AgentTask): HTMLLIElement {
    const { request, state } = task;
    const id = request.operationId;
    const row = document.createElement('li');
    row.tabIndex = -1;
    const title = document.createElement('strong');
    const filename = document.createElement('bdi');
    filename.textContent = request.name;
    title.append(filename, ' · ', request.target.name);
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    status.textContent = shareText(agentTaskLabel(task));
    row.append(title, status);
    if (task.reply) {
      const reply = document.createElement('p');
      reply.className = 'share-reply';
      reply.textContent = task.reply;
      row.append(reply);
    }
    if (task.hasOutput && (state === 'blocked' || state === 'save-unknown')) {
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = shareText('inspectResult');
      const text = document.createElement('textarea');
      text.readOnly = true;
      text.setAttribute('aria-label', summary.textContent);
      text.value = this.queue.output(id) ?? '';
      details.append(summary, text);
      row.append(details);
    }
    const actions = document.createElement('div');
    actions.className = 'agent-task-actions';
    const add = (label: ShareReason, run: () => void) => {
      const action = button();
      action.dataset.action = label;
      action.textContent = shareText(label);
      action.disabled = !!task.checking;
      action.onclick = run;
      actions.append(action);
    };
    if (state === 'unknown' || state === 'running') add('share.checkStatus', () => { void this.queue.check(id); });
    if (task.codexThreadId) {
      const error = document.createElement('p');
      error.setAttribute('role', 'status');
      error.hidden = true;
      add('openCodexChat', () => {
        error.hidden = true;
        void this.queue.openCodexChat(id)?.catch(() => {
          error.textContent = shareText('openCodexChatFailed');
          error.hidden = false;
        });
      });
      row.append(error);
    }
    if (task.canImport) add('importResult', () => { void this.queue.importResult(id); });
    if (state === 'awaiting-result' && !task.canImport) {
      const file = document.createElement('input');
      file.type = 'file';
      file.hidden = true;
      file.onchange = () => { const selected = file.files?.[0]; if (selected) void this.queue.importDraftFile(id, selected); };
      actions.append(file);
      add('importDraftFile', () => file.click());
    }
    if (state === 'blocked' && !['sourceChanged', 'resultInvalid', 'agentTextRequired'].includes(task.reason ?? '')) {
      add('retryResult', () => { void this.queue.retryResult(id); });
    }
    if (state === 'save-unknown') {
      add('save.checkDisk', () => { void this.queue.checkSave(id); });
      add('save.cancelTransaction', () => { void this.queue.checkSave(id, true); });
    }
    if (canCancelAgentTask(task)) add(task.hasOutput ? 'discardResult' : 'cancelTask', () => this.queue.cancel(id));
    if (agentTaskDone(task)) add('dismissTask', () => this.queue.dismiss(id));
    row.append(actions);
    return row;
  }
}
