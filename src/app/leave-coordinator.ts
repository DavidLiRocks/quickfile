import { BufferStore, type BufferVersion, type DiskBufferInput, type LifecycleOperation, type PreparedBuffer } from '../editor/buffers';
import { saveResultPending } from './save-coordinator';
export { protectDocument, reselectDocument } from './document-lifecycle';

export type LeaveKind = 'remove' | 'reload' | 'quit' | 'close-window' | 'reselect-merge';
export interface LeaveIntent { readonly intentId: string; readonly kind: LeaveKind; readonly targetDocumentIds: readonly string[] }
export interface DirtyDocument {
  readonly documentId: string;
  readonly revision: number;
  readonly byteLength: number;
  readonly version: BufferVersion;
  readonly unresolvedSave?: boolean;
}
export type LeaveDecision = 'save' | 'discard' | 'cancel';
export interface LeaveSaveResult { readonly status: string; readonly documentId: string }
export interface LeaveSaveBoundary {
  /** Wait for an existing job / reconcile an uncertain job; null means no job. Never starts a new save. */
  reconcile(documentId: string): Promise<LeaveSaveResult | null>;
  save(documentId: string): Promise<LeaveSaveResult>;
  end(documentId: string): Promise<LeaveSaveResult | null>;
}
export type LeaveResult =
  | { readonly status: 'completed' | 'cancelled' | 'busy'; readonly intentId: string }
  | { readonly status: 'blocked'; readonly intentId: string; readonly reason: string; readonly documentId?: string; readonly cause?: unknown };
interface PreparedReload { input: DiskBufferInput; prepared: PreparedBuffer; version: BufferVersion }
interface Options {
  buffers: BufferStore;
  saves: LeaveSaveBoundary;
  decide(request: { intent: LeaveIntent; dirty: readonly DirtyDocument[] }): Promise<LeaveDecision>;
  prepareReload?(documentId: string): Promise<DiskBufferInput>;
  /** Release a newly retained disk baseline that was not adopted. Must not release the old buffer baseline. */
  releasePrepared?(input: DiskBufferInput): void;
  onReplaced?(previous: BufferVersion, input: DiskBufferInput): void;
  onClosed?(previous: BufferVersion): void;
  /** Reversible preparation, e.g. build/flush the intended session. All versions are rechecked afterwards. */
  beforeCommit?(intent: LeaveIntent): Promise<void>;
  /** Synchronous final handoff; return true after accepting the domain/native close transition. */
  commit(intent: LeaveIntent): true;
  /** Native exit still needs to accept this exact versioned discard plan. */
  deferExit?(finish: () => void): void;
  onStopped?(intent: LeaveIntent, result: LeaveResult): void;
}

