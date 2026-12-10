import { BufferStore, type BufferVersion, type DiskBufferInput } from '../editor/buffers';
import { languageExtensions } from '../editor/languages';
import type { DocumentEntry } from '../domain/document';
import { normalizeError, type ReaderError } from '../domain/errors';
import type { DocumentBinding, TextNativeClient } from '../native/text-client';
import { SaveCoordinator, saveResultPending, type ReplacementSave, type SaveOutcome } from './save-coordinator';
import { type AdoptProbeResult, type ProbeResult, type WatchHandle } from '../contracts/v03';
import type { ActiveDocumentClient } from '../native/active-document-client';

interface OwnedBaseline { binding: DocumentBinding; baseVersion: string }
export type AgentSource = (OwnedBaseline & { readonly diskRevision: string })
  | Readonly<{ binding: DocumentBinding; baseVersion?: never; diskRevision?: never }>;
interface UncertainOwnership {
  operationId: string; baseVersion: string; expectedOwner: string;
  candidate?: { baseVersion: string; readToken: string };
  onAdopt?(result: AdoptProbeResult): void;
}

/** Runtime text and native baseline ownership. Ordinary activation never refreshes disk text. */
export class TextSession {
  readonly buffers = new BufferStore();
  readonly saves: SaveCoordinator;
  private readonly baselines = new Map<string, OwnedBaseline>();
  private readonly lanes = new Map<string, Promise<unknown>>();
  private readonly saveTasks = new Map<string, Set<Promise<SaveOutcome>>>();
  private readonly prepared = new WeakMap<DiskBufferInput, OwnedBaseline>();
  private readonly cleanups = new Set<Promise<void>>();
  private readonly diskRevisions = new Map<string, string>();
  private readonly preparedRevisions = new WeakMap<DiskBufferInput, string>();
  private readonly ownershipUncertain = new Map<string, UncertainOwnership>();

  constructor(private readonly options: {
    client: TextNativeClient;
    entryFor(documentId: string): DocumentEntry | undefined;
    onOutcome?(outcome: SaveOutcome): void;
    diagnose?(error: ReaderError): void;
    activeClient?: ActiveDocumentClient;
    onOwnerRecovered?(id: string, previousOwner: string, binding: WatchHandle): void;
    activityBlocked?(id: string): boolean;
    onSettled?(id: string): void;
  }) {
    this.saves = new SaveCoordinator({ buffers: this.buffers, client: options.client,
      onSettled: id => options.onSettled?.(id),
      bindingFor: id => this.owner(id).binding,
      onOutcome: outcome => {
        if (outcome.status === 'committed') {
          const owner = this.baselines.get(outcome.documentId);
          if (owner) owner.baseVersion = outcome.baseVersion;
          if (outcome.diskRevision) this.diskRevisions.set(outcome.documentId, outcome.diskRevision); else this.diskRevisions.delete(outcome.documentId);
        }
        options.onOutcome?.(outcome);
      },
    });
  }

  ensure(entry: DocumentEntry, generation: number, signal?: AbortSignal): Promise<void> {
    return this.serial(entry.id, async () => {
      signal?.throwIfAborted();
      const current = this.options.entryFor(entry.id);
      if (!current || current.registrationId !== entry.registrationId) throw new DOMException('Superseded registration', 'AbortError');
      if (entry.kind === 'pdf') throw new Error('FORMAT_READ_ONLY');
      if (this.buffers.has(entry.id)) { await this.adoptNow(entry); signal?.throwIfAborted(); return; }
      const input = await this.readInput(entry, generation, signal);
      try {
        signal?.throwIfAborted();
        if (this.options.entryFor(entry.id)?.registrationId !== entry.registrationId) throw new DOMException('Superseded registration', 'AbortError');
        this.buffers.open(input);
        const diskRevision = this.preparedRevisions.get(input); if (diskRevision) this.diskRevisions.set(entry.id, diskRevision);
        this.baselines.set(entry.id, this.prepared.get(input)!); this.prepared.delete(input);
      } catch (cause) { this.releasePrepared(input); throw cause; }
    });
  }

