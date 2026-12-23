import { isSourceOnly, type DocumentEntry, type ViewState } from '../domain/document';
import { normalizeError, readerError, ReaderFailure, type ReaderError } from '../domain/errors';
import type { OutlineTarget } from '../domain/outline';
import type { NativeClient } from '../native/client';
import type { TextNativeClient } from '../native/text-client';
import type { PreviewSearchTarget } from '../search/contracts';
import type { PdfWorkspaceCommand, ReadingWorkspaceOptions } from '../ui/reading-workspace';
import type { DocumentHistoryContext } from '../ui/document-history-popup';
import type { TextPreviewFactory } from '../renderers/contracts';
import type { SettingsService } from '../ui/reading-preferences';
import { ReadingWorkspace } from '../ui/reading-workspace';
import { LazyDocumentDialogs } from './lazy-document-dialogs';
import { errorMessage, errorMessageRef } from '../ui/messages';
import { messageRef } from '../i18n/app';
import { DiagnosticStore } from './diagnostic-store';
import { domRendererSurface, type HostEvent } from './renderer-host';
import { TextPreviewHost, type TextPreviewHostEvent } from './text-preview-host';
import { TextSession } from './text-session';
import type { TextResourceLease } from './text-resource-source';
import type { BufferVersion } from '../editor/buffers';
import { saveResultPending, type SaveOutcome } from './save-coordinator';
import type { ActiveDocumentClient } from '../native/active-document-client';

interface Activation {
  entry: DocumentEntry; domainGeneration: number; rendererGeneration: number;
  abort: AbortController; revision: number; paged?: boolean; resources?: TextResourceLease; htmlScriptRevision?: number;
}
export interface EditingRuntimeOptions {
  settings?: SettingsService;
  htmlScriptsAvailable?: boolean;
  root: HTMLElement; client: NativeClient; textClient: TextNativeClient; factory: TextPreviewFactory;
  activeClient?: ActiveDocumentClient;
  onOwnerRecovered?(id: string, previousOwner: string, binding: import('../contracts/v03').WatchHandle): void;
  entryFor(id: string): DocumentEntry | undefined;
  onEvent(event: HostEvent): void;
  onView: ReadingWorkspaceOptions['onView'];
  reload(documentId: string, discardVersion?: BufferVersion): void | Promise<unknown>;
  onBuffersChanged?(): void;
  onDiskSaved?(documentId: string): void;
  onPreviewChanged?(): void;
  findPreview?(documentId: string): void;
  pdf?(documentId: string, command: PdfWorkspaceCommand, value?: number): Promise<unknown>;
  pdfHistory?(documentId: string): DocumentHistoryContext | undefined;
  readPdfText?(documentId: string, signal: AbortSignal): Promise<string>;
}

/** Product text lifecycle. The sole editable view lives outside the preview surface. */
export class EditingRuntime {
  readonly diagnostics = new DiagnosticStore();
  readonly dialogs = new LazyDocumentDialogs();
  readonly session: TextSession;
  readonly workspace: ReadingWorkspace;
  private readonly preview: TextPreviewHost;
  private readonly htmlScriptDialogs = new LazyDocumentDialogs();
  private readonly staticHtmlDocuments = new Set<string>();
  private htmlScriptPrompt?: BufferVersion;
  private active?: Activation;
  private generation = 0;
  private cleanup: Promise<void> = Promise.resolve();
  private releaseActive?: () => void;
  private readonly unsubscribe: () => void;
  private disposed = false;
  private previewFailure?: ReaderError;
  private readyStamp?: { documentId: string; generation: number; bufferRevision: number };
  private readonly waiters = new Set<() => void>();

