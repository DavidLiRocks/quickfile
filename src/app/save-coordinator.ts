import type { BufferStore, DiskBufferInput, SaveSnapshot } from '../editor/buffers';
import type { DocumentBinding, SaveBeginRequest, SaveResult, TextNativeClient } from '../native/text-client';

type SaveClient = Pick<TextNativeClient, 'beginSave' | 'writeSaveChunk' | 'commitSave' | 'abortSave' | 'querySave'>;
export type SaveOutcome = SaveResult
  | Readonly<{ status: 'clean'; documentId: string }>
  | Readonly<{ status: 'uncertain'; documentId: string; saveOperationId: string; cause: unknown }>;
export function saveResultPending(status: string): boolean {
  return status === 'pending' || status === 'unknown' || status === 'uncertain';
}
interface Attempt {
  readonly binding: DocumentBinding;
  readonly snapshot: SaveSnapshot;
  readonly operationId: string;
  readonly replacement?: true;
  request?: SaveBeginRequest;
  token?: string;
  nativeStarted: boolean;
  terminal?: SaveOutcome;
}
export interface ReplacementSave {
  readonly result: Promise<SaveOutcome>;
  reconcile(cancel?: boolean): Promise<SaveOutcome>;
}
interface Job { task: Promise<SaveOutcome>; repeat: boolean; cancel: boolean; kind: 'save' | 'resolve'; cancelTask?: Promise<SaveOutcome> }

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** One save actor per document. An unknown native result keeps its snapshot reservation. */
export class SaveCoordinator {
  private readonly jobs = new Map<string, Job>();
  private readonly unresolved = new Map<string, Attempt>();
  constructor(private readonly options: {
    buffers: BufferStore;
    client: SaveClient;
    bindingFor(documentId: string): DocumentBinding;
    onOutcome?(outcome: SaveOutcome): void;
    onSettled?(documentId: string): void;
    hash?: (bytes: Uint8Array) => Promise<string>;
    operationId?: () => string;
    requestTimeoutMs?: number;
  }) {}

  isSaving(documentId: string): boolean { return this.jobs.has(documentId); }
  hasUncertainResult(documentId: string): boolean { return this.unresolved.has(documentId); }

  saveReplacement(binding: DocumentBinding, input: DiskBufferInput): ReplacementSave {
    const { documentId } = binding;
    if (this.jobs.has(documentId) || this.unresolved.has(documentId) || documentId !== input.documentId) throw new Error('SAVE_BUSY');
    const operationId = (this.options.operationId ?? (() => crypto.randomUUID()))();
    const attempt: Attempt = { binding, operationId, snapshot: this.options.buffers.captureReplacementSave(input), nativeStarted: false, replacement: true };
    const job: Job = { repeat: false, cancel: false, kind: 'save', task: Promise.resolve({ status: 'clean', documentId }) };
    job.task = Promise.resolve().then(() => this.transact(attempt, job, null)).finally(() => {
      if (this.jobs.get(documentId) === job) { this.jobs.delete(documentId); this.settled(documentId); }
    });
    this.jobs.set(documentId, job);
    return {
      result: job.task,
      reconcile: async (cancel = false) => {
        await job.task;
        return attempt.terminal ?? this.resolve(attempt, cancel);
      },
    };
  }

  save(documentId: string, overwriteConflictToken: string | null = null): Promise<SaveOutcome> {
    const existing = this.jobs.get(documentId);
    if (existing) { existing.repeat = true; return existing.task; }
    const unknown = this.unresolved.get(documentId);
    if (unknown) return this.resolve(unknown, false);
    const job: Job = { repeat: false, cancel: false, kind: 'save', task: Promise.resolve({ status: 'clean', documentId }) };
    job.task = Promise.resolve().then(async () => {
      let result: SaveOutcome;
      do {
        job.repeat = false;
        result = await this.attempt(documentId, job, overwriteConflictToken);
        overwriteConflictToken = null; // A grant authorizes only its captured disk version.
      } while (result.status === 'committed' && job.repeat && !job.cancel && this.options.buffers.get(documentId).dirty);
      return result;
    }).finally(() => { if (this.jobs.get(documentId) === job) { this.jobs.delete(documentId); this.settled(documentId); } });
    this.jobs.set(documentId, job);
    return job.task;
  }

