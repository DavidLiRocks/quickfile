import { copyViewState, type DocumentEntry, type DocumentId, type ViewState } from '../domain/document';
import { normalizeError, readerError, ReaderFailure, type ReaderError } from '../domain/errors';
import { assertDocumentSize } from '../domain/limits';
import type { OutlineItem, OutlineTarget } from '../domain/outline';
import type { PdfCommand, PdfPreviewStatus, PreviewCapabilities, PreviewNavigationResult, PreviewSearchTarget } from '../search/contracts';
import { guardPreviewSearchTarget } from '../search/target';
import type {
  AuthorizedRead, DocumentSource, RendererAdapter, RendererEvent, RendererFactory, RendererSurface,
} from '../renderers/contracts';

const INITIAL_PDF_RETRY_WINDOW_MS = 10_000;

type Stamp = Readonly<{ documentId: DocumentId; generation: number }>;
export type HostEvent = Stamp & (
  | Readonly<{ type: 'ready'; outline: readonly OutlineItem[] }>
  | Readonly<{ type: 'failed'; error: ReaderError; retainedBody: boolean }>
  | Readonly<{ type: 'captured'; viewState: ViewState }>
  | Readonly<{ type: 'renderer'; event: RendererEvent }>
);

type ReloadCandidate = ({ read: AuthorizedRead; historyVersion?: never } | { historyVersion: number | null; read?: never }) & {
  beforeCommit(): Promise<void>;
  signal: AbortSignal;
};

interface RenderRun {
  readonly historyVersion?: number;
  readonly entry: DocumentEntry;
  readonly generation: number;
  readonly abort: AbortController;
  readonly capabilitiesAbort: AbortController;
  search?: PreviewSearchTarget;
  releaseStatus?: () => void;
  readonly restoreState: ViewState;
  viewRevision: number;
  readonly notices: RendererEvent[];
  stagedOutline?: readonly OutlineItem[];
  adapter?: RendererAdapter;
  read?: AuthorizedRead;
  container?: HTMLElement;
  disposal?: Promise<void>;
}

export function domRendererSurface(root: HTMLElement): RendererSurface {
  return {
    stage() {
      const container = root.ownerDocument.createElement('div');
      container.inert = true;
      container.style.cssText = 'position:absolute;inset:0;visibility:hidden;pointer-events:none';
      root.append(container);
      return container;
    },
    commit(container) {
      // The candidate is already attached for layout. Re-inserting it through
      // replaceChildren resets nested WKWebView scroll areas and iframe contexts.
      // Keep its identity/attachment and remove only the superseded surfaces.
      container.inert = false;
      container.style.cssText = '';
      for (const child of [...root.childNodes]) if (child !== container) child.remove();
      for (const frame of container.querySelectorAll('iframe')) {
        // WebKit can keep the hidden stage's inactive scroll area until the
        // visible frame actually resizes. A synchronous reflow alone is not
        // reliable when opening the outline no longer resizes the preview.
        // Leave the authored height intact and lift the cap after one paint.
        if (!frame.clientHeight) continue;
        const previous = frame.style.maxHeight;
        frame.style.maxHeight = 'calc(100% - 1px)';
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (frame.style.maxHeight === 'calc(100% - 1px)') frame.style.maxHeight = previous;
        }));
      }
    },
    remove(container) { container.remove(); },
  };
}

export class RendererHost {
  private generation = -1;
  private activeDocumentId: DocumentId | null = null;
  private pending: RenderRun | null = null;
  private committed: RenderRun | null = null;
  private disposed = false;
  private disposal?: Promise<void>;
  private readonly cleanups = new Set<Promise<void>>();
  private readonly statusListeners = new Set<(status: PdfPreviewStatus | null) => void>();

  constructor(private readonly options: Readonly<{
    source: DocumentSource;
    factory: RendererFactory;
    surface: RendererSurface;
    onEvent: (event: HostEvent) => void;
    onDiagnostic?: (error: ReaderError) => void;
  }>) {}