  constructor(private readonly options: EditingRuntimeOptions) {
    this.session = new TextSession({ client: options.textClient, activeClient: options.activeClient, entryFor: options.entryFor, onOwnerRecovered: options.onOwnerRecovered,
      onSettled: () => options.onBuffersChanged?.(),
      activityBlocked: id => this.workspace?.isFormatting(id) ?? false,
      onOutcome: outcome => this.outcome(outcome), diagnose: error => this.diagnose(error, null) });
    this.workspace = new ReadingWorkspace(options.root, { buffers: this.session.buffers, diagnostics: this.diagnostics, settings: options.settings,
      capturePreview: () => this.preview.capture(),
      onSourceActivity: () => options.onBuffersChanged?.(),
      actions: { reload: id => options.reload(id), findPreview: options.findPreview, pdf: options.pdf,
        copyFile: async id => {
          // Reopening a path can renew its registration without remounting the editor.
          const entry = options.entryFor(id);
          if (!entry?.registrationId || entry.fileMissing) throw new Error('FILE_UNAVAILABLE');
          await options.client.copyDocumentFile(id, entry.registrationId);
        },
        readRenderedText: (id, signal) => options.entryFor(id)?.kind === 'pdf' && options.readPdfText
          ? options.readPdfText(id, signal) : this.preview.readRenderedText(id, signal),
        refreshPreview: id => {
          const run = this.active;
          if (!run || !this.current(run) || run.entry.id !== id || this.session.buffers.isComposing(id)) return;
          options.onPreviewChanged?.();
          // Resource setup can fail after the file has already been read. Reacquire
          // the scope via ensure(), which keeps the buffer and its undo history.
          if (!run.resources) {
            const entry = options.entryFor(id);
            if (entry && this.previewFailure) return this.activate(entry, run.domainGeneration);
            return;
          }
          return this.render(run);
        },
        history: id => {
          if (options.entryFor(id)?.kind === 'pdf') return options.pdfHistory?.(id);
          const run = this.active, registrationId = options.entryFor(id)?.registrationId;
          if (!run || run.entry.id !== id || !registrationId) return;
          return {
            binding: { documentId: id, registrationId },
            client: options.textClient,
            current: () => this.current(run) && options.entryFor(id)?.registrationId === registrationId,
          };
        },
        toggleHtmlScripts: options.htmlScriptsAvailable ? id => this.toggleHtmlScripts(id) : undefined },
      onView: (view, id, change) => {
        if (change === 'layout') options.onPreviewChanged?.();
        options.onView(view, id, change);
        const run = this.active;
        if (!run || run.entry.id !== id || run.abort.signal.aborted) return;
        const previous = run.entry.viewState;
        run.entry = { ...run.entry, viewState: view };
        if (change === 'zoom') return;
        if (view.kind === 'html' && view.mode === 'source' && this.resetHtmlScripts(run)) void this.render(run);
        else if (view.kind === 'html' && previous.kind === 'html' && previous.mode === 'source' &&
          view.mode !== 'source' && this.enableDefaultHtmlScripts(run)) void this.render(run);
        else if (view.kind !== 'pdf' && previous.kind !== 'pdf' && (view.wrap !== previous.wrap || view.codePreviewFormatting !== previous.codePreviewFormatting || ('syncEnabled' in view && 'syncEnabled' in previous && view.syncEnabled !== previous.syncEnabled))) {
          void this.render(run);
        }
      },
    });
    this.preview = new TextPreviewHost({ surface: domRendererSurface(this.workspace.previewRoot), factory: options.factory,
      onEvent: event => this.previewEvent(event) });
    this.unsubscribe = this.session.buffers.subscribe(event => {
      options.onBuffersChanged?.();
      const run = this.active;
      if (!run || run.entry.id !== event.documentId || !this.current(run)) return;
      if (event.type === 'close') { this.resetHtmlScripts(run); return; }
      if (!this.session.buffers.has(event.documentId)) return;
      if (this.session.buffers.isComposing(event.documentId)) { this.disableHtmlScripts(); return; }
      const revision = this.session.buffers.get(event.documentId).revision;
      const htmlHistory = event.type === 'history' && run.entry.kind === 'html';
      if (htmlHistory) this.staticHtmlDocuments.delete(event.documentId);
      else if (revision === run.revision || !run.resources) return;
      this.resetHtmlScripts(run);
      options.onPreviewChanged?.(); run.revision = revision; this.readyStamp = undefined;
      if (htmlHistory) {
        this.enableDefaultHtmlScripts(run);
        void this.render(run);
      } else void this.preview.update(this.session.buffers.capturePreview(event.documentId), { immediate: event.type === 'replace' });
    });
  }

