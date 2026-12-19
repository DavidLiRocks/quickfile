import type { SaveOutcome, ReplacementSave } from '../app/save-coordinator';
import type { AgentSource } from './agent-source';
import { EDITOR_LIMITS } from '../editor/buffers';
import { decodeUtf8 } from '../editor/eol';
import { exceedsBytes, type ShareFile, type SharePort, type ShareResult, type ShareTarget } from './flow';
import type { ShareReason } from './messages';

type AgentAction = 'draft' | 'run';
type AgentPort = Pick<SharePort, 'prepare' | 'status' | 'releaseAgentResult' | 'openCodexChat'> & {
  readAgentResult(resultToken: string): Promise<Uint8Array | undefined>;
};
interface AgentSourcePort {
  capture(file: ShareFile, signal: AbortSignal): Promise<AgentSource>;
  release(source: AgentSource): void;
  apply(source: AgentSource, bytes: Uint8Array, signal: AbortSignal): Promise<ReplacementSave | ShareReason>;
}
interface Request {
  readonly operationId: string;
  readonly documentId: string;
  readonly name: string;
  readonly target: ShareTarget;
  readonly action: AgentAction;
  readonly message: string;
  readonly selection?: string;
  readonly preferenceRevision?: number;
}
type TaskState = 'queued' | 'preparing' | 'submitting' | 'running' | 'unknown' | 'awaiting-result'
  | 'importing' | 'applying' | 'save-unknown' | 'blocked' | 'applied' | 'finished' | 'failed' | 'cancelled';
export interface AgentTask {
  readonly request: Request;
  readonly state: TaskState;
  readonly reason?: ShareReason;
  readonly reply?: string;
  readonly codexThreadId?: string;
  readonly canImport?: boolean;
  readonly hasOutput?: boolean;
  readonly checking?: boolean;
}
interface Job {
  task: AgentTask;
  source?: AgentSource;
  resultToken?: string;
  output?: Uint8Array;
  save?: ReplacementSave;
  timer?: ReturnType<typeof setTimeout>;
  busy: boolean;
}
const labels: Readonly<Record<AgentTask['state'], ShareReason>> = {
  queued: 'queuedTask', preparing: 'preparing', submitting: 'submitting', running: 'taskRunning',
  unknown: 'share.unknown', 'awaiting-result': 'taskAwaiting', importing: 'taskImporting',
  applying: 'taskApplying', 'save-unknown': 'saveUnknown', blocked: 'resultBlocked',
  applied: 'taskApplied', finished: 'finished', failed: 'taskFailed', cancelled: 'taskCancelled',
};

export function agentTaskLabel(task: AgentTask): ShareReason {
  if (task.checking) return 'checkingStatus';
  if (task.reason) return task.reason;
  if (task.state === 'awaiting-result' && !task.canImport) return 'taskAwaitingWithoutToken';
  return labels[task.state];
}

const terminal = new Set<TaskState>(['applied', 'finished', 'failed', 'cancelled']);

export function canCancelAgentTask(task: AgentTask): boolean {
  return ['queued', 'awaiting-result', 'blocked'].includes(task.state) && !task.checking;
}

export function agentTaskDone(task: AgentTask): boolean { return terminal.has(task.state); }

/** The broker derives documentId from the canonical registered path and reuses it on re-registration. */
export class AgentQueue {
  private readonly jobs = new Map<string, Job>();
  private readonly confirmed = new Set<string>();
  private readonly lanes = new Map<string, Job[]>();
  private readonly listeners = new Set<() => void>();
  private readonly lifetime = new AbortController();
  private paused = false;

  constructor(private readonly port: AgentPort, private readonly source: AgentSourcePort,
    private readonly currentFile: (id: string) => ShareFile | undefined,
    private readonly refreshPreferences: () => void,
    private readonly pollMs = 2000) {}

  tasks(): readonly AgentTask[] { return [...this.jobs.values()].map(job => job.task); }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  enqueue(request: Request): void {
    if (this.lifetime.signal.aborted || this.confirmed.has(request.operationId)) return;
    this.confirmed.add(request.operationId);
    const job: Job = { task: { request: Object.freeze({ ...request, target: Object.freeze({ ...request.target }) }), state: 'queued' }, busy: false };
    const lane = this.lanes.get(request.documentId) ?? [];
    this.lanes.set(request.documentId, lane);
    lane.push(job);
    this.jobs.set(request.operationId, job);
    this.changed();
    this.startHead(lane);
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (!paused) for (const lane of this.lanes.values()) this.startHead(lane);
  }

