import { DocumentStore, type DocumentAction, type DocumentState } from './document-store';
import { domRendererSurface, RendererHost, type HostEvent } from './renderer-host';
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

export class AppController {
  readonly shell: AppShell;
  readonly commands: CommandRouter;
  private store = new DocumentStore();
  private coordinator?: SessionCoordinator;
  private readonly host: RendererHost;
  private initialized = false;
  private operations: Promise<void> = Promise.resolve();
  private readonly cleanups: Array<() => void> = [];
  private closing = false;
  private resizeTimer?: ReturnType<typeof setTimeout>;
  private readonly pendingDrops: { token: string; intent: number }[] = [];
  private navigationIntent = 0;

  constructor(root: HTMLElement, private readonly client: NativeClient, private readonly registry: RendererRegistry,
    source?: ResourceSource) {
    this.shell = new AppShell(root, {
      open: () => { void this.open(); }, activate: id => { void this.activate(id); },
      adjacent: direction => this.navigateAdjacent(direction), move: target => this.move(target),
      pin: id => { void this.pin(id); }, close: id => { void this.close(id); },
      reload: () => { void this.reload(); }, reselect: () => { void this.reselect(); },
      layout: layout => { this.store.dispatch({ type: 'LAYOUT_CHANGED', layout }); },
      navigate: target => { void this.host.navigate(target); },
      collapse: ids => {
        const documentId = this.store.getSnapshot().activeDocumentId;
        if (documentId) this.store.dispatch({ type: 'OUTLINE_COLLAPSED', documentId, ids });
      },
    });
    this.host = new RendererHost({ source: source ?? nativeDocumentSource(client, error => this.shell.showError(error)),
      factory: registry.create, surface: domRendererSurface(this.shell.rendererRoot),
      onEvent: event => this.hostEvent(event), onDiagnostic: error => { if (error.code !== 'CANCELLED') this.shell.showError(error); } });
    this.shell.render(this.store.getSnapshot());
    this.commands = new CommandRouter({
      open: () => { if (!this.closing) void this.open(); },
      close: () => {
        if (this.closing || this.shell.closeTopLayer()) return;
        const active = this.store.getSnapshot().activeDocumentId;
        if (active) void this.close(active);
      },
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
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.defaultPrevented || this.closing) return;
      const key = event.key.toLowerCase();
      const command = key === 'o' && !event.shiftKey ? 'open' : key === 'w' && !event.shiftKey ? 'close' : key === 'p' && event.shiftKey ? 'pin' : null;
      if (command) {
        event.preventDefault();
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
    window.addEventListener('keydown', keyboard); window.addEventListener('resize', resize);
    window.addEventListener('keydown', linkKey, true); window.addEventListener('click', linkClick, true);
    this.cleanups.push(() => window.removeEventListener('keydown', keyboard), () => window.removeEventListener('resize', resize),
      () => window.removeEventListener('keydown', linkKey, true), () => window.removeEventListener('click', linkClick, true));
    this.cleanups.push(registry.subscribe(() => {
      const active = this.active();
      if (this.initialized && active?.lastError?.code === 'ADAPTER_UNAVAILABLE' && registry.has(active.kind)) void this.reload();
    }));
  }

  getSnapshot(): DocumentState { return this.store.getSnapshot(); }
  isInteractive(documentId: string, generation: number): boolean { return this.host.isInteractive(documentId, generation); }
  async initialize(): Promise<void> {
    try {
      const listeners = await Promise.allSettled([
        this.client.onDrop(token => {
          const intent = this.beginNavigationIntent();
          if (!this.initialized) this.pendingDrops.push({ token, intent });
          else void this.acceptDrop(token, intent);
        }),
        this.client.onClose(id => { void this.requestClose(id); }),
        this.client.onCommand(intent => {
          if (['open', 'close', 'pin'].includes(intent.command) && typeof intent.operationId === 'string') this.commands.dispatch(intent, 'native');
        }),
      ]);
      for (const listener of listeners) if (listener.status === 'fulfilled') this.cleanups.push(listener.value);
      const failure = listeners.find(listener => listener.status === 'rejected');
      if (failure?.status === 'rejected') throw failure.reason;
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
      const active = this.active();
      if (active) this.store.dispatch({ type: 'RELOAD', documentId: active.id });
      for (const { token, intent } of this.pendingDrops.splice(0)) void this.acceptDrop(token, intent);
    } catch (cause) {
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
        this.commitBatch(batch, intent);
      } finally {
        this.pickerPending = false;
        if (!accepted && intent === this.navigationIntent && focus?.isConnected) focus.focus({ preventScroll: true });
      }
    });
  }
  activate(documentId: string): Promise<void> {
    if (!this.initialized || this.closing) return Promise.resolve();
    this.beginNavigationIntent();
    if (this.store.getSnapshot().activeDocumentId === documentId) return Promise.resolve();
    this.capture();
    this.store.dispatch({ type: 'ACTIVATE', documentId, at: Date.now() });
    return Promise.resolve();
  }
  navigateAdjacent(direction: 'previous' | 'next'): void {
    if (!this.initialized || this.closing) return;
    this.navigationIntent++; this.commands.invalidateLinks(); this.capture();
    // Selection is synchronous; loading and the single session writer continue
    // independently. Key repeats always read the newest authoritative selection.
    this.store.dispatch({ type: 'NAVIGATE_ADJACENT', direction, at: Date.now() });
    this.shell.focusDocument(this.store.getSnapshot().activeDocumentId);
  }
  move(target: { documentId: string; targetGroup: 'pinned' | 'reading'; beforeId: string | null }): void {
    if (this.initialized && !this.closing) this.store.dispatch({ type: 'MOVE_DOCUMENT', ...target, at: Date.now() });
  }
  pin(documentId: string): Promise<void> {
    if (this.initialized && !this.closing) this.store.dispatch({ type: 'TOGGLE_PIN', documentId, at: Date.now() });
    return Promise.resolve();
  }
  close(documentId: string): Promise<void> {
    return this.queue(async () => {
      if (!this.initialized) return;
      const entry = this.store.getSnapshot().documents.find(entry => entry.id === documentId);
      const registrationId = entry?.registrationId;
      const wasActive = this.store.getSnapshot().activeDocumentId === documentId;
      const focusedRow = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-document-id]')?.dataset.documentId;
      if (wasActive) this.capture();
      this.store.dispatch({ type: 'CLOSE', documentId, at: Date.now() });
      if (wasActive || focusedRow === documentId) this.shell.focusDocument(this.store.getSnapshot().activeDocumentId);
      // Unregister even when the writer fails. The coordinator retains the new
      // dirty snapshot for retry; a closed document must not leak a native lease.
      try { await this.coordinator?.flush(); }
      finally { await this.client.releaseDocument(documentId, registrationId); }
    });
  }
  reload(): Promise<void> {
    const target = this.store.getSnapshot().activeDocumentId, intent = this.navigationIntent;
    return this.queue(async () => {
      if (target && this.initialized && intent === this.navigationIntent && this.store.getSnapshot().activeDocumentId === target) {
        this.capture(); this.store.dispatch({ type: 'RELOAD', documentId: target });
      }
    });
  }
  reselect(): Promise<void> {
    const target = this.store.getSnapshot().activeDocumentId, intent = ++this.navigationIntent;
    this.commands.invalidateLinks();
    return this.queue(async () => {
      const source = this.active(); if (!source || source.id !== target || intent !== this.navigationIntent || !this.initialized) return;
      const document = await this.client.reselectDocument(source.id);
      if (!document) return;
      if (intent !== this.navigationIntent || this.store.getSnapshot().activeDocumentId !== target) {
        await this.reclaimRegistration(document); return;
      }
      this.capture(); this.store.dispatch({ type: 'RESELECT_MERGE', sourceId: source.id, document, at: Date.now() });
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
    return this.queue(async () => this.commitBatch(await this.client.claimDrop(token), intent));
  }

  acceptBatch(batch: RegistrationBatch): Promise<void> {
    const intent = batch.successes.length ? this.beginNavigationIntent() : this.navigationIntent;
    return this.queue(async () => this.commitBatch(batch, intent));
  }

  private commitBatch(batch: RegistrationBatch, intent: number): void {
    if (!this.initialized) return;
    if (batch.successes.length) {
      const current = intent === this.navigationIntent;
      // A stale successful batch still joins the list and renews registration
      // owners. Only an empty reader needs a fallback selection for a valid
      // nonempty session; that fallback must not reclaim the user's focus.
      const activate = current || this.store.getSnapshot().activeDocumentId === null;
      if (activate) this.capture();
      this.store.dispatch({ type: 'REGISTER_BATCH', batch, at: Date.now(), activate });
      if (current) this.shell.focusDocument(this.store.getSnapshot().activeDocumentId);
    }
    if (batch.failures.length) this.shell.showNotice(batch.failures.length + ' 个文件无法打开：'
      + batch.failures.map(item => `${item.displayName ?? `第 ${item.inputIndex + 1} 项`}：`
        + (item.error.code === 'FORMAT_INVALID' ? '不支持的格式或目录' : item.error.code === 'FILE_TOO_LARGE' ? '超过容量限制' : '文件无法读取')).join('；'));
  }

  private resolveLinkedDocument(operation: () => Promise<RegisteredDocument>, current: () => boolean): Promise<RegisteredDocument> {
    const task = this.operations.then(async () => {
      if (!this.initialized || !current()) throw new DOMException('Superseded link', 'AbortError');
      const document = await operation();
      if (!current()) {
        await this.reclaimRegistration(document);
        throw new DOMException('Superseded link', 'AbortError');
      }
      // Resolve, accept or reclaim while holding the same queue as close/reselect.
      // No store adoption can race the release await or an earlier close flush.
      this.commitBatch({ successes: [{ inputIndex: 0, document }], failures: [] }, this.navigationIntent);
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
    else this.store.dispatch({ type: 'REGISTER_BATCH', batch: { successes: [{ inputIndex: 0, document }], failures: [] }, at: Date.now(), activate: false });
  }

  private active() { const state = this.store.getSnapshot(); return state.documents.find(document => document.id === state.activeDocumentId); }
  private capture(): void {
    const state = this.store.getSnapshot(), viewState = this.host.capture();
    if (state.activeDocumentId && viewState) this.store.dispatch({ type: 'VIEW_CHANGED', documentId: state.activeDocumentId, generation: state.generation, viewState });
  }
  private changed(state: DocumentState, action: DocumentAction): void {
    if (action.type !== 'VIEW_CHANGED') this.shell.render(state);
    if (persisted.has(action.type)) this.coordinator?.update(sessionContent(state), action.type === 'VIEW_CHANGED' ? 'view' : 'immediate');
    if (['ACTIVATE', 'NAVIGATE_ADJACENT', 'REGISTER_BATCH', 'CLOSE', 'RESELECT_MERGE', 'RELOAD'].includes(action.type)) {
      if (state.generation <= this.hostGeneration) return;
      this.hostGeneration = state.generation;
      const active = this.active();
      if (state.pending?.mode !== 'reload') this.shell.resetReader();
      if (!active) { this.host.clear(state.generation); return; }
      if (!this.registry.has(active.kind)) {
        this.host.clear(state.generation);
        this.store.dispatch({ type: 'LOAD_FAILED', documentId: active.id, generation: state.generation,
          error: readerError('ADAPTER_UNAVAILABLE', 'renderer-registry') });
        return;
      }
      void (state.pending?.mode === 'reload' ? this.host.reload(active, state.generation) : this.host.activate(active, state.generation));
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
      else if (event.event.type === 'diagnostic') this.shell.addDiagnostic(event.event.error);
      else if (event.event.type === 'empty') this.shell.showNotice('此文档没有可见正文。HTML 文件可能依赖脚本生成内容。');
    }
  }
  private queue(operation: () => Promise<void>): Promise<void> {
    this.operations = this.operations.then(operation).catch(cause => this.shell.showError(normalizeError(cause, 'app-operation')));
    return this.operations;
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
    this.shell.dispose();
    await this.host.dispose();
  }
}
