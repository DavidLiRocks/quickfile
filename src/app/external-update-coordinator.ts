import { sameWatch, type ActiveBinding, type AdoptProbeResult, type ProbeResult, type SetActiveWatchRequest, type WatchControlState, type WatchHandle } from '../contracts/v03';
import { observeActiveWatch, type ActiveDocumentClient } from '../native/active-document-client';
import type { DocumentEntry } from '../domain/document';
import { normalizeError, ReaderFailure, type ReaderError } from '../domain/errors';
import type { BufferVersion } from '../editor/buffers';
import type { TextSession } from './text-session';

export type ExternalStatus = 'checking' | 'changed' | 'retained' | 'unavailable' | 'deferred' | 'ready';
interface Activation { entry: DocumentEntry; epoch: number; abort: AbortController; handle?: WatchHandle; pending: boolean; waiting?: boolean; discard?: BufferVersion; force: boolean; running?: Promise<void>; pdfRevision?: string }
interface Options {
  client: ActiveDocumentClient; session: TextSession;
  entryFor(id: string): DocumentEntry | undefined;
  onAdopt(result: AdoptProbeResult): void;
  onStatus(id: string, status: ExternalStatus, error?: ReaderError): void;
  loadDisk(id: string): Promise<void>;
  pdfRevision?(): string | null;
  pdf?(candidate: Extract<ProbeResult, { status: 'candidate' }>, sequence: number, signal: AbortSignal, current: (h: WatchHandle) => boolean, adopt: (result: AdoptProbeResult) => void): Promise<void>;
}
/** One native binding and one probe/preparation plus a pending bit. Events and
 * focus resume query authoritative state; no hint grants read/write authority. */