  async check(id: string): Promise<void> {
    const job = this.jobs.get(id);
    if (!job || job.busy || !['unknown', 'running'].includes(job.task.state)) return;
    clearTimeout(job.timer);
    const { action } = job.task.request;
    job.busy = true;
    this.update(job, { checking: true });
    let result: ShareResult;
    try { result = await this.port.status(id, action); }
    catch { result = { state: job.task.state === 'running' ? 'accepted' : 'unknown' }; }
    job.busy = false;
    await this.receive(job, result);
  }

  async importResult(id: string): Promise<void> {
    const job = this.jobs.get(id);
    if (job?.task.state === 'awaiting-result' && job.resultToken) await this.readResult(job);
  }

  async importDraftFile(id: string, file: File): Promise<void> {
    const job = this.jobs.get(id);
    if (job?.task.state !== 'awaiting-result' || job.resultToken) return;
    this.update(job, { state: 'importing', reason: undefined });
    try {
      if (file.size > EDITOR_LIMITS.documentBytes) throw new Error('DOCUMENT_LIMIT');
      const bytes = new Uint8Array(await file.arrayBuffer());
      decodeUtf8(bytes);
      job.output = bytes;
    } catch {
      this.update(job, { state: 'awaiting-result', reason: 'resultInvalid' });
      return;
    }
    await this.apply(job);
  }

  async retryResult(id: string): Promise<void> {
    const job = this.jobs.get(id);
    if (job?.task.state !== 'blocked') return;
    if (job.output) await this.apply(job);
    else if (job.resultToken) await this.readResult(job);
  }

  async checkSave(id: string, cancel = false): Promise<void> {
    const job = this.jobs.get(id);
    if (job?.task.state !== 'save-unknown' || !job.save || job.busy) return;
    job.busy = true;
    this.update(job, { checking: true });
    let outcome: SaveOutcome;
    try { outcome = await job.save.reconcile(cancel); }
    catch {
      job.busy = false;
      this.update(job, { checking: false });
      return;
    }
    job.busy = false;
    this.saveOutcome(job, outcome, cancel);
  }

  output(id: string): string | undefined {
    const bytes = this.jobs.get(id)?.output;
    return bytes && new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
  }

  openCodexChat(id: string): Promise<void> | undefined {
    if (this.paused || this.lifetime.signal.aborted) return undefined;
    const thread = this.jobs.get(id)?.task.codexThreadId;
    if (thread) return this.port.openCodexChat?.(thread);
  }

  cancel(id: string): void {
    const job = this.jobs.get(id);
    if (job && canCancelAgentTask(job.task)) this.finish(job, 'cancelled');
  }

  dismiss(id: string): void {
    const job = this.jobs.get(id);
    if (!job || !agentTaskDone(job.task)) return;
    this.jobs.delete(id);
    this.changed();
  }

  dispose(): void {
    this.lifetime.abort();
    for (const job of this.jobs.values()) {
      clearTimeout(job.timer);
      if (job.source && !job.save && job.task.state !== 'applying') this.source.release(job.source);
    }
    this.jobs.clear();
    this.confirmed.clear();
    this.lanes.clear();
    this.listeners.clear();
  }

  private startHead(lane: readonly Job[]): void {
    if (!this.paused && !this.lifetime.signal.aborted && lane[0]?.task.state === 'queued') void this.start(lane[0]);
  }

  private async start(job: Job): Promise<void> {
    this.update(job, { state: 'preparing' });
    const { request } = job.task, signal = this.lifetime.signal;
    const file = this.currentFile(request.documentId);
    if (!file) { this.finish(job, 'failed', 'registrationChanged'); return; }
    try {
      const plan = await this.port.prepare(file, request.target, signal);
      signal.throwIfAborted();
      if (this.paused) { this.update(job, { state: 'queued' }); return; }
      if (!('submit' in plan)) { this.finish(job, 'failed', plan.reason); return; }
      const limits = plan.actions[request.action];
      if (typeof limits !== 'object') { this.finish(job, 'failed', limits ?? 'actionUnavailable'); return; }
      if (exceedsBytes(request.message, limits.messageBytes)) { this.finish(job, 'failed', 'messageTooLarge'); return; }
      if (request.selection !== undefined && exceedsBytes(request.selection, limits.selectionBytes)) {
        this.finish(job, 'failed', 'selectionTooLarge'); return;
      }
      job.source = await this.source.capture(file, signal);
      if (signal.aborted) { this.source.release(job.source); return; }
      if (this.paused) {
        this.source.release(job.source);
        delete job.source;
        this.update(job, { state: 'queued' });
        return;
      }
      this.update(job, { state: 'submitting' });
      const { operationId, action, message, selection, preferenceRevision } = request;
      let result: ShareResult;
      try { result = await plan.submit({ operationId, action, message, selection, preferenceRevision, sourceBaseVersion: job.source.baseVersion }); }
      catch { result = { state: 'unknown' }; }
      await this.receive(job, result);
    } catch {
      if (!signal.aborted) this.finish(job, 'failed', 'prepareFailed');
    }
  }

