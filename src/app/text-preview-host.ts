import { copyViewState, textPreferences, type DocumentEntry, type ViewState } from '../domain/document';
import { normalizeError, type ReaderError } from '../domain/errors';
import type { OutlineItem, OutlineTarget } from '../domain/outline';
import type { TextSnapshot } from '../editor/buffers';
import { sameStamp, type PreviewStamp } from '../formatters/contracts';
import type { PreviewSearchTarget } from '../search/contracts';
import { guardPreviewSearchTarget } from '../search/target';
import type { IdleTrimTask, RendererEvent, RendererSurface, ResourceScope, SourceViewport, TextPreviewAdapter, TextPreviewFactory } from '../renderers/contracts';

export interface TextPreviewActivation {
  readonly snapshot: TextSnapshot;
  readonly resources: ResourceScope;
  readonly resourceScopeToken: string;
  readonly sourceViewport?: SourceViewport;
  readonly formatting?: boolean;
  readonly wrap?: boolean;
  readonly allowHtmlScripts?: boolean;
}
export type TextPreviewHostEvent = Readonly<{ stamp: PreviewStamp }> & (
  | { type: 'pending'; renderedRevision: number | null }
  | { type: 'ready'; outline: readonly OutlineItem[] }
  | { type: 'failed'; error: ReaderError; retainedBody: boolean; renderedRevision: number | null }
  | { type: 'renderer'; event: RendererEvent }
  | { type: 'captured'; viewState: ViewState }
);
interface Run {
  stamp: PreviewStamp; baseVersion?: string; abort: AbortController; searchAbort: AbortController; search?: PreviewSearchTarget; scope: ResourceScope; adapter?: TextPreviewAdapter;
  container?: HTMLElement; notices: RendererEvent[]; disposal?: Promise<void>; viewRevision: number; allowHtmlScripts?: boolean;
}
/** Owns only run-local resources. The activation's independent native scope belongs to its caller. */
function childScope(parent: ResourceScope): ResourceScope {
  const cleanups: (() => void | Promise<void>)[] = []; let disposed = false, disposal: Promise<void> | undefined;
  return {
    own(cleanup) { if (disposed) void Promise.resolve().then(cleanup).catch(() => {}); else cleanups.push(cleanup); },
    ...(parent.resolve ? { resolve: (...args: Parameters<NonNullable<ResourceScope['resolve']>>) => {
      if (disposed) return Promise.reject(new DOMException('Cancelled', 'AbortError'));
      return parent.resolve!(...args);
    } } : {}),
    dispose() { disposed = true; return disposal ??= Promise.allSettled(cleanups.splice(0).map(cleanup => Promise.resolve().then(cleanup))).then(() => {}); },
  };
}
export class TextPreviewHost {
  private generation = -1;
  private entry?: DocumentEntry;
  private input?: TextPreviewActivation;
  private requested?: PreviewStamp;
  private pending?: Run;
  private committed?: Run;
  private timer?: ReturnType<typeof setTimeout>;
  private settleTimer?: () => void;
  private readonly cleanups = new Set<Promise<void>>();
  private disposed = false;
  private disposal?: Promise<void>;
  private idleTask?: IdleTrimTask;
  private idleHolds = 0;
  private preparing = 0;
  constructor(private readonly options: { surface: RendererSurface; factory: TextPreviewFactory; onEvent(event: TextPreviewHostEvent): void; debounceMs?: number }) { options.factory.claimHost?.(); }
  /** Covers caller-owned navigation/read scopes before a new preview request exists. */
  holdIdle(): () => void {
    this.cancelIdle(); this.idleHolds++; let released = false;
    return () => { if (!released) { released = true; this.idleHolds--; this.armIdle(); } };
  }
  private cancelIdle(): void { const task = this.idleTask; this.idleTask = undefined; task?.(); }
  private canTrim(): boolean { return !this.disposed && !this.idleHolds && !this.preparing && !this.pending && this.timer === undefined && !this.cleanups.size; }
  private armIdle(): void {
    if (!this.canTrim() || this.idleTask) return;
    this.idleTask = this.options.factory.scheduleIdleTrim?.([this.entry?.id, this.committed?.stamp.documentId],
      () => this.canTrim(), task => { if (this.idleTask === task) this.idleTask = undefined; });
  }
  activate(entry: DocumentEntry, generation: number, input: TextPreviewActivation): Promise<void> {
    this.validate(input.snapshot, entry); this.advance(generation);
    this.revokeHtmlScripts(); this.cancel();
    if (this.entry?.id !== entry.id) this.release();
    this.entry = entry; this.input = { ...input, snapshot: Object.freeze({ ...input.snapshot }) };
    return this.request('render');
  }
  update(snapshot: TextSnapshot, options?: { immediate?: boolean }): Promise<void> {
    if (!this.entry || !this.input || this.disposed) return Promise.resolve();
    this.validate(snapshot, this.entry);
    if (snapshot.bufferRevision < this.input.snapshot.bufferRevision) return Promise.resolve();
    this.revokeHtmlScripts();
    this.input = { ...this.input, snapshot: Object.freeze({ ...snapshot }) };
    return this.request(options?.immediate ? 'replace' : 'edit');
  }
  reload(generation?: number): Promise<void> {
    if (!this.entry || !this.input || this.disposed) return Promise.resolve();
    if (generation !== undefined) this.advance(generation);
    this.revokeHtmlScripts();
    return this.request('render');
  }
  /** Remove both staged and visible author-script pages before scheduling their replacement. */
  revokeHtmlScripts(): void {
    if (this.input?.allowHtmlScripts) {
      this.input = { ...this.input, allowHtmlScripts: false };
      this.requested = undefined;
      this.cancel();
    }
    if (this.committed?.allowHtmlScripts) this.release();
  }
  capture(): ViewState | null {
    if (!this.committed?.adapter) return null;
    try { return copyViewState(this.committed.adapter.capture()); } catch { return null; }
  }
  async navigate(target: OutlineTarget): Promise<void> {
    const run = this.committed;
    if (!run || !this.currentBody(run)) return;
    try { await run.adapter!.navigate(target); }
    catch (cause) { if (this.currentBody(run)) this.publish(run, { type: 'diagnostic', error: normalizeError(cause, run.stamp.requestId) }); }
  }
  async readRenderedText(documentId: string, signal: AbortSignal): Promise<string> {
    const run = this.committed;
    if (!run?.adapter?.readRenderedText || run.stamp.documentId !== documentId || !this.currentBody(run)) throw new Error('PREVIEW_UNAVAILABLE');
    const text = await run.adapter.readRenderedText(signal);
    signal.throwIfAborted();
    if (!this.currentBody(run)) throw new DOMException('Preview changed', 'AbortError');
    return text;
  }
  getSearchTarget(): PreviewSearchTarget | null {
    const run = this.committed;
    if (!run || !this.currentBody(run)) return null;
    if (run.search) return run.search;
    const target = run.adapter?.getSearchTarget?.();
    if (!target || !sameStamp(target.stamp, run.stamp)) return null;
    return run.search = guardPreviewSearchTarget(target, () => this.currentBody(run), run.searchAbort.signal);
  }
  isInteractive(documentId: string, generation: number): boolean {
    return !!this.committed && this.currentBody(this.committed) && documentId === this.entry?.id && generation === this.generation;
  }
  async clear(generation: number): Promise<void> {
    this.advance(generation); this.cancel(); this.release(); this.entry = undefined; this.input = undefined; this.requested = undefined;
    await Promise.all([...this.cleanups]);
    this.armIdle();
  }
  dispose(): Promise<void> {
    if (this.disposal) return this.disposal;
    this.disposed = true; this.cancel(); this.release(); this.entry = undefined; this.input = undefined; this.requested = undefined;
    // Claim/release is host-scoped, separate from each candidate adapter's scope.
    // Dispose even an idle formatter; never wait for an uncooperative prepare to finish.
    const factoryCleanup = Promise.resolve().then(() => this.options.factory.dispose?.());
    return this.disposal = Promise.all([...this.cleanups, factoryCleanup]).then(() => {});
  }
  private validate(snapshot: TextSnapshot, entry: DocumentEntry): void {
    if (entry.kind === 'pdf' || snapshot.documentId !== entry.id || snapshot.kind !== entry.kind || !Number.isSafeInteger(snapshot.bufferRevision) || snapshot.bufferRevision < 0) throw new Error('TEXT_PREVIEW_CONTRACT');
  }
  private advance(generation: number): void {
    if (this.disposed) throw new Error('TextPreviewHost disposed');
    if (!Number.isSafeInteger(generation) || generation < 0 || generation <= this.generation) throw new RangeError('Renderer generation must increase');
    this.generation = generation;
    this.cancelIdle();
  }
  private request(reason: 'render' | 'edit' | 'replace'): Promise<void> {
    this.cancelIdle();
    this.cancel();
    const stamp = this.requested = Object.freeze({ documentId: this.entry!.id, rendererGeneration: this.generation, bufferRevision: this.input!.snapshot.bufferRevision, requestId: crypto.randomUUID() });
    this.committed?.searchAbort.abort();
    this.committed?.adapter?.setInteractive?.(false);
    this.emit({ type: 'pending', stamp, renderedRevision: this.committed?.stamp.bufferRevision ?? null });
    if (reason !== 'edit') return this.start(stamp, this.input!, reason === 'replace');
    return new Promise(resolve => {
      this.settleTimer = resolve;
      this.timer = setTimeout(() => { this.timer = undefined; this.settleTimer = undefined; void this.start(stamp, this.input!).then(resolve); }, this.options.debounceMs ?? 200);
    });
  }
  private current(run: Run): boolean { return !this.disposed && !run.abort.signal.aborted && !!this.requested && sameStamp(run.stamp, this.requested); }
  private currentBody(run: Run): boolean { return this.committed === run && this.current(run); }
  private async start(stamp: PreviewStamp, input: TextPreviewActivation, replacement = false): Promise<void> {
    if (!this.requested || !sameStamp(stamp, this.requested) || this.disposed) return;
    const run: Run = { stamp, baseVersion: input.snapshot.baseVersion, abort: new AbortController(), searchAbort: new AbortController(), scope: childScope(input.resources), notices: [], viewRevision: 0, allowHtmlScripts: input.allowHtmlScripts };
    this.preparing++;
    this.pending = run;
    try {
      const context = { documentId: stamp.documentId, generation: stamp.rendererGeneration, signal: run.abort.signal, resources: run.scope, publish: (event: RendererEvent) => this.publish(run, event) };
      const adapter = await this.options.factory(input.snapshot.kind, context, { allowHtmlScripts: input.allowHtmlScripts });
      // A loader may ignore cancellation; dispose its late allocation explicitly.
      if (!this.current(run)) { await adapter.dispose(); return; }
      run.adapter = adapter; adapter.setInteractive?.(false);
      await adapter.prepareText({ ...input, stamp }, context);
      if (!this.current(run)) return;
      const old = this.committed;
      let outline: readonly OutlineItem[] | undefined;
      if (replacement && old?.adapter && old.container && adapter.tryRefresh
        && old.baseVersion && run.baseVersion && old.baseVersion !== run.baseVersion
        && old.stamp.documentId === stamp.documentId && old.stamp.rendererGeneration === stamp.rendererGeneration
        && stamp.bufferRevision > old.stamp.bufferRevision) {
        const state = this.restoreState();
        if (!this.current(run)) return;
        outline = adapter.tryRefresh(old.adapter, state);
      }
      if (outline && old) {
        // No await between the final stamp check, DOM handoff and ownership
        // change. Retire the old searches, callbacks and resources as usual.
        run.container = old.container;
        old.container = undefined;
      } else {
        run.container = this.options.surface.stage();
        await adapter.mount(run.container);
        if (!this.current(run)) return;
        let revision: number;
        do {
          revision = old?.viewRevision ?? 0;
          await adapter.restore(this.restoreState());
          if (!this.current(run)) return;
        } while (revision !== (old?.viewRevision ?? 0));
        outline = adapter.getOutline();
        this.options.surface.commit(run.container);
      }
      this.committed = run; this.pending = undefined;
      if (old) void this.disposeRun(old);
      adapter.setInteractive?.(true);
      this.emit({ type: 'ready', stamp, outline });
      for (const event of run.notices.splice(0)) this.publish(run, event);
    } catch (cause) {
      if (this.current(run)) {
        this.pending = undefined;
        if (run.allowHtmlScripts) void this.disposeRun(run);
        this.emit({ type: 'failed', stamp, error: normalizeError(cause, stamp.requestId), retainedBody: !!this.committed, renderedRevision: this.committed?.stamp.bufferRevision ?? null });
      }
    } finally { if (this.committed !== run) void this.disposeRun(run); this.preparing--; this.armIdle(); }
  }
  private restoreState(): ViewState {
    const saved = this.capture(), view = this.entry!.viewState;
    // Keep the live reading position and the latest workspace preferences.
    return saved && saved.kind === view.kind && saved.kind !== 'pdf' && view.kind !== 'pdf'
      ? { ...saved, ...textPreferences(view),
        ...('syncEnabled' in view ? { syncEnabled: view.syncEnabled } : {}) } : view;
  }
  private publish(run: Run, event: RendererEvent): void {
    if (!this.current(run)) return;
    if (this.committed !== run) {
      if (event.type === 'view' || event.type === 'outline') return;
      // Mount can report the first heading before restore reaches the saved position.
      if (event.type === 'current-heading') {
        const previous = run.notices.findIndex(notice => notice.type === 'current-heading');
        if (previous >= 0) run.notices.splice(previous, 1);
      }
      run.notices.push(event);
      return;
    }
    if (event.type === 'view') run.viewRevision++;
    this.emit({ type: 'renderer', stamp: run.stamp, event });
  }
  private release(): void {
    const run = this.committed; if (!run) return;
    const state = this.capture(); if (state) this.emit({ type: 'captured', stamp: run.stamp, viewState: state });
    this.committed = undefined; void this.disposeRun(run);
  }
  private cancel(): void {
    this.cancelIdle();
    clearTimeout(this.timer); this.timer = undefined; this.settleTimer?.(); this.settleTimer = undefined;
    const run = this.pending; this.pending = undefined; if (run) void this.disposeRun(run);
  }
  private disposeRun(run: Run): Promise<void> {
    if (run.disposal) return run.disposal;
    run.searchAbort.abort(); run.abort.abort();
    if (run.container) { try { this.options.surface.remove(run.container); } catch { /* Continue releasing other owners. */ } }
    run.disposal = Promise.resolve().then(async () => { try { await run.adapter?.dispose(); } finally { await run.scope.dispose(); } }).catch(() => {});
    this.cleanups.add(run.disposal); void run.disposal.then(() => { this.cleanups.delete(run.disposal!); this.armIdle(); }); return run.disposal;
  }
  private emit(event: TextPreviewHostEvent): void { try { this.options.onEvent(event); } catch { /* Subscribers cannot interrupt ownership transitions. */ } }
}