  async activate(entry: DocumentEntry, domainGeneration: number, allowLargeHtml = false): Promise<void> {
    if (this.disposed) return;
    const releaseIdle = this.preview.holdIdle();
    try {
    const previous = this.active;
    previous?.abort.abort();
    this.resetHtmlScripts(previous);
    const run: Activation = { entry, domainGeneration, rendererGeneration: -1, abort: new AbortController(), revision: -1 };
    this.active = run; this.readyStamp = undefined; this.previewFailure = undefined;
    const presentation = this.session.buffers.has(entry.id) ? this.workspace.setDocument(entry)
      : this.workspace.setDocument(entry, { loading: true, title: messageRef('status.readingSource'), actions: [] });
    if (!presentation.accepted) throw new Error(presentation.reason);
    await this.clearPreview(previous);
    if (!this.current(run)) return;
    try {
      if (entry.fileRef === null) throw new ReaderFailure(entry.lastError ?? readerError('FILE_NOT_FOUND', 'text-activate'));
      try {
        await this.session.ensure(entry, domainGeneration, run.abort.signal, allowLargeHtml);
      } catch (cause) {
        if (entry.kind !== 'html' || !entry.registrationId || !(cause instanceof ReaderFailure)
          || this.session.buffers.has(entry.id)) throw cause;
        const limit = cause.error.code === 'FILE_TOO_LARGE';
        if (!limit && !(allowLargeHtml && cause.error.code === 'LINE_LIMIT')) throw cause;
        await this.openHtmlPages(run, entry.registrationId, limit ? undefined : cause.error);
        return;
      }
      if (!this.current(run)) return;
      const accepted = this.workspace.setDocument(run.entry);
      if (!accepted.accepted) throw new Error(accepted.reason);
      void this.workspace.refreshHistory();
      this.releaseActive?.(); this.releaseActive = this.session.buffers.retain(entry.id);
      run.revision = this.session.buffers.get(entry.id).revision;
      this.diagnostics.clear(entry.id, 'read');
      // The editor is the entire document surface. No resource lease or
      // second, read-only CodeMirror instance is needed for these files.
      if (isSourceOnly(entry.kind)) {
        this.readyStamp = { documentId: entry.id, generation: domainGeneration, bufferRevision: run.revision };
        this.options.onEvent({ type: 'ready', documentId: entry.id, generation: domainGeneration, outline: [] });
        this.notify();
        return;
      }
      this.workspace.setPreviewStatus({ documentId: entry.id, pending: true, stale: true, message: messageRef('preview.updating') });
      const { textResourceSource } = await import('./text-resource-source');
      if (!this.current(run)) return;
      const lease = await textResourceSource(this.options.client, this.options.textClient, error => this.diagnose(error, entry.id, 'resource')).open(entry, domainGeneration, run.abort.signal);
      if (!this.current(run)) { await lease.dispose(); return; }
      run.resources = lease;
      // Archives count as unsaved edits, but have a known saved version. Keep user drafts static.
      const buffer = this.session.buffers.get(entry.id);
      if (buffer.revision === run.revision && this.session.buffers.selectedHistoryVersion(entry.id) !== undefined) {
        this.enableDefaultHtmlScripts(run);
      }
      await this.render(run);
    } catch (cause) {
      if (!this.current(run)) return;
      const error = normalizeError(cause, 'text-activate');
      this.previewFailure = error;
      this.diagnose(error, entry.id, this.session.buffers.has(entry.id) ? 'resource' : 'read');
      if (!this.session.buffers.has(entry.id)) this.workspace.setDocument(entry, { title: messageRef('status.sourceFailed'), message: errorMessageRef(error) });
      this.workspace.setPreviewStatus({ documentId: entry.id, failed: true, stale: true, message: errorMessageRef(error) });
      this.options.onEvent({ type: 'failed', documentId: entry.id, generation: domainGeneration, error, retainedBody: false });
      this.notify();
    }
    } finally { releaseIdle(); }
  }
  isPaged(id: string): boolean {
    return this.active?.entry.id === id && !!this.active.paged;
  }
  private async openHtmlPages(run: Activation, registrationId: string, failure?: ReaderError): Promise<void> {
    if (!this.current(run)) return;
    const { entry, domainGeneration } = run;
    const { htmlPages } = await import('../ui/html-pages');
    const binding = { documentId: entry.id, registrationId };
    const restart = (preview: boolean) => {
      const current = this.options.entryFor(entry.id);
      if (!current || !this.current(run)) return;
      if (preview && current.viewState.kind === 'html' && current.viewState.mode === 'source') {
        const viewState = { ...current.viewState, mode: 'preview' as const };
        this.options.onView(viewState, current.id, 'layout');
        void this.activate({ ...current, viewState }, domainGeneration, true);
      } else void this.activate(current, domainGeneration, preview);
    };
    const content = await htmlPages({
      signal: run.abort.signal,
      read: (index, revision) => this.options.textClient.readHtmlPage(binding, index, revision),
      preview: () => restart(true), reload: () => restart(false),
    });
    if (!this.current(run)) return;
    this.releaseActive?.(); this.releaseActive = undefined;
    const presentation = this.workspace.setDocument(entry, { content });
    if (!presentation.accepted) throw new Error(presentation.reason);
    run.paged = true;
    this.diagnostics.clear(entry.id, 'read');
    this.diagnostics.remove(entry.id, 'system', 'external-update');
    if (failure) this.workspace.showFeedback(errorMessageRef(failure));
    this.readyStamp = { documentId: entry.id, generation: domainGeneration, bufferRevision: -1 };
    this.options.onEvent({ type: 'ready', documentId: entry.id, generation: domainGeneration, outline: [] });
    this.notify();
  }
  private async render(run: Activation, fallbackError?: ReaderError): Promise<void> {
    if (!this.current(run) || !run.resources || this.session.buffers.isComposing(run.entry.id)) return;
    const snapshot = this.session.buffers.capturePreview(run.entry.id);
    const generation = ++this.generation;
    run.revision = snapshot.bufferRevision; run.rendererGeneration = generation; this.readyStamp = undefined; this.previewFailure = undefined;
    const view = run.entry.viewState;
    await this.preview.activate(run.entry, run.rendererGeneration, { snapshot, resources: run.resources.resources,
      resourceScopeToken: run.resources.resourceScopeToken, sourceViewport: this.workspace.editor.sourceViewport,
      formatting: view.kind !== 'pdf' && view.codePreviewFormatting, wrap: view.kind !== 'pdf' && view.wrap,
      allowHtmlScripts: view.kind === 'html' ? run.htmlScriptRevision === snapshot.bufferRevision : undefined });
    // Only explain the fallback if it actually displayed a static page. A failed
    // or superseded fallback must not also leave a toast behind.
    if (fallbackError && this.current(run) && this.preview.isInteractive(run.entry.id, generation)) {
      this.workspace.showFeedback(errorMessageRef(fallbackError));
    }
  }
  private enableDefaultHtmlScripts(run: Activation): boolean {
    const view = run.entry.viewState, buffers = this.session.buffers;
    if (!this.options.htmlScriptsAvailable || view.kind !== 'html' || view.mode === 'source' ||
      !run.resources || this.staticHtmlDocuments.has(run.entry.id) ||
      !buffers.has(run.entry.id) || buffers.isComposing(run.entry.id)) return false;
    run.htmlScriptRevision = buffers.get(run.entry.id).revision;
    this.workspace.setHtmlScriptsEnabled(true);
    return true;
  }
  private async toggleHtmlScripts(id: string): Promise<void> {
    const run = this.active, buffers = this.session.buffers;
    if (!run || !this.current(run) || run.entry.id !== id || run.entry.viewState.kind !== 'html' ||
      run.entry.viewState.mode === 'source' || !run.resources || !buffers.has(id) || buffers.isComposing(id)) return;
    if (this.resetHtmlScripts(run)) {
      this.staticHtmlDocuments.add(id);
      this.options.onPreviewChanged?.();
      await this.render(run);
      return;
    }
    const version = buffers.captureVersion(id);
    this.htmlScriptPrompt = version;
    try {
      const choice = await this.htmlScriptDialogs.enableHtmlScripts(run.entry.displayName);
      if (choice !== 'enable' || this.htmlScriptPrompt !== version || !this.current(run) || !buffers.matches(version)) return;
      this.htmlScriptPrompt = undefined;
      this.staticHtmlDocuments.delete(id);
      run.htmlScriptRevision = version.revision;
      this.workspace.setHtmlScriptsEnabled(true);
      this.options.onPreviewChanged?.();
      await this.render(run);
    } catch (cause) {
      if (this.current(run)) {
        const revoked = this.resetHtmlScripts(run);
        const error = normalizeError(cause, 'html-script-preview');
        if (revoked) await this.render(run, error);
        else this.workspace.showFeedback(errorMessageRef(error));
      }
    } finally {
      if (this.htmlScriptPrompt === version) this.htmlScriptPrompt = undefined;
    }
  }
  private resetHtmlScripts(run?: Activation): boolean {
    if (!run) return false;
    if (this.htmlScriptPrompt?.documentId === run.entry.id) {
      this.htmlScriptPrompt = undefined;
      this.htmlScriptDialogs.close();
    }
    if (run.htmlScriptRevision === undefined) return false;
    run.htmlScriptRevision = undefined;
    this.preview.revokeHtmlScripts();
    this.workspace.setHtmlScriptsEnabled(false);
    return true;
  }
  disableHtmlScripts(): void {
    const run = this.active;
    if (!run || !this.resetHtmlScripts(run)) return;
    this.options.onPreviewChanged?.();
    // During IME composition, rebuild the last committed snapshot already held by the host.
    if (this.session.buffers.isComposing(run.entry.id)) void this.preview.reload();
    else void this.render(run);
  }
  private current(run: Activation): boolean { return !this.disposed && this.active === run && !run.abort.signal.aborted; }
  private clearPreview(previous?: Activation): Promise<void> {
    const generation = ++this.generation;
    this.cleanup = this.cleanup.catch(cause => this.diagnose(normalizeError(cause, 'preview-cleanup'))).then(async () => {
      await this.preview.clear(generation);
      await previous?.resources?.dispose();
      if (previous) previous.resources = undefined;
    });
    return this.cleanup;
  }
  async clear(): Promise<void> {
    const releaseIdle = this.preview.holdIdle();
    try {
    const previous = this.active; previous?.abort.abort(); this.resetHtmlScripts(previous); this.active = undefined; this.readyStamp = undefined;
    await this.clearPreview(previous); this.releaseActive?.(); this.releaseActive = undefined; this.notify();
    } finally { releaseIdle(); }
  }
  capture(): ViewState | null {
    const run = this.active;
    if (!run || !this.current(run) || this.workspace.documentId !== run.entry.id) return null;
    const view = this.workspace.captureView(this.preview.capture());
    const source = this.workspace.editor.sourceViewport, geometry = source.geometry();
    if (view && 'sourceLine' in view && geometry.clientHeight > 0) {
      const line = source.yToLine(geometry.scrollTop);
      return { ...view, sourceLine: Math.floor(line), sourceLineRatio: line % 1, sourceX: geometry.scrollLeft };
    }
    return view;
  }
  getSearchTarget(): PreviewSearchTarget | null { return this.preview.getSearchTarget(); }
  navigate(target: OutlineTarget): Promise<void> { return this.preview.navigate(target); }
  isInteractive(documentId: string, generation: number): boolean {
    const run = this.active;
    if (!run || !this.current(run) || run.entry.id !== documentId || run.domainGeneration !== generation) return false;
    if (run.paged) return true;
    return isSourceOnly(run.entry.kind)
      ? !!this.readyStamp && this.workspace.editor.documentId === documentId
      : this.preview.isInteractive(documentId, run.rendererGeneration);
  }
  /** Text product links receive preview generations, while Controller receives domain generations. */
  shareSurfaces(documentId: string, generation: number) {
    const run = this.active;
    if (!run || !this.current(run) || run.entry.id !== documentId || run.domainGeneration !== generation) return {};
    const preview = this.preview.selectionContainer(documentId, run.rendererGeneration);
    return { editor: this.workspace.shareEditor, preview };
  }
  isPreviewInteractive(documentId: string, generation: number): boolean { return this.preview.isInteractive(documentId, generation); }
  async waitReady(signal: AbortSignal): Promise<void> {
    for (;;) {
      signal.throwIfAborted();
      const run = this.active;
      if (!run || !this.current(run)) throw new DOMException('No current preview', 'AbortError');
      if (this.readyStamp?.documentId === run.entry.id && this.readyStamp.generation === run.domainGeneration &&
          (run.paged || isSourceOnly(run.entry.kind) || this.readyStamp.bufferRevision === this.session.buffers.get(run.entry.id).revision)) return;
      if (this.previewFailure) throw this.previewFailure;
      await new Promise<void>((resolve, reject) => {
        const done = () => { signal.removeEventListener('abort', abort); this.waiters.delete(done); resolve(); };
        const abort = () => { this.waiters.delete(done); reject(signal.reason); };
        signal.addEventListener('abort', abort, { once: true }); this.waiters.add(done);
      });
    }
  }
  private notify(): void { for (const waiter of [...this.waiters]) waiter(); }
  private previewEvent(event: TextPreviewHostEvent): void {
    const run = this.active;
    if (!run || !this.current(run) || event.stamp.documentId !== run.entry.id || event.stamp.rendererGeneration !== run.rendererGeneration) return;
    const stamp = { documentId: run.entry.id, generation: run.domainGeneration };
    if (event.type === 'pending') {
      this.previewFailure = undefined; this.readyStamp = undefined;
      this.workspace.setPreviewStatus({ documentId: run.entry.id, pending: true,
        stale: event.renderedRevision !== null && event.renderedRevision !== event.stamp.bufferRevision });
      for (const category of ['parse', 'format', 'resource'] as const) this.diagnostics.begin({ ...event.stamp, documentId: run.entry.id, generation: run.domainGeneration, category });
    } else if (event.type === 'ready') {
      this.previewFailure = undefined;
      this.readyStamp = { ...stamp, bufferRevision: event.stamp.bufferRevision };
      this.workspace.setPreviewStatus({ documentId: run.entry.id, pending: false, stale: false });
      this.options.onEvent({ ...stamp, type: 'ready', outline: event.outline }); this.notify();
    } else if (event.type === 'failed') {
      if (this.resetHtmlScripts(run)) {
        void this.render(run, event.error);
        return;
      }
      this.previewFailure = event.error;
      this.workspace.setPreviewStatus({ documentId: run.entry.id, failed: true, stale: true, message: errorMessageRef(event.error) });
      this.previewDiagnostic(event.error, event, 'parse');
      this.options.onEvent({ ...stamp, type: 'failed', error: event.error, retainedBody: event.retainedBody }); this.notify();
    } else if (event.type === 'captured') this.options.onEvent({ ...stamp, type: 'captured', viewState: this.workspace.captureView(event.viewState) ?? event.viewState });
    else {
      if (event.event.type === 'diagnostic') this.previewDiagnostic(event.event.error, event, event.event.error.scope === 'resource' ? 'resource' : 'parse');
      this.options.onEvent({ ...stamp, type: 'renderer', event: event.event.type === 'view'
        ? { type: 'view', viewState: this.workspace.captureView(event.event.viewState) ?? event.event.viewState } : event.event });
    }
  }
  private previewDiagnostic(error: ReaderError, event: TextPreviewHostEvent, category: 'parse' | 'resource'): void {
    const run = this.active; if (!run || error.code === 'CANCELLED') return;
    this.diagnostics.add({ documentId: run.entry.id, category, bufferRevision: event.stamp.bufferRevision, generation: run.domainGeneration,
      requestId: event.stamp.requestId, code: error.code, severity: 'error', message: '', messageKey: error.messageKey, operationId: error.operationId, detail: error.detail,
      ...(error.detail?.resourceLabel ? { location: { resourceLabel: error.detail.resourceLabel } } : {}) });
  }
  async save(documentId: string): Promise<SaveOutcome> {
    return this.handleSaveConflict(documentId, await this.session.save(documentId));
  }
  private async handleSaveConflict(documentId: string, outcome: SaveOutcome): Promise<SaveOutcome> {
    while (outcome.status === 'conflict') {
      const discardVersion = this.session.buffers.has(documentId) && !this.session.buffers.isComposing(documentId)
        ? this.session.buffers.captureVersion(documentId) : undefined;
      const choice = await this.dialogs.conflict({ documentId, displayName: this.options.entryFor(documentId)?.displayName });
      if (choice === 'reload') { void this.options.reload(documentId, discardVersion); return outcome; }
      if (choice !== 'overwrite') return outcome;
      outcome = await this.session.save(documentId, outcome.conflictToken);
    }
    return outcome;
  }
  private outcome(outcome: SaveOutcome): void {
    const id = outcome.documentId;
    const pending = saveResultPending(outcome.status);
    if (!pending && outcome.status !== 'clean') this.diagnostics.remove(id, 'save', 'save-recovery');
    if (outcome.status === 'committed') {
      this.options.onDiskSaved?.(id);
      this.diagnostics.clear(id, 'save');
      if (this.active?.entry.id === id) void this.workspace.refreshHistory();
      if (outcome.durabilityWarning) this.diagnostics.add({ documentId: id, category: 'save', code: 'SAVE_DURABILITY', severity: 'warning', message: outcome.durabilityWarning, messageKey: 'error.save_durability' });
    } else if (outcome.status === 'failed') this.diagnose(outcome.error, id, 'save');
    else if (pending) this.diagnostics.add({ documentId: id, category: 'save', id: 'save-recovery', code: 'SAVE_UNRESOLVED', severity: 'error',
      message: '', messageKey: 'error.save_unresolved', actions: [
        { label: '', labelKey: 'save.checkDisk', run: async () => {
          try {
            const result = await this.session.reconcile(id);
            if (result) await this.handleSaveConflict(id, result);
          } catch (cause) { this.diagnose(normalizeError(cause, 'confirm-save-disk'), id, 'save'); }
        } },
        { label: '', labelKey: 'save.cancelTransaction', run: () => this.session.cancelSave(id) },
      ] });
    else if (outcome.status === 'unconfirmed') this.diagnostics.add({ documentId: id, category: 'save', id: 'save-recovery', code: 'SAVE_UNCONFIRMED', severity: 'warning',
      message: '', messageKey: 'error.save_unconfirmed' });
    else if (outcome.status === 'conflict') this.diagnostics.add({ documentId: id, category: 'save', code: 'SAVE_CONFLICT', severity: 'warning', message: '', messageKey: 'error.save_conflict' });
    this.options.onBuffersChanged?.();
  }
  diagnose(error: ReaderError, documentId: string | null = this.active?.entry.id ?? null, category: 'read' | 'resource' | 'parse' | 'save' | 'system' = 'system'): void {
    if (error.code !== 'CANCELLED') this.diagnostics.add({ documentId, category, code: error.code, severity: 'error', message: errorMessage(error), messageKey: error.messageKey, operationId: error.operationId, detail: error.detail });
  }
  async dispose(): Promise<void> {
    if (this.disposed) return;
    await this.clear(); this.disposed = true; this.unsubscribe(); this.dialogs.dispose(); this.htmlScriptDialogs.dispose();
    await this.preview.dispose(); this.workspace.dispose(); await this.session.flushOwnership(); this.notify();
  }
}