  private async receive(job: Job, result: ShareResult): Promise<void> {
    if (this.lifetime.signal.aborted) return;
    switch (result.state) {
      case 'accepted':
        this.update(job, { state: 'running', checking: false });
        job.timer = setTimeout(() => { void this.check(job.task.request.operationId); }, this.pollMs);
        return;
      case 'rejected':
        if (result.refreshPreferences) this.refreshPreferences();
        this.finish(job, 'failed', result.reason);
        return;
      case 'execution-failed':
        this.finish(job, 'failed', 'executionFailed');
        return;
      case 'draft-opened':
        job.resultToken = result.resultToken;
        this.update(job, { state: 'awaiting-result', canImport: !!result.resultToken, checking: false });
        return;
      case 'finished':
        job.resultToken = result.resultToken;
        this.update(job, { reply: result.reply, checking: false,
          codexThreadId: job.task.request.target.id === 'codex' && this.port.openCodexChat ? result.codexThreadId : undefined });
        if (job.task.request.action === 'draft') {
          this.update(job, { state: 'awaiting-result', canImport: !!result.resultToken });
        } else if (job.resultToken) await this.readResult(job);
        else this.finish(job, 'finished');
        return;
      default:
        this.update(job, { state: 'unknown', checking: false });
    }
  }

  private async readResult(job: Job): Promise<void> {
    this.update(job, { state: 'importing', reason: undefined, canImport: false });
    try { job.output = await this.port.readAgentResult(job.resultToken!); }
    catch { this.update(job, { state: 'blocked', reason: 'resultReadFailed' }); return; }
    if (this.lifetime.signal.aborted) return;
    if (!job.output) {
      this.update(job, { state: job.task.request.action === 'draft' ? 'awaiting-result' : 'blocked', reason: 'resultNotReady', canImport: job.task.request.action === 'draft' });
      return;
    }
    await this.apply(job);
  }

  private async apply(job: Job): Promise<void> {
    if (this.lifetime.signal.aborted) return;
    if (this.paused) {
      this.update(job, { state: 'blocked', reason: 'resultBlocked', hasOutput: true });
      return;
    }
    this.update(job, { state: 'applying', reason: undefined, canImport: false, hasOutput: true });
    try {
      const save = await this.source.apply(job.source!, job.output!, this.lifetime.signal);
      if (typeof save === 'string') {
        this.update(job, { state: 'blocked', reason: save });
        return;
      }
      job.save = save;
      this.saveOutcome(job, await save.result);
    } catch { this.update(job, { state: 'blocked', reason: 'resultBlocked' }); }
    finally {
      if (this.lifetime.signal.aborted && job.source) { this.source.release(job.source); delete job.source; }
    }
  }

  private saveOutcome(job: Job, outcome: SaveOutcome, cancel = false): void {
    switch (outcome.status) {
      case 'committed': this.finish(job, 'applied'); return;
      case 'uncertain': case 'unknown': case 'pending':
        this.update(job, { state: 'save-unknown', checking: false }); return;
      case 'aborted': case 'unconfirmed':
        if (cancel) { this.finish(job, 'cancelled'); return; }
    }
    delete job.save;
    const changed = outcome.status === 'conflict' || outcome.status === 'failed' &&
      ['FILE_CHANGED', 'FILE_REPLACED', 'FILE_MISSING', 'REGISTRATION_EXPIRED', 'BASE_EXPIRED'].includes(outcome.error.code);
    this.update(job, { state: 'blocked', checking: false, reason: changed ? 'sourceChanged' : 'resultBlocked' });
  }

  private finish(job: Job, state: Extract<TaskState, 'applied' | 'finished' | 'failed' | 'cancelled'>, reason?: ShareReason): void {
    const id = job.task.request.documentId, lane = this.lanes.get(id);
    if (!lane) return;
    clearTimeout(job.timer);
    if (job.source) { this.source.release(job.source); delete job.source; }
    if (job.resultToken) void this.port.releaseAgentResult?.(job.resultToken).catch(() => {});
    delete job.resultToken;
    delete job.output;
    delete job.save;
    const head = lane[0] === job;
    lane.splice(lane.indexOf(job), 1);
    if (!lane.length) this.lanes.delete(id);
    this.update(job, { state, reason, checking: false, canImport: false, hasOutput: false });
    if (head) this.startHead(lane);
  }

  private update(job: Job, changes: Partial<AgentTask>): void {
    if (this.lifetime.signal.aborted) return;
    job.task = Object.freeze({ ...job.task, ...changes });
    this.changed();
  }

  private changed(): void {
    for (const listener of this.listeners) { try { listener(); } catch { /* Observers cannot change task state. */ } }
  }
}
