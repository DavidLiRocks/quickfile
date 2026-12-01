import { BufferStore, type BufferVersion, type DiskBufferInput } from '../editor/buffers';
import { languageExtensions } from '../editor/languages';
import type { DocumentEntry } from '../domain/document';
import { normalizeError, type ReaderError } from '../domain/errors';
import type { DocumentBinding, TextNativeClient } from '../native/text-client';
import { SaveCoordinator, type SaveOutcome } from './save-coordinator';

interface OwnedBaseline { binding: DocumentBinding; baseVersion: string }

/** Runtime text and native baseline ownership. Ordinary activation never refreshes disk text. */
export class TextSession {
  readonly buffers = new BufferStore();
  readonly saves: SaveCoordinator;
  private readonly baselines = new Map<string, OwnedBaseline>();
  private readonly lanes = new Map<string, Promise<unknown>>();
  private readonly prepared = new WeakMap<DiskBufferInput, OwnedBaseline>();
  private readonly cleanups = new Set<Promise<void>>();

  constructor(private readonly options: {
    client: TextNativeClient;
    entryFor(documentId: string): DocumentEntry | undefined;
    onOutcome?(outcome: SaveOutcome): void;
    diagnose?(error: ReaderError): void;
  }) {
    this.saves = new SaveCoordinator({ buffers: this.buffers, client: options.client,
      bindingFor: id => this.owner(id).binding,
      onOutcome: outcome => {
        if (outcome.status === 'committed') {
          const owner = this.baselines.get(outcome.documentId);
          if (owner) owner.baseVersion = outcome.baseVersion;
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
        this.baselines.set(entry.id, this.prepared.get(input)!); this.prepared.delete(input);
      } catch (cause) { this.releasePrepared(input); throw cause; }
    });
  }

  /** Registration updates ownership only, preserving dirty text, history and the original baseline. */
  adopt(entry: DocumentEntry): Promise<void> {
    return this.serial(entry.id, () => this.adoptNow(entry));
  }
  private async adoptNow(entry: DocumentEntry): Promise<void> {
    const owner = this.baselines.get(entry.id);
    if (!owner || owner.binding.registrationId === entry.registrationId) return;
    const binding = this.binding(entry);
    await this.options.client.transferBaseline(binding, owner.binding.registrationId, owner.baseVersion);
    owner.binding = binding;
  }

  save(documentId: string, overwriteConflictToken: string | null = null): Promise<SaveOutcome> {
    // A repeated shortcut joins the existing actor and requests the latest snapshot after it.
    if (this.saves.isSaving(documentId)) return this.saves.save(documentId, overwriteConflictToken);
    return this.serial(documentId, async () => {
      const entry = this.options.entryFor(documentId);
      if (!entry || !this.buffers.has(documentId)) throw new Error('UNKNOWN_BUFFER');
      await this.adoptNow(entry);
      return this.saves.save(documentId, overwriteConflictToken);
    });
  }
  reconcile(documentId: string): Promise<SaveOutcome | null> {
    return this.serial(documentId, () => this.saves.reconcile(documentId));
  }
  cancelSave(documentId: string): Promise<SaveOutcome | null> { return this.saves.cancel(documentId); }

  /** Explicit recovery after an uncertain result: only an exact authorized disk snapshot can ACK it. */
  confirmSaveByDisk(documentId: string, generation = 0): Promise<SaveOutcome | null> {
    return this.serial(documentId, async () => {
      const reconciled = await this.saves.reconcile(documentId);
      if (!this.saves.hasUncertainResult(documentId)) return reconciled;
      const entry = this.options.entryFor(documentId);
      if (!entry || !this.buffers.has(documentId)) throw new Error('UNKNOWN_BUFFER');
      // The old baseline may already have been consumed by a committed save.
      // Read with the current registration; do not require transfer of that old baseline first.
      const binding = this.binding(entry);
      const read = await this.options.client.readTextSnapshot(binding, generation);
      const previous = this.baselines.get(documentId);
      const old = previous ? { binding: { ...previous.binding }, baseVersion: previous.baseVersion } : undefined;
      let adopted = false;
      try {
        const result = this.saves.confirmByDisk(documentId, read);
        if (result?.status === 'committed') {
          this.baselines.set(documentId, { binding, baseVersion: read.lease.baseVersion }); adopted = true;
          if (old && old.baseVersion !== read.lease.baseVersion) this.release(old);
        }
        return result;
      } finally {
        if (!adopted) this.release({ binding, baseVersion: read.lease.baseVersion });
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
    return input;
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
