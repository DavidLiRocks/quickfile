import type { DocumentEntry } from '../domain/document';
import type { SharePreferences } from '../settings/share-preferences';
import type { ShareReason } from './messages';
import type { AgentQueue } from './agent-queue';

export interface ShareFile {
  readonly documentId: string;
  readonly registrationId: string;
  readonly name: string;
  readonly dirty: boolean;
  readonly kind?: DocumentEntry['kind'];
}
export interface ShareContext extends ShareFile {
  readonly selection?: string;
}

export function shareFile(entry: DocumentEntry | undefined, dirty: boolean): ShareFile | undefined {
  if (!entry?.registrationId || !entry.fileRef || entry.registrationPending || entry.fileMissing) return;
  return { documentId: entry.id, registrationId: entry.registrationId, name: entry.displayName, dirty, kind: entry.kind };
}

// UI dependencies. The native adapter translates broker results into these view states.
export type ShareAction = 'compose' | 'draft' | 'run';
export type ShareTarget = Readonly<{ id: string; name: string; group: 'message' | 'agents'; reason?: ShareReason }>;
export function isFileOnlyTarget(id: string): boolean {
  return id === 'feishu' || id === 'teams' || id === 'wechat';
}

export type ShareResult =
  | Readonly<{ state: 'rejected'; reason: ShareReason; refreshPreferences?: boolean; retryable: boolean }>
  | Readonly<{ state: 'finished'; reply?: string; resultToken?: string; codexThreadId?: string }>
  | Readonly<{ state: 'draft-opened'; resultToken?: string }>
  | Readonly<{ state: 'unknown' | 'attachment-pending' | 'compose-opened' | 'accepted' | 'sent' | 'execution-failed' }>;
export interface ShareLimits {
  readonly messageBytes: number;
  readonly selectionBytes: number;
}
export interface SharePlan {
  readonly actions: Readonly<Partial<Record<ShareAction, ShareLimits | ShareReason>>>;
  submit(input: Readonly<{ operationId: string; action: ShareAction; message: string; selection?: string; preferenceRevision?: number; sourceBaseVersion?: string }>): Promise<ShareResult>;
}
export interface SharePort {
  discover(signal: AbortSignal): Promise<Readonly<{ targets: readonly ShareTarget[]; partial: boolean }>>;
  targetIcon?(targetId: string): Promise<string | undefined>;
  prepare(file: ShareFile, target: ShareTarget, signal: AbortSignal): Promise<SharePlan | Readonly<{ reason: ShareReason; retryable: boolean }>>;
  status(operationId: string, action: ShareAction): Promise<ShareResult>;
  readAgentResult?(resultToken: string): Promise<Uint8Array | undefined>;
  releaseAgentResult?(resultToken: string): Promise<void>;
  openWeChatSettings?(): Promise<void>;
  weChatServiceAvailable?(): Promise<boolean>;
  openCodexChat?(threadId: string): Promise<void>;
}
export type SharePreferenceSource = Pick<SharePreferences, 'snapshot' | 'subscribe' | 'refresh' | 'retry'>;
export interface ShareDependencies {
  readonly port: SharePort;
  readonly preferences: SharePreferenceSource;
}

type Discovery =
  | { state: 'loading' | 'failed' }
  | { state: 'ready'; targets: readonly ShareTarget[]; partial: boolean };
type FileShareState =
  | { state: 'preparing' | 'submitting' | 'checkingStatus' }
  | { state: 'settings' | 'settingsFailed' }
  | { state: 'unknown'; operationId: string }
  | { state: 'blocked'; reason: ShareReason; retryable: boolean };
export interface ShareMenu {
  readonly fileShare?: FileShareState & { targetId: string };
  readonly recheckingWeChat?: boolean;
  readonly context: ShareContext;
  readonly discovery: Discovery;
}
type DraftStage =
  | { state: 'preparing' }
  | { state: 'ready'; plan: SharePlan }
  | { state: 'queued'; operationId: string }
  | { state: 'submitting' | 'checking'; operationId: string; action: ShareAction }
  | { state: 'result'; operationId: string; action: ShareAction; result: ShareResult }
  | { state: 'blocked'; reason: ShareReason; retryable: boolean };