  /** Registration updates ownership only, preserving dirty text, history and the original baseline. */
  adopt(entry: DocumentEntry): Promise<void> {
    return this.serial(entry.id, () => this.adoptNow(entry));
  }
  private async adoptNow(entry: DocumentEntry): Promise<void> {
    // A later ordinary registration must not replace the only record of an
    // uncertain adoption and its unused candidate resources.
    if (this.ownershipUncertain.has(entry.id)) throw new Error('BASELINE_UNCERTAIN');
    const owner = this.baselines.get(entry.id);
    if (!owner || owner.binding.registrationId === entry.registrationId) return;
    const binding = this.binding(entry);
    if (this.options.activeClient) {
        const operationId = crypto.randomUUID();
        const request = { ...binding, previousRegistrationId: owner.binding.registrationId, baseVersion: owner.baseVersion, operationId };
        let result;
        try { result = await this.options.activeClient.transferBaseline(request); }
        catch { result = await this.options.activeClient.queryTransfer({ documentId: entry.id, operationId }).catch(() => null); }
        if (result?.status !== 'transferred') {
          if (result?.status !== 'failed') this.ownershipUncertain.set(entry.id, { operationId, baseVersion: owner.baseVersion, expectedOwner: binding.registrationId });
          throw new Error(result?.status === 'failed' ? result.error.code : 'BASELINE_UNCERTAIN');
        }
    } else await this.options.client.transferBaseline(binding, owner.binding.registrationId, owner.baseVersion);
    this.ownershipUncertain.delete(entry.id);
    owner.binding = binding;
  }

  save(documentId: string, overwriteConflictToken: string | null = null): Promise<SaveOutcome> {
    if (this.ownershipUncertain.has(documentId)) return Promise.reject(new Error('BASELINE_UNCERTAIN'));
    if (this.buffers.has(documentId) && this.buffers.isReplacing(documentId)) return Promise.reject(new Error('SAVE_PENDING'));
    // A repeated shortcut joins the existing actor and requests the latest snapshot after it.
    if (this.saves.isSaving(documentId) && !this.saves.hasUncertainResult(documentId)) {
      return this.saves.save(documentId, overwriteConflictToken);
    }
    const tasks = this.saveTasks.get(documentId) ?? new Set<Promise<SaveOutcome>>();
    this.saveTasks.set(documentId, tasks);
    const task = this.serial(documentId, async () => {
      if (this.saves.hasUncertainResult(documentId)) {
        const outcome = await this.saves.reconcile(documentId);
        if (outcome && (saveResultPending(outcome.status) || outcome.status === 'conflict'
          || !this.buffers.has(documentId) || !this.buffers.get(documentId).dirty)) return outcome;
      }
      const entry = this.options.entryFor(documentId);
      if (!entry || !this.buffers.has(documentId)) throw new Error('UNKNOWN_BUFFER');
      await this.adoptNow(entry);
      return this.saves.save(documentId, overwriteConflictToken);
    }).finally(() => {
      tasks.delete(task);
      if (!tasks.size) this.saveTasks.delete(documentId);
    });
    tasks.add(task);
    return task;
  }
  reconcile(documentId: string): Promise<SaveOutcome | null> {
    // Snapshot pending saves so their receipts survive until this check runs.
    const waiting: Promise<SaveOutcome | null>[] = [...(this.saveTasks.get(documentId) ?? [])];
    if (this.saves.isSaving(documentId)) {
      const active = this.saves.reconcile(documentId);
      if (!waiting.length) return active;
      waiting.unshift(active);
    }
    if (!waiting.length) return this.serial(documentId, () => this.saves.reconcile(documentId));
    const settled = Promise.allSettled(waiting);
    return this.serial(documentId, async () => {
      let latest: SaveOutcome | null = null;
      for (const result of await settled) {
        if (result.status === 'rejected') throw result.reason;
        const outcome = result.value;
        if (outcome?.status === 'failed' || outcome?.status === 'aborted' || outcome?.status === 'conflict') return outcome;
        latest = outcome;
      }
      if (latest && !saveResultPending(latest.status)) return latest;
      return (await this.saves.reconcile(documentId)) ?? latest;
    });
  }
  cancelSave(documentId: string): Promise<SaveOutcome | null> { return this.saves.cancel(documentId); }

