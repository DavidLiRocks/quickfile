import { FileNavigation } from './file-navigation';
import { documentEntry, DocumentStore, type DocumentAction, type DocumentState, type SidebarOnReady } from './document-store';
import type { HostEvent } from './renderer-host';
import { ProductReader } from './product-reader';
import { lazyTextProductRendererFactory } from './lazy-text-product-renderers';
import type { TextNativeClient } from '../native/text-client';
import type { DesktopClient } from '../native/desktop-client';
import type { LeaveCoordinator, LeaveIntent, protectDocument, reselectDocument } from './leave-coordinator';
import { SystemOpenCoordinator, type OpenAcceptance } from './system-open-coordinator';
import type { createReadingFullscreen } from './reading-fullscreen';
import './product-reader.css';
import type { BufferVersion } from '../editor/buffers';
import type { EditingRuntime } from './editing-runtime';
import { RendererRegistry } from './renderer-registry';
import { defaultLayout, type DocumentEntry, type RegistrationBatch, type RegisteredDocument } from '../domain/document';
import { isMissingFileError, normalizeError, readerError, ReaderFailure } from '../domain/errors';
import type { NativeClient } from '../native/client';
import { SessionCoordinator } from '../session/coordinator';
import { restoreDocumentState, sessionContent } from '../session/snapshot';
import { AppShell } from '../ui/shell';
import type { MountedShare } from '../share/mount';
import type { ShareDependencies } from '../share/flow';
import { nativeDocumentSource } from './native-document-source';
import type { ResourceSource } from './native-document-source';
import { CommandGate, CommandRouter, searchShortcut, zoomShortcut, type SearchCommand, type ZoomCommand } from './command-router';
import type { ViewCommand } from '../ui/view-menu';
import type { ExternalUpdateCoordinator, ExternalStatus } from './external-update-coordinator';
import type { ActiveDocumentClient } from '../native/active-document-client';
import type { AdoptProbeResult } from '../contracts/v03';
import type { AppUpdate, UpdateCloseProof } from './app-update';
import { LazySettingsDialog } from './lazy-settings-dialog';
import type { CreateFileAssociationsPanel } from '../settings/dialog';
import type { SettingsService as AppSettingsService } from '../settings/service';
import type { UpdatePreferences } from '../settings/update-preferences';
import type { SharePreferences } from '../settings/share-preferences';
import { appI18n, messageRef, type MessageRef } from '../i18n/app';
import type { SettingsExitChoice } from '../settings/exit';
import { invoke } from '@tauri-apps/api/core';
import { BulkOpenCoordinator, type BulkPublicationCheckpoint } from './bulk-open-coordinator';
import type { BulkOpenClient } from '../native/bulk-open-client';
import type { RecentGeneratedClient } from '../native/recent-generated-client';
import type { RecentGeneratedDialog } from '../ui/recent-generated-dialog';
import type {RetireOpenBatch,RetireReply} from '../native/bulk-retirement';
import {validateBulk,type BulkProgress,type BulkSegment} from '../contracts/v03-bulk';
import type {PerformanceObservation} from '../performance-observation';
import type {ProductRendererObserver} from './product-renderers';
import type { HtmlWebPageService } from '../renderers/html/services';

const persisted = new Set<DocumentAction['type']>(['REGISTER_BATCH', 'PREVIEW_RECEIVED', 'PREVIEW_ACKED', 'ACTIVATE', 'TOGGLE_PIN', 'CLOSE',
  'RESELECT_MERGE', 'LAYOUT_CHANGED', 'VIEW_CHANGED', 'MOVE_DOCUMENT', 'NAVIGATE_ADJACENT', 'PROMOTE_READING']);
type DocumentLifecycle = { leave: LeaveCoordinator; protectDocument: typeof protectDocument; reselectDocument: typeof reselectDocument };

import type { ListSearchRun } from './reading-list-search';
import type { SettingsService } from '../ui/reading-preferences';
export interface AppControllerOptions {
  macosTitlebar?: boolean;
  appUpdater?: boolean;
  share?: ShareDependencies | (() => Promise<ShareDependencies>);
  loadUpdatePreferences?: () => Promise<UpdatePreferences>;
  loadSharePreferences?: () => Promise<SharePreferences>;
  createFileAssociationsPanel?: CreateFileAssociationsPanel;
  listSearch?: () => Promise<ListSearchRun>;
  loadFileAssociationsPanel?: () => Promise<CreateFileAssociationsPanel>;
  recentGenerated?: () => Promise<RecentGeneratedClient>;
  previewHistory?: () => Promise<import('../native/preview-history-client').PreviewHistoryClient>;
  rendererObservation?: ProductRendererObserver;
  observation?: PerformanceObservation;
  settings?: SettingsService;
  settingsRuntime?: AppSettingsService;
  nativeSettingsWindow?: boolean;
  requestWindowClose?: () => Promise<void>;
  bulk?: {
    client: BulkOpenClient;
    retire?(request: RetireOpenBatch): Promise<RetireReply>;
    pick(): Promise<BulkProgress | null>;
    link?(readToken: string, linkId: string, gestureId: string): Promise<BulkProgress>;
  };
  editing?: { textClient: TextNativeClient; desktop?: DesktopClient; activeClient?: ActiveDocumentClient; webPages?: HtmlWebPageService };
}

export class AppController {
  private previewHistory?: import('./preview-history-coordinator').PreviewHistoryCoordinator;
  readonly shell: AppShell;
  readonly commands: CommandRouter;
  private readonly viewGate = new CommandGate();
  private store = new DocumentStore();
  private coordinator?: SessionCoordinator;
  private readonly host: ProductReader;
  readonly editing?: EditingRuntime;
  private share?: MountedShare;
  private loadLeave?: () => Promise<DocumentLifecycle>;
  private external?: ExternalUpdateCoordinator;
  private loadExternal?: () => Promise<ExternalUpdateCoordinator | undefined>;
  private settingsDialog?: LazySettingsDialog;
  private appUpdate?: AppUpdate;
  private settingsSessionOnly = false;
  private recentGeneratedDialog?: RecentGeneratedDialog;
  private reloadDiscard?: BufferVersion;
  private systemOpen?: SystemOpenCoordinator<number>;
  private fullscreen?: ReturnType<typeof createReadingFullscreen>;
  private readerTask: Promise<void> = Promise.resolve();
  private closeFreeze?: () => void;
  private closeCommitted = false;
  private closeRequestId?: string;
  private closeEpoch = 0;
  private closeReaderBarrier?: Promise<void>;
  private interruptedPdf = false;
  private closePreviewCleanup?: Promise<void>;
  private closeCleanup?: Promise<void>;
  private closeCancelRequested = false;
  private closeCancelConfirmed = false;
  private closeCommitFence?: { requestId: string; epoch: number; publish?: () => void };
  private initialized = false;
  private operations: Promise<void> = Promise.resolve();
  private readonly cleanups: Array<() => void> = [];
  private closing = false;
  private disposed = false;
  private resizeTimer?: ReturnType<typeof setTimeout>;
  private readonly pendingDrops: { token: string; intent: number }[] = [];
  private navigationIntent = 0;
  private readingOpen?: { generation: number; mode: SidebarOnReady; focusFrom?: Element };
  private bulk?:BulkOpenCoordinator;
  private bulkPublishing=false;
  private bulkTasks=new Map<string,Promise<void>>();
  private bulkSeen=new Set<string>();
  private bulkCheckpoints=new Map<string,BulkPublicationCheckpoint>();
  private bulkFailures=new Map<string,ReturnType<typeof messageRef>>();
  private pendingBulkNotice?:{documentId:string;generation:number;navigation:number;closeEpoch:number;message:ReturnType<typeof messageRef>};
  private restoreBulkDocuments=new Map<string,readonly string[]>();
  private registrationWaiting:string|null=null;
  private linkedPublication?:{batchId:string;segment:BulkSegment|null;current:()=>boolean;authorized:boolean;cancel:Promise<BulkProgress>|null};
  private settingsExit?:{requestId:string;epoch:number;task:Promise<SettingsExitChoice>};
  private readonly fileNavigation?: FileNavigation;
  private readonly linkTrail: { source: string; target: string }[] = [];