  /** Before commit, cancellation is applied at the next native acknowledgement boundary. */
  async cancel(documentId: string): Promise<SaveOutcome | null> {
    const job = this.jobs.get(documentId);
    if (job) {
      job.cancel = true; job.repeat = false;
      const attempt = this.unresolved.get(documentId);
      if (job.kind === 'resolve' && attempt) return this.cancelResolving(attempt, job);
      const result = await job.task;
      const unresolved = this.unresolved.get(documentId);
      return unresolved && saveResultPending(result.status) ? this.cancel(documentId) : result;
    }
    const attempt = this.unresolved.get(documentId);
    if (!attempt) return null;
    return this.resolve(attempt, true);
  }

  async reconcile(documentId: string): Promise<SaveOutcome | null> {
    const job = this.jobs.get(documentId);
    if (job) return job.task;
    const attempt = this.unresolved.get(documentId);
    if (!attempt) return null;
    return this.resolve(attempt, false);
  }

  private async attempt(documentId: string, job: Job, overwriteConflictToken: string | null): Promise<SaveOutcome> {
    const buffers = this.options.buffers;
    if (!buffers.get(documentId).dirty) return this.report({ status: 'clean', documentId });
    let attempt: Attempt;
    try {
      const binding = { ...this.options.bindingFor(documentId) };
      const operationId = (this.options.operationId ?? (() => crypto.randomUUID()))();
      if (!operationId || binding.documentId !== documentId || !binding.registrationId) throw new Error('SAVE_PREPARE_INVALID');
      // All fallible factories run before capture establishes the reservation.
      const snapshot = buffers.captureSave(documentId);
      attempt = { binding, operationId, snapshot, nativeStarted: false };
    } catch {
      return this.prepareFailed(documentId, `prepare:${documentId}`);
    }
    return this.transact(attempt, job, overwriteConflictToken);
  }

  private async transact(attempt: Attempt, job: Job, overwriteConflictToken: string | null): Promise<SaveOutcome> {
    const { documentId } = attempt.binding;
    try {
      const hash = await (this.options.hash ?? sha256)(attempt.snapshot.bytes);
      if (job.cancel) {
        return this.finish(attempt, { status: 'aborted', documentId, saveOperationId: attempt.operationId });
      }
      attempt.request = { ...attempt.binding, saveOperationId: attempt.operationId, bufferRevision: attempt.snapshot.revision,
        baseVersion: attempt.snapshot.baseVersion, byteLength: attempt.snapshot.bytes.length, sha256: hash, overwriteConflictToken };
      attempt.nativeStarted = true;
      let result = await this.request(() => this.options.client.beginSave(attempt.request!));
      this.validate(attempt, result);
      while (result.status === 'pending') {
        attempt.token = result.saveToken;
        if (job.cancel) return this.finish(attempt, await this.request(() => this.options.client.abortSave(attempt.token!)));
        if (result.receivedBytes === attempt.snapshot.bytes.length) {
          return this.finish(attempt, await this.request(() => this.options.client.commitSave(attempt.token!)));
        }
        const offset = result.receivedBytes;
        const bytes = attempt.snapshot.bytes.slice(offset, Math.min(offset + 1024 * 1024, attempt.snapshot.bytes.length));
        result = await this.request(() => this.options.client.writeSaveChunk(attempt.token!, offset, bytes));
        this.validate(attempt, result);
        if (result.status === 'pending' && result.receivedBytes !== offset + bytes.length) throw new Error('SAVE_PROGRESS_INVALID');
      }
      return this.finish(attempt, result);
    } catch (cause) {
      if (attempt.nativeStarted) {
        try { return this.finish(attempt, await this.request(() => this.options.client.querySave(attempt.binding, attempt.operationId))); }
        catch (queryCause) { return this.uncertain(attempt, new AggregateError([cause, queryCause], 'SAVE_QUERY_FAILED', { cause })); }
      }
      return this.finish(attempt, this.prepareFailure(documentId, attempt.operationId));
    }
  }

  private validate(attempt: Attempt, result: SaveResult): void {
    if (!result || result.documentId !== attempt.binding.documentId || result.saveOperationId !== attempt.operationId
      || !['pending', 'committed', 'conflict', 'failed', 'aborted', 'unknown', 'unconfirmed'].includes(result.status)) throw new Error('SAVE_REPLY_INVALID');
    if (result.status === 'pending' && (!result.saveToken || !Number.isSafeInteger(result.receivedBytes)
      || result.receivedBytes < 0 || result.receivedBytes > attempt.snapshot.bytes.length)) throw new Error('SAVE_REPLY_INVALID');
    if (result.status === 'committed' && (result.bufferRevision !== attempt.snapshot.revision || !result.baseVersion
      || result.sha256 !== attempt.request?.sha256)) throw new Error('SAVE_REPLY_INVALID');
  }