  activate(entry: DocumentEntry, generation: number): Promise<void> {
    this.advance(generation, entry.id);
    this.cancelPending();
    this.releaseCommitted();
    return this.start(entry, generation, entry.viewState, 'activate');
  }

  reload(entry: DocumentEntry, generation: number, candidate?: ReloadCandidate): Promise<void> {
    const retained = this.committed?.entry.id === entry.id ? this.committed : null;
    const viewState = retained ? this.captureRun(retained) ?? entry.viewState : entry.viewState;
    this.advance(generation, entry.id);
    this.cancelPending();
    if (!retained) this.releaseCommitted();
    return this.start(entry, generation, viewState, 'reload', candidate);
  }
  /** Prepare from an existing immutable candidate. Adopt only after full adapter
   * prepare/mount/restore succeeds; recheck selection again before surface swap. */
  reloadCandidate(entry: DocumentEntry, generation: number, read: AuthorizedRead, beforeCommit: () => Promise<void>, signal: AbortSignal): Promise<void> {
    return this.reload(entry, generation, { read, beforeCommit, signal });
  }

  clear(generation: number): void {
    this.advance(generation, null);
    this.cancelPending();
    this.releaseCommitted();
  }

  /** An initial PDF has no committed position to capture. Retained reloads
   * and history previews keep their existing owner until close commits. */
  cancelInitialPdf(): Promise<void> | undefined {
    const run = this.pending;
    if (this.committed || run?.entry.kind !== 'pdf') return;
    this.pending = null;
    return this.disposeRun(run);
  }

  capture(): ViewState | null {
    return this.committed ? this.captureRun(this.committed) : null;
  }
  diskRevision(): string | null { return this.committed?.read?.document.diskRevision ?? null; }
  historyVersion(): number | null { return this.committed?.historyVersion ?? null; }

  isInteractive(documentId: string, generation: number): boolean {
    return !!this.committed && this.generation === generation && this.committed.entry.id === documentId
      && this.capabilitiesCurrent(this.committed);
  }
  /** Adapter authority belongs to the committed body, not an in-flight reload. */
  isRendererInteractive(documentId: string, generation: number): boolean {
    return !!this.committed && this.committed.generation === generation && this.committed.entry.id === documentId
      && this.capabilitiesCurrent(this.committed);
  }

  async navigate(target: OutlineTarget): Promise<void> {
    const run = this.committed;
    if (!run?.adapter || target.kind !== run.entry.kind) return;
    try { await run.adapter.navigate(target); }
    catch (cause) {
      if (this.committed === run && !this.disposed) this.diagnose(cause, run);
    }
  }