  /** Retain the broker baseline for the immutable input that native share is about to capture. */
  captureAgentSource(binding: DocumentBinding, generation: number, signal: AbortSignal): Promise<AgentSource> {
    return this.serial(binding.documentId, async () => {
      signal.throwIfAborted();
      if (this.options.entryFor(binding.documentId)?.kind === 'pdf') return { binding };
      const { client } = this.options;
      const lease = await client.beginRead(binding, generation);
      const source = { binding, baseVersion: lease.baseVersion, diskRevision: lease.diskRevision ?? '' };
      try {
        try {
          signal.throwIfAborted();
          if (lease.documentId !== binding.documentId || lease.generation !== generation || !source.diskRevision) throw new Error('TEXT_READ_INVALID');
          await client.retainBaseline(binding, lease.baseVersion);
        } finally { await client.endRead(lease.readToken); }
        signal.throwIfAborted();
        return source;
      } catch (cause) {
        this.release(source);
        throw cause;
      }
    });
  }

  releaseAgentSource(source: AgentSource): void {
    if (source.baseVersion !== undefined) this.release(source);
  }

  async applyAgentResult(source: AgentSource, bytes: Uint8Array, generation: number, signal: AbortSignal): Promise<ReplacementSave | 'sourceChanged' | 'localDraft' | 'resultBlocked' | 'resultInvalid' | 'agentTextRequired'> {
    const { binding } = source, id = binding.documentId;
    const baseVersion = source.baseVersion;
    if (baseVersion === undefined) return 'agentTextRequired';
    const entry = this.options.entryFor(id);
    if (!entry || entry.registrationId !== binding.registrationId || entry.registrationPending || entry.fileMissing) return 'sourceChanged';
    if (!this.buffers.has(id)) {
      try { await this.ensure(entry, generation, signal); }
      catch { return 'sourceChanged'; }
    }
    return this.serial(id, async () => {
      const { buffers } = this;
      if (buffers.has(id) && buffers.get(id).dirty) return 'localDraft';
      if (this.externalBlocked(id) || this.saveTasks.has(id)) return 'resultBlocked';
      const extensions = await languageExtensions(entry.kind === 'html' ? 'html' : entry.language ?? 'text');
      // A manual save may have retired the retained token. Check the current disk
      // revision, then leave the original baseline in the save request for native CAS.
      try {
        const current = await this.options.client.beginRead(binding, generation);
        await this.options.client.endRead(current.readToken);
        if (current.diskRevision !== source.diskRevision) return 'sourceChanged';
        if (!current.writable) return 'resultBlocked';
      } catch { return 'sourceChanged'; }
      if (this.options.entryFor(id)?.registrationId !== binding.registrationId) return 'sourceChanged';
      signal.throwIfAborted();
      if (buffers.has(id) && buffers.get(id).dirty) return 'localDraft';
      if (this.externalBlocked(id) || this.saveTasks.has(id)) return 'resultBlocked';
      if (entry.kind === 'pdf') return 'resultBlocked';
      try {
        return this.saves.saveReplacement(binding, { documentId: id, baseVersion,
          bytes, writable: true, kind: entry.kind, language: entry.language, extensions });
      } catch (cause) {
        return cause instanceof Error && ['SAVE_BUSY', 'REPLACEMENT_BLOCKED'].includes(cause.message) ? 'resultBlocked' : 'resultInvalid';
      }
    });
  }

