import { DocumentStore, type DocumentAction, type DocumentState } from './document-store';
import type { HostEvent } from './renderer-host';
import { ProductReader } from './product-reader';
import { createTextProductRendererFactory } from './text-product-renderers';
import type { TextNativeClient } from '../native/text-client';
import type { DesktopClient } from '../native/desktop-client';
import { LeaveCoordinator, type LeaveIntent, type LeaveResult } from './leave-coordinator';
import { SystemOpenCoordinator, type OpenAcceptance } from './system-open-coordinator';
import { createReadingFullscreen } from './reading-fullscreen';
import type { BufferVersion } from '../editor/buffers';
import type { EditingRuntime } from './editing-runtime';
import { RendererRegistry } from './renderer-registry';
import { defaultLayout, type RegistrationBatch, type RegisteredDocument } from '../domain/document';
import { normalizeError, readerError, ReaderFailure } from '../domain/errors';
import type { NativeClient } from '../native/client';
import { SessionCoordinator } from '../session/coordinator';
import { restoreDocumentState, sessionContent } from '../session/snapshot';
import { AppShell } from '../ui/shell';
import { nativeDocumentSource } from './native-document-source';
import type { ResourceSource } from './native-document-source';
import { CommandRouter } from './command-router';

const persisted = new Set<DocumentAction['type']>(['REGISTER_BATCH', 'ACTIVATE', 'TOGGLE_PIN', 'CLOSE',
  'RESELECT_MERGE', 'LAYOUT_CHANGED', 'VIEW_CHANGED', 'MOVE_DOCUMENT', 'NAVIGATE_ADJACENT']);

export interface AppControllerOptions { editing?: { textClient: TextNativeClient; desktop?: DesktopClient } }

export class AppController {
  readonly shell: AppShell;
  readonly commands: CommandRouter;
  private store = new DocumentStore();
  private coordinator?: SessionCoordinator;
  private readonly host: ProductReader;
  readonly editing?: EditingRuntime;
  private leave?: LeaveCoordinator;
  private reloadDiscard?: BufferVersion;
  private lifecycleCommit?: (intent: LeaveIntent) => void;
  private systemOpen?: SystemOpenCoordinator<number>;
  private fullscreen?: ReturnType<typeof createReadingFullscreen>;
  private readerTask: Promise<void> = Promise.resolve();
  private closeFreeze?: () => void;
  private closeCommitted = false;
  private closeRequestId?: string;
  private closeEpoch = 0;
  private closeReaderBarrier?: Promise<void>;
  private closePreviewCleanup?: Promise<void>;
  private closeCleanup?: Promise<void>;
  private closeCancelRequested = false;
  private closeCancelConfirmed = false;
  private closeCommitFence?: { requestId: string; epoch: number };
  private initialized = false;
  private operations: Promise<void> = Promise.resolve();
  private readonly cleanups: Array<() => void> = [];
  private closing = false;
  private resizeTimer?: ReturnType<typeof setTimeout>;
  private readonly pendingDrops: { token: string; intent: number }[] = [];
  private navigationIntent = 0;
  private readonly linkTrail: { source: string; target: string }[] = [];