  async readRenderedText(documentId: string, signal: AbortSignal): Promise<string> {
    const run = this.committed;
    if (!run?.adapter?.readRenderedText || run.entry.id !== documentId || !this.capabilitiesCurrent(run)) throw new Error('PREVIEW_UNAVAILABLE');
    const text = await run.adapter.readRenderedText(signal);
    signal.throwIfAborted();
    if (!this.capabilitiesCurrent(run)) throw new DOMException('Preview changed', 'AbortError');
    return text;
  }
  getSearchTarget(): PreviewSearchTarget | null {
    const run = this.committed;
    if (!run || !this.capabilitiesCurrent(run)) return null;
    if (run.search) return run.search;
    const target = this.capabilities(run).getSearchTarget?.();
    if (!target || target.stamp.documentId !== run.entry.id || target.stamp.rendererGeneration !== run.generation) return null;
    return run.search = guardPreviewSearchTarget(target, () => this.capabilitiesCurrent(run), run.capabilitiesAbort.signal);
  }
  async command(command: PdfCommand): Promise<PreviewNavigationResult> {
    const run = this.committed;
    if (!run || !this.capabilitiesCurrent(run)) return { accepted: false, reason: 'UNAVAILABLE' };
    const capability = this.capabilities(run).command;
    if (!capability) return { accepted: false, reason: 'UNSUPPORTED' };
    try {
      const result = await capability.call(run.adapter, command);
      return this.capabilitiesCurrent(run) ? result : { accepted: false, reason: 'STALE_RESULT' };
    } catch (cause) { if (this.capabilitiesCurrent(run)) this.diagnose(cause, run); return { accepted: false, reason: 'COMMAND_FAILED' }; }
  }
  getPreviewStatus(): PdfPreviewStatus | null {
    const run = this.committed;
    const status = run && this.capabilitiesCurrent(run) ? this.capabilities(run).getPreviewStatus?.() ?? null : null;
    return status ? { ...status, generation: this.generation } : null;
  }
  subscribePreviewStatus(listener: (status: PdfPreviewStatus | null) => void): () => void {
    this.statusListeners.add(listener); try { listener(this.getPreviewStatus()); } catch { /* Subscriber errors do not own renderer state. */ } return () => this.statusListeners.delete(listener);
  }
  private capabilities(run: RenderRun): PreviewCapabilities & { setInteractive?(enabled: boolean): void } { return run.adapter as RendererAdapter & PreviewCapabilities; }
  private capabilitiesCurrent(run: RenderRun): boolean {
    return !this.disposed && this.committed === run && run.entry.id === this.activeDocumentId && !run.abort.signal.aborted && !run.capabilitiesAbort.signal.aborted;
  }
  private publishStatus(status: PdfPreviewStatus | null): void { for (const listener of this.statusListeners) { try { listener(status ? { ...status, generation: this.generation } : null); } catch { /* Subscribers cannot interrupt renderer ownership. */ } } }

  dispose(): Promise<void> {
    if (this.disposal) return this.disposal;
    this.disposed = true;
    this.activeDocumentId = null;
    this.publishStatus(null); this.statusListeners.clear();
    this.cancelPending();
    this.releaseCommitted();
    // Never wait for uncooperative prepare/open promises. Their continuations release late results.
    this.disposal = Promise.all([...this.cleanups]).then(() => undefined);
    return this.disposal;
  }

  private advance(generation: number, id: DocumentId | null): void {
    if (this.disposed) throw new Error('RendererHost disposed');
    if (!Number.isSafeInteger(generation) || generation < 0 || generation <= this.generation) {
      throw new RangeError('Renderer generation must increase');
    }
    if (this.committed && this.committed.entry.id !== id) {
      this.committed.capabilitiesAbort.abort(); this.committed.releaseStatus?.(); this.committed.releaseStatus = undefined;
      this.capabilities(this.committed).setInteractive?.(false);
    }
    this.generation = generation;
    this.activeDocumentId = id;
    // Same-document staging leaves the committed body's real capabilities and
    // their cancellation lifetime intact until a replacement actually commits.
    this.publishStatus(this.getPreviewStatus());
  }

  private async openInitialPdf(run: RenderRun, open: () => Promise<AuthorizedRead>): Promise<AuthorizedRead> {
    // Without a committed revision the watcher cannot recover a rejected first snapshot.
    // Bound only the extra capture, counting time already spent on the original open.
    const deadline = performance.now() + INITIAL_PDF_RETRY_WINDOW_MS;
    try { return await open(); }
    catch (cause) {
      const remaining = deadline - performance.now();
      if (!this.current(run) || this.committed || remaining <= 0 || !(cause instanceof ReaderFailure)
        || cause.error.scope !== 'document' || cause.error.code !== 'FILE_CHANGED' || !cause.error.retryable) throw cause;

      const { signal } = run.abort;
      let stop!: () => void;
      const stopped = new Promise<null>(resolve => { stop = () => resolve(null); });
      const timer = setTimeout(stop, remaining);
      signal.addEventListener('abort', stop, { once: true });
      try {
        const retry = open();
        const read = await Promise.race([retry, stopped]);
        if (read && performance.now() < deadline) return read;
        // Native capture may finish after cancellation. Never publish its lease.
        void retry.then(late => this.cleanupRead(late, run), () => {});
        throw cause;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', stop);
      }
    }
  }