  constructor(private readonly root: HTMLElement, private readonly client: NativeClient, private readonly registry: RendererRegistry,
    source?: ResourceSource, private readonly options: AppControllerOptions = {}) {
    const open = () => { void this.open(); };
    const openRecentGenerated = options.bulk && options.recentGenerated ? () => { void this.open('recent-generated'); } : undefined;
    const openSettings = options.settingsRuntime ? () => this.openSettings() : undefined;
    const toggleFocusMode = () => {
      if (!this.initialized || this.closing || this.disposed || this.composing() || document.querySelector('dialog[open]')) return;
      if (this.active()) void this.fullscreen?.toggle();
    };
    if (options.macosTitlebar) this.fileNavigation = new FileNavigation();
    this.shell = new AppShell(root, {
      navigateFile: this.fileNavigation ? direction => this.navigateFile(direction) : undefined,
      open, openRecentGenerated, openSettings,
      listSearch: options.listSearch, activate: id => { void this.activate(id); },
      adjacent: direction => this.navigateAdjacent(direction),
      dragEnded: () => this.settleReadingOpen(), move: target => this.move(target),
      pin: id => { void this.pin(id); }, close: id => { void this.close(id); },
      reload: () => { void this.reload(); }, reselect: keepPosition => { void this.reselect(keepPosition); },
      fullscreen: options.editing?.desktop ? toggleFocusMode : undefined,
      exitFullscreen: () => { if (!this.closing) void this.fullscreen?.exit('button'); },
      backToSource: () => { void this.returnToLinkSource(); },
      reveal: () => { void this.revealActiveDocument(); },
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
      editing: options.editing ? { client, settings: options.settings, textClient: options.editing.textClient, activeClient: options.editing.activeClient,
        htmlScriptsAvailable: !!options.editing.webPages || typeof client.createHtmlPreview === 'function' && typeof client.closeHtmlPreview === 'function',
        onOwnerRecovered: (id, previousOwner, binding) => this.publishExternalOwner(id, previousOwner, binding.registrationId),
        factory: lazyTextProductRendererFactory({ client, observer:options.rendererObservation, webPages: options.editing.webPages,
          links: context => this.commands.links(client, context, () => this.host.isRendererInteractive(context.documentId, context.generation)),
          interactive: context => this.host.isRendererInteractive(context.documentId, context.generation), onLinkIntent: () => this.commands.beginLinkIntent() }),
        entryFor: id => this.store.getSnapshot().documents.find(entry => entry.id === id),
        onView: (viewState, documentId, change) => {
          this.store.dispatch({ type: 'VIEW_CHANGED', documentId, generation: this.store.getSnapshot().generation, viewState });
          if (change === 'layout') this.shell.render(this.store.getSnapshot());
        }, reload: (id, discardVersion) => this.reloadDocument(id, discardVersion),
        onDiskSaved: id => { this.shell.searchDiskChanged(id); this.shell.showSaved(id); },
        onBuffersChanged: () => {
          this.shell.setDirty(new Set(this.editing?.session.buffers.listDirty().map(buffer => buffer.documentId) ?? []));
          const id = this.store.getSnapshot().activeDocumentId; if (id) this.external?.bufferSettled(id);
        },
      } : undefined });
    this.editing = this.host.editing;
    if (this.editing) {
      const editing = this.editing;
      this.shell.mountWorkspaceActions(editing.workspace);
      this.shell.setReaderFeedback({ notice: message => editing.workspace.showFeedback(message),
        diagnostic: error => editing.diagnose(error, this.store.getSnapshot().activeDocumentId, error.scope === 'resource' ? 'resource' : 'system'),
        closeLayer: () => editing.workspace.closeTopLayer() });
      let lifecycle: Promise<DocumentLifecycle> | undefined;
      this.loadLeave = () => lifecycle ??= import('./leave-coordinator').then(({ LeaveCoordinator, protectDocument, reselectDocument }) => ({
        protectDocument, reselectDocument, leave: new LeaveCoordinator({
          buffers: editing.session.buffers,
          saves: { reconcile: id => editing.session.reconcile(id), save: id => editing.save(id), end: id => editing.session.cancelSave(id) },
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
              this.shell.showExit(messageRef('exit.savingPosition'), []);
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
            return true;
          },
          deferExit: publish => { this.closeCommitFence!.publish = publish; },
          onStopped: () => { if (!this.closing && !this.closeCommitted) { this.closeFreeze?.(); this.closeFreeze = undefined; } },
        }),
      })).catch(error => { lifecycle = undefined; throw error; });
    }
    if (this.editing && options.editing?.activeClient) {
      const watchOptions: ConstructorParameters<typeof ExternalUpdateCoordinator>[0] = {
        client: options.editing.activeClient, session: this.editing.session,
        entryFor: id => documentEntry(this.store.getSnapshot(), id),
        onAdopt: result => this.adoptExternalRegistration(result), onStatus: (id, status, error) => this.externalStatus(id, status, error),
        loadDisk: id => this.reloadDocument(id),
        pdfRevision: () => this.host.pdfDiskRevision(),
        pdf: async (candidate, sequence, signal, current, adopt) => {
          const entry = documentEntry(this.store.getSnapshot(), candidate.stamp.documentId);
          if (!entry || !current(candidate.stamp)) return;
          const { probeDocumentRead } = await import('./probe-document-read');
          signal.throwIfAborted();
          if (!current(candidate.stamp)) return;
          const read = await probeDocumentRead(candidate, entry, client, options.editing!.textClient, signal, error => this.shell.showError(error));
          await this.host.reloadPdfCandidate(entry, read, signal, async () => {
            signal.throwIfAborted(); if (!current(candidate.stamp)) throw new DOMException('Superseded PDF', 'AbortError');
            const operationId = crypto.randomUUID();
            const request = { operationId, expected: candidate.stamp, probeToken: candidate.probeToken, diskRevision: candidate.diskRevision, observedSequence: sequence, transferBaseline: null };
            let result;
            try { result = await options.editing!.activeClient!.adopt(request); }
            catch (cause) {
              const query = await options.editing!.activeClient!.queryProbe({ operationId, documentId: entry.id });
              if (query.status !== 'adopted') throw cause; result = query.result;
            }
            adopt(result);
            signal.throwIfAborted(); if (!current(result.binding)) throw new DOMException('Superseded PDF', 'AbortError');
          });
        },
      };
      let loading: Promise<ExternalUpdateCoordinator | undefined> | undefined;
      this.loadExternal = () => loading ??= import('./external-update-coordinator').then(({ ExternalUpdateCoordinator }) => {
        if (this.closing || this.disposed) return;
        // Selection can change while the chunk loads. Bind only the current file.
        const active = this.active();
        if (!active?.registrationId || !active.fileRef) return;
        this.external = new ExternalUpdateCoordinator(watchOptions);
        this.external.select(active);
        return this.external;
      }).catch(cause => {
        if (!this.closing && !this.disposed) this.shell.showError(normalizeError(cause, 'watch-load'));
        return undefined;
      }).finally(() => { loading = undefined; });
      const resume = () => { if (document.visibilityState === 'visible') this.external?.resume(); };
      window.addEventListener('focus', resume); document.addEventListener('visibilitychange', resume);
      this.cleanups.push(() => { window.removeEventListener('focus', resume); document.removeEventListener('visibilitychange', resume); });
    }
    if (options.settingsRuntime) this.settingsDialog = new LazySettingsDialog({ parent: document.body, settings: options.settingsRuntime, i18n: appI18n,
      nativeWindow: options.nativeSettingsWindow,
      loadUpdatePreferences: options.loadUpdatePreferences, createFileAssociationsPanel: options.createFileAssociationsPanel,
      loadSharePreferences: options.loadSharePreferences,
      loadFileAssociationsPanel: options.loadFileAssociationsPanel,
      loadRecentFoldersClient: options.recentGenerated,
      beforeOpen: async () => {
        this.systemOpen?.pause();
        await invoke('show_main_window');
        if (this.fullscreen && !await this.fullscreen.exit('settings')) throw new Error('FULLSCREEN_EXIT_FAILED');
      }, modalChanged: open => { if (open) this.systemOpen?.pause(); else if (!this.closing && !this.disposed) void this.systemOpen?.resume(); },
      fallbackFocus: () => root.querySelector<HTMLElement>('.sidebar-toggle') });
    this.shell.render(this.store.getSnapshot());
    this.commands = new CommandRouter({
      listSearch: () => {
        if (!options.listSearch || this.closing || this.disposed || this.composing() ||
            this.settingsDialog?.isOpen || this.recentGeneratedDialog?.isOpen || document.querySelector('dialog[open]')) return;
        void this.navigationReady(this.navigationIntent, () => this.shell.focusSearch());
      },
      settings: openSettings,
      open,
      'recent-generated': openRecentGenerated,
      close: () => {
        if (this.recentGeneratedDialog?.isOpen) { this.recentGeneratedDialog.close(); return; }
        if (this.closing || this.settingsDialog?.consumeCommand('close') || this.shell.closeTopLayer()) return;
        const active = this.store.getSnapshot().activeDocumentId;
        if (active) void this.close(active);
      },
      save: () => { const id = this.active()?.id; if (!this.recentGeneratedDialog?.isOpen && !this.settingsDialog?.consumeCommand('save') && !this.closing && id && this.editing?.session.buffers.has(id)) void this.editing.save(id).catch(cause => this.shell.showError(normalizeError(cause, 'save'))); },
      reload: () => {
        if (!this.shell.canReload || this.closing || this.disposed || this.pickerPending || this.composing() ||
            this.settingsDialog?.isOpen || this.recentGeneratedDialog?.isOpen || document.querySelector('dialog[open]')) return;
        void this.reload();
      },
      undo: () => this.history(false), redo: () => this.history(true),
      find: () => this.search('find'), replace: () => this.search('replace'),
      'zoom-in': () => this.zoom('zoom-in'), 'zoom-out': () => this.zoom('zoom-out'), 'zoom-reset': () => this.zoom('zoom-reset'),
      pin: () => {
        if (this.recentGeneratedDialog?.isOpen || this.settingsDialog?.consumeCommand('pin')) return;
        const active = this.store.getSnapshot().activeDocumentId;
        if (!this.closing && active) void this.pin(active);
      },
    });
    this.commands.configureLinks({
      begin: () => { this.beginNavigationIntent(); },
      resolve: (operation, current) => this.resolveLinkedDocument(operation, current),
      revealLine: (document, line) => this.revealLinkedLine(document, line),
      ...(this.options.bulk?.link?{resolveIntent:(readToken:string,linkId:string,gestureId:string,current:()=>boolean)=>this.resolveBulkLinkedDocument(readToken,linkId,gestureId,current)}:{}),
    });
    const keyboard = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key === ',' && !event.defaultPrevented) {
        event.preventDefault(); this.commands.dispatch({ command: 'settings', operationId: crypto.randomUUID() }, 'keyboard'); return;
      }
      if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.defaultPrevented
        && !event.isComposing && !document.querySelector('dialog[open]') && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        const direction = event.key === 'ArrowLeft' ? -1 : 1;
        if (this.fileNavigation) {
          if (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable=true],[role=textbox]')) return;
          if (this.fileNavigation.target(direction)) { event.preventDefault(); this.navigateFile(direction); }
        } else if (direction === -1 && this.linkTrail.at(-1)?.target === this.store.getSnapshot().activeDocumentId) {
          event.preventDefault(); void this.returnToLinkSource();
        }
        return;
      }
      if (!(event.metaKey || event.ctrlKey) || event.defaultPrevented) return;
      // Consume the WebView refresh shortcut even when document reload is unavailable.
      if (event.metaKey !== event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'r') {
        event.preventDefault(); event.stopImmediatePropagation();
        if (!event.repeat && !event.isComposing && event.keyCode !== 229) {
          this.commands.dispatch({ command: 'reload', operationId: crypto.randomUUID() }, 'keyboard');
        }
        return;
      }
      if (this.closing) return;
      // Keep ⌃⌘F for the macOS window without a separate View menu item.
      if (this.fullscreen && event.ctrlKey && event.metaKey && !event.altKey && !event.shiftKey &&
          !event.isComposing && event.keyCode !== 229 && navigator.platform.startsWith('Mac') &&
          (event.code === 'KeyF' || event.key.toLowerCase() === 'f')) {
        event.preventDefault(); event.stopImmediatePropagation();
        if (!event.repeat && this.initialized && !this.disposed && !this.composing() && !document.querySelector('dialog[open]')) {
          this.fullscreen.toggleWindow();
        }
        return;
      }
      const shortcut = this.editing && (zoomShortcut(event) ?? searchShortcut(event));
      if (shortcut) {
        event.preventDefault(); event.stopImmediatePropagation();
        if (!event.repeat || shortcut === 'zoom-in' || shortcut === 'zoom-out') {
          this.commands.dispatch({ command: shortcut, operationId: crypto.randomUUID() }, 'keyboard');
        }
        return;
      }
      if (event.altKey) return;
      const key = event.key.toLowerCase();
      // WebView2 can deliver Ctrl+Q to the page instead of the native menu.
      // Closing the window still goes through the native close request gate.
      if (key === 'q' && event.ctrlKey && !event.metaKey && !event.shiftKey && !event.isComposing && this.options.requestWindowClose) {
        event.preventDefault();
        if (!event.repeat) void this.options.requestWindowClose().catch(cause => this.shell.showError(normalizeError(cause, 'quit-shortcut')));
        return;
      }
      const editor = this.editing?.workspace.editor;
      const sourceHistory = editor?.mounted && editor.view.hasFocus && editor.view.dom.contains(document.activeElement) && !this.composing();
      const listSearch = options.listSearch && key === 'k' && event.metaKey && !event.ctrlKey &&
        !event.shiftKey && !event.isComposing && event.keyCode !== 229;
      const command = key === 'o' && event.shiftKey && openRecentGenerated ? 'recent-generated'
        : listSearch ? 'listSearch'
        : key === 'z' && sourceHistory ? (event.shiftKey ? 'redo' : 'undo') : key === 's' && !event.shiftKey && this.editing ? 'save' : key === 'o' && !event.shiftKey ? 'open' : key === 'w' && !event.shiftKey ? 'close' : key === 'p' && event.shiftKey ? 'pin' : null;
      if (command) {
        event.preventDefault();
        if (command === 'undo' || command === 'redo' || command === 'listSearch') event.stopImmediatePropagation();
        if (!event.repeat) this.commands.dispatch({ command, operationId: crypto.randomUUID() }, 'keyboard');
      }
    };
    // M2 delegates link activation without passing an Event. Validate it at the
    // trusted shell boundary, including M2's synchronous keyboard-generated click.
    let keyboardLink: Element | null = null;
    const linkKey = (event: KeyboardEvent) => {
      if (!event.isTrusted || !['Enter', ' '].includes(event.key)) return;
      keyboardLink = event.target instanceof Element ? event.target.closest('.qf-md-preview a[data-qf-resource]') : null;
      // Native event dispatch may checkpoint microtasks between capture and the
      // target listener. Keep this one-use proof through that synchronous click.
      setTimeout(() => { keyboardLink = null; }, 0);
    };
    const linkClick = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest('.qf-md-preview a[data-qf-resource]') : null;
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
    const escapeFullscreen = (event: KeyboardEvent) => {
      const fullscreen = this.fullscreen;
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
          !fullscreen || document.querySelector('dialog[open]')) return;
      const closedLayer = fullscreen.state.target && (this.share?.closeLayer() || this.shell.closeFloatingOutline());
      if (!closedLayer && !fullscreen.handleEscape()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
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
      const desktop = this.options?.editing?.desktop;
      if (desktop) {
        let listeningReady!: () => void, listeningFailed!: (cause: unknown) => void;
        systemListening = new Promise<void>((resolve, reject) => { listeningReady = resolve; listeningFailed = reject; });
        this.systemOpen = new SystemOpenCoordinator({ client: { ...desktop, onOpenAvailable: async (handler, onError) => {
          try { const unlisten = await desktop.onOpenAvailable(handler, onError); listeningReady(); return unlisten; }
          catch (cause) { listeningFailed(cause); throw cause; }
        } }, restored: restoredGate,
          captureNavigationIntent: () => this.navigationIntent, isNavigationCurrent: intent => intent === this.navigationIntent,
          acceptBatch: (batch, acceptance) => this.acceptSystemBatch(batch, acceptance),
          acceptBulk: (batch,navigation)=>this.acceptBulk(batch,navigation),
          onBulkSnapshot:batches=>this.pruneBulkReceipts(batches),
          onFailures: codes => this.shell.showNotice(messageRef('app.systemOpenFailed', { codes: codes.join('; ') })), onError: failure => this.shell.showError(failure.error) });
        systemStart = this.systemOpen.start(); void systemStart.catch(() => {});
      }
      const listeners = await Promise.allSettled([
        desktop ? Promise.resolve(() => {}) : this.client.onDrop(token => {
          const intent = this.beginNavigationIntent();
          if (!this.initialized) this.pendingDrops.push({ token, intent });
          else void this.acceptDrop(token, intent);
        }),
        this.client.onClose(id => { void this.requestClose(id); }),
        this.client.onCommand(intent => {
          if (typeof intent.operationId !== 'string') return;
          if (intent.command.startsWith('view-')) {
            const command = intent.command as ViewCommand;
            const allowed = this.viewGate.accept(intent, 'native') && this.initialized && !this.closing && !this.disposed &&
              !this.settingsDialog?.isOpen && !this.recentGeneratedDialog?.isOpen && !document.querySelector('dialog[open]');
            if (command === 'view-sidebar' || command === 'view-outline' || command === 'view-focus-mode') this.shell.viewCommand(command, allowed);
            else this.editing?.workspace.viewCommand(command, allowed);
            return;
          }
          if (this.commands.dispatch(intent, 'native')) return;
          if (!this.closing && !this.disposed && !this.settingsDialog?.isOpen && !this.recentGeneratedDialog?.isOpen) this.editing?.workspace.menuCommand(intent);
        }),
      ]);
      for (const listener of listeners) if (listener.status === 'fulfilled') this.cleanups.push(listener.value);
      const failure = listeners.find(listener => listener.status === 'rejected');
      if (failure?.status === 'rejected') throw failure.reason;
      await systemListening;
      const [restored, fullscreen] = await Promise.all([
        this.client.restoreSession(), desktop && import('./reading-fullscreen'),
      ]);
      if (desktop && fullscreen && this.editing) {
        const editing = this.editing;
        this.fullscreen = fullscreen.createReadingFullscreen({
          root: this.root, reader: this.host, client: desktop, state: () => this.store.getSnapshot(),
          closeLayers: () => {
            this.share?.closeTransient(); this.host.closeFind();
            while (editing.workspace.closeTopLayer()) { /* Close transient layers before full screen exit. */ }
          },
          onState: status => {
            this.shell.setFullscreen(status);
            if (status.phase === 'normal' && this.initialized && !this.closing) void this.systemOpen?.drain();
          },
          onError: cause => this.shell.showError(normalizeError(cause, 'fullscreen')),
        });
      }
      const state = restoreDocumentState(restored.snapshot, restored.references);
      const emptyLayout = state.documents.length || restored.snapshot.revision > 0 ? state.layout : defaultLayout(window.innerWidth);
      this.store = new DocumentStore({ ...state, layout: emptyLayout });
      this.coordinator = new SessionCoordinator({ writer: { save: snapshot => this.client.saveSession(snapshot) },
        initialRevision: restored.snapshot.revision, onError: error => this.shell.showError(error) });
      if(this.options?.bulk){
        this.bulk=new BulkOpenCoordinator({native:this.options.bulk.client,retire:this.options.bulk.retire,store:this.store,session:this.coordinator,
          checkpoint:value=>this.saveBulkCheckpoint(value),publishing:active=>{this.bulkPublishing=active;},
          beforeStep:async()=>{await this.waitComposition();},
          yieldToUI:()=>new Promise(resolve=>setTimeout(resolve,0)),
          progress:(progress,publishedThrough)=>this.bulkProgress(progress,publishedThrough),
          published:(segment,progress)=>this.bulkPublished(segment,progress),
          settled:id=>this.cleanupRetiredBulk(id),
        });
        for(let i=0;i<this.navigationIntent;i++)this.bulk.newNavigationIntent();
      }
      this.store.subscribe((snapshot, action) => this.changed(snapshot, action));
      this.fileNavigation?.visit(this.store.getSnapshot().activeDocumentId);
      this.initialized = true; this.shell.setInitialized(true); this.shell.render(this.store.getSnapshot());
      const shareReady = this.options.share && this.mountShare(this.options.share).catch(() =>
        this.shell.showNotice(messageRef('error.adapter_unavailable')));
      if (restored.warning) this.shell.showError(restored.warning);
      if(restored.bulk){
        if(!this.bulk||!validateBulk('bulkProgress',restored.bulk.progress)||restored.bulk.progress.origin!=='session'
          ||restored.bulk.documentIds.length!==restored.bulk.progress.totalInputs||new Set(restored.bulk.documentIds).size!==restored.bulk.documentIds.length
          ||restored.bulk.documentIds.some(id=>!documentEntry(this.store.getSnapshot(),id)))throw Error('IPC_PAYLOAD_INVALID');
        this.restoreBulkDocuments.set(restored.bulk.progress.batchId,restored.bulk.documentIds);
        const active=this.active();
        if(active?.registrationPending)this.store.dispatch({type:'RELOAD',documentId:active.id});
        try {
          await this.acceptBulk(restored.bulk.progress, this.navigationIntent);
        } finally {
          // A cancelled batch may never publish a segment. Even a failed
          // checkpoint or retirement must release readers waiting for it.
          this.restoreBulkDocuments.delete(restored.bulk.progress.batchId);
          if (!this.disposed) {
            this.store.dispatch({ type: 'RESTORE_FINISHED', error: readerError('FILE_NOT_READABLE', 'restore-batch', { retryable: true }) });
            this.resumeRegisteredReader();
          }
        }
      }
      if (this.options.appUpdater) void import('./app-update').then(({ AppUpdate }) => {
        if (this.disposed) return;
        this.appUpdate = new AppUpdate(() => this.settingsDialog?.updatePreferences?.refresh());
        this.appUpdate.setClosing(this.closing);
        return this.appUpdate.start();
      }).catch(cause => console.error('QuickFile update initialization', cause));
      restoredReady?.(); await systemStart;
      // Start the restored document before an already-fullscreen window requests focus.
      const active = this.active();
      if (active && this.store.getSnapshot().generation === 0 && !this.store.getSnapshot().pending) this.store.dispatch({ type: 'RELOAD', documentId: active.id });
      await this.fullscreen?.start(); await shareReady;
      for (const { token, intent } of this.pendingDrops.splice(0)) void this.acceptDrop(token, intent);
      if (this.options.previewHistory) {
        const [{ PreviewHistoryCoordinator }, native] = await Promise.all([import('./preview-history-coordinator'), this.options.previewHistory()]);
        if (!this.disposed && !this.closing) {
          this.previewHistory = new PreviewHistoryCoordinator({ native, store: this.store, session: this.coordinator,
            canRun: () => !this.closing && !this.disposed,
            canPoll: () => this.bulkTasks.size === 0 && !this.pickerPending,
            releaseUnadopted: document => this.client.releaseDocument(document.id, document.registrationId),
            enqueue: operation => { const task = this.operations.then(operation); this.operations = task.catch(() => {}); return task; },
            onError: cause => { console.warn('QuickFile preview history', cause); } });
          this.previewHistory.start();
        }
      }
      this.options.observation?.ready();
    } catch (cause) {
      this.systemOpen?.dispose(); restoredReady?.();
      this.shell.showError(normalizeError(cause, 'app-restore'));
      // Preserve the native failure instead of overwriting an un-restored disk session.
      this.shell.showNotice(messageRef('app.sessionUnavailable'));
    }
  }

  private async mountShare(dependencies: NonNullable<AppControllerOptions['share']>): Promise<void> {
    const [{ mountShare }, share] = await Promise.all([
      import('../share/mount'), typeof dependencies === 'function' ? dependencies() : dependencies,
    ]);
    if (this.disposed) return;
    const mounted = mountShare({
      slots: this.shell.shareSlots(),
      snapshot: () => this.store.getSnapshot(),
      active: () => this.initialized && !this.closing ? this.active() : undefined,
      session: this.editing?.session,
      canConfirm: () => !this.closing && !this.disposed,
    }, share);
    this.share = mounted;
    this.shell.setShare(this.share);
  }

  private async revealActiveDocument(): Promise<void> {
    const entry = this.active();
    if (!this.initialized || this.closing || !entry?.registrationId) return;
    try { await this.client.revealDocument(entry.id, entry.registrationId); }
    catch (cause) { if (this.active()?.id === entry.id) this.shell.showError(normalizeError(cause, 'reveal-document')); }
  }

  private openSettings(section?: import('../settings/dialog').SettingsSection): void {
    if (this.closing || this.disposed || this.recentGeneratedDialog?.isOpen) return;
    void this.settingsDialog?.open(section).catch(cause => {
      if (this.disposed) return;
      this.shell.showError(normalizeError(cause, 'settings-open'));
      if (!this.closing) void this.systemOpen?.resume();
    });
  }

  private pickerPending = false;
  open(source: 'picker' | 'recent-generated' = 'picker'): Promise<void> {
    if (this.pickerPending || !this.initialized || this.closing || this.disposed || this.settingsDialog?.isOpen) return this.operations;
    const intent = this.beginNavigationIntent(), focus = document.activeElement as HTMLElement | null;
    this.pickerPending = true;
    this.shell.setOpenPending(true);
    let accepted = false;
    return this.queue(async () => {
      try {
        // A picker still waiting behind registration work must not open a stale
        // dialog after a newer sidebar selection has already won.
        if (this.closing || this.disposed || this.settingsDialog?.isOpen || intent !== this.navigationIntent) return;
        const bulk = this.options?.bulk;
        if (bulk) {
          let progress: BulkProgress | null;
          const loadRecent = source === 'recent-generated' ? this.options.recentGenerated : undefined;
          if (loadRecent) {
            const [{ RecentGeneratedDialog }, recent] = await Promise.all([import('../ui/recent-generated-dialog'), loadRecent()]);
            if (this.closing || this.disposed || this.settingsDialog?.isOpen || intent !== this.navigationIntent) return;
            this.recentGeneratedDialog ??= new RecentGeneratedDialog(recent, !!this.settingsDialog);
            const selected = await this.recentGeneratedDialog.open();
            if (!selected) return;
            const unavailable = this.closing || this.disposed || this.settingsDialog?.isOpen;
            if (selected.kind === 'settings') {
              if (!unavailable && intent === this.navigationIntent) this.openSettings('monitored-folders');
              return;
            }
            if (selected.kind === 'path') {
              progress = selected.progress;
              if (selected.cancelled || unavailable || intent !== this.navigationIntent) {
                await bulk.client.cancel({ batchId: progress.batchId, operationId: crypto.randomUUID() });
                return;
              }
            } else {
              if (unavailable) return;
              progress = selected.kind === 'browse' ? await bulk.pick() : await recent.open(selected.id);
            }
          } else {
            progress = await bulk.pick();
          }
          accepted = progress !== null;
          if (progress) await this.acceptBulk(progress, intent, true);
        } else {
          const batch = await this.client.pickDocuments();accepted = batch.successes.length > 0;await this.commitBatch(batch, intent);
        }
      } finally {
        this.pickerPending = false;
        if (!this.disposed) this.shell.setOpenPending(false);
        if (!accepted && !this.closing && !this.disposed && !this.settingsDialog?.isOpen
          && intent === this.navigationIntent && focus?.isConnected) focus.focus({ preventScroll: true });
      }
    });
  }
  activate(documentId: string): Promise<void> {
    if (!this.initialized || this.closing) return Promise.resolve();
    const intent = this.beginNavigationIntent();
    const state = this.store.getSnapshot();
    if (state.activeDocumentId === documentId) {
      // Confirming the current row should not remount a live editor or restart a pending read.
      if (state.pending?.mode !== 'reload') {
        this.readingOpen = { generation: state.generation, mode: 'reveal' };
        this.settleReadingOpen();
      }
      return Promise.resolve();
    }
    return this.navigationReady(intent, () => {
      this.capture();
      this.store.dispatch({ type: 'ACTIVATE', documentId, at: Date.now(), sidebarOnReady: 'reveal' });
    });
  }
  private navigateFile(direction: -1 | 1): void {
    const history = this.fileNavigation, id = history?.target(direction);
    if (!this.initialized || this.closing || !history || !id) return;
    void this.navigationReady(this.beginNavigationIntent(), () => {
      if (history.target(direction) !== id || !documentEntry(this.store.getSnapshot(), id)) return;
      this.capture();
      history.move(direction);
      this.store.dispatch({ type: 'ACTIVATE', documentId: id, at: Date.now(), sidebarOnReady: 'reveal' });
    });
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
    if (!this.linkTrail.length) { this.shell.setLinkSource(null); return; }
    const state = this.store.getSnapshot(), ids = new Set(state.documents.map(entry => entry.id));
    for (let i = this.linkTrail.length - 1; i >= 0; i--) if (!ids.has(this.linkTrail[i].source) || !ids.has(this.linkTrail[i].target)) this.linkTrail.splice(i, 1);
    const link = this.linkTrail.at(-1);
    this.shell.setLinkSource(link?.target === state.activeDocumentId ? state.documents.find(entry => entry.id === link.source)?.displayName ?? null : null);
  }
  navigateAdjacent(direction: 'previous' | 'next'): void {
    if (!this.initialized || this.closing) return;
    const intent = this.beginNavigationIntent();
    const focused = document.activeElement;
    void this.navigationReady(intent, () => {
      const moveRowFocus = focused?.closest('.doc-activate') && document.activeElement === focused;
      this.capture(); this.store.dispatch({ type: 'NAVIGATE_ADJACENT', direction, at: Date.now() });
      const current = this.store.getSnapshot().activeDocumentId;
      if (moveRowFocus) this.shell.focusDocument(current);
      else this.shell.ensureDocumentVisible(current);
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
  private search(command: SearchCommand): void {
    if (this.closing || this.disposed || this.settingsDialog?.isOpen || this.recentGeneratedDialog?.isOpen || document.querySelector('dialog[open]')) return;
    this.editing?.workspace.findCurrent(command);
  }
  private zoom(command: ZoomCommand): void {
    if (!this.initialized || this.closing || this.disposed || this.composing() || this.settingsDialog?.isOpen ||
        this.recentGeneratedDialog?.isOpen || document.querySelector('dialog[open]')) return;
    this.editing?.workspace.zoom(command);
  }
  private history(redo: boolean): void {
    if (this.recentGeneratedDialog?.isOpen || this.settingsDialog?.consumeCommand(redo ? 'redo' : 'undo')) return;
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
    this.beginNavigationIntent();
    const stopped=this.stopBulk();
    return this.queue(async () => {
      await stopped;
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
      try { await this.flushReaderOwnership(); await this.coordinator?.flush(); }
      finally { await this.client.releaseDocument(documentId, entry.registrationId); }
    });
  }
  reload(): Promise<void> { const id = this.active()?.id; return id ? this.reloadDocument(id) : Promise.resolve(); }
  private reloadDocument(target: string, discardVersion?: BufferVersion): Promise<void> {
    const intent = this.navigationIntent;
    if (this.closing) return Promise.resolve();
    const entry = this.active();
    if (entry?.id === target && !entry.fileRef && !entry.registrationPending &&
      (entry.lastError?.code === 'FILE_NOT_READABLE' || entry.lastError?.code === 'FILE_FORBIDDEN')) {
      return this.reselect(true);
    }
    return this.queue(async () => {
      if (!this.initialized || this.closing || intent !== this.navigationIntent) return;
      await this.waitComposition(); if (this.fullscreen && !await this.fullscreen.exit('reload')) return;
      if (intent !== this.navigationIntent) return;
      this.capture();
      this.reloadDiscard = discardVersion;
      try {
        const buffers = this.editing?.session.buffers;
        const watcher = buffers?.has(target) ? this.external ?? await this.loadExternal?.() : undefined;
        if (this.closing || intent !== this.navigationIntent) return;
        if (watcher && buffers?.has(target)) {
          const grant = discardVersion && buffers.matches(discardVersion)
            ? discardVersion : await (await this.loadLeave!()).leave.confirmReloadDiscard(target);
          if (grant) await watcher.loadDisk(target, grant);
        } else await this.protect('reload', [target], () => this.store.dispatch({ type: 'RELOAD', documentId: target }));
      }
      finally { this.reloadDiscard = undefined; }
    });
  }
  private async protect(kind: LeaveIntent['kind'], ids: readonly string[], commit: () => void,
    current?: () => boolean): Promise<boolean> {
    if (!this.loadLeave) { commit(); return true; }
    const { leave, protectDocument } = await this.loadLeave();
    return protectDocument(leave, this.editing!, kind, ids, commit, current);
  }
  reselect(keepSourcePosition = false): Promise<void> {
    const source = this.active();
    if (!source || !this.initialized || this.closing || this.disposed) return Promise.resolve();
    const intent = this.beginNavigationIntent();
    const live = () => !this.closing && !this.disposed && intent === this.navigationIntent;
    return this.queue(async () => {
      if (!live()) return;
      const lifecycle = await this.loadLeave?.();
      if (!live()) return;
      const { reselectDocument } = lifecycle ?? await import('./leave-coordinator');
      await reselectDocument(source, {
        client: this.client, store: this.store, live, fullscreen: this.fullscreen, keepSourcePosition,
        waitComposition: () => this.waitComposition(),
        protect: (ids, commit, current) => {
          this.capture();
          return this.protect('reselect-merge', ids, commit, current);
        },
        reclaim: document => this.reclaimRegistration(document),
        settle: async id => {
          if (this.disposed) return;
          if (this.closing) this.readerTask = this.host.clear(this.store.getSnapshot().generation);
          await this.flushReaderOwnership();
          if (live() && this.active()?.id === id) this.shell.focusDocument(id);
          if (!this.disposed) await this.coordinator?.flush();
        },
      });
    });
  }

  private async flushReaderOwnership(): Promise<void> {
    await this.readerTask;
    if (!this.disposed) await this.editing?.session.flushOwnership();
  }

  private beginNavigationIntent(): number {
    this.shell.stopReveal();
    this.readingOpen = undefined;
    this.pendingBulkNotice=undefined;
    this.commands.invalidateLinks();this.bulk?.newNavigationIntent(); return ++this.navigationIntent;
  }

  // Repeated ready events (e.g. after editing) must not replay an open.
  private settleReadingOpen(): void {
    const open = this.readingOpen;
    if (!open || this.disposed) return;
    const { activeDocumentId, generation, pending } = this.store.getSnapshot();
    if (this.shell.draggingDocument || pending || !activeDocumentId || generation !== open.generation) return;
    this.readingOpen = undefined;
    if (this.active()?.status !== 'ready') return;
    if (open.mode === 'promote') {
      // Dispatch renders the projected order synchronously, including virtual rows.
      this.store.dispatch({ type: 'PROMOTE_READING', documentId: activeDocumentId, generation });
    }
    this.shell.ensureDocumentVisible(activeDocumentId, 'smooth', open.focusFrom === document.activeElement);
  }

  private saveBulkCheckpoint(value:BulkPublicationCheckpoint):void {
    if(!this.bulkCheckpoints.has(value.batchId)&&this.bulkCheckpoints.size>=64)throw new Error('BULK_COORDINATOR_CAPACITY');
    this.bulkCheckpoints.set(value.batchId,structuredClone(value));
    // Process/WebView journal only. The real session remains native atomic v2;
    // its current owner/state must be reconciled before replaying a saved cursor.
    sessionStorage.setItem('quickfile.bulk-publication.v1',JSON.stringify([...this.bulkCheckpoints.values()]));
  }
  private pruneBulkReceipts(batches:readonly BulkProgress[]):void{
    if(!this.bulk)return;const live=new Set(batches.map(batch=>batch.batchId));let changed=false;
    for(const id of this.bulkSeen){if(!live.has(id)&&!this.bulkTasks.has(id)){
      this.bulk.forgetAfterOwnerResync(id);this.bulkSeen.delete(id);this.bulkCheckpoints.delete(id);changed=true;
    }}
    if(changed)sessionStorage.setItem('quickfile.bulk-publication.v1',JSON.stringify([...this.bulkCheckpoints.values()]));
  }
  private bulkProgress(progress:BulkProgress,publishedThrough:number):void {
    this.options.observation?.bulk(progress,publishedThrough);
  }
  private cleanupRetiredBulk(id:string):void{
    if(this.bulkTasks.has(id)||!this.bulk?.canForgetRetired(id))return;
    this.bulk.forgetAfterOwnerResync(id);this.bulkSeen.delete(id);this.bulkCheckpoints.delete(id);
    sessionStorage.setItem('quickfile.bulk-publication.v1',JSON.stringify([...this.bulkCheckpoints.values()]));
  }
  private bulkPublished(segment:BulkSegment,progress:BulkProgress):void{
    if(segment.failures.length){
      const notice=messageRef('app.openFailures',{details:segment.failures.map(item=>`${segment.globalInputOffset+item.inputIndex+1}: ${item.error.code}`).join('; ')});
      this.bulkFailures.set(segment.batchId,notice);if(!this.closing&&!this.disposed)this.shell.showNotice(notice);
    }
    const link=this.linkedPublication;
    if(link?.batchId===segment.batchId){
      link.segment=structuredClone(segment);link.authorized=link.current();
      // cancel() synchronously prevents final activation. Its eventual failure
      // is awaited by the link operation; retain native/journal recovery state.
      if(!link.authorized){link.cancel=this.bulk!.cancel(segment.batchId);void link.cancel.catch(()=>{});}
    }
    const ids=this.restoreBulkDocuments.get(progress.batchId);
    if(ids)for(const failure of segment.failures){const id=ids[segment.globalInputOffset+failure.inputIndex];if(id)this.store.dispatch({type:'RESTORE_REGISTRATION_FAILED',documentId:id,error:failure.error});}
    this.resumeRegisteredReader();
  }
  private resumeRegisteredReader(): void {
    const active = this.active();
    if (active && this.registrationWaiting === active.id && !active.registrationPending) {
      this.store.dispatch({ type: 'RELOAD', documentId: active.id });
      this.registrationWaiting = null;
    }
  }
  private acceptBulk(progress:BulkProgress,navigation:number,freshPicker=false,canContinue?:()=>boolean):Promise<void> {
    if(!this.bulk||this.closing||this.settingsDialog?.isOpen)return Promise.resolve();
    const existing=this.bulkTasks.get(progress.batchId);if(existing)return existing;
    if(this.bulkSeen.has(progress.batchId))return Promise.resolve();
    const task=(async()=>{
      await this.waitComposition();
      if(this.fullscreen&&!await this.fullscreen.exit('open'))throw new ReaderFailure(readerError('WINDOW_BUSY','bulk-open'));
      if(this.closing)return;
      let checkpoint=this.bulkCheckpoints.get(progress.batchId);
      if(!checkpoint&&!freshPicker){
        const stored:unknown=JSON.parse(sessionStorage.getItem('quickfile.bulk-publication.v1')??'[]');
        if(!Array.isArray(stored)||stored.length>64)throw new Error('BULK_PUBLICATION_RECOVERY');
        checkpoint=stored.find((row:BulkPublicationCheckpoint)=>row?.batchId===progress.batchId);
      }
      if(!checkpoint&&progress.origin==='session')checkpoint={batchId:progress.batchId,publishedThrough:-1,pendingAck:null,cancellation:null};
      if(checkpoint){
        // Verify the publication cursor against the ACTUAL restored Store and
        // native cached owners. A missing item may have been deliberately closed;
        // never guess that replay should resurrect it after losing local state.
        for(let index=0;!checkpoint.retirement&&index<=checkpoint.publishedThrough;index++){
          const segment=await this.options.bulk!.client.getSegment(progress.batchId,index);
          for(const row of segment.successes){
            const current=documentEntry(this.store.getSnapshot(),row.document.id);
            if(!current||current.registrationId!==row.document.registrationId||current.fileRef!==row.document.fileRef)throw new ReaderFailure(readerError('BULK_PUBLICATION_RECOVERY','bulk-recover'));
          }
        }
        this.bulkCheckpoints.set(progress.batchId,checkpoint);
        await this.bulk!.recover(checkpoint);
      }else {
        const running=this.bulk!.open(progress.batchId,navigation);
        if(canContinue&&!canContinue())await this.bulk!.cancel(progress.batchId);
        await running;
      }
      this.bulkSeen.add(progress.batchId);
      // Notices never hold a batch/close behind renderer work. An existing
      // host event may restore the latest notice after the reader changes.
      const failures=this.bulkFailures.get(progress.batchId);
      if(failures&&!this.closing&&!this.disposed){
        const state=this.store.getSnapshot();
        this.pendingBulkNotice=state.pending&&state.activeDocumentId?{documentId:state.activeDocumentId,generation:state.generation,navigation:this.navigationIntent,closeEpoch:this.closeEpoch,message:failures}:undefined;
        this.shell.showNotice(failures);
      }
    })().catch(cause=>{
      this.shell.showError(normalizeError(cause,'bulk-open'));throw cause;
    }).finally(()=>{this.bulkFailures.delete(progress.batchId);this.bulkTasks.delete(progress.batchId);this.cleanupRetiredBulk(progress.batchId);});
    this.bulkTasks.set(progress.batchId,task);return task;
  }
  private async stopBulk(closeRequestId?: string):Promise<void>{
    if(!this.bulk)return;
    await Promise.all([...this.bulkTasks.keys()].map(id=>this.bulk!.cancel(id,closeRequestId)));
    await Promise.all([...this.bulkTasks.values()]);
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
      const before = this.store.getSnapshot();
      const activate = current || before.activeDocumentId === null;
      if (activate) this.capture();
      const focus = document.activeElement;
      const { activeDocumentId, generation } = this.store.dispatch({ type: 'REGISTER_BATCH', batch, at: Date.now(), activate,
        sidebarOnReady: current ? 'promote' : undefined });
      // Only a new picker/drop row inherits focus, and only if the user has not moved it.
      if (current && this.readingOpen?.generation === generation && !documentEntry(before, activeDocumentId)
          && focus && !focus.closest('.renderer-mount')) this.readingOpen.focusFrom = focus;
      for (const { document } of batch.successes) {
        const entry = this.store.getSnapshot().documents.find(entry => entry.id === document.id);
        if (entry) await this.editing?.session.adopt(entry);
      }
    }
    if (batch.failures.length) this.shell.showNotice(messageRef('app.openFailures', { details:
      batch.failures.map(item => `${item.displayName ?? item.inputIndex + 1}: ${item.error.code}`).join('; ') }));
  }

  private async revealLinkedLine(document: RegisteredDocument, line: number): Promise<void> {
    const intent = this.navigationIntent, { generation } = this.store.getSnapshot();
    await this.readerTask;
    if (this.disposed || this.closing || intent !== this.navigationIntent || generation !== this.store.getSnapshot().generation
      || this.active()?.id !== document.id || !this.host.isInteractive(document.id, generation)) return;
    this.editing?.workspace.revealSourceLine(line);
    if (document.kind === 'markdown') await this.host.navigate({ kind: 'markdown', blockId: '', sourceLine: line - 1 });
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
      if (!this.fileNavigation && origin && origin !== document.id && this.store.getSnapshot().activeDocumentId === document.id) {
        this.linkTrail?.push({ source: origin, target: document.id }); if (this.linkTrail?.length > 100) this.linkTrail.shift(); if (this.linkTrail) this.updateLinkSource();
      }
      return document;
    });
    this.operations = task.then(() => undefined, () => undefined);
    return task;
  }

  private resolveBulkLinkedDocument(readToken:string,linkId:string,gestureId:string,current:()=>boolean):Promise<RegisteredDocument>{
    const task=this.operations.then(async()=>{
      if(!this.initialized||!current())throw new DOMException('Superseded link','AbortError');
      const origin=this.store.getSnapshot().activeDocumentId,intent=this.navigationIntent;
      const progress=await this.options.bulk!.link!(readToken,linkId,gestureId);
      // This single queued link observes only the existing post-ACK publication
      // boundary. Native may retire its segment before acceptBulk returns.
      const publication={batchId:progress.batchId,segment:null as BulkSegment|null,current,authorized:false,cancel:null as Promise<BulkProgress>|null};this.linkedPublication=publication;
      try{
        await this.acceptBulk(progress,intent,true,current);
        await publication.cancel;
        if(this.linkedPublication!==publication||!publication.authorized||this.navigationIntent!==intent||this.closing||(origin&&!documentEntry(this.store.getSnapshot(),origin)))throw new DOMException('Superseded link','AbortError');
        const segment=publication.segment,row=segment?.successes[0];
        if(!row)throw new ReaderFailure(segment?.failures[0]?.error??readerError('CANCELLED','document-link'));
        const document=documentEntry(this.store.getSnapshot(),row.document.id);
        if(!document||document.registrationId!==row.document.registrationId||document.fileRef!==row.document.fileRef)throw new ReaderFailure(readerError('BULK_PUBLICATION_RECOVERY','document-link'));
        if(!this.fileNavigation&&origin&&origin!==document.id&&this.store.getSnapshot().activeDocumentId===document.id){this.linkTrail.push({source:origin,target:document.id});if(this.linkTrail.length>100)this.linkTrail.shift();this.updateLinkSource();}
        return {...row.document,language:row.document.language as RegisteredDocument['language']};
      }finally{if(this.linkedPublication===publication)this.linkedPublication=undefined;}
    });
    this.operations=task.then(()=>undefined,()=>undefined);return task;
  }

  /** Called under the registration queue: a late native result still owns a
   * registration. Existing identities adopt its newest owner without navigation;
   * unknown identities are released before another queued registration proceeds. */
  private async reclaimRegistration(document: RegisteredDocument): Promise<void> {
    if (this.disposed || !documentEntry(this.store.getSnapshot(), document.id)) await this.client.releaseDocument(document.id, document.registrationId);
    else {
      this.store.dispatch({ type: 'REGISTER_BATCH', batch: { successes: [{ inputIndex: 0, document }], failures: [] }, at: Date.now(), activate: false });
      const entry = documentEntry(this.store.getSnapshot(), document.id);
      if (entry) await this.editing?.session.adopt(entry);
    }
  }

  private active() { const state = this.store.getSnapshot(); return documentEntry(state, state.activeDocumentId); }
  private capture(): void {
    const state = this.store.getSnapshot(), viewState = this.host.capture();
    if (state.activeDocumentId && viewState) this.store.dispatch({ type: 'VIEW_CHANGED', documentId: state.activeDocumentId, generation: state.generation, viewState });
  }
  private changed(state: DocumentState, action: DocumentAction): void {
    if (action.type === 'LOAD_FAILED' ||
        ((action.type === 'MOVE_DOCUMENT' || action.type === 'TOGGLE_PIN') && action.documentId === state.activeDocumentId)) {
      this.readingOpen = undefined;
    }
    if(this.pendingBulkNotice&&(this.pendingBulkNotice.documentId!==state.activeDocumentId||this.pendingBulkNotice.generation!==state.generation))this.pendingBulkNotice=undefined;
    if (!this.closing) this.watchDocument(documentEntry(state, state.activeDocumentId));
    if (action.type !== 'VIEW_CHANGED') this.shell.render(state, action.type === 'PROMOTE_READING');
    this.shell.searchMembershipChanged(action.type);
    const history = this.fileNavigation;
    if (history) {
      if (action.type === 'CLOSE') history.replace(action.documentId, null);
      if (action.type === 'RESELECT_MERGE') history.replace(action.sourceId, action.document.id);
      if (action.type !== 'VIEW_CHANGED') {
        history.visit(state.activeDocumentId);
        const name = (direction: -1 | 1) => documentEntry(state, history.target(direction) ?? null)?.displayName;
        this.shell.setFileNavigation(name(-1), name(1));
      }
    } else if (this.linkTrail) this.updateLinkSource();
    if (!this.bulkPublishing && persisted.has(action.type)) this.coordinator?.updateLazy(() => sessionContent(state), action.type === 'VIEW_CHANGED' ? 'view' : 'immediate');
    if (action.type === 'LOAD_READY') this.settleReadingOpen();
    if (['ACTIVATE', 'NAVIGATE_ADJACENT', 'REGISTER_BATCH', 'CLOSE', 'RESELECT_MERGE', 'RELOAD', 'PREVIEW_RECEIVED'].includes(action.type)) {
      if (this.closing || state.generation <= this.hostGeneration) return;
      if (action.type === 'RELOAD' && this.registrationWaiting === action.documentId && this.readingOpen) {
        // The user selected a restored row while its registration was still pending.
        this.readingOpen.generation = state.generation;
      } else {
        // Arrow navigation already reveals the row synchronously, before the read finishes.
        const mode = action.type === 'ACTIVATE' || action.type === 'REGISTER_BATCH' ? action.sidebarOnReady : undefined;
        this.readingOpen = mode ? { generation: state.generation, mode } : undefined;
      }
      this.hostGeneration = state.generation;
      const active = this.active();
      if (state.pending?.mode !== 'reload') this.shell.resetReader();
      if (!active) { this.readerTask = this.host.clear(state.generation); return; }
      if(active.registrationPending){this.registrationWaiting=active.id;this.readerTask=this.host.clear(state.generation);return;}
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
  private watchDocument(entry: DocumentEntry | undefined): void {
    if (this.external) this.external.select(entry);
    else if (entry?.registrationId && entry.fileRef) void this.loadExternal?.();
  }
  private adoptExternalRegistration(result: AdoptProbeResult): void {
    this.publishExternalOwner(result.previous.documentId, result.previous.registrationId, result.binding.registrationId);
    this.shell.searchDiskChanged(result.binding.documentId);
  }
  private publishExternalOwner(id: string, previousOwner: string, nextOwner: string): void {
    const entry = documentEntry(this.store.getSnapshot(), id);
    if (!entry || entry.registrationId !== previousOwner || entry.registrationId === nextOwner || !entry.fileRef) return;
    this.store.dispatch({ type: 'REGISTER_BATCH', at: Date.now(), activate: false, batch: { failures: [], successes: [{ inputIndex: 0,
      document: { id: entry.id, registrationId: nextOwner, fileRef: entry.fileRef, kind: entry.kind, language: entry.language,
        displayName: entry.displayName, displayPath: entry.displayPath, fingerprint: entry.fingerprint } }] } });
  }
  private externalStatus(id: string, status: ExternalStatus, error?: import('../domain/errors').ReaderError): void {
    if (status === 'ready' || isMissingFileError(error)) {
      this.store.dispatch({ type: 'FILE_AVAILABILITY', documentId: id, missing: status !== 'ready' });
    }
    if (status === 'changed' || status === 'unavailable') this.shell.searchDiskChanged(id);
    const editing = this.editing; if (!editing) return;
    editing.diagnostics.remove(id, 'system', 'external-update');
    // Neither paged HTML nor a PDF waiting for its first disk revision has
    // an edit to finish. Keep the pending watch without a false conflict.
    if (status === 'ready' || (status === 'deferred' && (editing.isPaged(id) || documentEntry(this.store.getSnapshot(), id)?.kind === 'pdf'))) return;
    const identity = editing.diagnostics.currentIdentity(id, 'system') ?? { documentId: id, category: 'system' as const };
    const uncertain = editing.session.hasUncertainOwnership(id);
    const key = uncertain ? 'external.ownershipUncertain' : status === 'changed' ? 'external.changed' : status === 'retained' ? 'external.retained' : status === 'checking' ? 'external.checking' : status === 'deferred' ? 'external.deferred' : 'external.unavailable';
    editing.diagnostics.add({ ...identity, id: 'external-update', code: error?.code ?? `EXTERNAL_${status.toUpperCase()}`,
      message: '', messageKey: key, severity: status === 'unavailable' ? 'error' : status === 'checking' || status === 'deferred' ? 'info' : 'warning',
      actions: uncertain ? [{ label: '', labelKey: 'external.recoverOwnership', run: async () => { if (await editing.session.recoverExternalOwnership(id)) this.external?.resume(); } }] : status === 'changed' || status === 'retained' ? [
        { label: '', labelKey: 'external.load', run: () => this.reloadDocument(id) },
        { label: '', labelKey: 'external.keep', run: () => this.external?.keep(id) },
      ] : [{ label: '', labelKey: 'external.retry', run: () => this.external?.resume() }] });
  }
  private hostEvent(event: HostEvent): void {
    if(this.disposed)return;
    const state = this.store.getSnapshot();
    if (event.documentId !== state.activeDocumentId || event.generation !== state.generation) return;
    if (event.type === 'ready') {
      this.store.dispatch({ type: 'LOAD_READY', documentId: event.documentId, generation: event.generation });
      this.shell.commitDiagnostics();
      this.shell.setOutline(event.outline);
      this.external?.bufferSettled(event.documentId);
      const entry=documentEntry(this.store.getSnapshot(),event.documentId);if(entry)this.options.observation?.body(entry,event.generation);
    } else if (event.type === 'failed') {
      this.store.dispatch({ type: 'LOAD_FAILED', documentId: event.documentId, generation: event.generation, error: event.error });
      this.options.observation?.failed(event.documentId,event.generation,event.error.code);
    } else if (event.type === 'renderer') {
      if (event.event.type === 'view') this.store.dispatch({ type: 'VIEW_CHANGED', documentId: event.documentId, generation: event.generation, viewState: event.event.viewState });
      else if (event.event.type === 'outline') this.shell.setOutline(event.event.outline);
      else if (event.event.type === 'current-heading') this.shell.setCurrentHeading(event.event.id);
      else if (event.event.type === 'diagnostic' && !this.editing) this.shell.addDiagnostic(event.event.error);
      else if (event.event.type === 'empty') this.shell.showNotice('此文档没有可见正文。HTML 文件可能依赖脚本生成内容。');
    }
    if(event.type==='ready'||event.type==='failed'){
      const notice=this.pendingBulkNotice;this.pendingBulkNotice=undefined;
      const current=this.store.getSnapshot();
      if(notice&&!this.closing&&notice.documentId===current.activeDocumentId&&notice.generation===current.generation&&notice.navigation===this.navigationIntent&&notice.closeEpoch===this.closeEpoch)this.shell.showNotice(notice.message);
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
    return !this.disposed && this.closing && requestId === this.closeRequestId && epoch === this.closeEpoch;
  }
  private async closeWait<T>(task: Promise<T>, operationId: string, timeoutMs = 6000): Promise<T> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([task, new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new ReaderFailure(readerError('WINDOW_IPC_TIMEOUT', operationId, { retryable: true }))), timeoutMs);
      })]);
    } finally { if (timeout) clearTimeout(timeout); }
  }
  private async waitCloseOperations(requestId: string, epoch: number, message: string | MessageRef = messageRef('exit.preparing')): Promise<void> {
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
      await this.waitCloseOperations(requestId, epoch, messageRef('exit.waitCleanup'));
      if (!this.currentClose(requestId, epoch)) return;
      const reader = this.readerTask;
      this.closeReaderBarrier = reader;
      await this.closeWait(Promise.all([reader, this.closePreviewCleanup]), 'cancel-reader-cleanup');
      if (!this.currentClose(requestId, epoch)) return;
      if (operations === this.operations && reader === this.readerTask) return;
    }
  }
  private async requestEditingClose(requestId: string): Promise<void> {
    this.pendingBulkNotice=undefined;
    this.settingsDialog?.close();
    if (this.closing) {
      // A new native gate can follow an executed cancellation whose reply was lost.
      if (this.closeRequestId !== requestId) {
        this.closeRequestId = requestId; this.closeEpoch++;
        this.closeCommitted = false;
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
    this.settingsSessionOnly = false;
    this.closing = true; this.share?.setClosing(true); this.appUpdate?.setClosing(true); this.systemOpen?.pause();
    try {
      // A stalled PDF can outlive the close deadline. Wait for its owned
      // cleanup instead of its first paint, and reopen if the user stays.
      const cleanup = this.host.cancelInitialPdf();
      if (cleanup) {
        this.interruptedPdf = true;
        this.readerTask = cleanup;
      }
      await this.stopBulk(requestId);
      await this.waitComposition();
      if (!this.currentClose(requestId, epoch)) return;
      this.editing!.disableHtmlScripts();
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
      if (this.options.settingsRuntime) {
        const { flushSettingsForExit } = await import('../settings/exit');
        if (!this.currentClose(requestId, epoch)) return;
        const decision = await flushSettingsForExit(this.options.settingsRuntime, async () => {
          const choice = await this.chooseSettingsExit(requestId, epoch);
          this.settingsSessionOnly = choice === 'session';
          return choice;
        }, [this.settingsDialog?.updatePreferences, this.settingsDialog?.sharePreferences],
        run => this.waitCloseSettings(requestId, epoch, run));
        if (!this.currentClose(requestId, epoch)) return;
        if (decision === 'cancel') { await this.cancelEditingClose(requestId); return; }
      }
      const protectedClose = await this.protect('close-window', this.editing!.session.buffers.list(), () => {});
      if (!this.currentClose(requestId, epoch)) return;
      if (!protectedClose) { await this.cancelEditingClose(requestId); return; }
      this.closeCommitted = true;
      this.shell.showExit(messageRef('exit.closing'), []);
      await this.finishEditingClose(requestId);
    } catch (cause) {
      if (!this.currentClose(requestId, epoch)) return;
      this.shell.showError(normalizeError(cause, 'close-window'));
      this.showCloseFailure(requestId);
    }
  }
  private async waitCloseSettings<T>(requestId: string, epoch: number, run: () => Promise<T>): Promise<T> {
    if (!this.currentClose(requestId, epoch)) throw new DOMException('Superseded settings exit', 'AbortError');
    this.shell.showExit(messageRef('settings.pending'), [{
      label: messageRef('exit.cancel'),
      action: () => { if (this.currentClose(requestId, epoch)) void this.cancelEditingClose(requestId); },
    }]);
    // Preference stores own their writes. The deadline and epoch belong to this quit.
    const result = await this.closeWait(run(), 'close-preparation-settings');
    if (!this.currentClose(requestId, epoch)) throw new DOMException('Superseded settings exit', 'AbortError');
    this.shell.hideExit();
    return result;
  }
  private chooseSettingsExit(requestId:string,epoch:number):Promise<SettingsExitChoice>{
    if(this.settingsExit?.requestId===requestId&&this.settingsExit.epoch===epoch)return this.settingsExit.task;
    const selection={requestId,epoch,task:Promise.resolve('cancel' as SettingsExitChoice)};this.settingsExit=selection;
    const current=()=>this.settingsExit===selection&&this.currentClose(requestId,epoch)&&!this.settingsDialog?.isOpen&&!this.editing?.dialogs.pending&&!document.querySelector('dialog[open]');
    selection.task=import('./settings-exit-choice').then(module=>{
      if(!current())throw new DOMException('Superseded settings exit','AbortError');
      return module.chooseSettingsExit();
    }).then(choice=>{if(!current())throw new DOMException('Superseded settings exit','AbortError');return choice;})
      .finally(()=>{if(this.settingsExit===selection)this.settingsExit=undefined;});
    return selection.task;
  }
  private nativeCloseIntent(requestId: string, exit: boolean): Promise<void> {
    const sessionRevision = this.coordinator?.committedRevision;
    const settings = this.options.settingsRuntime?.snapshot();
    const revisions = [this.settingsDialog?.updatePreferences?.snapshot().confirmed?.revision,
      this.appUpdate?.preferenceRevision].filter((value): value is number => value !== undefined);
    const preferenceRevision = revisions.length ? Math.max(...revisions) : undefined;
    let proof: UpdateCloseProof | undefined;
    if (exit && this.closeCommitFence?.requestId === requestId && !this.settingsSessionOnly
      && settings?.status === 'saved' && sessionRevision !== undefined && preferenceRevision !== undefined) {
      proof = { sessionRevision, settingsRevision: settings.committed.revision, preferenceRevision };
    }
    return this.closeWait(this.client.finishClose(requestId, exit, proof, exit && this.settingsSessionOnly), 'finish-close', proof ? 120_000 : 6000);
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
    } catch (cause) {
      if (!this.currentClose(requestId, epoch)) return;
      const error = normalizeError(cause, 'close-window');
      if (this.appUpdate && error.code.startsWith('UPDATE_') && error.code !== 'UPDATE_IN_PROGRESS') {
        this.appUpdate.closeFailed(error.code);
        await this.cancelEditingClose(requestId);
        return;
      }
      this.shell.showError(error);
      this.showCloseFailure(requestId);
      return;
    }
    if (!this.currentClose(requestId, epoch) || this.closeCancelRequested) return;
    // Native has committed exit. Final baseline disposal cannot reopen a
    // recovery prompt for a request that no longer accepts cancellation.
    try {
      this.closeCommitFence?.publish?.();
      await this.external?.dispose();
      await this.closeWait(this.host.dispose(), 'close-dispose');
    } catch (cause) {
      if (this.currentClose(requestId, epoch)) this.shell.showError(normalizeError(cause, 'close-dispose'));
    }
  }
  private showCloseFailure(requestId: string): void {
    // Each recovery action belongs to this prompt. A queued second click must
    // neither restart a running deadline nor act on a newer native request.
    const epoch = this.closeEpoch;
    const message = this.closeCancelConfirmed
      ? messageRef('exit.cancelConfirmed')
      : messageRef('exit.uncertain');
    const cancel = () => {
      if (this.currentClose(requestId, epoch)) void this.cancelEditingClose(requestId);
    };
    this.shell.showExit(message, [
      { label: this.closeCancelRequested ? (this.closeCancelConfirmed ? messageRef('exit.retryResume') : messageRef('exit.retryCancel')) : this.closeCommitted ? messageRef('exit.retryClose') : messageRef('exit.retrySave'), action: () => {
        if (!this.currentClose(requestId, epoch)) return;
        if (this.closeCancelRequested) void this.cancelEditingClose(requestId);
        else if (this.closeCommitted) {
          this.shell.showExit(messageRef('exit.checking'), []);
          void this.finishEditingClose(requestId);
        } else { this.closing = false; void this.requestEditingClose(requestId); }
      } },
      { label: messageRef('exit.cancel'), action: cancel },
    ]);
  }
  private async cancelEditingClose(requestId: string): Promise<void> {
    // Invalidate any cleanup waiter before awaiting native cancellation; it must never send true later.
    const epoch = ++this.closeEpoch;
    this.closeCancelRequested = true;
    this.closeFreeze ??= this.editing!.session.buffers.freezeMutations();
    this.shell.setClosing(true);
    this.shell.showExit(messageRef(this.closeCancelConfirmed ? 'exit.waitCleanup' : 'exit.cancelling'), []);
    try {
      // A lost ACK needs another cancel. Once confirmed, only workspace recovery can still be pending.
      if (!this.closeCancelConfirmed) {
        await this.nativeCloseIntent(requestId, false);
        if (!this.currentClose(requestId, epoch)) return;
        this.closeCancelConfirmed = true;
      }
      // Drain workspace-producing operations and the latest reader/clear before rebuilding.
      await this.waitCancelledWorkspace(requestId, epoch);
      if (!this.currentClose(requestId, epoch)) return;
      this.closeFreeze?.(); this.closeFreeze = undefined;
      this.closing = false; this.appUpdate?.setClosing(false); this.shell.setClosing(false); this.shell.hideExit(); this.share?.setClosing(false);
      const active = this.active();
      if (!this.external) this.watchDocument(active);
      const refresh = this.interruptedPdf || !!this.closePreviewCleanup || this.hostGeneration < this.store.getSnapshot().generation
        || !!active && active.kind !== 'pdf' && !this.editing!.session.buffers.has(active.id);
      this.interruptedPdf = false;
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
    this.recentGeneratedDialog?.close();
    this.pendingBulkNotice=undefined;
    if (this.editing) return this.requestEditingClose(requestId);
    if (this.closing) return;
    this.closing = true;
    this.share?.setClosing(true);
    this.shell.showExit(messageRef('exit.savingPosition'), []);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([this.operations.then(() => this.flush()), new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new ReaderFailure(readerError('SESSION_TIMEOUT', 'app-close', { scope: 'session', retryable: true }))), 6000);
      })]);
      await this.client.finishClose(requestId, true);
      await this.host.dispose();
    } catch {
      this.shell.showExit(messageRef('exit.sessionFailed'), [
        { label: messageRef('exit.retrySave'), action: () => { this.closing = false; void this.requestClose(requestId); } },
        { label: messageRef('exit.cancel'), action: () => { void this.client.finishClose(requestId, false).then(() => {
          this.closing = false; this.shell.hideExit(); this.share?.setClosing(false);
        }).catch(cause => this.shell.showError(normalizeError(cause, 'cancel-close'))); } },
        { label: messageRef('exit.now'), action: () => { void this.client.finishClose(requestId, true).then(() => this.host.dispose()); } },
      ]);
    } finally { if (timeout) clearTimeout(timeout); }
  }
  async dispose(): Promise<void> {
    this.disposed=true;this.shell.stopSearch();this.pendingBulkNotice=undefined;this.previewHistory?.dispose();
    this.recentGeneratedDialog?.close();
    this.linkedPublication=undefined;
    this.settingsExit=undefined;
    this.options.observation?.dispose?.();
    await this.stopBulk();
    this.bulk?.dispose();
    this.settingsDialog?.dispose();
    this.appUpdate?.dispose();
    await this.external?.dispose();
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    this.systemOpen?.dispose(); await this.fullscreen?.dispose();
    await this.waitComposition(); await this.host.dispose(); this.shell.dispose();
  }
}
