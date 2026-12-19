import type { ReaderError, ReaderFailure } from '../domain/errors';
import { nativeFailure } from '../native/client';
import type { DesktopClient, FullscreenState } from '../native/desktop-client';

export interface FullscreenTarget {
  readonly documentId: string; readonly generation: number; readonly bufferRevision: number | null;
}
export type FullscreenPhase = 'normal' | 'preparing' | 'entering' | 'active' | 'exiting' | 'failed';
export interface ReaderFullscreenStatus {
  // desired/active describe Focus Mode. actual/confirmed describe the native window.
  readonly phase: FullscreenPhase; readonly desired: boolean; readonly actual: boolean | null;
  readonly confirmed: boolean; readonly active: boolean; readonly target: FullscreenTarget | null;
  readonly error: ReaderError | null;
}
export interface FullscreenWorkspace<Snapshot, Anchor> {
  current(): FullscreenTarget | null;
  capture(target: FullscreenTarget): Snapshot;
  showPreviewOnly(snapshot: Snapshot, target: FullscreenTarget): void;
  ensurePreview(target: FullscreenTarget, signal: AbortSignal): Promise<FullscreenTarget>;
  activate(snapshot: Snapshot, target: FullscreenTarget): void;
  captureAnchor(target: FullscreenTarget): Anchor;
  restore(snapshot: Snapshot, options: { target: FullscreenTarget; anchor: Anchor | undefined; sameDocument: boolean; reason: string }): void | Promise<void>;
  closeOverlays(): void;
}
interface Options<Snapshot, Anchor> {
  client: Pick<DesktopClient, 'onFullscreen' | 'getReaderFullscreenState' | 'setReaderFullscreen'>;
  workspace: FullscreenWorkspace<Snapshot, Anchor>;
  onState?(status: ReaderFullscreenStatus): void;
  onError?(failure: ReaderFailure): void;
  operationId?(): string;
  transitionTimeoutMs?: number;
  queryTimeoutMs?: number;
}
interface Context<Snapshot, Anchor> {
  snapshot: Snapshot; target: FullscreenTarget; ready: boolean; activated: boolean;
  ownsFullscreen: boolean;
  anchor: Anchor | undefined; anchorCaptured: boolean;
  anchorError?: ReaderFailure;
}
function sameDocument(a: FullscreenTarget | null, b: FullscreenTarget): boolean {
  return !!a && a.documentId === b.documentId && a.generation === b.generation;
}
function sameTarget(a: FullscreenTarget | null, b: FullscreenTarget): boolean {
  return sameDocument(a, b) && a!.bufferRevision === b.bufferRevision;
}
function abortable<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new DOMException('Cancelled', 'AbortError'));
    task.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) { abort(); return; }
    signal.addEventListener('abort', abort, { once: true });
  });
}
function bounded<T>(task: Promise<T>, milliseconds: number, code: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(code), milliseconds);
    task.then(value => { clearTimeout(timer); resolve(value); }, cause => { clearTimeout(timer); reject(cause); });
  });
}