export interface ShareDraft {
  readonly context: ShareContext;
  readonly target: ShareTarget;
  readonly stage: DraftStage;
}
export interface Confirmation {
  readonly action?: ShareAction;
  readonly limits?: ShareLimits;
  readonly preferenceRevision?: number;
  readonly hint?: ShareReason;
}

export function confirmation(draft: ShareDraft, preference: ReturnType<SharePreferenceSource['snapshot']>): Confirmation {
  if (draft.stage.state !== 'ready') return {};
  const actions = draft.stage.plan.actions;
  const offer = (action: ShareAction, hint?: ShareReason, preferenceRevision?: number): Confirmation => {
    const limits = actions[action];
    return typeof limits === 'object' ? { action, limits, hint, preferenceRevision } : { hint: limits ?? 'actionUnavailable' };
  };
  if (draft.target.group === 'message') return offer('compose');
  if (preference.executeImmediately === false) return offer('draft');
  if (preference.executeImmediately === true && typeof actions.run !== 'object' && typeof actions.draft === 'object') {
    const runReason = actions.run ?? 'draftOnly';
    return offer('draft', runReason === 'targetUnsupported' ? 'draftOnly' : runReason);
  }
  if (preference.runRevision !== undefined) return offer('run', undefined, preference.runRevision);
  if (preference.status === 'idle' || preference.status === 'loading' || preference.status === 'saving') return { hint: 'preferencesPending' };
  return { hint: 'preferencesUnavailable' };
}

const encoder = new TextEncoder();
export function exceedsBytes(text: string, limit: number): boolean {
  return text.length > limit || encoder.encode(text).length > limit;
}

/** Owns the frozen draft, preflight and one operation per confirmation. */
export class ShareFlow {
  menu?: ShareMenu;
  draft?: ShareDraft;
  private pending?: AbortController;
  private statusTimer?: ReturnType<typeof setTimeout>;
  private checkInFlight = false;
  private sharingFile = false;

  constructor(private readonly dependencies: ShareDependencies, private readonly changed: () => void, private readonly queue?: AgentQueue) {}

  async open(context: ShareContext, recheckingWeChat = false): Promise<void> {
    if (this.draft) return;
    this.pending?.abort();
    const job = this.pending = new AbortController();
    this.menu = { context: Object.freeze({ ...context }), recheckingWeChat, discovery: { state: 'loading' } };
    this.changed();
    let discovery: Discovery;
    try { discovery = { state: 'ready', ...await this.dependencies.port.discover(job.signal) }; }
    catch { discovery = { state: 'failed' }; }
    if (job.signal.aborted || !this.menu) return;
    this.menu = { ...this.menu, discovery };
    this.changed();
  }

  closeMenu(): void {
    if (!this.menu) return;
    this.pending?.abort();
    this.menu = undefined;
    this.changed();
  }

  // Keep file-only actions and recovery in the originating menu. Never
  // reuse an operation ID when the user chooses a different application.
  private updateFileShare(targetId: string, state: FileShareState): void {
    if (!this.menu) return;
    this.menu = { ...this.menu, fileShare: { targetId, ...state } };
    this.changed();
  }

  async openWeChatSettings(): Promise<void> {
    if (!this.menu) return;
    this.pending?.abort();
    const job = this.pending = new AbortController();
    this.updateFileShare('wechat', { state: 'settings' });
    const { port } = this.dependencies;
    const { context } = this.menu;
    try {
      if (!port.openWeChatSettings) {
        this.updateFileShare('wechat', { state: 'settingsFailed' });
        return;
      }
      await port.openWeChatSettings();
    } catch {
      if (!job.signal.aborted) this.updateFileShare('wechat', { state: 'settingsFailed' });
      return;
    }
    // WKWebView may keep focus while Settings is open. Watch only the
    // named service for up to two minutes. Never stage a file on return.
    const probe = port.weChatServiceAvailable?.bind(port);
    if (job.signal.aborted || !probe) return;
    const expires = Date.now() + 120_000;
    const check = async () => {
      if (job.signal.aborted || Date.now() >= expires) return;
      const available = await probe().catch(() => false);
      if (job.signal.aborted) return;
      if (available) void this.open(context, true);
      else timer = setTimeout(check, 1500);
    };
    let timer = setTimeout(check, 1500);
    job.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  }