  private async start(entry: DocumentEntry, generation: number, viewState: ViewState, mode: 'activate' | 'reload', candidate?: ReloadCandidate): Promise<void> {
    const run: RenderRun = { entry, generation, abort: new AbortController(), capabilitiesAbort: new AbortController(), restoreState: copyViewState(viewState),
      viewRevision: 0, notices: [], historyVersion: candidate?.historyVersion ?? undefined };
    this.pending = run;
    const cancel = () => run.abort.abort();
    candidate?.signal.addEventListener('abort', cancel, { once: true });
    if (candidate?.signal.aborted) run.abort.abort();
    try {
      if (entry.fileRef === null) throw new ReaderFailure(entry.lastError ?? readerError('FILE_NOT_FOUND', this.operationId(run), { retryable: true }));
      const open = () => this.options.source.open(entry, { generation, signal: run.abort.signal, historyVersion: run.historyVersion });
      const read = candidate?.read ?? await (mode === 'activate' && entry.kind === 'pdf' ? this.openInitialPdf(run, open) : open());
      if (!this.current(run)) {
        await this.cleanupRead(read, run);
        return;
      }
      run.read = read;
      if (read.document.documentId !== entry.id || read.document.kind !== entry.kind) {
        throw new ReaderFailure(readerError('READ_CONTRACT', this.operationId(run)));
      }
      assertDocumentSize(entry.kind, read.document.sizeBytes, this.operationId(run));
      run.adapter = this.options.factory(entry.kind);
      await run.adapter.prepare(read.document, {
        documentId: entry.id, generation, signal: run.abort.signal, resources: read.resources,
        publish: event => this.publish(run, event),
      });
      if (!this.current(run)) return;
      this.capabilities(run).setInteractive?.(false);
      run.container = this.options.surface.stage();
      await run.adapter.mount(run.container);
      if (!this.current(run)) return;
      // Reading can continue while a reload is preparing. Restore the latest position,
      // including user changes received during an asynchronous iframe restoration.
      let retained: RenderRun | null;
      let viewRevision: number;
      do {
        retained = this.committed?.entry.id === entry.id ? this.committed : null;
        viewRevision = retained?.viewRevision ?? 0;
        await run.adapter.restore(retained ? this.captureRun(retained) ?? run.restoreState : run.restoreState);
        if (!this.current(run)) return;
      } while (retained && retained === this.committed && retained.viewRevision !== viewRevision);
      run.stagedOutline = run.adapter.getOutline();
      if (candidate) { await candidate.beforeCommit(); if (!this.current(run) || candidate.signal.aborted) return; }
      const outline = run.stagedOutline;
      run.stagedOutline = undefined;
      const old = this.committed;
      this.options.surface.commit(run.container);
      this.committed = run;
      this.pending = null;
      this.capabilities(run).setInteractive?.(true);
      const subscribe = this.capabilities(run).subscribePreviewStatus;
      if (subscribe) run.releaseStatus = subscribe.call(run.adapter, status => { if (this.capabilitiesCurrent(run)) this.publishStatus(status); });
      else this.publishStatus(this.getPreviewStatus());
      if (old) this.disposeRun(old);
      this.emit({ type: 'ready', documentId: entry.id, generation, outline });
      for (const event of run.notices.splice(0)) this.publish(run, event);
    } catch (cause) {
      if (this.current(run)) {
        this.pending = null;
        // The history popup reports its own failure. Keep the live reader usable.
        if (candidate?.historyVersion !== undefined) throw cause;
        const error = normalizeError(cause, this.operationId(run));
        this.emit({ type: 'failed', documentId: entry.id, generation,
          error, retainedBody: this.committed?.entry.id === entry.id });
      }
      if (candidate) throw cause;
    } finally {
      candidate?.signal.removeEventListener('abort', cancel);
      if (this.pending === run) this.pending = null;
      if (this.committed !== run) this.disposeRun(run);
    }
  }