  constructor(root: HTMLElement, private readonly client: NativeClient, private readonly registry: RendererRegistry,
    source?: ResourceSource, private readonly options: AppControllerOptions = {}) {
    this.shell = new AppShell(root, {
      open: () => { void this.open(); }, activate: id => { void this.activate(id); },
      adjacent: direction => this.navigateAdjacent(direction), move: target => this.move(target),
      pin: id => { void this.pin(id); }, close: id => { void this.close(id); },
      reload: () => { void this.reload(); }, reselect: () => { void this.reselect(); },
      fullscreen: () => { if (!this.closing) void this.fullscreen?.toggle(); },
      exitFullscreen: () => { if (!this.closing) void this.fullscreen?.exit('button'); },
      backToSource: () => { void this.returnToLinkSource(); },
      layout: layout => { this.store.dispatch({ type: 'LAYOUT_CHANGED', layout }); },
      navigate: target => { void this.host.navigate(target); },
      collapse: ids => {
        const documentId = this.store.getSnapshot().activeDocumentId;
        if (documentId) this.store.dispatch({ type: 'OUTLINE_COLLAPSED', documentId, ids });
      },
    });
    this.host = new ProductReader({ root: this.shell.rendererRoot,
      source: source ?? nativeDocumentSource(client, error => this.shell.showError(error)), factory: registry.create,
      onEvent: event => this.hostEvent(event), onDiagnostic: error => { if (error.code !== 'CANCELLED') this.shell.showError(error); },
      editing: options.editing ? { client, textClient: options.editing.textClient,
        factory: createTextProductRendererFactory({ client,
          links: context => this.commands.links(client, context, () => this.host.isRendererInteractive(context.documentId, context.generation)),
          interactive: context => this.host.isRendererInteractive(context.documentId, context.generation), onLinkIntent: () => this.commands.beginLinkIntent() }),
        entryFor: id => this.store.getSnapshot().documents.find(entry => entry.id === id),
        onView: (viewState, documentId) => {
          this.store.dispatch({ type: 'VIEW_CHANGED', documentId, generation: this.store.getSnapshot().generation, viewState });
          this.shell.render(this.store.getSnapshot());
        }, reload: (id, discardVersion) => this.reloadDocument(id, discardVersion),
        onBuffersChanged: () => this.shell.setDirty(new Set(this.editing?.session.buffers.listDirty().map(buffer => buffer.documentId) ?? [])),
      } : undefined });
    this.editing = this.host.editing;
    if (this.editing) {
      const editing = this.editing;
      this.shell.setReaderFeedback({ notice: message => editing.workspace.showFeedback(message),
        diagnostic: error => editing.diagnose(error, this.store.getSnapshot().activeDocumentId, error.scope === 'resource' ? 'resource' : 'system'),
        closeLayer: () => editing.workspace.closeTopLayer() });
      this.leave = new LeaveCoordinator({ buffers: editing.session.buffers,
        saves: { reconcile: id => editing.session.reconcile(id), save: id => editing.save(id) },
        decide: request => {
          const grant = this.reloadDiscard;
          if (request.intent.kind === 'reload' && grant && request.dirty.length === 1 && request.dirty[0].documentId === grant.documentId && editing.session.buffers.matches(grant)) return Promise.resolve('discard');
          return editing.dialogs.leave({ ...request, names: id => this.store.getSnapshot().documents.find(entry => entry.id === id)?.displayName ?? id });
        },
        prepareReload: id => editing.session.prepareReload(id, this.store.getSnapshot().generation + 1),
        releasePrepared: input => editing.session.releasePrepared(input),
        onReplaced: (previous, input) => editing.session.replaced(previous, input), onClosed: previous => editing.session.closed(previous),
        beforeCommit: async intent => {
          if (intent.kind === 'quit' || intent.kind === 'close-window') {
            this.closeFreeze ??= editing.session.buffers.freezeMutations(); this.shell.setClosing(true);
            this.shell.showExit('正在保存阅读位置…', []);
            const epoch = this.closeEpoch, requestId = this.closeRequestId;
            await this.closeWait(editing.session.flushOwnership(), 'close-precommit-ownership');
            if (!requestId || !this.currentClose(requestId, epoch) || this.closeCancelRequested) throw new DOMException('Superseded close', 'AbortError');
            await this.closeWait(this.flush(), 'close-precommit-session');
            if (!this.currentClose(requestId, epoch) || this.closeCancelRequested) throw new DOMException('Superseded close', 'AbortError');
            this.closeCommitFence = { requestId, epoch };
          }
        },
        commit: intent => {
          if (intent.kind === 'quit' || intent.kind === 'close-window') {
            const fence = this.closeCommitFence;
            if (!fence || !this.currentClose(fence.requestId, fence.epoch) || this.closeCancelRequested) throw new DOMException('Superseded close', 'AbortError');
          }
          this.lifecycleCommit?.(intent); return true;
        },
        onStopped: () => { if (!this.closing && !this.closeCommitted) { this.closeFreeze?.(); this.closeFreeze = undefined; } },
      });
      if (options.editing?.desktop) this.fullscreen = createReadingFullscreen({ root, reader: this.host, client: options.editing.desktop,
        state: () => this.store.getSnapshot(), closeLayers: () => { this.host.closeFind(); while (editing.workspace.closeTopLayer()) { /* Close transient layers before full screen exit. */ } },
        onState: status => { this.shell.setFullscreen(status); if (status.phase === 'normal' && this.initialized && !this.closing) void this.systemOpen?.drain(); }, onError: cause => this.shell.showError(normalizeError(cause, 'fullscreen')) });
    }
    this.shell.render(this.store.getSnapshot());
    this.commands = new CommandRouter({
      open: () => { if (!this.closing) void this.open(); },
      close: () => {
        if (this.closing || this.shell.closeTopLayer()) return;
        const active = this.store.getSnapshot().activeDocumentId;
        if (active) void this.close(active);
      },
      save: () => { const id = this.active()?.id; if (!this.closing && id && this.editing?.session.buffers.has(id)) void this.editing.save(id).catch(cause => this.shell.showError(normalizeError(cause, 'save'))); },
      undo: () => this.history(false), redo: () => this.history(true),
      pin: () => {
        const active = this.store.getSnapshot().activeDocumentId;
        if (!this.closing && active) void this.pin(active);
      },
    });
    this.commands.configureLinks({
      begin: () => { this.navigationIntent++; },
      resolve: (operation, current) => this.resolveLinkedDocument(operation, current),
    });
    const keyboard = (event: KeyboardEvent) => {
      if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && event.key === 'ArrowLeft' && !event.defaultPrevented && !document.querySelector('dialog[open]') && this.linkTrail.at(-1)?.target === this.store.getSnapshot().activeDocumentId) {
        event.preventDefault(); void this.returnToLinkSource(); return;
      }
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.defaultPrevented || this.closing) return;
      const key = event.key.toLowerCase();
      if (key === 'f' && this.fullscreen?.state.active) { event.preventDefault(); const id = this.active()?.id; if (id) this.host.findPreview(id); return; }
      const editor = this.editing?.workspace.editor;
      const sourceHistory = editor?.mounted && editor.view.hasFocus && editor.view.dom.contains(document.activeElement) && !this.composing();
      const command = key === 'z' && sourceHistory ? (event.shiftKey ? 'redo' : 'undo') : key === 's' && !event.shiftKey && this.editing ? 'save' : key === 'o' && !event.shiftKey ? 'open' : key === 'w' && !event.shiftKey ? 'close' : key === 'p' && event.shiftKey ? 'pin' : null;
      if (command) {
        event.preventDefault();
        if (command === 'undo' || command === 'redo') event.stopImmediatePropagation();
        if (!event.repeat) this.commands.dispatch({ command, operationId: crypto.randomUUID() }, 'keyboard');
      }
    };
    // M2 delegates link activation without passing an Event. Validate it at the
    // trusted shell boundary, including M2's synchronous keyboard-generated click.
    let keyboardLink: Element | null = null;
    const linkKey = (event: KeyboardEvent) => {
      if (!event.isTrusted || !['Enter', ' '].includes(event.key)) return;
      keyboardLink = event.target instanceof Element ? event.target.closest('.ff-md-preview a[data-ff-resource]') : null;
      // Native event dispatch may checkpoint microtasks between capture and the
      // target listener. Keep this one-use proof through that synchronous click.
      setTimeout(() => { keyboardLink = null; }, 0);
    };
    const linkClick = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest('.ff-md-preview a[data-ff-resource]') : null;
      if (link && !event.isTrusted && keyboardLink !== link) { event.preventDefault(); event.stopImmediatePropagation(); }
      keyboardLink = null;
    };
    const resize = () => {
      if (this.resizeTimer) clearTimeout(this.resizeTimer);
      this.resizeTimer = setTimeout(() => {
        if (!this.initialized) return;
        this.store.dispatch({ type: 'LAYOUT_CHANGED', layout: { ...this.store.getSnapshot().layout,
          windowWidth: window.innerWidth, windowHeight: window.innerHeight } });
      }, 150);
    };
    const escapeFullscreen = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.querySelector('dialog[open]') && this.fullscreen?.handleEscape()) { event.preventDefault(); event.stopImmediatePropagation(); } };
    window.addEventListener('keydown', escapeFullscreen, true);
    this.cleanups.push(() => window.removeEventListener('keydown', escapeFullscreen, true));
    window.addEventListener('keydown', keyboard, true); window.addEventListener('resize', resize);
    window.addEventListener('keydown', linkKey, true); window.addEventListener('click', linkClick, true);
    this.cleanups.push(() => window.removeEventListener('keydown', keyboard, true), () => window.removeEventListener('resize', resize),
      () => window.removeEventListener('keydown', linkKey, true), () => window.removeEventListener('click', linkClick, true));
    const beforeHistory = (event: InputEvent) => {
      const editor = this.editing?.workspace.editor;
      if (!editor?.mounted || !editor.view.hasFocus || !editor.view.dom.contains(document.activeElement) || this.composing() || !['historyUndo', 'historyRedo'].includes(event.inputType)) return;
      event.preventDefault(); event.stopImmediatePropagation();
      this.commands.dispatch({ command: event.inputType === 'historyRedo' ? 'redo' : 'undo', operationId: crypto.randomUUID() }, 'keyboard');
    };
    window.addEventListener('beforeinput', beforeHistory, true);
    this.cleanups.push(() => window.removeEventListener('beforeinput', beforeHistory, true));
    this.cleanups.push(registry.subscribe(() => {
      const active = this.active();
      if (this.initialized && active?.lastError?.code === 'ADAPTER_UNAVAILABLE' && registry.has(active.kind)) void this.reload();
    }));
  }

  getSnapshot(): DocumentState { return this.store.getSnapshot(); }
  isInteractive(documentId: string, generation: number): boolean { return this.host.isInteractive(documentId, generation); }
  isRendererInteractive(documentId: string, generation: number): boolean { return this.host.isRendererInteractive(documentId, generation); }
  async initialize(): Promise<void> {
    let restoredReady: (() => void) | undefined;
    const restoredGate = new Promise<void>(resolve => { restoredReady = resolve; });
    let systemStart: Promise<void> | undefined;
    let systemListening: Promise<void> | undefined;
    try {
      if (this.options?.editing?.desktop) {
        const desktop = this.options.editing.desktop;
        let listeningReady!: () => void, listeningFailed!: (cause: unknown) => void;
        systemListening = new Promise<void>((resolve, reject) => { listeningReady = resolve; listeningFailed = reject; });
        this.systemOpen = new SystemOpenCoordinator({ client: { ...desktop, onOpenAvailable: async (handler, onError) => {
          try { const unlisten = await desktop.onOpenAvailable(handler, onError); listeningReady(); return unlisten; }
          catch (cause) { listeningFailed(cause); throw cause; }
        } }, restored: restoredGate,
          captureNavigationIntent: () => this.navigationIntent, isNavigationCurrent: intent => intent === this.navigationIntent,
          acceptBatch: (batch, acceptance) => this.acceptSystemBatch(batch, acceptance),
          onFailures: codes => this.shell.showNotice('系统打开失败：' + codes.join('；')), onError: failure => this.shell.showError(failure.error) });
        systemStart = this.systemOpen.start(); void systemStart.catch(() => {});
      }
      const listeners = await Promise.allSettled([
        this.options?.editing?.desktop ? Promise.resolve(() => {}) : this.client.onDrop(token => {
          const intent = this.beginNavigationIntent();
          if (!this.initialized) this.pendingDrops.push({ token, intent });
          else void this.acceptDrop(token, intent);
        }),
        this.client.onClose(id => { void this.requestClose(id); }),
        this.client.onCommand(intent => {
          if (['open', 'close', 'pin', 'save', 'undo', 'redo'].includes(intent.command) && typeof intent.operationId === 'string') this.commands.dispatch(intent, 'native');
        }),
      ]);
      for (const listener of listeners) if (listener.status === 'fulfilled') this.cleanups.push(listener.value);
      const failure = listeners.find(listener => listener.status === 'rejected');
      if (failure?.status === 'rejected') throw failure.reason;
      await systemListening;
      const restored = await this.client.restoreSession();
      const state = restoreDocumentState(restored.snapshot, restored.references);
      const emptyLayout = state.documents.length || restored.snapshot.revision > 0 ? state.layout : defaultLayout(window.innerWidth);
      this.store = new DocumentStore({ ...state, layout: emptyLayout });
      this.coordinator = new SessionCoordinator({ writer: { save: snapshot => this.client.saveSession(snapshot) },
        initialRevision: restored.snapshot.revision, onError: error => this.shell.showError(error) });
      this.store.subscribe((snapshot, action) => this.changed(snapshot, action));
      this.initialized = true; this.shell.setInitialized(true); this.shell.render(this.store.getSnapshot());
      if (restored.warning) this.shell.showError(restored.warning);
      // Persist CSS/WebView viewport dimensions. Native converts these to its
      // platform sizing API and applies the same viewport minimum for empty sessions.
      try { await this.client.setWindowSize(emptyLayout.windowWidth, emptyLayout.windowHeight); }
      catch (cause) { this.shell.showError(normalizeError(cause, 'restore-window')); }
      restoredReady?.(); await systemStart; await this.fullscreen?.start();
      const active = this.active();
      if (active && this.store.getSnapshot().generation === 0 && !this.store.getSnapshot().pending) this.store.dispatch({ type: 'RELOAD', documentId: active.id });
      for (const { token, intent } of this.pendingDrops.splice(0)) void this.acceptDrop(token, intent);
    } catch (cause) {
      this.systemOpen?.dispose(); restoredReady?.();
      this.shell.showError(normalizeError(cause, 'app-restore'));
      // Preserve the native failure instead of overwriting an un-restored disk session.
      this.shell.showNotice('会话暂时无法恢复。请重新启动应用后重试。');
    }
  }

  private pickerPending = false;
  open(): Promise<void> {
    if (this.pickerPending || this.closing) return this.operations;
    this.pickerPending = true;
    const intent = this.beginNavigationIntent(), focus = document.activeElement as HTMLElement | null;
    let accepted = false;
    return this.queue(async () => {
      try {
        // A picker still waiting behind registration work must not open a stale
        // dialog after a newer sidebar selection has already won.
        if (!this.initialized || intent !== this.navigationIntent) return;
        const batch = await this.client.pickDocuments();
        accepted = batch.successes.length > 0;
        await this.commitBatch(batch, intent);
      } finally {
        this.pickerPending = false;
        if (!accepted && intent === this.navigationIntent && focus?.isConnected) focus.focus({ preventScroll: true });
      }
    });
  }
  activate(documentId: string): Promise<void> {
    if (!this.initialized || this.closing) return Promise.resolve();
    const intent = this.beginNavigationIntent();
    if (this.store.getSnapshot().activeDocumentId === documentId) return Promise.resolve();
    return this.navigationReady(intent, () => { this.capture(); this.store.dispatch({ type: 'ACTIVATE', documentId, at: Date.now() }); });
  }
  async returnToLinkSource(): Promise<void> {
    if (!this.initialized || this.closing) return;
    const link = this.linkTrail.at(-1), state = this.store.getSnapshot();
    if (!link || link.target !== state.activeDocumentId || !state.documents.some(entry => entry.id === link.source)) return;
    await this.activate(link.source);
    if (this.store.getSnapshot().activeDocumentId === link.source && this.linkTrail.at(-1) === link) this.linkTrail.pop();
    this.updateLinkSource();
  }
  private updateLinkSource(): void {
    const state = this.store.getSnapshot(), ids = new Set(state.documents.map(entry => entry.id));
    for (let i = this.linkTrail.length - 1; i >= 0; i--) if (!ids.has(this.linkTrail[i].source) || !ids.has(this.linkTrail[i].target)) this.linkTrail.splice(i, 1);
    const link = this.linkTrail.at(-1);
    this.shell.setLinkSource(link?.target === state.activeDocumentId ? state.documents.find(entry => entry.id === link.source)?.displayName ?? null : null);
  }
  navigateAdjacent(direction: 'previous' | 'next'): void {
    if (!this.initialized || this.closing) return;
    const intent = this.beginNavigationIntent();
    void this.navigationReady(intent, () => {
      this.capture(); this.store.dispatch({ type: 'NAVIGATE_ADJACENT', direction, at: Date.now() });
      this.shell.focusDocument(this.store.getSnapshot().activeDocumentId);
    });
  }
  private navigationReady(intent: number, action: () => void): Promise<void> {
    if (!this.composing() && (!this.fullscreen || this.fullscreen.state.phase === 'normal')) { action(); return Promise.resolve(); }
    return this.waitComposition().then(async () => {
      if (this.fullscreen && !await this.fullscreen.exit('navigation')) return;
      if (intent === this.navigationIntent && !this.closing) action();
    });
  }
  private composing(): boolean {
    const buffers = this.editing?.session.buffers, id = this.editing?.workspace.editor.documentId;
    return !!buffers && !!id && buffers.has(id) && buffers.isComposing(id);
  }
  private waitComposition(): Promise<void> {
    if (!this.composing()) return Promise.resolve();
    return new Promise(resolve => {
      const unsubscribe = this.editing!.session.buffers.subscribe(() => {
        if (this.composing()) return;
        unsubscribe(); setTimeout(resolve, 0);
      });
    });
  }
  private history(redo: boolean): void {
    const editor = this.editing?.workspace.editor;
    if (this.closing) return;
    if (editor?.mounted && editor.view.hasFocus && editor.view.dom.contains(document.activeElement)) { if (redo) editor.redo(); else editor.undo(); }
  }
  move(target: { documentId: string; targetGroup: 'pinned' | 'reading'; beforeId: string | null }): void {
    if (this.initialized && !this.closing) this.store.dispatch({ type: 'MOVE_DOCUMENT', ...target, at: Date.now() });
  }
  pin(documentId: string): Promise<void> {
    if (this.initialized && !this.closing) this.store.dispatch({ type: 'TOGGLE_PIN', documentId, at: Date.now() });
    return Promise.resolve();
  }
  close(documentId: string): Promise<void> {
    if (this.closing) return Promise.resolve();
    return this.queue(async () => {
      if (!this.initialized || this.closing) return;
      await this.waitComposition(); if (this.fullscreen && !await this.fullscreen.exit('remove')) return;
      const entry = this.store.getSnapshot().documents.find(entry => entry.id === documentId); if (!entry) return;
      const wasActive = this.store.getSnapshot().activeDocumentId === documentId;
      const focusedRow = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-document-id]')?.dataset.documentId;
      if (wasActive) this.capture();
      const commit = () => { this.store.dispatch({ type: 'CLOSE', documentId, at: Date.now() }); };
      if (!await this.protect('remove', [documentId], commit)) return;
      if (wasActive || focusedRow === documentId) this.shell.focusDocument(this.store.getSnapshot().activeDocumentId);
      if (wasActive && this.closing) this.readerTask = this.host.clear(this.store.getSnapshot().generation);
      try { await this.readerTask; await this.editing?.session.flushOwnership(); await this.coordinator?.flush(); }
      finally { await this.client.releaseDocument(documentId, entry.registrationId); }
    });
  }
  reload(): Promise<void> { const id = this.active()?.id; return id ? this.reloadDocument(id) : Promise.resolve(); }
  private reloadDocument(target: string, discardVersion?: BufferVersion): Promise<void> {
    const intent = this.navigationIntent;
    if (this.closing) return Promise.resolve();
    return this.queue(async () => {
      if (!this.initialized || this.closing || intent !== this.navigationIntent) return;
      await this.waitComposition(); if (this.fullscreen && !await this.fullscreen.exit('reload')) return;
      if (intent !== this.navigationIntent) return;
      this.capture();
      this.reloadDiscard = discardVersion;
      try { await this.protect('reload', [target], () => this.store.dispatch({ type: 'RELOAD', documentId: target })); }
      finally { this.reloadDiscard = undefined; }
    });
  }
  private async protect(kind: LeaveIntent['kind'], ids: readonly string[], commit: () => void): Promise<boolean> {
    if (!this.leave) { commit(); return true; }
    this.lifecycleCommit = commit;
    let result: LeaveResult;
    try { result = await this.leave.run({ intentId: crypto.randomUUID(), kind, targetDocumentIds: ids }); }
    finally { this.lifecycleCommit = undefined; }
    if (result.status === 'blocked') {
      if ((kind === 'quit' || kind === 'close-window') && result.reason === 'LEAVE_FAILED') throw result.cause ?? new Error(result.reason);
      if (result.reason === 'SAVE_UNRESOLVED') await this.editing!.dialogs.unresolved();
      else this.editing!.diagnose(normalizeError(result.cause ?? new Error(result.reason), 'leave'), result.documentId ?? ids[0] ?? null, kind === 'reload' ? 'read' : 'save');
    }
    return result.status === 'completed';
  }
  reselect(): Promise<void> {
    if (this.closing) return Promise.resolve();
    const target = this.store.getSnapshot().activeDocumentId, intent = ++this.navigationIntent;
    this.commands.invalidateLinks();
    return this.queue(async () => {
      const source = this.active(); if (!source || source.id !== target || intent !== this.navigationIntent || !this.initialized) return;
      await this.waitComposition(); if (this.fullscreen && !await this.fullscreen.exit('reselect')) return;
      const document = await this.client.reselectDocument(source.id);
      if (!document) return;
      if (intent !== this.navigationIntent || this.store.getSnapshot().activeDocumentId !== target) {
        await this.reclaimRegistration(document); return;
      }
      this.capture();
      if (!await this.protect('reselect-merge', source.id === document.id ? [] : [source.id], () => this.store.dispatch({ type: 'RESELECT_MERGE', sourceId: source.id, document, at: Date.now() }))) {
        await this.reclaimRegistration(document); return;
      }
      if (this.closing) this.readerTask = this.host.clear(this.store.getSnapshot().generation);
      await this.readerTask; await this.editing?.session.flushOwnership();
      this.shell.focusDocument(document.id);
      try { await this.coordinator?.flush(); }
      finally { if (source.id !== document.id) await this.client.releaseDocument(source.id, source.registrationId); }
    });
  }

  private beginNavigationIntent(): number {
    this.commands.invalidateLinks(); return ++this.navigationIntent;
  }

  private acceptDrop(token: string, intent: number): Promise<void> {
    // Native has already registered this batch. Claim and adopt its ownership
    // even when a newer navigation intent arrives before the response.
    return this.queue(async () => { await this.commitBatch(await this.client.claimDrop(token), intent); });
  }

  acceptBatch(batch: RegistrationBatch): Promise<void> {
    if (this.closing) return this.queue(async () => { for (const { document } of batch.successes) await this.reclaimRegistration(document); });
    const intent = batch.successes.length ? this.beginNavigationIntent() : this.navigationIntent;
    return this.queue(async () => { await this.commitBatch(batch, intent); });
  }

  private async commitBatch(batch: RegistrationBatch, intent: number, canActivate: () => boolean = () => true, queueOwned = false): Promise<void> {
    if (!this.initialized) return;
    if (batch.successes.length) {
      await this.waitComposition();
      if (this.fullscreen && !await this.fullscreen.exit('open')) {
        if (!queueOwned) for (const { document } of batch.successes) await this.reclaimRegistration(document);
        throw new ReaderFailure(readerError('WINDOW_BUSY', 'open-fullscreen'));
      }
      const current = intent === this.navigationIntent && canActivate() && !this.closing;
      // A stale successful batch still joins the list and renews registration
      // owners. Only an empty reader needs a fallback selection for a valid
      // nonempty session; that fallback must not reclaim the user's focus.
      const activate = current || this.store.getSnapshot().activeDocumentId === null;
      if (activate) this.capture();
      this.store.dispatch({ type: 'REGISTER_BATCH', batch, at: Date.now(), activate });
      for (const { document } of batch.successes) {
        const entry = this.store.getSnapshot().documents.find(entry => entry.id === document.id);
        if (entry) await this.editing?.session.adopt(entry);
      }
      if (current) this.shell.focusDocument(this.store.getSnapshot().activeDocumentId);
    }
    if (batch.failures.length) this.shell.showNotice(batch.failures.length + ' 个文件无法打开：'
      + batch.failures.map(item => `${item.displayName ?? `第 ${item.inputIndex + 1} 项`}：`
        + (item.error.code === 'FORMAT_INVALID' ? '不支持的格式或目录' : item.error.code === 'FILE_TOO_LARGE' ? '超过容量限制' : '文件无法读取')).join('；'));
  }

  private resolveLinkedDocument(operation: () => Promise<RegisteredDocument>, current: () => boolean): Promise<RegisteredDocument> {
    const task = this.operations.then(async () => {
      if (!this.initialized || !current()) throw new DOMException('Superseded link', 'AbortError');
      const origin = this.store.getSnapshot().activeDocumentId;
      const document = await operation();
      if (!current()) {
        await this.reclaimRegistration(document);
        throw new DOMException('Superseded link', 'AbortError');
      }
      // Resolve, accept or reclaim while holding the same queue as close/reselect.
      // No store adoption can race the release await or an earlier close flush.
      await this.commitBatch({ successes: [{ inputIndex: 0, document }], failures: [] }, this.navigationIntent);
      if (origin && origin !== document.id && this.store.getSnapshot().activeDocumentId === document.id) {
        this.linkTrail?.push({ source: origin, target: document.id }); if (this.linkTrail?.length > 100) this.linkTrail.shift(); if (this.linkTrail) this.updateLinkSource();
      }
      return document;
    });
    this.operations = task.then(() => undefined, () => undefined);
    return task;
  }

  /** Called under the registration queue: a late native result still owns a
   * registration. Existing identities adopt its newest owner without navigation;
   * unknown identities are released before another queued registration proceeds. */
  private async reclaimRegistration(document: RegisteredDocument): Promise<void> {
    if (!this.store.getSnapshot().documents.some(entry => entry.id === document.id)) await this.client.releaseDocument(document.id, document.registrationId);
    else {
      this.store.dispatch({ type: 'REGISTER_BATCH', batch: { successes: [{ inputIndex: 0, document }], failures: [] }, at: Date.now(), activate: false });
      const entry = this.store.getSnapshot().documents.find(entry => entry.id === document.id);
      if (entry) await this.editing?.session.adopt(entry);
    }
  }

  private active() { const state = this.store.getSnapshot(); return state.documents.find(document => document.id === state.activeDocumentId); }
  private capture(): void {
    const state = this.store.getSnapshot(), viewState = this.host.capture();
    if (state.activeDocumentId && viewState) this.store.dispatch({ type: 'VIEW_CHANGED', documentId: state.activeDocumentId, generation: state.generation, viewState });
  }
  private changed(state: DocumentState, action: DocumentAction): void {
    if (action.type !== 'VIEW_CHANGED') this.shell.render(state);
    if (this.linkTrail) this.updateLinkSource();
    if (persisted.has(action.type)) this.coordinator?.update(sessionContent(state), action.type === 'VIEW_CHANGED' ? 'view' : 'immediate');
    if (['ACTIVATE', 'NAVIGATE_ADJACENT', 'REGISTER_BATCH', 'CLOSE', 'RESELECT_MERGE', 'RELOAD'].includes(action.type)) {
      if (this.closing || state.generation <= this.hostGeneration) return;
      this.hostGeneration = state.generation;
      const active = this.active();
      if (state.pending?.mode !== 'reload') this.shell.resetReader();
      if (!active) { this.readerTask = this.host.clear(state.generation); return; }
      if ((!this.editing || active.kind === 'pdf') && !this.registry.has(active.kind)) {
        this.host.clear(state.generation);
        this.store.dispatch({ type: 'LOAD_FAILED', documentId: active.id, generation: state.generation,
          error: readerError('ADAPTER_UNAVAILABLE', 'renderer-registry') });
        return;
      }
      this.readerTask = (state.pending?.mode === 'reload' ? this.host.reload(active, state.generation) : this.host.activate(active, state.generation))
        .catch(cause => this.shell.showError(normalizeError(cause, 'reader')));
    }
  }
  private hostGeneration = -1;
  private hostEvent(event: HostEvent): void {
    if (event.type === 'ready') {
      this.store.dispatch({ type: 'LOAD_READY', documentId: event.documentId, generation: event.generation });
      this.shell.commitDiagnostics();
      this.shell.setOutline(event.outline);
    } else if (event.type === 'failed') {
      this.store.dispatch({ type: 'LOAD_FAILED', documentId: event.documentId, generation: event.generation, error: event.error });
    } else if (event.type === 'renderer') {
      if (event.event.type === 'view') this.store.dispatch({ type: 'VIEW_CHANGED', documentId: event.documentId, generation: event.generation, viewState: event.event.viewState });
      else if (event.event.type === 'outline') this.shell.setOutline(event.event.outline);
      else if (event.event.type === 'current-heading') this.shell.setCurrentHeading(event.event.id);
      else if (event.event.type === 'diagnostic' && !this.editing) this.shell.addDiagnostic(event.event.error);
      else if (event.event.type === 'empty') this.shell.showNotice('此文档没有可见正文。HTML 文件可能依赖脚本生成内容。');
    }
  }
  private queue(operation: () => Promise<void>): Promise<void> {
    this.operations = this.operations.then(operation).catch(cause => this.shell.showError(normalizeError(cause, 'app-operation')));
    return this.operations;
  }

  private acceptSystemBatch(batch: RegistrationBatch, acceptance: OpenAcceptance<number>): Promise<{ status: 'accepted'; ownership: 'caller' }> {
    const latest = new Map(acceptance.latestRegistrations.map(document => [document.id, document]));
    const owned: RegistrationBatch = { ...batch, successes: batch.successes.map(success => ({ ...success,
      document: latest.get(success.document.id) ?? success.document })) };
    const task = this.operations.then(async () => {
      await this.commitBatch(owned, acceptance.navigation, acceptance.canActivate, true);
      return { status: 'accepted' as const, ownership: 'caller' as const };
    });
    this.operations = task.then(() => undefined, () => undefined); return task;
  }
  private currentClose(requestId: string, epoch: number): boolean {
    return this.closing && requestId === this.closeRequestId && epoch === this.closeEpoch;
  }
  private async closeWait<T>(task: Promise<T>, operationId: string): Promise<T> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([task, new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new ReaderFailure(readerError('WINDOW_IPC_TIMEOUT', operationId, { retryable: true }))), 6000);
      })]);
    } finally { if (timeout) clearTimeout(timeout); }
  }
  private async waitCloseOperations(requestId: string, epoch: number, message = '正在准备关闭…'): Promise<void> {
    for (;;) {
      if (!this.currentClose(requestId, epoch)) return;
      const dialogs = this.editing!.dialogs;
      if (dialogs.pending) {
        this.shell.hideExit();
        await dialogs.whenSettled();
        if (!this.currentClose(requestId, epoch)) return;
        continue;
      }
      this.shell.showExit(message, []);
      try { await this.closeWait(this.operations, 'close-preparation-operations'); return; }
      catch (cause) {
        if (this.currentClose(requestId, epoch) && dialogs.pending) continue;
        throw cause;
      }
    }
  }
  private async waitCancelledWorkspace(requestId: string, epoch: number): Promise<void> {
    for (;;) {
      const operations = this.operations;
      // An earlier queued remove/reselect can install a new readerTask after this close began.
      await this.waitCloseOperations(requestId, epoch, '系统已取消退出，正在等待阅读资源清理…');
      if (!this.currentClose(requestId, epoch)) return;
      const reader = this.readerTask;
      this.closeReaderBarrier = reader;
      await this.closeWait(Promise.all([reader, this.closePreviewCleanup]), 'cancel-reader-cleanup');
      if (!this.currentClose(requestId, epoch)) return;
      if (operations === this.operations && reader === this.readerTask) return;
    }
  }
  private async requestEditingClose(requestId: string): Promise<void> {
    if (this.closing) {
      // A new native gate can follow an executed cancellation whose reply was lost.
      if (this.closeRequestId !== requestId) {
        this.closeRequestId = requestId; this.closeEpoch++;
        this.closeCancelRequested = false; this.closeCancelConfirmed = false; this.closeCommitFence = undefined;
        this.showCloseFailure(requestId);
      }
      return;
    }
    this.closeRequestId = requestId;
    const epoch = ++this.closeEpoch;
    this.closeCancelRequested = false; this.closeCancelConfirmed = false; this.closeCommitFence = undefined;
    this.closePreviewCleanup = undefined; this.closeCleanup = undefined;
    this.closeReaderBarrier = this.readerTask;
    this.closing = true; this.systemOpen?.pause();
    try {
      await this.waitComposition();
      if (!this.currentClose(requestId, epoch)) return;
      await this.waitCloseOperations(requestId, epoch);
      if (!this.currentClose(requestId, epoch)) return;
      this.closeReaderBarrier = this.readerTask;
      await this.closeWait(this.closeReaderBarrier, 'close-preparation-reader');
      if (!this.currentClose(requestId, epoch)) return;
      if (this.fullscreen && !await this.closeWait(this.fullscreen.exit('close-window'), 'close-preparation-fullscreen')) throw new Error('FULLSCREEN_EXIT_FAILED');
      if (!this.currentClose(requestId, epoch)) return;
      this.shell.hideExit();
      while (this.editing!.dialogs.pending) {
        await this.editing!.dialogs.whenSettled();
        if (!this.currentClose(requestId, epoch)) return;
      }
      const protectedClose = await this.protect('close-window', this.editing!.session.buffers.list(), () => {});
      if (!this.currentClose(requestId, epoch)) return;
      if (!protectedClose) { await this.cancelEditingClose(requestId); return; }
      this.closeCommitted = true;
      this.shell.showExit('正在关闭…', []);
      await this.finishEditingClose(requestId);
    } catch (cause) {
      if (!this.currentClose(requestId, epoch)) return;
      this.shell.showError(normalizeError(cause, 'close-window'));
      this.showCloseFailure(requestId);
    }
  }
  private nativeCloseIntent(requestId: string, exit: boolean): Promise<void> {
    return this.closeWait(this.client.finishClose(requestId, exit), 'finish-close');
  }
  private committedCloseCleanup(): Promise<void> {
    // Retain the actual work across deadlines/retries. A timeout never acknowledges cleanup.
    this.closePreviewCleanup ??= this.host.clear(this.store.getSnapshot().generation);
    return this.closeCleanup ??= this.closePreviewCleanup.then(() => this.editing!.session.flushOwnership());
  }
  private async finishEditingClose(requestId: string): Promise<void> {
    const epoch = ++this.closeEpoch;
    try {
      await this.closeWait(this.committedCloseCleanup(), 'close-committed-cleanup');
      if (!this.currentClose(requestId, epoch) || this.closeCancelRequested) return;
      await this.nativeCloseIntent(requestId, true);
      if (this.currentClose(requestId, epoch) && !this.closeCancelRequested) await this.closeWait(this.host.dispose(), 'close-dispose');
    } catch (cause) {
      if (!this.currentClose(requestId, epoch)) return;
      this.shell.showError(normalizeError(cause, 'close-window'));
      this.showCloseFailure(requestId);
    }
  }
  private showCloseFailure(requestId: string): void {
    const message = this.closeCancelConfirmed
      ? '系统已确认取消退出，仍在等待阅读资源清理。清理完成前保持编辑冻结，可以重试恢复。'
      : '关闭结果尚未确认。可以重试；取消退出会先等待系统确认，再恢复编辑。';
    const cancel = () => {
      const current = this.closeRequestId ?? requestId;
      void this.cancelEditingClose(current);
    };
    this.shell.showExit(message, [
      { label: this.closeCancelRequested ? (this.closeCancelConfirmed ? '重试恢复' : '重试取消') : this.closeCommitted ? '重试关闭' : '重试保存', action: () => {
        const current = this.closeRequestId ?? requestId;
        if (this.closeCancelRequested) cancel();
        else if (this.closeCommitted) {
          this.shell.showExit('正在确认关闭结果…', []);
          void this.finishEditingClose(current);
        } else { this.closing = false; void this.requestEditingClose(current); }
      } },
      { label: '取消退出', action: cancel },
    ]);
  }
  private async cancelEditingClose(requestId: string): Promise<void> {
    // Invalidate any cleanup waiter before awaiting native cancellation; it must never send true later.
    const epoch = ++this.closeEpoch;
    this.closeCancelRequested = true;
    this.closeFreeze ??= this.editing!.session.buffers.freezeMutations();
    this.shell.setClosing(true); this.shell.showExit('正在取消退出…', []);
    try {
      await this.nativeCloseIntent(requestId, false);
      if (!this.currentClose(requestId, epoch)) return;
      this.closeCancelConfirmed = true;
      // Drain workspace-producing operations and the latest reader/clear before rebuilding.
      await this.waitCancelledWorkspace(requestId, epoch);
      if (!this.currentClose(requestId, epoch)) return;
      this.closeFreeze?.(); this.closeFreeze = undefined;
      this.closing = false; this.shell.setClosing(false); this.shell.hideExit();
      const active = this.active();
      const refresh = this.closeCommitted || this.hostGeneration < this.store.getSnapshot().generation
        || !!active && active.kind !== 'pdf' && !this.editing!.session.buffers.has(active.id);
      this.closeCommitted = false; this.closeRequestId = undefined;
      this.closeCancelRequested = false; this.closeCancelConfirmed = false; this.closeCommitFence = undefined;
      // TextSession retains unresolved baseline releases; future closes still flush them.
      this.closeReaderBarrier = undefined; this.closePreviewCleanup = undefined; this.closeCleanup = undefined;
      if (refresh) {
        if (active) this.store.dispatch({ type: 'RELOAD', documentId: active.id });
        else { this.hostGeneration = this.store.getSnapshot().generation; this.readerTask = this.host.clear(this.hostGeneration); }
      }
      await this.systemOpen?.resume();
    } catch (cause) {
      if (!this.currentClose(requestId, epoch)) return;
      this.shell.showError(normalizeError(cause, 'cancel-close'));
      this.showCloseFailure(requestId);
    }
  }

  async flush(): Promise<void> {
    if (this.resizeTimer) { clearTimeout(this.resizeTimer); this.resizeTimer = undefined; }
    const layout = this.store.getSnapshot().layout;
    if (this.initialized && (layout.windowWidth !== window.innerWidth || layout.windowHeight !== window.innerHeight)) {
      this.store.dispatch({ type: 'LAYOUT_CHANGED', layout: { ...layout, windowWidth: window.innerWidth, windowHeight: window.innerHeight } });
    }
    this.capture(); await this.coordinator?.flush();
  }
  async requestClose(requestId: string): Promise<void> {
    if (this.editing) return this.requestEditingClose(requestId);
    if (this.closing) return;
    this.closing = true;
    this.shell.showExit('正在保存阅读位置…', []);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([this.operations.then(() => this.flush()), new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new ReaderFailure(readerError('SESSION_TIMEOUT', 'app-close', { scope: 'session', retryable: true }))), 6000);
      })]);
      await this.client.finishClose(requestId, true);
      await this.host.dispose();
    } catch {
      this.shell.showExit('会话保存失败或尚未完成。你可以重试，或取消退出以继续阅读。', [
        { label: '重试保存', action: () => { this.closing = false; void this.requestClose(requestId); } },
        { label: '取消退出', action: () => { void this.client.finishClose(requestId, false).then(() => {
          this.closing = false; this.shell.hideExit();
        }).catch(cause => this.shell.showError(normalizeError(cause, 'cancel-close'))); } },
        { label: '直接退出', action: () => { void this.client.finishClose(requestId, true).then(() => this.host.dispose()); } },
      ]);
    } finally { if (timeout) clearTimeout(timeout); }
  }
  async dispose(): Promise<void> {
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    this.systemOpen?.dispose(); await this.fullscreen?.dispose();
    await this.waitComposition(); await this.host.dispose(); this.shell.dispose();
  }
}