  private async shareAttachment(target: ShareTarget, canConfirm: () => boolean): Promise<void> {
    const menu = this.menu;
    if (!menu || !canConfirm()) return;
    if (this.sharingFile) {
      if (menu.fileShare?.state !== 'submitting') this.updateFileShare(target.id, { state: 'blocked', reason: 'shareBusy', retryable: true });
      return;
    }
    this.pending?.abort();
    const job = this.pending = new AbortController();
    const { port } = this.dependencies;
    const previous = menu.fileShare?.targetId === target.id ? menu.fileShare : undefined;
    const operationId = previous?.state === 'unknown' ? previous.operationId : crypto.randomUUID();
    let result: ShareResult;
    if (previous?.state === 'unknown') {
      this.updateFileShare(target.id, { state: 'checkingStatus' });
      try { result = await port.status(operationId, 'compose'); }
      catch { result = { state: 'unknown' }; }
    } else {
      this.updateFileShare(target.id, { state: 'preparing' });
      const { documentId, registrationId, name, dirty, kind } = menu.context;
      let plan: Awaited<ReturnType<SharePort['prepare']>>;
      try { plan = await port.prepare({ documentId, registrationId, name, dirty, kind }, target, job.signal); }
      catch { plan = { reason: 'prepareFailed', retryable: true }; }
      if (job.signal.aborted) return;
      if (!canConfirm()) { this.closeMenu(); return; }
      if (!('submit' in plan)) {
        this.updateFileShare(target.id, { state: 'blocked', reason: plan.reason, retryable: plan.retryable });
        return;
      }
      const support = plan.actions.compose;
      if (typeof support !== 'object') {
        this.updateFileShare(target.id, { state: 'blocked', reason: support ?? 'actionUnavailable', retryable: true });
        return;
      }
      this.sharingFile = true;
      this.updateFileShare(target.id, { state: 'submitting' });
      try { result = await plan.submit({ operationId, action: 'compose', message: '' }); }
      catch { result = { state: 'unknown' }; }
      finally { this.sharingFile = false; }
    }
    if (job.signal.aborted) return;
    if (result.state === 'compose-opened' || result.state === 'attachment-pending') this.closeMenu();
    else if (result.state === 'rejected') this.updateFileShare(target.id, { ...result, state: 'blocked' });
    else this.updateFileShare(target.id, { state: 'unknown', operationId });
  }

  async select(target: ShareTarget, canConfirm: () => boolean): Promise<void> {
    if (!this.menu || target.reason) return;
    if (isFileOnlyTarget(target.id)) return this.shareAttachment(target, canConfirm);
    this.pending?.abort();
    this.draft = { context: this.menu.context, target, stage: { state: 'preparing' } };
    this.menu = undefined;
    if (target.group === 'agents' && this.dependencies.preferences.snapshot().status === 'idle') {
      void this.dependencies.preferences.refresh();
    }
    await this.prepare();
  }

  async retry(): Promise<void> {
    const stage = this.draft?.stage;
    if (stage?.state === 'blocked' && stage.retryable ||
        stage?.state === 'result' && stage.result.state === 'rejected' && stage.result.retryable ||
        stage?.state === 'queued' && this.queue?.tasks().find(task => task.request.operationId === stage.operationId)?.state === 'failed') await this.prepare();
  }

  private async prepare(): Promise<void> {
    if (!this.draft) return;
    const { context: { documentId, registrationId, name, dirty, kind }, target } = this.draft;
    const job = this.pending = new AbortController();
    this.setStage({ state: 'preparing' });
    let stage: DraftStage;
    try {
      const reply = await this.dependencies.port.prepare({ documentId, registrationId, name, dirty, kind }, target, job.signal);
      stage = 'submit' in reply ? { state: 'ready', plan: reply } : { state: 'blocked', ...reply };
    } catch { stage = { state: 'blocked', reason: 'prepareFailed', retryable: true }; }
    if (!job.signal.aborted) this.setStage(stage);
  }