  private current(run: RenderRun): boolean {
    return !this.disposed && !run.abort.signal.aborted && this.pending === run
      && this.generation === run.generation && this.activeDocumentId === run.entry.id;
  }

  private publish(run: RenderRun, event: RendererEvent): void {
    if (this.disposed || run.abort.signal.aborted || this.activeDocumentId !== run.entry.id) return;
    if (this.committed !== run) {
      // PDF bookmarks may arrive between the final snapshot and adoption.
      // Keep the newest result private until this candidate actually commits.
      if (event.type === 'outline' && run.stagedOutline && this.current(run)) run.stagedOutline = event.outline;
      // Outline is read after restore, and provisional positions must not replace the
      // requested anchor. Preserve preparation diagnostics only for a successful commit.
      if (this.current(run) && (event.type === 'diagnostic' || event.type === 'empty' || event.type === 'current-heading')) {
        if (event.type === 'current-heading') {
          const previous = run.notices.findIndex(notice => notice.type === 'current-heading');
          if (previous >= 0) run.notices.splice(previous, 1);
        }
        run.notices.push(event);
      }
      return;
    }
    if (event.type === 'view') run.viewRevision += 1;
    // During reload the retained body is still the current interactive reader. Stamp its
    // events with the current operation; discarded candidates can never enter this branch.
    this.emit({ type: 'renderer', documentId: run.entry.id, generation: this.generation, event });
  }

  private captureRun(run: RenderRun): ViewState | null {
    try {
      const state = run.adapter!.capture();
      if (state.kind !== run.entry.kind) throw new Error('View kind mismatch');
      return copyViewState(state);
    } catch (cause) { this.diagnose(cause, run); return null; }
  }

  private releaseCommitted(): void {
    const run = this.committed;
    if (!run) return;
    const viewState = this.captureRun(run);
    // Capture is stamped with the body's generation for the controller to associate with
    // the old entry; it is not an async VIEW_CHANGED action for the newly active entry.
    if (viewState) this.emit({ type: 'captured', documentId: run.entry.id, generation: run.generation, viewState });
    this.committed = null;
    this.disposeRun(run);
  }

  private cancelPending(): void {
    const run = this.pending;
    this.pending = null;
    if (run && run !== this.committed) this.disposeRun(run);
  }

  private disposeRun(run: RenderRun): Promise<void> {
    if (run.disposal) return run.disposal;
    run.capabilitiesAbort.abort(); run.releaseStatus?.(); run.releaseStatus = undefined;
    run.abort.abort();
    if (run.container) {
      try { this.options.surface.remove(run.container); }
      catch (cause) { this.diagnose(cause, run); }
    }
    // Install the promise before cleanup runs so reentrant disposal remains idempotent.
    run.disposal = Promise.resolve().then(async () => {
      try { await run.adapter?.dispose(); }
      catch (cause) { this.diagnose(cause, run); }
      if (run.read) await this.cleanupRead(run.read, run);
    });
    this.cleanups.add(run.disposal);
    void run.disposal.finally(() => { this.cleanups.delete(run.disposal!); });
    return run.disposal;
  }

  private async cleanupRead(read: AuthorizedRead, run: RenderRun): Promise<void> {
    try { await read.dispose(); }
    catch (cause) { this.diagnose(cause, run); }
  }

  private operationId(run: RenderRun): string { return `render:${run.generation}`; }
  private diagnose(cause: unknown, run: RenderRun): void {
    try { this.options.onDiagnostic?.(normalizeError(cause, this.operationId(run))); }
    catch { /* Diagnostics must not prevent subsequent cleanup. */ }
  }
  private emit(event: HostEvent): void {
    try { this.options.onEvent(event); }
    catch { /* A UI subscriber cannot take ownership of renderer cleanup. */ }
  }
}
