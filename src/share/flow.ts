import type { DocumentEntry } from '../domain/document';
import type { SharePreferences } from '../settings/share-preferences';
import type { ShareReason } from './messages';

export interface ShareFile {
  readonly documentId: string;
  readonly registrationId: string;
  readonly name: string;
  readonly dirty: boolean;
}
export function shareFile(entry: DocumentEntry | undefined, dirty: boolean): ShareFile | undefined {
  if (!entry?.registrationId || !entry.fileRef || entry.registrationPending || entry.fileMissing) return;
  return { documentId: entry.id, registrationId: entry.registrationId, name: entry.displayName, dirty };
}

// UI dependencies. The native adapter translates broker results into these view states.
export type ShareAction = 'compose';
export type ShareTarget = Readonly<{ id: string; name: string; reason?: ShareReason }>;
export function isFileOnlyTarget(id: string): boolean {
  return id === 'feishu' || id === 'teams' || id === 'wechat';
}

export type ShareResult =
  | Readonly<{ state: 'rejected'; reason: ShareReason; refreshPreferences?: boolean; retryable: boolean }>
  | Readonly<{ state: 'unknown' | 'compose-opened' | 'sent' }>;
export interface ShareLimits {
  readonly messageBytes: number;
}
export interface SharePlan {
  readonly actions: Readonly<Partial<Record<ShareAction, ShareLimits | ShareReason>>>;
  submit(input: Readonly<{ operationId: string; action: ShareAction; message: string }>): Promise<ShareResult>;
}
export interface SharePort {
  discover(signal: AbortSignal): Promise<Readonly<{ targets: readonly ShareTarget[]; failedIds: readonly string[] }>>;
  targetIcon?(targetId: string): Promise<string | undefined>;
  prepare(file: ShareFile, target: ShareTarget, signal: AbortSignal): Promise<SharePlan | Readonly<{ reason: ShareReason; retryable: boolean }>>;
  status(operationId: string): Promise<ShareResult>;
  openWeChatSettings?(): Promise<void>;
  weChatServiceAvailable?(): Promise<boolean>;
}
export type SharePreferenceSource = Pick<SharePreferences, 'snapshot' | 'subscribe' | 'refresh' | 'retry'>;
export interface ShareDependencies {
  readonly port: SharePort;
  readonly preferences: SharePreferenceSource;
}

type AppList = { state: 'ready' | 'partial' | 'failed'; targets: readonly ShareTarget[] };
type Discovery = { state: 'loading' } | AppList;

function sameApps(previous: AppList, next: AppList): boolean {
  return previous.state === next.state && previous.targets.length === next.targets.length &&
    previous.targets.every(({ id, name, reason }, index) => {
      const target = next.targets[index];
      return id === target.id && name === target.name && reason === target.reason;
    });
}

type FileShareState =
  | { state: 'preparing' | 'submitting' | 'checkingStatus' }
  | { state: 'settings' | 'settingsFailed' }
  | { state: 'unknown'; operationId: string }
  | { state: 'blocked'; reason: ShareReason; retryable: boolean };
export interface ShareMenu {
  readonly fileShare?: FileShareState & { targetId: string };
  readonly recheckingWeChat?: boolean;
  readonly context: ShareFile;
  readonly discovery: Discovery;
}
type DraftStage =
  | { state: 'preparing' }
  | { state: 'ready'; plan: SharePlan }
  | { state: 'submitting' | 'checking'; operationId: string; action: ShareAction }
  | { state: 'result'; operationId: string; action: ShareAction; result: ShareResult }
  | { state: 'blocked'; reason: ShareReason; retryable: boolean };
export interface ShareDraft {
  readonly context: ShareFile;
  readonly target: ShareTarget;
  readonly stage: DraftStage;
}
export interface Confirmation {
  readonly action?: ShareAction;
  readonly limits?: ShareLimits;
  readonly hint?: ShareReason;
}

export function confirmation(draft: ShareDraft): Confirmation {
  if (draft.stage.state !== 'ready') return {};
  const limits = draft.stage.plan.actions.compose;
  return typeof limits === 'object' ? { action: 'compose', limits } : { hint: limits ?? 'actionUnavailable' };
}

const encoder = new TextEncoder();
export function exceedsBytes(text: string, limit: number): boolean {
  return text.length > limit || encoder.encode(text).length > limit;
}

/** Owns the frozen draft, preflight and one operation per confirmation. */
export class ShareFlow {
  menu?: ShareMenu;
  draft?: ShareDraft;
  private cachedApps?: AppList;
  private pending?: AbortController;
  private sharingFile = false;

  constructor(private readonly dependencies: ShareDependencies, private readonly changed: () => void) {}