  async confirm(shown: Confirmation, message: string): Promise<void> {
    const draft = this.draft;
    if (!draft || draft.stage.state !== 'ready' || !shown.action) return;
    const active = confirmation(draft, this.dependencies.preferences.snapshot());
    if (!active.limits || shown.action !== active.action || shown.preferenceRevision !== active.preferenceRevision) { this.changed(); return; }
    const { selection } = draft.context;
    const { plan } = draft.stage;
    if (exceedsBytes(message, active.limits.messageBytes) || (selection !== undefined && exceedsBytes(selection, active.limits.selectionBytes))) return;
    const operationId = crypto.randomUUID();
    if (this.queue && draft.target.group === 'agents' && shown.action !== 'compose') {
      this.setStage({ state: 'queued', operationId });
      const { documentId, name } = draft.context;
      this.queue.enqueue({ operationId, documentId, name, target: draft.target, action: shown.action,
        message, selection, preferenceRevision: shown.preferenceRevision });
      return;
    }
    this.setStage({ state: 'submitting', operationId, action: shown.action });
    let result: ShareResult;
    try {
      result = await plan.submit({ operationId, action: shown.action, message,
        ...(selection === undefined ? {} : { selection }),
        ...(shown.preferenceRevision === undefined ? {} : { preferenceRevision: shown.preferenceRevision }) });
    } catch { result = { state: 'unknown' }; }
    this.setStage({ state: 'result', operationId, action: shown.action, result });
    if (draft.target.id === 'codex' && shown.action === 'run') this.scheduleStatus();
    if (result.state === 'rejected' && result.refreshPreferences) void this.dependencies.preferences.refresh();
  }

  async checkStatus(automatic = false): Promise<void> {
    const stage = this.draft?.stage;
    if (this.checkInFlight || stage?.state !== 'result' || !['unknown', 'accepted'].includes(stage.result.state)) return;
    const { operationId, action } = stage;
    const isCodexRun = this.draft?.target.id === 'codex' && action === 'run';
    this.checkInFlight = true;
    this.clearStatusTimer();
    const checking = automatic ? stage : { state: 'checking' as const, operationId, action };
    if (!automatic) this.setStage(checking);
    let result: ShareResult;
    try { result = await this.dependencies.port.status(operationId, action); }
    catch { result = stage.result; }
    this.checkInFlight = false;
    if (this.draft?.stage !== checking) {
      if (isCodexRun) this.scheduleStatus();
      return;
    }
    if (!automatic || result.state !== stage.result.state) this.setStage({ state: 'result', operationId, action, result });
    if (isCodexRun) this.scheduleStatus();
    if (result.state === 'rejected' && result.refreshPreferences) void this.dependencies.preferences.refresh();
  }

  private scheduleStatus(): void {
    this.clearStatusTimer();
    const draft = this.draft;
    if (draft?.target.id !== 'codex' || draft.stage.state !== 'result' || draft.stage.action !== 'run'
        || draft.stage.result.state !== 'accepted') return;
    this.statusTimer = setTimeout(() => { void this.checkStatus(true); }, 2000);
  }

  private clearStatusTimer(): void {
    clearTimeout(this.statusTimer);
    this.statusTimer = undefined;
  }

  closeDraft(): boolean {
    if (!this.draft || this.draft.stage.state === 'submitting' || this.draft.stage.state === 'checking') return false;
    this.draft = undefined;
    this.clearStatusTimer();
    this.pending?.abort();
    this.changed();
    return true;
  }

  dispose(): void {
    this.pending?.abort();
    this.clearStatusTimer();
    this.menu = undefined;
    this.draft = undefined;
  }

  private setStage(stage: DraftStage): void {
    if (!this.draft) return;
    this.draft = { ...this.draft, stage };
    this.changed();
  }
}