export class ExternalUpdateCoordinator {
  private observer?: Awaited<ReturnType<typeof observeActiveWatch>>;
  private starting?: Promise<void>;
  private activation?: Activation;
  private epoch = 0;
  private generation = 0;
  private disposed = false;
  private control?: WatchControlState;
  private bindingLane: Promise<void> = Promise.resolve();
  private selectedNone = false;
  constructor(private readonly options: Options) {}
  start(): Promise<void> {
    if (this.starting) return this.starting;
    return this.starting = (async () => {
      this.observer = await observeActiveWatch(this.options.client, state => {
        this.control = state; this.epoch = Math.max(this.epoch, state.activationEpoch);
        const run = this.activation, snapshot = state.snapshot;
        if (run?.handle && snapshot && sameWatch(run.handle, snapshot.binding)) {
          if (snapshot.state === 'unavailable') this.options.onStatus(run.entry.id, 'unavailable');
          this.wake(run);
        }
      }, cause => { const id = this.activation?.entry.id; if (id) this.options.onStatus(id, 'unavailable', normalizeError(cause, 'watch-query')); });
      if (this.disposed) this.observer.dispose();
    })().catch(cause => { this.starting = undefined; throw cause; });
  }
  select(entry: DocumentEntry | undefined): void {
    if (this.disposed) return;
    const old = this.activation;
    if (!entry && !old && this.selectedNone) return;
    this.selectedNone = !entry;
    if (old && entry?.id === old.entry.id && entry.registrationId === old.handle?.registrationId) { old.entry = entry; return; }
    if (old && entry?.id === old.entry.id && entry.registrationId === old.entry.registrationId) { old.entry = entry; return; }
    old?.abort.abort(); this.activation = undefined;
    if (entry?.registrationId && entry.fileRef) {
      const run: Activation = { entry, epoch: 0, abort: new AbortController(), pending: true, force: false };
      this.activation = run;
      this.bindingLane = this.bindingLane.catch(() => {}).then(async () => {
        await this.start(); if (!this.current(run)) return;
        run.epoch = this.nextEpoch();
        const binding: ActiveBinding = { documentId: entry.id, registrationId: entry.registrationId!, activationEpoch: run.epoch };
        this.options.onStatus(entry.id, 'checking');
        const result = await this.options.client.setActiveWatch({ operationId: crypto.randomUUID(), activationEpoch: run.epoch, binding, expected: null });
        this.control = result.control;
        if (!this.current(run)) return;
        const snapshot = result.control.snapshot;
        if (!snapshot || snapshot.binding.activationEpoch !== run.epoch || snapshot.binding.documentId !== entry.id || snapshot.binding.registrationId !== entry.registrationId) throw new Error('WATCH_STALE');
        run.handle = snapshot.binding; this.wake(run);
      }).catch(async cause => {
        if (!this.current(run)) return;
        try {
          // Recover a lost set ACK before deciding whether the old binding is
          // obsolete. Resolver failure intentionally leaves it intact natively.
          const state = await this.options.client.getActiveWatchState();
          if (!this.current(run)) return;
          this.control = state; this.epoch = Math.max(this.epoch, state.activationEpoch);
          if (!run.epoch) run.epoch = this.nextEpoch();
          const handle = state.snapshot?.binding;
          if (handle?.activationEpoch === run.epoch && handle.documentId === entry.id && handle.registrationId === entry.registrationId) {
            run.handle = handle; this.wake(run); return;
          }
          if (handle && handle.activationEpoch < run.epoch) await this.stopExact(handle, run.epoch, () => this.current(run));
        } catch { /* The unavailable state retains explicit retry/dispose recovery. */ }
        if (this.current(run)) this.options.onStatus(entry.id, 'unavailable', normalizeError(cause, 'watch-set'));
      });
    } else {
      this.bindingLane = this.bindingLane.catch(() => {}).then(async () => {
        await this.start(); if (this.activation || this.disposed) return;
        const state = await this.options.client.getActiveWatchState();
        if (this.activation || this.disposed) return;
        this.control = state; this.epoch = Math.max(this.epoch, state.activationEpoch);
        if (state.snapshot) await this.stopExact(state.snapshot.binding, this.nextEpoch(), () => !this.activation && !this.disposed);
      }).catch(() => {});
    }
  }
  resume(): void {
    if (this.disposed) return;
    const run = this.activation;
    if (run && (!run.handle || !this.observer)) {
      const entry = this.options.entryFor(run.entry.id); run.abort.abort(); this.activation = undefined; this.select(entry); return;
    }
    if (run && this.control?.snapshot?.state === 'unavailable') {
      const entry = this.options.entryFor(run.entry.id); run.abort.abort(); this.activation = undefined; this.select(entry); return;
    }
    if (run) this.wake(run);
    void this.observer?.recheck().catch(cause => { if (run && this.current(run)) this.options.onStatus(run.entry.id, 'unavailable', normalizeError(cause, 'watch-resume')); });
  }
  bufferSettled(id: string): void { const run = this.activation; if (run?.entry.id === id && run.pending) this.wake(run); }
  loadDisk(id: string, discard: BufferVersion): Promise<void> {
    const run = this.activation;
    if (!run || run.entry.id !== id) return Promise.resolve();
    run.discard = discard; run.force = true; this.wake(run); return run.running ?? Promise.resolve();
  }
  keep(id: string): void { if (this.activation?.entry.id === id) this.options.onStatus(id, 'retained'); }
  private nextEpoch(): number {
    this.epoch = Math.max(this.epoch, this.control?.activationEpoch ?? 0);
    if (!Number.isSafeInteger(this.epoch + 1)) throw new Error('WATCH_EPOCH_LIMIT'); return ++this.epoch;
  }
  private current(run: Activation): boolean { return !this.disposed && this.activation === run && !run.abort.signal.aborted; }
  private async stopExact(expected: WatchHandle, epoch: number, current: () => boolean): Promise<void> {
    const request: SetActiveWatchRequest = { operationId: crypto.randomUUID(), activationEpoch: epoch, binding: null, expected };
    for (let attempt = 0; attempt < 2 && current(); attempt++) {
      try {
        const result = await this.options.client.setActiveWatch(request);
        this.control = result.control; this.epoch = Math.max(this.epoch, result.control.activationEpoch);
        if (!result.control.snapshot || !sameWatch(result.control.snapshot.binding, expected)) return;
      } catch { /* An ACK loss is not proof of a failed stop. */ }
      const state = await this.options.client.getActiveWatchState();
      this.control = state; this.epoch = Math.max(this.epoch, state.activationEpoch);
      if (!state.snapshot || !sameWatch(state.snapshot.binding, expected) || state.activationEpoch >= epoch) return;
      // Retry only this exact payload/id. The failed selection's fixed epoch
      // and full-handle CAS can never retire a newer A/C binding.
    }
  }
  private wake(run: Activation): void {
    if (!this.current(run)) return;
    run.pending = true;
    run.waiting = false;
    if (!run.handle || run.running) return;
    // Install ownership before any synchronous status callback can reenter us.
    // A retry yields to timers/input instead of constructing a microtask loop.
    run.running = Promise.resolve().then(() => this.drain(run)).catch(cause => {
      if (cause instanceof ReaderFailure && cause.error.code === 'PROBE_STALE' && this.current(run)) { run.pending = true; return; }
      if (this.current(run) && !run.abort.signal.aborted) this.options.onStatus(run.entry.id, 'unavailable', normalizeError(cause, 'external-update'));
    }).finally(() => { run.running = undefined; if (run.pending && !run.waiting && this.current(run)) setTimeout(() => { if (this.current(run)) this.wake(run); }, 0); });
  }
  private async drain(run: Activation): Promise<void> {
    while (this.current(run) && run.pending && run.handle) {
      run.pending = false;
      const id = run.entry.id;
      if (run.entry.kind === 'pdf' && !this.options.pdfRevision?.() && !run.pdfRevision) {
        run.pending = true; run.waiting = true; this.options.onStatus(id, 'deferred'); return;
      }
      if (run.entry.kind !== 'pdf' && this.options.session.externalBlocked(id)) {
        run.pending = true; run.waiting = true; this.options.onStatus(id, 'deferred'); return;
      }
      const state = await this.options.client.getActiveWatchState();
      this.control = state;
      if (!this.current(run) || !state.snapshot || !sameWatch(state.snapshot.binding, run.handle)) return;
      const handle = run.handle, pdf = run.entry.kind === 'pdf';
      const displayedDiskRevision = pdf ? run.pdfRevision ?? this.options.pdfRevision?.() ?? null : this.options.session.displayedDiskRevision(id);
      const candidate = await this.options.client.probe({ handle, requestId: crypto.randomUUID(), generation: ++this.generation,
        displayedDiskRevision, forceCandidate: run.force });
      if (candidate.status === 'unavailable') {
        if (this.current(run)) this.options.onStatus(id, 'unavailable', candidate.error);
        continue;
      }
      if (candidate.status === 'unchanged') {
        if (!this.current(run) || !run.handle || !sameWatch(run.handle, handle) || !sameWatch(handle, candidate.stamp)) continue;
        if (pdf) {
          run.pdfRevision = candidate.diskRevision;
        } else if (!this.options.session.observeUnchangedRevision(id, displayedDiskRevision, candidate.diskRevision, candidate.writable)) {
          // A save or reload may have advanced the displayed version while
          // this probe was in flight. Check again against the current version.
          run.pending = true;
          continue;
        }
        this.options.onStatus(id, 'ready');
        continue;
      }
      try {
        if (!this.current(run)) continue;
        const current = (handle: WatchHandle) => this.current(run) && !!run.handle && sameWatch(run.handle, handle);
        const adopt = (result: AdoptProbeResult) => {
          if (current(result.previous)) run.handle = result.binding;
          // Controller publishes metadata only if the old registration still
          // belongs to this document. TextSession restores baseline owner first.
          this.options.onAdopt(result);
          const entry = this.options.entryFor(id); if (entry) run.entry = entry;
        };
        if (run.entry.kind === 'pdf') {
          if (!this.options.pdf) { this.options.onStatus(id, 'unavailable'); continue; }
          await this.options.pdf(candidate, state.snapshot.sequence, run.abort.signal, current, adopt);
          run.pdfRevision = candidate.diskRevision;
        } else {
          const result = await this.options.session.commitExternal({ candidate, observedSequence: state.snapshot.sequence,
            signal: run.abort.signal, isCurrent: current, discard: run.discard, onAdopt: adopt });
          if (!this.current(run)) continue;
          if (result === 'conflict') { this.options.onStatus(id, 'changed'); continue; }
          if (result === 'deferred') { run.pending = true; run.waiting = true; this.options.onStatus(id, 'deferred'); return; }
          if (result === 'changed') { this.options.onStatus(id, 'changed'); continue; }
        }
        run.force = false; run.discard = undefined;
        if (this.current(run)) this.options.onStatus(id, 'ready');
      } finally {
        const request = { operationId: crypto.randomUUID(), documentId: id, probeToken: candidate.probeToken };
        try { await this.options.client.release(request); }
        catch { await this.options.client.release(request); } // Same id/payload; safe after a lost ACK.
      }
    }
  }
  async dispose(): Promise<void> {
    const owned = this.activation;
    this.disposed = true; owned?.abort.abort(); this.activation = undefined; this.observer?.dispose();
    await this.bindingLane.catch(() => {});
    if (!owned?.epoch) return;
    const control = await this.options.client.getActiveWatchState();
    const current = control.snapshot?.binding;
    if (!current) return;
    if (!owned.handle && current.activationEpoch < owned.epoch) {
      await this.stopExact(current, owned.epoch, () => this.disposed); return;
    }
    if (current.activationEpoch !== owned.epoch || current.documentId !== owned.entry.id) return;
    if (owned.handle && !sameWatch(current, owned.handle)) return;
    this.epoch = Math.max(this.epoch, control.activationEpoch);
    await this.stopExact(current, this.nextEpoch(), () => this.disposed);
  }
}