/** No UI or disk access. No ordinary activation path belongs here. */
export class LeaveCoordinator {
  private active?: { intent: LeaveIntent; task: Promise<LeaveResult> };
  constructor(private readonly options: Options) {}
  get isBusy(): boolean { return !!this.active; }
  /** The external reload path reuses the same save/uncertain and explicit draft
   * decision boundary, then hands the exact version token to TextSession CAS. */
  async confirmReloadDiscard(documentId: string): Promise<BufferVersion | null> {
    if (this.active) return null;
    const buffers = this.options.buffers;
    for (;;) {
      const outcome = await this.options.saves.reconcile(documentId);
      if (outcome && (outcome.documentId !== documentId || outcome.status === 'failed'
        || outcome.status === 'aborted' || outcome.status === 'conflict')) return null;
      if (!buffers.has(documentId) || buffers.isComposing(documentId)) return null;
      const unresolvedSave = !!outcome && saveResultPending(outcome.status) && buffers.hasPendingSave(documentId);
      if (buffers.hasPendingSave(documentId) && !unresolvedSave) return null;
      const version = buffers.captureVersion(documentId);
      if (!buffers.get(documentId).dirty && !unresolvedSave) return version;
      const intent: LeaveIntent = { intentId: crypto.randomUUID(), kind: 'reload', targetDocumentIds: [documentId] };
      const decision = await this.options.decide({ intent, dirty: [{ documentId, revision: version.revision, byteLength: buffers.get(documentId).byteLength, version, unresolvedSave }] });
      if (decision === 'cancel') return null;
      if (!buffers.matches(version)) continue;
      if (decision === 'discard') {
        if (unresolvedSave && !await this.endSave(documentId)) return null;
        if (buffers.matches(version)) return version;
        continue;
      }
      const saved = await this.options.saves.save(documentId);
      if (!['clean', 'committed'].includes(saved.status)) return null;
    }
  }
  run(intent: LeaveIntent, current?: () => boolean, publish?: () => void): Promise<LeaveResult> {
    if (this.active) return this.active.intent.intentId === intent.intentId ? this.active.task : Promise.resolve({ status: 'busy', intentId: intent.intentId });
    const captured = Object.freeze({ ...intent, targetDocumentIds: Object.freeze([...new Set(intent.targetDocumentIds)]) });
    const task = Promise.resolve().then(() => this.perform(captured, current, publish)).then(result => {
      if (result.status !== 'completed') this.observe(() => this.options.onStopped?.(captured, result));
      return result;
    }).finally(() => { this.active = undefined; });
    this.active = { intent: captured, task }; return task;
  }
  private targets(intent: LeaveIntent): string[] {
    return [...new Set([...intent.targetDocumentIds, ...(['quit', 'close-window'].includes(intent.kind) ? this.options.buffers.list() : [])])].filter(id => this.options.buffers.has(id));
  }
  private blocked(intent: LeaveIntent, reason: string, documentId?: string, cause?: unknown): LeaveResult { return { status: 'blocked', intentId: intent.intentId, reason, documentId, cause }; }
  private failure(intent: LeaveIntent, id: string, outcome: LeaveSaveResult | null): LeaveResult | null {
    if (!outcome) return null;
    if (outcome.documentId !== id) return this.blocked(intent, 'SAVE_REPLY_INVALID', id);
    if (outcome.status === 'clean' || outcome.status === 'committed') return null;
    return this.blocked(intent, saveResultPending(outcome.status) ? 'SAVE_UNRESOLVED' : 'SAVE_FAILED', id, outcome);
  }
  private async endSave(id: string): Promise<boolean> {
    const result = await this.options.saves.end(id);
    return (!result || (result.documentId === id && !saveResultPending(result.status)))
      && !this.options.buffers.hasPendingSave(id);
  }
  private async perform(intent: LeaveIntent, current?: () => boolean, publish?: () => void): Promise<LeaveResult> {
    if (!intent.intentId || !['remove', 'reload', 'quit', 'close-window', 'reselect-merge'].includes(intent.kind)) return this.blocked(intent, 'INVALID_INTENT');
    const buffers = this.options.buffers, grants = new Map<string, BufferVersion>();
    const cancelled = { status: 'cancelled', intentId: intent.intentId } as const;
    for (;;) {
      let prepared: PreparedReload[] = [];
      try {
        if (current?.() === false) return cancelled;
        const ids = this.targets(intent);
        const unresolved = new Set<string>();
        for (const id of ids) {
          const outcome = await this.options.saves.reconcile(id);
          if (current?.() === false) return cancelled;
          if (outcome && outcome.documentId !== id) return this.blocked(intent, 'SAVE_REPLY_INVALID', id);
          if (outcome?.status === 'failed' || outcome?.status === 'aborted' || outcome?.status === 'conflict') {
            return this.blocked(intent, 'SAVE_FAILED', id, outcome);
          }
          if (!buffers.has(id)) continue;
          if (buffers.hasPendingSave(id)) {
            if (!outcome || !saveResultPending(outcome.status)) return this.blocked(intent, 'SAVE_UNRESOLVED', id);
            unresolved.add(id);
          }
          if (buffers.isComposing(id)) return this.blocked(intent, 'COMPOSING', id);
        }
        // Re-enumerate after awaits, including newly opened buffers on application exit.
        if (!this.sameIds(ids, this.targets(intent))) continue;
        const versions = ids.map(id => buffers.captureVersion(id));
        const dirty = versions.filter(v => unresolved.has(v.documentId) || (buffers.get(v.documentId).dirty
          && (!grants.has(v.documentId) || !buffers.matches(grants.get(v.documentId)!))))
          .map(version => ({ documentId: version.documentId, revision: version.revision, byteLength: buffers.get(version.documentId).byteLength,
            version, unresolvedSave: unresolved.has(version.documentId) }));
        if (dirty.length) {
          const decision = await this.options.decide({ intent, dirty: Object.freeze(dirty) });
          if (decision === 'cancel' || current?.() === false) return cancelled;
          if (decision === 'discard') {
            for (const item of dirty) {
              if (!buffers.matches(item.version)) continue;
              if (item.unresolvedSave) {
                const ended = await this.endSave(item.documentId);
                if (current?.() === false) return cancelled;
                if (!ended) return this.blocked(intent, 'SAVE_UNRESOLVED', item.documentId);
              }
              if (buffers.matches(item.version)) grants.set(item.documentId, item.version);
            }
          }
          else if (decision === 'save') {
            for (const item of dirty) {
              if (!buffers.has(item.documentId)) continue;
              const failure = this.failure(intent, item.documentId, await this.options.saves.save(item.documentId));
              if (current?.() === false) return cancelled;
              if (failure) return failure;
            }
          } else return this.blocked(intent, 'INVALID_DECISION');
          continue;
        }
        if (intent.kind === 'reload') {
          if (!this.options.prepareReload) return this.blocked(intent, 'RELOAD_UNAVAILABLE');
          for (const version of versions) {
            const input = await this.options.prepareReload(version.documentId);
            try {
              if (input.documentId !== version.documentId) throw new Error('RELOAD_ID_MISMATCH');
              prepared.push({ version, input, prepared: buffers.prepareFromDisk(input) });
            } catch (cause) { this.observe(() => this.options.releasePrepared?.(input)); throw cause; }
            if (current?.() === false) return cancelled;
          }
        }
        await this.options.beforeCommit?.(intent);
        if (current?.() === false) return cancelled;
        if (!this.sameIds(ids, this.targets(intent)) || versions.some(v => !buffers.matches(v))) continue;
        const operations: LifecycleOperation[] = versions.map(expected => ({ expected, discard: grants.get(expected.documentId), replacement: prepared.find(p => p.version.documentId === expected.documentId)?.prepared }));
        const exiting = intent.kind === 'quit' || intent.kind === 'close-window';
        const defer = exiting ? this.options.deferExit : undefined;
        const result = buffers.commitLifecycle(operations, () => {
          if (current?.() === false) throw new DOMException('Superseded leave', 'AbortError');
          const accepted = this.options.commit(intent);
          if (accepted === true) publish?.();
          return accepted;
        }, exiting, !defer);
        if (!result.accepted) {
          if (result.reason === 'CONTENT_CHANGED' || result.reason === 'DISCARD_REQUIRED') continue;
          return this.blocked(intent, result.reason);
        }
        const adopted = prepared; prepared = [];
        const publishClosed = () => {
          for (const version of versions) {
            const reload = adopted.find(p => p.version.documentId === version.documentId);
            this.observe(() => reload ? this.options.onReplaced?.(version, reload.input) : this.options.onClosed?.(version));
          }
        };
        if (defer) defer(() => {
          if (buffers.commitLifecycle(operations, undefined, true).accepted) publishClosed();
        });
        else publishClosed();
        return { status: 'completed', intentId: intent.intentId };
      } catch (cause) {
        return current?.() === false ? cancelled : this.blocked(intent, 'LEAVE_FAILED', undefined, cause);
      }
      finally { for (const reload of prepared) this.observe(() => this.options.releasePrepared?.(reload.input)); }
    }
  }
  private sameIds(a: readonly string[], b: readonly string[]): boolean { return a.length === b.length && a.every(id => b.includes(id)); }
  private observe(callback: () => void): void { try { callback(); } catch { /* Cleanup/presentation cannot falsify a completed transition. */ } }
}