/** Latest intent, one native transition at a time; system observations are absolute. */
export class FullscreenCoordinator<Snapshot, Anchor> {
  private status: ReaderFullscreenStatus = Object.freeze({ phase: 'normal', desired: false, actual: null,
    confirmed: false, active: false, target: null, error: null });
  private desired = false;
  private windowTogglePending = false;
  private intent = 0;
  private reason = 'exit';
  private actual: boolean | null = null;
  private confirmed = false;
  private observation = 0;
  private inFlight = false;
  private nativeDirection: boolean | null = null;
  private exitFence = false;
  private transition?: { id: string; complete(state: FullscreenState): void };
  private context?: Context<Snapshot, Anchor>;
  private preparation?: AbortController;
  private started?: Promise<void>;
  private unlisten?: () => void;
  private task?: Promise<void>;
  private dirty = false;
  private disposed = false;
  private requestIds = new Set<string>();
  private nativeIds = new Map<string, number>();
  private nativeSequence = 0;
  private appliedSequence = 0;
  constructor(private readonly options: Options<Snapshot, Anchor>) {}
  get state(): ReaderFullscreenStatus { return this.status; }
  start(): Promise<void> {
    if (!this.started) {
      const task = this.initialize().catch(cause => {
        this.unlisten?.(); this.unlisten = undefined;
        if (this.started === task) this.started = undefined;
        throw cause;
      });
      this.started = task;
    }
    return this.started;
  }
  async enter(operationId?: string): Promise<boolean> {
    if (this.disposed || !this.claim(operationId)) { await this.whenSettled(); return this.state.active; }
    this.request(true, 'enter');
    await this.whenSettled(); return this.state.active;
  }
  async exit(reason = 'exit', operationId?: string): Promise<boolean> {
    if (this.disposed) return true;
    if (this.claim(operationId)) this.request(false, reason);
    await this.whenSettled(); return this.isNormal();
  }
  toggle(operationId?: string): Promise<boolean> {
    if (operationId && this.requestIds.has(operationId)) return this.whenSettled().then(() => this.state.active);
    return this.desired || this.context ? this.exit('toggle', operationId) : this.enter(operationId);
  }
  /** WebKit fallback for the macOS View menu shortcut, never an entry to Focus Mode. */
  toggleWindow(): void {
    if (this.disposed || this.inFlight) return;
    if (this.context || this.desired) {
      // The user explicitly wants to leave the native space, even if we borrowed it.
      if (this.context && this.actual) this.context.ownsFullscreen = true;
      this.request(false, 'window-toggle');
      return;
    }
    this.windowTogglePending = true;
    this.schedule();
  }
  workspaceChanged(): Promise<boolean> { return this.exit('workspace-change'); }
  handleEscape(): boolean {
    if (this.disposed || (!this.context && !this.desired)) return false;
    void this.exit('escape'); return true;
  }
  async whenSettled(): Promise<void> {
    while (this.task || this.dirty) {
      if (!this.task) this.schedule();
      await this.task;
    }
  }
  async dispose(): Promise<boolean> {
    if (!await this.exit('dispose')) return false;
    this.disposed = true; this.unlisten?.(); this.unlisten = undefined; return true;
  }
  private claim(id?: string): boolean {
    if (!id) return true;
    if (this.requestIds.has(id)) return false;
    this.requestIds.add(id);
    if (this.requestIds.size > 256) this.requestIds.delete(this.requestIds.values().next().value!);
    return true;
  }
  private request(desired: boolean, reason: string): void {
    if (desired !== this.desired || this.status.phase === 'failed') {
      this.intent++; this.preparation?.abort();
    }
    if (!desired && this.context && this.status.phase !== 'exiting') {
      this.context.anchorCaptured = false;
      // Leaving Focus Mode in an existing fullscreen space has no native exit event.
      this.observe(() => this.options.workspace.closeOverlays());
    }
    if (!desired && this.context?.ownsFullscreen && this.nativeDirection === true) this.exitFence = true;
    this.desired = desired; this.reason = reason;
    this.publish(this.status.phase, null);
    this.schedule();
  }
  private schedule(): void {
    if (this.disposed) return;
    this.dirty = true;
    if (this.task) return;
    const task = Promise.resolve().then(() => this.run()).finally(() => {
      if (this.task === task) this.task = undefined;
      if (this.dirty) this.schedule();
    });
    this.task = task;
  }
  private async initialize(): Promise<void> {
    const unlisten = await this.options.client.onFullscreen(state => this.receive(state), failure => this.fail(failure));
    if (this.disposed) { unlisten(); return; }
    this.unlisten = unlisten;
    const observed = this.observation;
    try {
      const state = await this.queryNative();
      if (observed === this.observation) {
        this.actual = state.actual; this.confirmed = state.confirmed;
        this.publish(this.status.phase, null);
      }
    } catch (cause) { if (observed === this.observation || !this.confirmed) throw cause; }
    if (!this.task) this.schedule();
  }
  private receive(state: FullscreenState): void {
    if (this.disposed) return;
    const sequence = this.nativeIds.get(state.operationId);
    // A completion belonging to an older setter cannot undo a newer confirmed operation.
    if (sequence !== undefined && sequence < this.appliedSequence) return;
    this.observation++;
    this.actual = state.actual; this.confirmed = state.confirmed;
    if (state.confirmed && this.transition && (state.operationId === '' || state.operationId === this.transition.id)) {
      this.transition.complete(state);
    }
    if (sequence !== undefined && state.confirmed) this.appliedSequence = Math.max(this.appliedSequence, sequence);
    // Native entry alone never changes the document layout. Native exit ends
    // Focus Mode, but must not dismiss ordinary workspace overlays.
    if (state.confirmed && !state.actual) {
      if (!this.inFlight) this.exitFence = false;
      if (this.context) {
        if (!this.inFlight && this.desired) this.request(false, 'system-exit');
        this.captureAnchor(true);
      }
    }
    this.publish(this.status.phase, this.status.error);
    this.schedule();
  }
  private async run(): Promise<void> {
    try { await this.start(); }
    catch (cause) { this.dirty = false; this.fail(cause); return; }
    while (this.dirty && !this.disposed) {
      this.dirty = false;
      const intent = this.intent;
      const entering = this.desired;
      try { await this.reconcile(); }
      catch (cause) {
        if (cause instanceof Error && cause.name === 'AbortError') { this.dirty = true; continue; }
        // Enter failure/cancellation must unwind temporary source-only preparation.
        if (intent === this.intent && this.desired) { this.desired = false; this.intent++; }
        this.fail(cause);
        if (entering && this.actual === false && this.confirmed) {
          try {
            await this.restore('failure'); this.publish('failed', this.status.error);
            if (this.exitFence && !this.desired) this.dirty = true;
          }
          catch (restoreCause) { this.fail(restoreCause); }
        } else if (entering && !this.desired) {
          // Resolve an uncertain/failed enter by exiting once; failed exits wait for a new intent/event.
          this.reason = 'enter-failed'; this.dirty = true;
        }
        if (intent !== this.intent && this.desired) this.dirty = true;
      }
    }
  }
  private async reconcile(): Promise<void> {
    if (this.windowTogglePending) {
      this.windowTogglePending = false;
      await this.setNative(!this.actual);
    }
    if (!this.desired) {
      this.captureAnchor();
      if (this.context?.anchorError) throw this.context.anchorError;
      if (this.exitFence || (this.context?.ownsFullscreen && (this.actual !== false || !this.confirmed))) {
        this.publish('exiting', null);
        await this.setNative(false);
        if (this.actual !== false || !this.confirmed) throw 'WINDOW_STATE_UNCONFIRMED';
      }
      await this.restore(this.reason);
      if (!this.desired) this.publish('normal', null);
      else this.dirty = true;
      return;
    }
    const current = this.options.workspace.current();
    if (!current) { this.desired = false; this.reason = 'no-document'; this.dirty = true; return; }
    if (this.context && !sameTarget(current, this.context.target)) {
      if (!sameDocument(current, this.context.target) || this.context.activated) {
        this.desired = false; this.reason = 'workspace-change'; this.dirty = true; return;
      }
      await this.restore('revision-change'); this.dirty = true; return;
    }
    if (!this.context) {
      const target = Object.freeze({ ...current });
      const snapshot = this.options.workspace.capture(target);
      this.context = { target, snapshot, ready: false, activated: false, ownsFullscreen: false,
        anchor: undefined, anchorCaptured: false };
      this.publish('preparing', null);
      this.options.workspace.showPreviewOnly(snapshot, target);
    }
    const context = this.context;
    if (!context.ready) {
      this.publish('preparing', null);
      const preparation = new AbortController(); this.preparation = preparation;
      try {
        const ready = await abortable(this.options.workspace.ensurePreview(context.target, preparation.signal), preparation.signal);
        if (!sameTarget(ready, context.target)) throw 'PREVIEW_NOT_CURRENT';
      } finally { if (this.preparation === preparation) this.preparation = undefined; }
      if (!this.desired || !sameTarget(this.options.workspace.current(), context.target)) { this.dirty = true; return; }
      context.ready = true;
    }
    if (!this.desired) { this.dirty = true; return; }
    if (this.actual !== true || !this.confirmed) {
      this.publish('entering', null);
      context.ownsFullscreen = true;
      await this.setNative(true);
    }
    if (!this.desired || !sameTarget(this.options.workspace.current(), context.target)) {
      this.desired = false; this.reason = 'workspace-change'; this.dirty = true; return;
    }
    if (this.actual !== true || !this.confirmed) throw 'WINDOW_STATE_UNCONFIRMED';
    if (!context.activated) {
      this.options.workspace.activate(context.snapshot, context.target);
      context.activated = true;
    }
    this.publish('active', null);
  }
  private async setNative(fullscreen: boolean): Promise<void> {
    const id = this.options.operationId?.() ?? crypto.randomUUID();
    const sequence = ++this.nativeSequence;
    this.nativeIds.set(id, sequence);
    if (this.nativeIds.size > 256) this.nativeIds.delete(this.nativeIds.keys().next().value!);
    const observed = this.observation;
    this.inFlight = true; this.nativeDirection = fullscreen;
    this.confirmed = false; this.publish(this.status.phase, null);
    let complete!: (state: FullscreenState) => void;
    const event = new Promise<{ source: 'event'; state: FullscreenState }>(resolve => { complete = state => resolve({ source: 'event', state }); });
    const transition = { id, complete }; this.transition = transition;
    try {
      const reply = this.options.client.setReaderFullscreen(id, fullscreen).then(state => ({ source: 'reply' as const, state }));
      const outcome = await bounded(Promise.race([reply, event]), this.options.transitionTimeoutMs ?? 12_000, 'WINDOW_IPC_TIMEOUT');
      const result = outcome.state;
      if (outcome.source === 'reply' && (result.operationId !== id || result.requested !== fullscreen)) throw 'IPC_PAYLOAD_INVALID';
      if (observed === this.observation) {
        this.actual = result.actual; this.confirmed = result.confirmed;
        if (result.confirmed) this.appliedSequence = sequence;
      }
      if (this.confirmed && this.actual === fullscreen && (!fullscreen || this.desired)) this.exitFence = false;
    } catch (cause) {
      if (fullscreen && this.context?.ownsFullscreen) this.exitFence = true;
      if (observed === this.observation) {
        const beforeQuery = this.observation;
        try {
          const state = await this.queryNative();
          if (beforeQuery === this.observation) { this.actual = state.actual; this.confirmed = state.confirmed; }
        } catch {
          if (beforeQuery === this.observation) { this.actual = null; this.confirmed = false; }
        }
      }
      throw cause;
    } finally {
      if (this.transition === transition) this.transition = undefined;
      this.inFlight = false; this.nativeDirection = null;
    }
  }
  private queryNative(): Promise<FullscreenState> {
    return bounded(this.options.client.getReaderFullscreenState(), this.options.queryTimeoutMs ?? 3_000, 'WINDOW_QUERY_TIMEOUT');
  }
  private captureAnchor(refresh = false): void {
    const context = this.context;
    if (!context || (context.anchorCaptured && !refresh) || !context.ready || !sameTarget(this.options.workspace.current(), context.target)) return;
    try {
      context.anchor = this.options.workspace.captureAnchor(context.target); context.anchorCaptured = true;
      context.anchorError = undefined;
    } catch (cause) { context.anchorError = nativeFailure(cause, 'fullscreen-anchor'); this.fail(context.anchorError); }
  }
  private async restore(reason: string): Promise<void> {
    const context = this.context;
    if (!context) return;
    await this.options.workspace.restore(context.snapshot, { target: context.target, anchor: context.anchor,
      sameDocument: sameDocument(this.options.workspace.current(), context.target), reason });
    if (this.context === context) this.context = undefined;
  }
  private isNormal(): boolean { return !this.desired && !this.exitFence && !this.context && this.status.phase === 'normal'; }
  private publish(phase: FullscreenPhase, error: ReaderError | null): void {
    this.status = Object.freeze({ phase, desired: this.desired, actual: this.actual, confirmed: this.confirmed,
      active: this.actual === true && this.confirmed && !!this.context?.activated
        && sameTarget(this.options.workspace.current(), this.context.target),
      target: this.context?.target ?? null, error });
    this.observe(() => this.options.onState?.(this.status));
  }
  private fail(cause: unknown): void {
    const failure = nativeFailure(cause, 'reader-fullscreen');
    this.publish('failed', failure.error);
    this.observe(() => this.options.onError?.(failure));
  }
  private observe(callback: () => void): void { try { callback(); } catch { /* Presentation observers cannot change native truth. */ } }
}