  prepareReload(documentId: string, generation: number): Promise<DiskBufferInput> {
    return this.serial(documentId, async () => {
      const entry = this.options.entryFor(documentId);
      if (!entry) throw new Error('UNKNOWN_DOCUMENT');
      await this.adoptNow(entry);
      return this.readInput(entry, generation);
    });
  }
  private async readInput(entry: DocumentEntry, generation: number, signal?: AbortSignal): Promise<DiskBufferInput> {
    if (entry.kind === 'pdf') throw new Error('FORMAT_READ_ONLY');
    const extensions = await languageExtensions(entry.kind === 'html' ? 'html' : entry.language ?? 'text');
    signal?.throwIfAborted();
    const binding = this.binding(entry);
    const read = await this.options.client.readTextSnapshot(binding, generation, signal);
    const input: DiskBufferInput = { documentId: entry.id, bytes: read.bytes, baseVersion: read.lease.baseVersion,
      writable: read.lease.writable, kind: entry.kind, language: entry.language, extensions };
    this.prepared.set(input, { binding, baseVersion: input.baseVersion });
    if (read.lease.diskRevision) this.preparedRevisions.set(input, read.lease.diskRevision);
    return input;
  }

  displayedDiskRevision(id: string): string | null { return this.diskRevisions.get(id) ?? null; }
  observeUnchangedRevision(id: string, expectedRevision: string | null, revision: string, writable?: boolean): boolean {
    if (this.displayedDiskRevision(id) !== expectedRevision || this.externalBlocked(id)) return false;
    this.diskRevisions.set(id, revision);
    if (writable !== undefined && !this.buffers.get(id).dirty) this.buffers.setWritable(id, writable);
    return true;
  }
  hasUncertainOwnership(id: string): boolean { return this.ownershipUncertain.has(id); }
  externalBlocked(id: string): boolean {
    return this.ownershipUncertain.has(id) || !this.buffers.has(id) || this.buffers.isComposing(id)
      || this.buffers.hasPendingSave(id) || this.saves.isSaving(id) || this.saves.hasUncertainResult(id) || this.buffers.mutationsFrozen || !!this.options.activityBlocked?.(id);
  }
  /** Native owner recovery never upgrades dirty bytes/baseVersion. A missing or
   * third owner stays blocked; no guessed release/transfer is attempted. */
  recoverExternalOwnership(id: string): Promise<boolean> {
    return this.serial(id, async () => {
      const uncertain = this.ownershipUncertain.get(id), active = this.options.activeClient;
      if (!uncertain || !active) return !uncertain;
      const owner = this.owner(id);
      const terminal = await active.queryProbe({ documentId: id, operationId: uncertain.operationId }).catch(() => null);
      // A terminal receipt describes the commit, while ownership may have moved
      // again since then. Confirm the retained old baseline's present owner too.
      const result = await active.getBaselineOwner({ documentId: id, baseVersion: uncertain.baseVersion });
      if (!result.ownerRegistrationId) return false;
      if (terminal?.status === 'adopted' && terminal.result.binding.registrationId === result.ownerRegistrationId) {
        uncertain.onAdopt?.(terminal.result);
        delete uncertain.onAdopt;
      } else if (this.options.entryFor(id)?.registrationId !== result.ownerRegistrationId) {
        const current = (await active.getActiveWatchState()).snapshot?.binding;
        if (current?.documentId === id && current.registrationId === result.ownerRegistrationId) {
          this.options.onOwnerRecovered?.(id, owner.binding.registrationId, current);
        }
      }
      const entry = this.options.entryFor(id);
      if (!entry || entry.registrationId !== result.ownerRegistrationId) return false;
      owner.binding = { documentId: id, registrationId: result.ownerRegistrationId };
      await this.releaseUncertainCandidate(id, uncertain, active);
      this.ownershipUncertain.delete(id); return true;
    });
  }
  private async releaseUncertainCandidate(id: string, uncertain: UncertainOwnership, active: ActiveDocumentClient): Promise<void> {
    const candidate = uncertain.candidate;
    if (!candidate) return; // A transfer-only uncertainty allocated no candidate.
    // The old baseline's recovered owner need not own this distinct baseline.
    // Query its exact owner; null means there is no adopted baseline to release,
    // not that the unknown operation failed. A failed query retains the record.
    const actual = await active.getBaselineOwner({ documentId: id, baseVersion: candidate.baseVersion });
    const used = candidate.baseVersion === uncertain.baseVersion || this.baselines.get(id)?.baseVersion === candidate.baseVersion
      || this.buffers.has(id) && this.buffers.get(id).baseVersion === candidate.baseVersion;
    const tasks = [this.options.client.endRead(candidate.readToken)];
    if (!used && actual.ownerRegistrationId) tasks.push(this.options.client.releaseBaseline(
      { documentId: id, registrationId: actual.ownerRegistrationId }, candidate.baseVersion));
    const settled = await Promise.allSettled(tasks);
    const failures = settled.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'BASELINE_UNCERTAIN');
    // Both native cleanup operations are idempotent. Keep the token on any lost
    // ACK so an explicit retry can finish cleanup before uncertainty is cleared.
    delete uncertain.candidate;
  }
  /** Executes on the same lane as saves/manual reloads. No independent writable
   * text store exists in the external-update coordinator. */
  commitExternal(options: {
    candidate: Extract<ProbeResult, { status: 'candidate' }>; observedSequence: number;
    signal: AbortSignal; isCurrent(handle: WatchHandle): boolean; discard?: BufferVersion;
    onAdopt(result: AdoptProbeResult): void;
  }): Promise<'committed' | 'changed' | 'deferred' | 'conflict'> {
    const id = options.candidate.stamp.documentId;
    return this.serial(id, async () => {
      const active = this.options.activeClient;
      if (!active || this.externalBlocked(id)) return 'deferred';
      options.signal.throwIfAborted();
      if (!options.isCurrent(options.candidate.stamp)) return 'changed';
      const entry = this.options.entryFor(id); if (!entry || entry.kind === 'pdf') throw new Error('FORMAT_READ_ONLY');
      const expected = this.buffers.captureVersion(id), owner = this.owner(id);
      if (this.buffers.get(id).dirty && (!options.discard || !this.buffers.matches(options.discard))) return 'conflict';
      const candidate = options.candidate;
      if (!candidate.lease.baseVersion || candidate.lease.kind !== 'text') throw new Error('PROBE_STALE');
      const bytes = new Uint8Array(candidate.lease.byteLength);
      for (let offset = 0; offset < bytes.length; offset += 1024 * 1024) {
        options.signal.throwIfAborted();
        const part = await this.options.client.readRange(candidate.lease.readToken, offset, Math.min(1024 * 1024, bytes.length-offset));
        bytes.set(new Uint8Array(part), offset);
      }
      const extensions = await languageExtensions(entry.kind === 'html' ? 'html' : entry.language ?? 'text');
      const input: DiskBufferInput = { documentId: id, bytes, baseVersion: candidate.lease.baseVersion,
        writable: candidate.lease.writable ?? this.buffers.get(id).writable,
        kind: entry.kind, language: entry.language, extensions };
      const prepared = this.buffers.prepareFromDisk(input);
      if (!this.buffers.matches(expected) || this.externalBlocked(id) || !options.isCurrent(candidate.stamp)) return 'changed';
      options.signal.throwIfAborted();
      const operationId = crypto.randomUUID();
      const request = { operationId, expected: candidate.stamp, probeToken: candidate.probeToken, diskRevision: candidate.diskRevision,
        observedSequence: options.observedSequence, transferBaseline: { baseVersion: owner.baseVersion, previousRegistrationId: owner.binding.registrationId } };
      let adopted: AdoptProbeResult;
      try { adopted = await active.adopt(request); }
      catch (cause) {
        const query = await active.queryProbe({ operationId, documentId: id }).catch(() => null);
        if (query?.status === 'adopted') adopted = query.result;
        else if (query?.status === 'failed') throw cause;
        else {
          this.ownershipUncertain.set(id, { operationId, baseVersion: owner.baseVersion, expectedOwner: candidate.stamp.registrationId,
            candidate: { baseVersion: input.baseVersion, readToken: candidate.lease.readToken }, onAdopt: options.onAdopt });
          throw new Error('BASELINE_UNCERTAIN', { cause });
        }
      }
      // Native CAS is already committed. Always restore owner before observing
      // UI/selection guards; input after the await must retain its old baseline.
      owner.binding = { documentId: id, registrationId: adopted.binding.registrationId };
      const previous = { binding: owner.binding, baseVersion: owner.baseVersion };
      options.onAdopt(adopted);
      let committed = false;
      try {
        if (options.signal.aborted || !options.isCurrent(adopted.binding) || !this.buffers.matches(expected) || this.externalBlocked(id)) return 'changed';
        const result = this.buffers.commitLifecycle([{ expected, discard: options.discard, replacement: prepared }], () => {
          this.baselines.set(id, { binding: owner.binding, baseVersion: input.baseVersion });
          this.diskRevisions.set(id, adopted.diskRevision); return true;
        });
        if (!result.accepted) return 'changed';
        committed = true; this.release(previous); return 'committed';
      } finally {
        if (!committed) this.release({ binding: owner.binding, baseVersion: input.baseVersion });
        await this.options.client.endRead(candidate.lease.readToken);
      }
    });
  }

  releasePrepared(input: DiskBufferInput): void {
    const owner = this.prepared.get(input);
    if (owner) { this.prepared.delete(input); this.release(owner); }
  }
  replaced(previous: BufferVersion, input: DiskBufferInput): void {
    const next = this.prepared.get(input);
    if (!next) throw new Error('RELOAD_BASELINE_UNOWNED');
    const old = this.baselines.get(previous.documentId);
    this.baselines.set(previous.documentId, next); this.prepared.delete(input);
    const revision = this.preparedRevisions.get(input); if (revision) this.diskRevisions.set(previous.documentId, revision);
    if (old && old.baseVersion !== next.baseVersion) this.release(old);
  }
  closed(previous: BufferVersion): void {
    const old = this.baselines.get(previous.documentId);
    if (!old) return;
    this.baselines.delete(previous.documentId); this.release(old);
  }

  /** Keep a small clean working set. Dirty, retained, composing and unresolved buffers cannot be evicted. */
  evictClean(excludeIds: readonly string[] = [], keep = 3): void {
    const excluded = [...new Set([...excludeIds, ...this.lanes.keys()])];
    const dirty = new Set(this.buffers.listDirty().map(buffer => buffer.documentId));
    const candidates = this.buffers.list().filter(id => !excluded.includes(id) && !dirty.has(id));
    const owners = new Map(this.baselines);
    for (const id of this.buffers.evictClean(Math.max(0, candidates.length - keep), excluded)) {
      const owner = owners.get(id); this.baselines.delete(id); if (owner) this.release(owner);
    }
  }
  async flushOwnership(): Promise<void> {
    await Promise.all([...this.lanes.values()]); await Promise.all([...this.cleanups]);
  }
  private owner(id: string): OwnedBaseline {
    const owner = this.baselines.get(id); if (!owner) throw new Error('BASELINE_UNOWNED'); return owner;
  }
  private binding(entry: DocumentEntry): DocumentBinding {
    if (!entry.registrationId) throw new Error('REGISTRATION_REQUIRED');
    return { documentId: entry.id, registrationId: entry.registrationId };
  }
  private release(owner: OwnedBaseline): void {
    const task = this.options.client.releaseBaseline(owner.binding, owner.baseVersion)
      .catch(cause => { this.options.diagnose?.(normalizeError(cause, 'baseline-release')); })
      .finally(() => { this.cleanups.delete(task); });
    this.cleanups.add(task);
  }
  private serial<T>(id: string, run: () => Promise<T>): Promise<T> {
    const task = (this.lanes.get(id) ?? Promise.resolve()).then(run);
    const settled = task.then(() => undefined, () => undefined);
    this.lanes.set(id, settled);
    return task.finally(() => { if (this.lanes.get(id) === settled) this.lanes.delete(id); });
  }
}