  private finish(attempt: Attempt, result: SaveResult): SaveOutcome {
    if (attempt.terminal) return attempt.terminal;
    this.validate(attempt, result);
    if (result.status === 'pending') { attempt.token = result.saveToken; return this.uncertain(attempt, result); }
    if (result.status === 'unknown') return this.uncertain(attempt, result);
    if (result.status === 'committed') this.options.buffers.acknowledgeSaved(attempt.snapshot, result.baseVersion);
    else this.options.buffers.releaseSave(attempt.snapshot);
    attempt.terminal = result;
    if (this.unresolved.get(attempt.binding.documentId) === attempt) this.unresolved.delete(attempt.binding.documentId);
    return !attempt.replacement || result.status === 'committed' ? this.report(result) : result;
  }

  private uncertain(attempt: Attempt, cause: unknown): SaveOutcome {
    if (attempt.terminal) return attempt.terminal;
    this.unresolved.set(attempt.binding.documentId, attempt);
    const outcome = { status: 'uncertain' as const, documentId: attempt.binding.documentId, saveOperationId: attempt.operationId, cause };
    return attempt.replacement ? outcome : this.report(outcome);
  }

  private resolve(attempt: Attempt, cancel: boolean): Promise<SaveOutcome> {
    const documentId = attempt.binding.documentId;
    const existing = this.jobs.get(documentId);
    if (existing) { existing.cancel ||= cancel; return existing.task; }
    const job: Job = { repeat: false, cancel, kind: 'resolve', task: Promise.resolve({ status: 'clean', documentId }) };
    job.task = Promise.resolve().then(async () => {
      let result: SaveOutcome;
      try {
        const ending = job.cancel;
        let reply = ending
          ? await this.end(attempt)
          : await this.request(() => this.options.client.querySave(attempt.binding, attempt.operationId));
        this.validate(attempt, reply);
        if (reply.status === 'pending') attempt.token = reply.saveToken;
        if (!ending && job.cancel && saveResultPending(reply.status)) {
          if (job.cancelTask) return job.cancelTask;
          reply = await this.end(attempt);
        }
        result = this.finish(attempt, reply);
      } catch (cause) { result = this.uncertain(attempt, cause); }
      while (result.status === 'committed' && job.repeat && !job.cancel && this.options.buffers.get(documentId).dirty) {
        job.repeat = false;
        result = await this.attempt(documentId, job, null);
      }
      return result;
    }).finally(() => { if (this.jobs.get(documentId) === job) { this.jobs.delete(documentId); this.settled(documentId); } });
    this.jobs.set(documentId, job);
    return job.task;
  }

  private cancelResolving(attempt: Attempt, job: Job): Promise<SaveOutcome> {
    if (job.cancelTask) return job.cancelTask;
    job.cancelTask = Promise.resolve().then(async () => {
      try { return this.finish(attempt, await this.end(attempt)); }
      catch (cause) { return this.uncertain(attempt, cause); }
    }).finally(() => {
      if (attempt.terminal && this.jobs.get(attempt.binding.documentId) === job) { this.jobs.delete(attempt.binding.documentId); this.settled(attempt.binding.documentId); }
    });
    return job.cancelTask;
  }

  private async end(attempt: Attempt): Promise<SaveResult> {
    const token = attempt.token;
    if (token) {
      try { return await this.request(() => this.options.client.abortSave(token)); }
      catch { /* The operation identity can still resolve an expired token or lost acknowledgement. */ }
    }
    return this.request(() => this.options.client.querySave(attempt.binding, attempt.operationId, true));
  }

  private prepareFailed(documentId: string, operationId: string): SaveOutcome {
    return this.report(this.prepareFailure(documentId, operationId));
  }

  private prepareFailure(documentId: string, operationId: string): SaveResult {
    return { status: 'failed', documentId, saveOperationId: operationId,
      error: { code: 'SAVE_PREPARE_FAILED', scope: 'document', messageKey: 'error.save_prepare_failed', retryable: true, operationId } };
  }

  private settled(id: string): void {
    try { this.options.onSettled?.(id); } catch { /* A presentation observer cannot alter a determined save result. */ }
  }

  private report<T extends SaveOutcome>(outcome: T): T {
    try { this.options.onOutcome?.(outcome); }
    catch { /* Presentation callbacks cannot change the confirmed disk/save state. */ }
    return outcome;
  }

  private async request<T>(operation: () => Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([operation(), new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('SAVE_REQUEST_TIMEOUT')), this.options.requestTimeoutMs ?? 15_000);
      })]);
    } finally { if (timer !== undefined) clearTimeout(timer); }
  }
}