  async open(context: ShareFile, recheckingWeChat = false): Promise<readonly ShareTarget[] | undefined> {
    if (this.draft) return;
    this.pending?.abort();
    const job = this.pending = new AbortController();
    // Reuse only the rows. Each opening owns its file, preflight and cancellation.
    const cached = recheckingWeChat ? undefined : this.cachedApps;
    this.menu = { context: Object.freeze({ ...context }), recheckingWeChat, discovery: cached ?? { state: 'loading' } };
    this.changed();
    let fresh: readonly ShareTarget[] | undefined;
    let discovery: AppList;
    try {
      const { targets, failedIds } = await this.dependencies.port.discover(job.signal);
      fresh = targets;
      // A failed check cannot establish that a previously listed app was removed.
      const rows = [...targets];
      cached?.targets.forEach((app, index) => {
        if (failedIds.includes(app.id)) rows.splice(index, 0, app);
      });
      discovery = { state: failedIds.length ? 'partial' : 'ready', targets: rows };
    } catch {
      discovery = { state: 'failed', targets: cached?.targets ?? [] };
    }
    if (job.signal.aborted || !this.menu) return;
    if (discovery.state !== 'failed') this.cachedApps = discovery;
    if (!cached || !sameApps(cached, discovery)) {
      this.menu = { ...this.menu, discovery };
      this.changed();
    }
    // The shortcut can only act on a fresh result from this opening.
    return fresh;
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
      try { result = await port.status(operationId); }
      catch { result = { state: 'unknown' }; }
    } else {
      this.updateFileShare(target.id, { state: 'preparing' });
      let plan: Awaited<ReturnType<SharePort['prepare']>>;
      try { plan = await port.prepare(menu.context, target, job.signal); }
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
    if (result.state === 'compose-opened') this.closeMenu();
    else if (result.state === 'rejected') this.updateFileShare(target.id, { ...result, state: 'blocked' });
    else this.updateFileShare(target.id, { state: 'unknown', operationId });
  }

  async select(target: ShareTarget, canConfirm: () => boolean): Promise<void> {
    if (!this.menu || target.reason) return;
    if (isFileOnlyTarget(target.id)) return this.shareAttachment(target, canConfirm);
    this.pending?.abort();
    this.draft = { context: this.menu.context, target, stage: { state: 'preparing' } };
    this.menu = undefined;
    await this.prepare();
  }

  async retry(): Promise<void> {
    const stage = this.draft?.stage;
    if (stage?.state === 'blocked' && stage.retryable ||
        stage?.state === 'result' && stage.result.state === 'rejected' && stage.result.retryable) await this.prepare();
  }

  private async prepare(): Promise<void> {
    if (!this.draft) return;
    const { context, target } = this.draft;
    const job = this.pending = new AbortController();
    this.setStage({ state: 'preparing' });
    let stage: DraftStage;
    try {
      const reply = await this.dependencies.port.prepare(context, target, job.signal);
      stage = 'submit' in reply ? { state: 'ready', plan: reply } : { state: 'blocked', ...reply };
    } catch { stage = { state: 'blocked', reason: 'prepareFailed', retryable: true }; }
    if (!job.signal.aborted) this.setStage(stage);
  }

  async confirm(shown: Confirmation, message: string): Promise<void> {
    const draft = this.draft;
    if (!draft || draft.stage.state !== 'ready' || !shown.action) return;
    const active = confirmation(draft);
    if (!active.limits || shown.action !== active.action || exceedsBytes(message, active.limits.messageBytes)) return;
    const { plan } = draft.stage;
    const operationId = crypto.randomUUID();
    this.setStage({ state: 'submitting', operationId, action: shown.action });
    let result: ShareResult;
    try {
      result = await plan.submit({ operationId, action: shown.action, message });
    } catch { result = { state: 'unknown' }; }
    this.setStage({ state: 'result', operationId, action: shown.action, result });
    if (result.state === 'rejected' && result.refreshPreferences) void this.dependencies.preferences.refresh();
  }

  async checkStatus(): Promise<void> {
    const stage = this.draft?.stage;
    if (stage?.state !== 'result' || stage.result.state !== 'unknown') return;
    const { operationId, action } = stage;
    this.setStage({ state: 'checking', operationId, action });
    let result: ShareResult;
    try { result = await this.dependencies.port.status(operationId); }
    catch { result = stage.result; }
    this.setStage({ state: 'result', operationId, action, result });
    if (result.state === 'rejected' && result.refreshPreferences) void this.dependencies.preferences.refresh();
  }

  closeDraft(): boolean {
    if (!this.draft || this.draft.stage.state === 'submitting' || this.draft.stage.state === 'checking') return false;
    this.draft = undefined;
    this.pending?.abort();
    this.changed();
    return true;
  }

  dispose(): void {
    this.pending?.abort();
    this.cachedApps = undefined;
    this.menu = undefined;
    this.draft = undefined;
  }

  private setStage(stage: DraftStage): void {
    if (!this.draft) return;
    this.draft = { ...this.draft, stage };
    this.changed();
  }
}
