import { appI18n, uiText, displayMessage, messageRef, type MessageRef } from '../i18n/app';
import type { MessageKey } from '../i18n/catalogs';
import { bindPopupChrome, chromeLabel, refreshChrome } from '../i18n/dom';
import type { DiagnosticsPopup } from './diagnostics-popup';
import type { DocumentHistoryContext, DocumentHistoryPopup } from './document-history-popup';
import { isSourceOnly, nextZoomPercent, normalizeViewState, textPreferences, ZOOM_PERCENTAGES, type DocumentEntry, type ViewMode, type ViewState } from '../domain/document';
import { DiagnosticStore } from '../app/diagnostic-store';
import type { ApplyResult, BufferStore } from '../editor/buffers';
import { EditorHost } from '../editor/host';
import { EditorView } from '@codemirror/view';
import { searchShortcut, type CommandIntent, type SearchCommand, type ZoomCommand } from '../app/command-router';
import { invoke } from '@tauri-apps/api/core';
import { isNative } from '../native/client';
import { ViewMenu, type DocumentViewCommand } from './view-menu';
import type { EditorAction, EditorMenu } from './editor-menu';
import type { PdfCommand, PdfPreviewStatus } from '../search/contracts';
import { FindSession } from '../search/find-session';
import { copyRenderedText, copyText, markdownClipboard } from './clipboard';
import { icon, type IconName } from './icons';
import type { FormatterClient } from '../formatters/client';
import { LazyFormatterClient } from '../formatters/lazy-client';
import { FORMAT_LIMITS } from '../formatters/contracts';
import { ReadingSplitter, effectiveSplitRatio } from './reading-splitter';
import { readingSettings, type SettingsService } from './reading-preferences';
import type { SplitPreference } from '../contracts/v03';
import { LazySourceSearch } from './lazy-source-search';
import { positionWorkspaceLayer } from './layout';
import { LOAD_FEEDBACK_DELAY_MS } from './messages';
import './reading-workspace.css';

export type WorkspaceResult = { readonly accepted: true } | { readonly accepted: false; readonly reason: string };
export interface WorkspaceEmptyState {
  readonly loading?: boolean;
  readonly content?: HTMLElement;
  readonly title?: string | MessageRef; readonly message?: string | MessageRef;
  readonly actions?: readonly { label: string | MessageRef; run: () => void | Promise<unknown> }[];
}
export type PdfWorkspaceCommand = PdfCommand['type'];
export interface WorkspacePreviewStatus extends Pick<PdfPreviewStatus, 'zoomMode' | 'zoomPercent'> {
  readonly documentId: string; readonly pending?: boolean; readonly stale?: boolean; readonly failed?: boolean; readonly message?: string | MessageRef;
  readonly page?: number; readonly pageCount?: number;
}
export interface ReadingWorkspaceOptions {
  readonly buffers: BufferStore;
  readonly settings?: SettingsService;
  readonly diagnostics?: DiagnosticStore;
  readonly formatter?: Pick<FormatterClient, 'format'>;
  readonly actions: {
    reload(documentId: string): void | Promise<unknown>;
    history?(documentId: string): DocumentHistoryContext | undefined;
    copyFile?(documentId: string): Promise<void>;
    readRenderedText?(documentId: string, signal: AbortSignal): Promise<string>;
    findPreview?(documentId: string): void | Promise<unknown>;
    toggleHtmlScripts?(documentId: string): void | Promise<unknown>;
    refreshPreview?(documentId: string): void | Promise<unknown>;
    pdf?(documentId: string, command: PdfWorkspaceCommand, value?: number): void | Promise<unknown>;
  };
  readonly onView: (viewState: ViewState, documentId: string, change: 'layout' | 'zoom') => void;
  readonly capturePreview?: () => ViewState | null;
  readonly onEdit?: (result: ApplyResult, documentId: string) => void;
  readonly onBlocked?: (reason: string, documentId: string | null) => void;
  readonly onSourceActivity?: () => void;
}
type TextView = Exclude<ViewState, { kind: 'pdf' }>;
type Glyph = IconName | 'zoom';
interface Choice { label: string; icon?: IconName; run(): void; disabled?: boolean; checked?: boolean }
// Keep the button as the hit target and leave focus in the document.
function addZoomValue(button: HTMLButtonElement): HTMLSpanElement {
  const value = document.createElement('span');
  value.className = 'rw-zoom-value';
  button.append(value);
  button.onmousedown = event => event.preventDefault();
  return value;
}
function iconButton(glyph: Glyph, label: string, run: () => void): HTMLButtonElement {
  const button = document.createElement('button'); button.type = 'button'; button.className = 'rw-icon-button';
  button.title = label; button.setAttribute('aria-label', label); button.dataset.label = label; chromeLabel(button, label, 'icon');
  if (glyph !== 'zoom') button.append(icon(glyph));
  button.addEventListener('click', run); return button;
}
function place(parent: HTMLElement, children: readonly HTMLElement[]): void {
  const keep = new Set(children); for (const child of [...parent.children]) if (!keep.has(child as HTMLElement)) child.remove();
  children.forEach((child, index) => { if (parent.children[index] !== child) parent.insertBefore(child, parent.children[index] ?? null); });
}
interface Tool { readonly button: HTMLButtonElement; readonly supported: () => boolean; readonly blocked: () => string | null; readonly pressed?: () => boolean; readonly label: () => string }
let workspaceSequence = 0;

/** Owns layout and exactly one active source editor. File permissions remain in the caller. */
export class ReadingWorkspace {
  readonly previewRoot = document.createElement('div');
  readonly editor: EditorHost;
  readonly diagnostics: DiagnosticStore;
  private readonly node = document.createElement('section');
  private readonly toolbar = document.createElement('div');
  private readonly modeGroup = document.createElement('div');
  private readonly secondary = document.createElement('div');
  readonly fileActions = document.createElement('div');
  readonly fullscreenSlot = document.createElement('div');
  readonly outlineSlot = document.createElement('span');
  private readonly toolbarEnd = document.createElement('div');
  private readonly body = document.createElement('div');
  private readonly source = document.createElement('div');
  private readonly separator = document.createElement('div');
  private readonly preview = document.createElement('div');
  private readonly empty = document.createElement('div');
  private readonly previewStatus = document.createElement('div');
  private readonly previewReload = document.createElement('button');
  private readonly feedback = document.createElement('div');
  private readonly popup = document.createElement('div');
  private diagnosticsPopup?: DiagnosticsPopup;
  private diagnosticsLoad?: Promise<typeof import('./diagnostics-popup')>;
  private popupEpoch = 0;
  private readonly historyButton: HTMLButtonElement;
  private historyCheck = 0;
  private pdfHistoryBusy = false;
  private readonly diagnosticButton: HTMLButtonElement;
  private checkTimer?: number;
  private readonly pdfPageButton: HTMLButtonElement;
  private readonly pdfNav = document.createElement('div');
  private readonly modeButtons = new Map<ViewMode, HTMLButtonElement>();
  private readonly tools: Tool[] = [];
  private readonly toolButtons: ReturnType<ReadingWorkspace['buildTools']>;
  private readonly viewMenu = new ViewMenu<DocumentViewCommand | ZoomCommand>();
  private searchMenu?: Record<SearchCommand, boolean> = { find: false, replace: false };
  private fullscreenPreview = false;
  private menu?: EditorMenu;
  private loadingMenu?: Promise<EditorMenu | undefined>;
  private readonly splitter: ReadingSplitter;
  private readonly settings: SettingsService;
  private splitPreview?: SplitPreference;
  private readonly search: LazySourceSearch;
  private findSession = new FindSession();
  private readonly observer: ResizeObserver;
  private readonly cleanup: (() => void)[] = [];
  private readonly formatter: Pick<FormatterClient, 'format'>;
  private readonly ownedFormatter?: LazyFormatterClient;
  private copyTask?: AbortController;
  private formatTask?: { id: string; abort: AbortController };
  private entry: DocumentEntry | null = null;
  private view: ViewState | null = null;
  private unavailable = false;
  private disposed = false;
  private popupLocaleCleanup?: () => void;
  private generation = 0;
  private status: WorkspacePreviewStatus | null = null;
  private htmlScriptsEnabled = false;
  private feedbackTimer?: ReturnType<typeof setTimeout>;
  private feedbackMessage?: string | MessageRef;
  private feedbackDocumentName?: string;
  private emptyState?: WorkspaceEmptyState;
  private cancelSourceRestore?: () => void;
  get documentId(): string | undefined { return this.text ? this.entry!.id : undefined; }
  get shareEditor() {
    return !this.composing && !this.unavailable && this.editor.mounted && this.editor.view.dom.getClientRects().length
      ? this.editor.view : undefined;
  }
  isFormatting(documentId: string): boolean { return this.formatTask?.id === documentId && !this.formatTask.abort.signal.aborted; }
  private sourceActivity(): void { try { this.options.onSourceActivity?.(); } catch { /* Activity observers cannot alter source ownership. */ } }
  private cancelFormat(): void {
    const task = this.formatTask; if (!task) return;
    this.formatTask = undefined; task.abort.abort(); this.sourceActivity();
  }
  private popupKind?: 'diagnostics' | 'history' | 'tool';
  private historyPopup?: DocumentHistoryPopup;
  private popupTrigger?: HTMLElement;
  private popupReturn?: HTMLElement;
  constructor(private readonly root: HTMLElement, private readonly options: ReadingWorkspaceOptions) {
    this.settings = options.settings ?? readingSettings;
    this.diagnostics = options.diagnostics ?? new DiagnosticStore();
    this.formatter = options.formatter ?? (this.ownedFormatter = new LazyFormatterClient());
    const id = `reading-workspace-${++workspaceSequence}`;
    this.node.className = 'rw-workspace'; this.node.setAttribute('aria-label', uiText("workspace.label")); this.toolbar.className = 'rw-toolbar'; this.toolbar.setAttribute('role', 'toolbar'); this.toolbar.setAttribute('aria-label', uiText("workspace.actions"));
    this.modeGroup.className = 'rw-modes'; this.modeGroup.setAttribute('role', 'group'); this.modeGroup.setAttribute('aria-label', uiText("mode.label"));
    this.secondary.className = 'rw-secondary'; this.toolbarEnd.className = 'rw-toolbar-end';
    this.fileActions.className = 'rw-file-actions'; this.fullscreenSlot.className = 'rw-fullscreen-slot';
    this.body.className = 'rw-body'; this.source.className = 'rw-source'; this.source.setAttribute('aria-label', uiText("mode.source"));
    this.source.id = `${id}-source`; this.preview.className = 'rw-preview'; this.preview.setAttribute('aria-label', uiText("mode.preview")); this.preview.id = `${id}-preview`;
    this.previewRoot.className = 'rw-preview-root'; this.preview.append(this.previewRoot, this.previewStatus); this.previewStatus.className = 'rw-preview-status'; this.previewStatus.setAttribute('role', 'status'); this.previewStatus.hidden = true;
    this.previewReload.type = 'button';
    this.previewReload.addEventListener('click', () => this.refreshPreview());
    this.separator.className = 'rw-separator'; this.separator.setAttribute('aria-controls', `${this.source.id} ${this.preview.id}`);
    this.empty.className = 'rw-empty'; this.body.append(this.source, this.separator, this.preview, this.empty);
    this.feedback.className = 'rw-feedback'; this.feedback.setAttribute('role', 'status'); this.feedback.setAttribute('aria-live', 'polite'); this.feedback.hidden = true;
    this.popup.className = 'rw-popover'; this.popup.hidden = true; this.popup.id = `${id}-popover`; this.popup.tabIndex = -1;
    this.editor = new EditorHost(options.buffers, undefined, undefined, result => {
      const documentId = this.editor.documentId; if (documentId) options.onEdit?.(result, documentId);
      if (!result.accepted) this.showFeedback(this.reason(result.reason));
    });
    this.search = new LazySourceSearch({ parent: this.node, host: this.editor, buffers: options.buffers, session: () => this.findSession, feedback: message => this.showFeedback(message),
      currentContext: () => !this.disposed && this.text && !this.composing ? `${this.entry!.id}:${this.textView()!.mode}` : undefined });
    for (const mode of ['source', 'split', 'preview'] as const) {
      const button = iconButton(mode, uiText(`mode.${mode}`), () => this.changeView({ mode })); button.setAttribute('aria-pressed', 'false'); this.modeButtons.set(mode, button); this.modeGroup.append(button);
    }
    this.historyButton = iconButton('history', uiText('documentHistory.title'), () => { void this.openHistory(); });
    this.historyButton.hidden = true;
    this.historyButton.setAttribute('aria-haspopup', 'dialog');
    this.historyButton.setAttribute('aria-expanded', 'false');
    this.historyButton.setAttribute('aria-controls', this.popup.id);
    this.diagnosticButton = iconButton('warning', uiText("toolbar.diagnostics"), () => this.openDiagnostics()); this.diagnosticButton.setAttribute('aria-expanded', 'false'); this.diagnosticButton.setAttribute('aria-controls', this.popup.id);
    this.pdfPageButton = document.createElement('button'); this.pdfPageButton.type = 'button'; this.pdfPageButton.className = 'rw-page-button'; this.pdfPageButton.addEventListener('click', () => this.openPdfPage());
    this.fileActions.append(this.historyButton, this.diagnosticButton);
    this.toolButtons = this.buildTools();
    this.toolbarEnd.append(this.toolButtons.find, this.fullscreenSlot);
    this.toolbar.append(this.modeGroup, this.pdfNav, this.secondary, this.fileActions, this.toolbarEnd);
    this.node.prepend(this.toolbar, this.body); this.node.append(this.feedback, this.popup); this.root.classList.add('rw-host'); this.root.replaceChildren(this.node);
    this.splitter = new ReadingSplitter(this.separator, { body: this.body, value: () => this.settings.get().split, preview: value => { this.splitPreview = value; this.layout(); }, commit: value => { this.splitPreview = undefined; this.settings.setSplit(value); this.publishSplit(); }, end: () => { this.splitPreview = undefined; this.layout(); } });
    this.cleanup.push(this.settings.subscribe(() => { this.splitPreview = undefined; this.layout(); }));
    this.renderEmpty({ title: messageRef('home.title'), message: messageRef('home.hint') });
    this.observer = new ResizeObserver(() => {
      this.layout();
      this.reposition();
    });
    this.observer.observe(this.node); this.observer.observe(this.body);
    this.cleanup.push(options.buffers.subscribe(event => {
      if (event.documentId !== this.entry?.id) return;
      this.updateControls(); globalThis.queueMicrotask(() => { if (!this.disposed) this.search.refresh(); });
    }), this.diagnostics.subscribe(documentId => {
      if (documentId !== this.entry?.id) return;
      this.updateDiagnostics();
      if (this.popupKind === 'diagnostics') this.renderDiagnostics();
      if (this.popupKind === 'history') this.popup.setAttribute('aria-label', uiText('documentHistory.title'));
    }));
    this.root.addEventListener('keydown', this.key, true); document.addEventListener('pointerdown', this.outside, true); window.addEventListener('resize', this.resize);
    this.fileActions.addEventListener('keydown', event => {
      if (!this.root.contains(this.fileActions)) this.key(event);
    });
    this.body.addEventListener('focusin', this.paneFocus); this.body.addEventListener('pointerdown', this.paneFocus);
    window.addEventListener('blur', this.frameFocus);
    this.popup.addEventListener('keydown', event => { if (this.popup.role === 'menu') this.menuKey(event); });
    this.updateControls(); this.layout();
    this.cleanup.push(appI18n.subscribe(() => {
      if (this.popup.role === 'menu') this.closePopup();
      refreshChrome(this.node); this.updateControls(); this.updateDiagnostics(); this.splitter.update();
      this.node.setAttribute('aria-label', uiText('workspace.label')); this.toolbar.setAttribute('aria-label', uiText('workspace.actions'));
      this.modeGroup.setAttribute('aria-label', uiText('mode.label')); this.source.setAttribute('aria-label', uiText('mode.source')); this.preview.setAttribute('aria-label', uiText('mode.preview'));
      if (this.feedbackMessage && !this.feedback.hidden) this.renderFeedback();
      if (this.status) this.renderPreviewStatus();
      if (this.emptyState && this.unavailable) {
        const heading = this.empty.querySelector('h2'), hint = this.empty.querySelector('p');
        if (heading && this.emptyState.title) heading.textContent = displayMessage(this.emptyState.title);
        if (hint && this.emptyState.message) hint.textContent = displayMessage(this.emptyState.message);
        [...this.empty.querySelectorAll('button')].forEach((button, index) => { const action = this.emptyState?.actions?.[index]; if (action) button.textContent = displayMessage(action.label); });
      }
      if (this.popupKind === 'diagnostics') this.renderDiagnostics();
      if (!this.entry) { const heading = this.empty.querySelector('h2'), hint = this.empty.querySelector('p'); if (heading) heading.textContent = uiText('home.title'); if (hint) hint.textContent = uiText('home.hint'); }
      this.reposition();
    }));
  }
  setDocument(input: DocumentEntry | null, emptyState?: WorkspaceEmptyState): WorkspaceResult {
    if (this.disposed) return this.blocked('WORKSPACE_DISPOSED');
    const entry = input && { ...input, viewState: normalizeViewState(input.viewState) };
    const currentId = this.entry?.id;
    const nextText = entry && entry.kind !== 'pdf' && !emptyState;
    const nextView = entry?.viewState;
    const viewChanged = nextView && nextView.kind !== 'pdf' && this.view?.kind !== 'pdf'
      && (nextView.mode !== this.textView()?.mode || nextView.wrap !== this.textView()?.wrap || nextView.codePreviewFormatting !== this.textView()?.codePreviewFormatting);
    if (currentId && this.options.buffers.has(currentId) && this.options.buffers.isComposing(currentId)
      && (entry?.id !== currentId || !nextText || viewChanged)) return this.blocked('COMPOSING');
    if (nextText && !this.options.buffers.has(entry.id)) return this.blocked('BUFFER_NOT_READY');
    if (nextText && this.options.buffers.isComposing(entry.id) && entry.id !== currentId) return this.blocked('COMPOSING');
    const changing = entry?.id !== this.entry?.id || !!emptyState !== this.unavailable;
    if (this.popupKind === 'history') this.closePopup(false);
    if (changing || viewChanged) { this.closeLayers(false); this.splitter.cancelDrag(); this.cancelFormat(); this.generation++; }
    if (changing) {
      this.cancelSourceRestore?.();
      this.findSession = new FindSession();
    }
    if (changing) { this.status = null; this.previewStatus.hidden = true; this.feedback.hidden = true; }
    const firstMount = nextText && !this.editor.mounted && (entry.viewState as TextView).mode !== 'preview';
    if (nextText && (this.editor.mounted || firstMount)) {
      const mounted = this.editor.mounted ? this.editor.switchDocument(entry.id) : this.editor.mount(this.source, entry.id, { wrap: (entry.viewState as TextView).wrap });
      if (!mounted) return this.blocked('EDITOR_BUSY');
      if (!this.options.buffers.isComposing(entry.id)) this.editor.setWrap((entry.viewState as TextView).wrap);
    } else if (!nextText && !this.editor.unmount()) return this.blocked('COMPOSING');
    if (changing || entry?.registrationId !== this.entry?.registrationId) {
      this.copyTask?.abort();
      this.historyCheck++;
      this.historyButton.hidden = true;
      clearTimeout(this.checkTimer);
      this.checkTimer = undefined;
      this.diagnosticButton.hidden = true;
    }
    this.entry = entry; this.view = entry?.viewState ?? null; this.unavailable = !!emptyState;
    this.preview.dataset.kind = entry?.kind ?? '';
    this.applyTextZoom();
    if (changing && this.view && this.view.kind !== 'pdf') this.view = { ...this.view, splitRatio: effectiveSplitRatio(this.settings.get().split, this.body.clientWidth) };
    if (changing) this.body.dataset.focusPane = entry && isSourceOnly(entry.kind) ? 'source' : 'preview';
    if (!entry || emptyState) this.renderEmpty(emptyState ? { ...emptyState, actions: emptyState.actions ?? (entry ? [{ label: messageRef('common.reload'), run: () => this.options.actions.reload(entry.id) }] : []) } : { title: messageRef('home.title'), message: messageRef('home.hint') });
    if (entry && !emptyState && this.emptyState?.content) { this.emptyState = undefined; this.empty.replaceChildren(); }
    if (firstMount) this.restoreSourcePosition();
    this.updateControls(); this.layout(); return { accepted: true };
  }
  /** Merge renderer positions with the workspace's current durable display preferences. */
  captureView(previewState?: ViewState | null): ViewState | null {
    if (!this.view) return null;
    if (!previewState || previewState.kind !== this.view.kind) return this.view;
    if (previewState.kind === 'pdf' || this.view.kind === 'pdf') return this.view = previewState;
    return this.view = { ...previewState, ...textPreferences(this.view),
      ...('sourceLine' in this.view && !this.view.syncEnabled && !this.editor.sourceViewport.geometry().clientHeight
        ? { sourceLine: this.view.sourceLine, sourceLineRatio: this.view.sourceLineRatio, sourceX: this.view.sourceX } : {}),
      ...('syncEnabled' in this.view ? { syncEnabled: this.view.syncEnabled } : {}) } as ViewState;
  }
  setPreviewStatus(status: WorkspacePreviewStatus | null): void {
    if (status && status.documentId !== this.entry?.id) return;
    this.status = status; this.renderPreviewStatus(); this.updateControls();
  }
  private applyTextZoom(): void {
    this.body.style.setProperty('--rw-scale', String((this.textView()?.zoomPercent ?? 100) / 100));
  }
  private get zoomPercent(): number | undefined {
    if (!this.entry || this.disposed) return;
    if (this.entry.kind === 'pdf') return this.unavailable ? undefined : this.status?.zoomPercent;
    if (this.text || this.emptyState?.content) return this.textView()?.zoomPercent;
  }
  zoom(command: ZoomCommand): void {
    if (!this.entry || this.viewMenuState()[command] === null) return;
    if (this.entry.kind === 'pdf') {
      if (this.popupTrigger === this.toolButtons.zoom) this.closePopup();
      if (command === 'zoom-reset') this.pdfAction('set-zoom', 1);
      else this.pdfAction(command);
    } else {
      const view = this.textView();
      if (!view) return;
      const percent = command === 'zoom-reset' ? 100 : nextZoomPercent(view.zoomPercent, command);
      if (percent === undefined) return;
      const source = this.editor.sourceViewport, geometry = source.geometry();
      const line = geometry.clientHeight ? source.yToLine(geometry.scrollTop) : undefined;
      const page = this.emptyState?.content?.querySelector('pre');
      const position = page && page.scrollTop / page.scrollHeight;
      this.view = { ...view, zoomPercent: percent };
      this.applyTextZoom();
      if (page && position) page.scrollTop = position * page.scrollHeight;
      const resetFocused = percent === 100 && document.activeElement === this.toolButtons.zoom;
      this.updateControls();
      if (resetFocused) this.focusVisible();
      if (line !== undefined) {
        this.editor.view.requestMeasure();
        this.restoreSourcePosition({ sourceLine: line, sourceLineRatio: 0, sourceX: geometry.scrollLeft });
      }
      source.layout();
      this.options.onView(this.view, this.entry.id, 'zoom');
    }
  }
  setPdfHistoryBusy(busy: boolean): void {
    this.pdfHistoryBusy = busy;
    if (busy && this.popupKind === 'history') this.closePopup(false);
    this.updateControls();
    // The live PDF is excluded from history only after the new read is adopted.
    if (!busy) void this.refreshHistory();
  }
  async refreshHistory(): Promise<void> {
    const id = this.entry?.id;
    if (!id || this.unavailable || this.disposed || !this.historyButton.hidden) return;
    const context = this.options.actions.history?.(id);
    if (!context) return;
    const check = ++this.historyCheck;
    try {
      const { versions } = await context.client.listHistory(context.binding);
      if (this.disposed || check !== this.historyCheck || !context.current() || !versions.length) return;
      this.historyButton.hidden = false;
    } catch { /* History is optional. Retry on the next activation or save. */ }
  }
  setHtmlScriptsEnabled(enabled: boolean): void {
    this.htmlScriptsEnabled = enabled;
    this.updateControls();
  }
  setFullscreenPreview(active: boolean): void {
    this.fullscreenPreview = active && !!this.entry && !isSourceOnly(this.entry.kind);
    this.layout();
    this.updateControls();
  }
  focusDocument(): void {
    if (!this.entry || this.disposed || this.composing || document.querySelector('dialog[open],[aria-modal=true]:not(dialog,[hidden])')) return;
    const active = document.activeElement;
    if (active?.closest('input,textarea,select,[role=search],[role=menu],[role=dialog]') && active.getClientRects().length) return;
    if (!this.source.hidden && (this.preview.hidden || this.body.dataset.focusPane === 'source')) {
      if (this.editor.mounted && !this.editor.view.hasFocus) this.editor.view.focus();
      return;
    }
    // The outer preview clips its children. Only the committed renderer handles reading keys.
    const pane = this.unavailable ? this.emptyState?.content?.querySelector('pre')
      : this.previewRoot.querySelector<HTMLElement>(':scope > :not([inert]) :is(.qf-md-preview, .qf-pdf-scroll, iframe.html-reader)');
    if (pane && !pane.contains(active)) pane.focus({ preventScroll: true });
  }
  private renderPreviewStatus(): void {
    const status = this.status, message = status?.message ? displayMessage(status.message) : (status?.stale ? uiText("preview.stale") : status?.pending ? uiText("preview.updating") : '');
    this.previewStatus.toggleAttribute('data-pending', !!status?.pending && !status.failed);
    this.previewStatus.textContent = message; this.previewStatus.hidden = !message;
    if (status?.failed && (this.entry?.kind === 'pdf' || (this.text && this.options.actions.refreshPreview))) {
      this.previewReload.textContent = uiText('common.reload');
      this.previewStatus.append(this.previewReload);
    }
  }
  private refreshPreview(): void {
    const id = this.entry?.id;
    if (!id || this.status?.pending || this.composing) return;
    if (this.entry?.kind === 'pdf') this.action(() => this.options.actions.reload(id));
    else if (this.text) this.action(() => this.options.actions.refreshPreview?.(id));
  }
  showMarkdownSourceAfterLimit(documentId: string): void {
    if (this.entry?.id !== documentId || this.entry.kind !== 'markdown' || !this.text || this.fullscreenPreview ||
      this.composing || this.textView()?.mode !== 'preview' || !this.status?.failed) return;
    // Use the original buffer and its existing search, edit and undo behavior.
    // Keep the failure on the preview pane if the user returns to it.
    const reason = this.status.message;
    if (this.changeView({ mode: 'source' }).accepted && reason) {
      this.showFeedback([uiText('mode.source'), displayMessage(reason)].join(' · '));
    }
  }
  showFeedback(message: string | MessageRef, documentName?: string): void {
    if (this.disposed) return;
    this.feedbackMessage = message; this.feedbackDocumentName = documentName; clearTimeout(this.feedbackTimer); this.renderFeedback(); this.feedback.hidden = false;
    this.feedbackTimer = setTimeout(() => { this.feedback.hidden = true; }, 5_000);
  }
  private renderFeedback(): void {
    const message = this.feedbackMessage === undefined ? '' : displayMessage(this.feedbackMessage);
    this.feedback.textContent = this.feedbackDocumentName === undefined ? message : `\u2068${this.feedbackDocumentName}\u2069: ${message}`;
  }
  closeTopLayer(): boolean {
    if (!this.popup.hidden) { this.closePopup(); return true; }
    if (this.search.isOpen) { this.search.close(); return true; }
    return false;
  }
  dispose(): WorkspaceResult {
    if (this.disposed) return { accepted: true };
    if (this.composing) return this.blocked('COMPOSING');
    this.closeLayers(false); this.cancelSourceRestore?.(); if (!this.editor.destroy()) return this.blocked('COMPOSING');
    this.copyTask?.abort();
    this.disposed = true; this.syncSearchMenu(); this.syncViewMenu(); this.menu?.dispose(); this.cancelFormat(); this.ownedFormatter?.dispose();
    this.splitter.dispose(); this.observer.disconnect(); this.closeLayers(false); this.search.dispose();
    for (const cleanup of this.cleanup.splice(0)) cleanup();
    clearTimeout(this.feedbackTimer); clearTimeout(this.checkTimer);
    this.root.removeEventListener('keydown', this.key, true); document.removeEventListener('pointerdown', this.outside, true); window.removeEventListener('resize', this.resize);
    this.body.removeEventListener('focusin', this.paneFocus); this.body.removeEventListener('pointerdown', this.paneFocus); window.removeEventListener('blur', this.frameFocus);
    this.fileActions.remove(); this.node.remove(); this.root.classList.remove('rw-host'); return { accepted: true };
  }
  private textView(): TextView | null { return this.view && this.view.kind !== 'pdf' ? this.view : null; }
  private get text(): boolean { return !!this.entry && this.entry.kind !== 'pdf' && !this.unavailable && this.options.buffers.has(this.entry.id); }
  private get readingSource(): boolean { return !!this.entry && this.unavailable && !!this.emptyState?.loading; }
  private get composing(): boolean { return !!this.entry && this.options.buffers.has(this.entry.id) && this.options.buffers.isComposing(this.entry.id); }
  private ensureEditor(): boolean {
    if (!this.text) return false;
    if (this.editor.mounted) return true;
    if (!this.editor.mount(this.source, this.entry!.id, { wrap: this.textView()!.wrap })) return false;
    this.restoreSourcePosition(); return true;
  }
  revealSourceLine(lineNumber: number): void {
    if (!this.editor.mounted || this.composing || this.source.hidden || this.editor.documentId !== this.documentId) return;
    this.cancelSourceRestore?.();
    const view = this.editor.view;
    const { from } = view.state.doc.line(Math.min(lineNumber, view.state.doc.lines));
    view.dispatch({ selection: { anchor: from }, effects: EditorView.scrollIntoView(from, { y: 'start', yMargin: 4, x: 'start' }) });
  }
  private restoreSourcePosition(anchor?: { sourceLine: number; sourceLineRatio: number; sourceX: number }): void {
    this.cancelSourceRestore?.();
    const position = anchor ?? this.textView(); if (!position || !('sourceLine' in position)) return;
    const editor = this.editor.view, id = this.entry!.id, { doc, selection } = editor.state, source = this.editor.sourceViewport;
    let cancelled = false, frame: number | undefined;
    const current = () => !cancelled && this.editor.mounted && this.editor.view === editor && this.entry?.id === id
      && editor.state.doc === doc && editor.state.selection.eq(selection);
    const cancel = () => { cancelled = true; unsubscribe(); if (frame !== undefined) cancelAnimationFrame(frame); if (this.cancelSourceRestore === cancel) this.cancelSourceRestore = undefined; };
    // Run after CM's mount measurement/scrollSnapshot, which otherwise resets
    // an earlier write. Hidden explicit operations wait for a visible layout.
    const measure = () => { if (frame === undefined) frame = requestAnimationFrame(() => {
      frame = undefined;
      if (!current()) cancel();
      else if (source.geometry().clientHeight) {
        // At the document start, keep the inset above the first line visible.
        const line = position.sourceLine + position.sourceLineRatio;
        cancel(); source.scrollTo(line === 0 ? 0 : source.lineToY(line), position.sourceX);
      }
    }); };
    const unsubscribe = source.subscribe(event => { if (event === 'intent') cancel(); else if (event === 'layout') measure(); });
    this.cancelSourceRestore = cancel; measure();
  }
  private sourceBlocked(): string | null {
    return this.editBlocked() ?? (this.textView()?.mode === 'preview' ? uiText("editor.needSource") : null);
  }
  private editBlocked(): string | null {
    if (!this.text) return uiText("editor.notReady"); if (this.composing) return uiText("editor.composing");
    return !this.options.buffers.get(this.entry!.id).writable ? uiText("editor.readonly") : null;
  }
  private buildTools() {
    const source = () => this.text && this.textView()?.mode !== 'preview';
    const markdown = () => source() && this.entry?.kind === 'markdown';
    const html = () => this.text && this.entry?.kind === 'html';
    const plain = () => this.text && isSourceOnly(this.entry!.kind);
    const ready = () => this.composing ? uiText('editor.composing') : null;
    const sourceBlocked = () => this.sourceBlocked();
    type ToolGroup = 'preview' | 'history' | 'format' | 'block' | 'inline' | 'insert' | 'view' | 'copy' | 'zoom' | 'fit';
    const add = (group: ToolGroup, glyph: Glyph, key: MessageKey | (() => string), run: (button: HTMLButtonElement) => void, supported = source, blocked: () => string | null = sourceBlocked, pressed?: () => boolean) => {
      const label = typeof key === 'function' ? key : () => uiText(key);
      const button = iconButton(glyph, label(), () => run(button));
      button.dataset.group = group;
      this.secondary.append(button);
      this.tools.push({ button, supported, blocked, pressed, label });
      return button;
    };
    const dropdown = (button: HTMLButtonElement) => {
      button.classList.add('rw-dropdown');
      button.setAttribute('aria-haspopup', 'menu'); button.setAttribute('aria-expanded', 'false');
      button.setAttribute('aria-controls', this.popup.id);
      return button;
    };
    add('preview', 'play', () => uiText(this.htmlScriptsEnabled ? 'preview.disableHtmlScripts' : 'preview.enableHtmlScripts'),
      () => { void this.options.actions.toggleHtmlScripts?.(this.entry!.id); },
      () => html() && this.textView()?.mode !== 'source' && !!this.options.actions.toggleHtmlScripts,
      () => this.htmlScriptsEnabled ? null : this.composing ? uiText('editor.composing') : this.status?.pending ? uiText('preview.updating') : null,
      () => this.htmlScriptsEnabled);
    add('preview', 'reload', 'toolbar.refreshPreview', () => this.refreshPreview(),
      () => html() && !source() && !!this.options.actions.refreshPreview, () => this.status?.pending ? uiText('preview.updating') : ready());
    this.outlineSlot.className = 'rw-outline-slot';
    this.secondary.append(this.outlineSlot);
    add('history', 'undo', 'common.undo', () => this.editor.undo());
    add('history', 'redo', 'common.redo', () => this.editor.redo());
    const find = iconButton('search', uiText('search.find'), () => this.findCurrent('find'));
    const format = add('format', 'format', 'toolbar.format', () => { void this.formatSource(); },
      () => source() && (html() || this.entry?.kind === 'code'), () => this.editBlocked() ?? (this.formatTask ? uiText("editor.formatting") : null));
    dropdown(add('block', 'heading', 'markdown.heading', button => this.editorChoices('heading', button), markdown));
    dropdown(add('block', 'outline', 'toolbar.lists', button => this.editorChoices('lists', button), markdown));
    add('block', 'outdent', 'editor.outdent', button => this.runTool('outdent', button));
    add('block', 'indent', 'editor.indent', button => this.runTool('indent', button));
    for (const style of ['bold', 'italic'] as const) {
      const button = add('inline', style, `markdown.${style}`, trigger => this.runTool(style, trigger), markdown);
      button.dataset.style = style;
    }
    dropdown(add('insert', 'plus', 'menu.insert', button => this.editorChoices('insert', button), () => markdown() || source() && html()));
    add('view', 'wrap', 'toolbar.wrap', () => this.viewCommand('view-wrap'),
      () => markdown() || plain(), ready, () => !!this.textView()?.wrap);
    const pdf = () => this.entry?.kind === 'pdf' && !this.unavailable;
    const pdfBlocked = () => this.options.actions.pdf ? null : uiText("error.adapter_unavailable");
    this.pdfNav.className = 'rw-pages';
    const previous = iconButton('left', uiText('pdf.previous'), () => this.pdfAction('previous-page'));
    const next = iconButton('right', uiText('pdf.next'), () => this.pdfAction('next-page'));
    this.pdfNav.append(previous, this.pdfPageButton, next);
    const zoomOut = add('zoom', 'zoom-out', 'diagram.zoomOut', () => this.pdfAction('zoom-out'), pdf, pdfBlocked);
    const zoom = add('zoom', 'zoom', () => uiText(pdf() ? 'pdf.zoom' : 'menu.resetZoom'), trigger => {
      if (trigger.hidden) return; // A mouse release may have already reset the document.
      if (!pdf()) return this.zoom('zoom-reset');
      this.openChoices(trigger, uiText('pdf.zoom'), ZOOM_PERCENTAGES.map(percent => ({
        label: `${percent}%`, checked: this.status?.zoomMode === 'fixed' && this.zoomPercent === percent,
        run: () => this.pdfAction('set-zoom', percent / 100),
      })));
    }, () => pdf() || (this.zoomPercent ?? 100) !== 100, () => pdf() ? pdfBlocked() : ready());
    const zoomValue = addZoomValue(zoom);
    zoom.classList.add('rw-zoom');
    // A toolbar refresh between press and release can suppress the browser's
    // click. Reset on a matched mouse release; keep click for keyboard, touch
    // and accessibility activation, and for the PDF picker.
    let resetPress: { pointerId: number; generation: number } | undefined;
    zoom.addEventListener('pointerdown', event => {
      resetPress = !pdf() && !zoom.disabled && event.pointerType === 'mouse' && event.button === 0 && !event.ctrlKey
        ? { pointerId: event.pointerId, generation: this.generation } : undefined;
    });
    const cancelReset = () => { resetPress = undefined; };
    zoom.addEventListener('pointerleave', cancelReset);
    zoom.addEventListener('pointercancel', cancelReset);
    zoom.addEventListener('pointerup', event => {
      const press = resetPress;
      cancelReset();
      if (press?.pointerId === event.pointerId && press.generation === this.generation && event.button === 0 &&
          !zoom.hidden && !zoom.disabled && !pdf()) this.zoom('zoom-reset');
    });
    const updateZoom = () => {
      const percent = this.zoomPercent;
      const value = percent === undefined ? '—' : `${percent}%`;
      if (zoomValue.textContent !== value) zoomValue.textContent = value;
      // Only PDF exposes a picker. Leave its expanded state alone during preview updates.
      if (pdf() === zoom.hasAttribute('aria-haspopup')) return;
      if (pdf()) dropdown(zoom);
      else {
        zoom.classList.remove('rw-dropdown');
        zoom.removeAttribute('aria-haspopup');
        zoom.removeAttribute('aria-expanded');
        zoom.removeAttribute('aria-controls');
      }
    };
    const zoomIn = add('zoom', 'zoom-in', 'diagram.zoomIn', () => this.pdfAction('zoom-in'), pdf, pdfBlocked);
    add('fit', 'fit-width', 'pdf.fitWidth', () => this.pdfAction('fit-width'), pdf, pdfBlocked, () => this.status?.zoomMode === 'fit-width');
    add('fit', 'fit-page', 'pdf.fitPage', () => this.pdfAction('fit-page'), pdf, pdfBlocked, () => this.status?.zoomMode === 'fit-page');
    dropdown(add('copy', 'copy', 'menu.copy', trigger => this.copyChoices(trigger),
      () => this.text || this.readingSource || pdf() || !!this.emptyState?.content,
      () => this.readingSource ? uiText('editor.notReady') : ready())).classList.add('rw-align-end');
    return { find, format, zoom, updateZoom, zoomIn, zoomOut, previous, next };
  }
  closeChoices(trigger: HTMLElement): void {
    if (this.popupTrigger === trigger && this.popup.role === 'menu') this.closePopup(false);
  }
  openChoices(trigger: HTMLButtonElement, label: string, choices: Choice[]): void {
    if (!this.popup.hidden && this.popupTrigger === trigger && this.popup.role === 'menu') {
      this.closePopup(); return;
    }
    this.openPopup(trigger, 'tool', label);
    this.popup.role = 'menu';
    this.popup.classList.add('rw-choices');
    trigger.setAttribute('aria-controls', this.popup.id);
    trigger.setAttribute('aria-expanded', 'true');
    for (const choice of choices) {
      const item = document.createElement('button');
      item.type = 'button'; item.role = 'menuitem'; item.disabled = !!choice.disabled;
      const content = trigger === this.toolButtons.zoom ? addZoomValue(item) : item;
      content.textContent = choice.label;
      if (choice.icon) item.prepend(icon(choice.icon));
      if (choice.checked) item.setAttribute('aria-current', 'true');
      item.onclick = () => { this.closePopup(); choice.run(); };
      this.popup.append(item);
    }
    this.reposition();
    (this.popup.querySelector<HTMLElement>('button[aria-current]:enabled') ??
      this.popup.querySelector<HTMLElement>('button:enabled') ?? this.popup).focus({ preventScroll: true });
  }
  private editorChoices(group: 'heading' | 'lists' | 'insert', trigger: HTMLButtonElement): void {
    const generation = this.generation;
    const open = (menu?: EditorMenu) => {
      if (!menu || generation !== this.generation || this.sourceBlocked() || this.disposed) return;
      const labels = { heading: 'markdown.heading', lists: 'toolbar.lists', insert: 'menu.insert' } as const;
      this.openChoices(trigger, uiText(labels[group]), menu.choices(group).map(choice => ({
        ...choice, run: () => menu.run(choice.action, trigger),
      })));
    };
    if (this.menu) open(this.menu);
    else void this.loadMenu().then(open);
  }
  private copyChoices(trigger: HTMLButtonElement): void {
    const entry = this.entry!;
    const choices: Choice[] = [];
    if (entry.kind === 'markdown') {
      const disabled = !this.markdownContent();
      choices.push(
        { label: uiText('toolbar.copyMarkdown'), icon: 'markdown', run: () => this.copyDocument('source') },
        { label: uiText('toolbar.copyPlain'), icon: 'plain-text', disabled, run: () => this.copyDocument('plain') },
        { label: uiText('toolbar.copyRich'), icon: 'rich-text', disabled, run: () => this.copyDocument('rich') },
      );
    } else {
      const source = isSourceOnly(entry.kind);
      const disabled = !source && (!this.options.actions.readRenderedText || this.unavailable ||
        !this.status || this.status.pending || this.status.stale || this.status.failed || (entry.kind === 'pdf' && this.pdfHistoryBusy));
      choices.push({ label: uiText('toolbar.copyPlain'), icon: 'plain-text', disabled,
        run: () => this.copyDocument(source ? 'source' : 'rendered') });
    }
    choices.push({ label: uiText('toolbar.copyFile'), icon: 'type-file',
      disabled: !this.options.actions.copyFile || !entry.registrationId || entry.fileMissing,
      run: () => this.copyDocument('file') });
    this.openChoices(trigger, uiText('menu.copy'), choices);
  }
  private markdownContent(): HTMLElement | null {
    if (this.status?.pending || this.status?.stale) return null;
    return this.previewRoot.querySelector(':scope > :not([inert]) .qf-md-preview-content');
  }
  private async copyDocument(kind: 'source' | 'plain' | 'rich' | 'rendered' | 'file'): Promise<void> {
    const entry = this.entry;
    if (!entry || this.composing || this.disposed) return;
    this.copyTask?.abort();
    const task = this.copyTask = new AbortController();
    try {
      if (kind === 'file') {
        if (!entry.registrationId || !this.options.actions.copyFile) return;
        await this.options.actions.copyFile(entry.id);
      } else if (kind === 'rendered') {
        if (!this.options.actions.readRenderedText) return;
        if (entry.kind === 'html' && this.preview.hidden) {
          this.preview.classList.add('rw-copy-layout');
          // Flush layout before the iframe handles the request.
          this.preview.getBoundingClientRect();
        }
        await copyRenderedText(this.options.actions.readRenderedText(entry.id, task.signal));
      } else if (kind === 'source') {
        await copyText(this.options.buffers.get(entry.id).state.doc.toString());
      } else {
        const content = this.markdownContent();
        if (!content) { this.showFeedback(messageRef('preview.stale')); return; }
        const { text, html } = markdownClipboard(content);
        await copyText(text, kind === 'rich' ? html : undefined);
      }
      if (!task.signal.aborted) this.showFeedback(messageRef('toolbar.copied'));
    } catch (cause) {
      if (task.signal.aborted || (cause instanceof DOMException && cause.name === 'AbortError')) return;
      const code = cause instanceof Error ? cause.message : '';
      this.showFeedback(messageRef(code === 'NO_TEXT' ? 'toolbar.noTextToCopy' :
        code === 'COPY_LIMIT' ? 'toolbar.copyTooLarge' : 'common.failed'));
    } finally {
      task.abort();
      if (this.copyTask === task) {
        this.preview.classList.remove('rw-copy-layout');
        this.copyTask = undefined;
      }
    }
  }
  private updateControls(): void {
    const text = this.text, view = this.textView(), buffer = text ? this.options.buffers.get(this.entry!.id) : null;
    if (this.menu) this.menu.refresh();
    else if (text && view?.mode !== 'preview') void this.loadMenu();
    this.modeGroup.hidden = !view || isSourceOnly(view.kind) || !!this.emptyState?.content;
    for (const [mode, button] of this.modeButtons) { button.disabled = this.modeGroup.hidden || !text || this.composing; button.setAttribute('aria-pressed', String(view?.mode === mode)); }
    this.historyButton.disabled = !this.entry?.registrationId || this.unavailable ||
      (this.entry.kind === 'pdf' ? this.pdfHistoryBusy : !buffer?.writable || this.composing);
    const historyLabel = uiText('documentHistory.title');
    this.historyButton.setAttribute('aria-label', historyLabel);
    this.historyButton.title = historyLabel;
    const { previous, next, updateZoom, zoomIn, zoomOut, find } = this.toolButtons;
    this.previewReload.disabled = this.composing || !!this.status?.pending;
    find.hidden = !this.entry || (this.unavailable && !this.readingSource);
    find.disabled = !!this.searchBlocked('find');
    this.pdfNav.hidden = this.entry?.kind !== 'pdf' || this.unavailable;
    previous.disabled = !this.options.actions.pdf || (this.status?.page ?? 1) <= 1;
    next.disabled = !this.options.actions.pdf || (this.status?.page ?? 1) >= (this.status?.pageCount ?? Infinity);
    updateZoom();
    this.pdfPageButton.textContent = `${this.status?.page ?? '—'} / ${this.status?.pageCount ?? '—'}`; this.pdfPageButton.disabled = !this.options.actions.pdf;
    this.pdfPageButton.setAttribute('aria-label', uiText('pdf.goTo'));
    this.pdfPageButton.title = this.options.actions.pdf ? uiText("pdf.goTo") : uiText("error.adapter_unavailable");
    let previousGroup: string | undefined;
    for (const tool of this.tools) {
      const supported = tool.supported(); tool.button.hidden = !supported;
      if (!supported) continue;
      const group = tool.button.dataset.group;
      tool.button.classList.toggle('rw-group-start', text && !!previousGroup && group !== previousGroup);
      previousGroup = group;
      const label = tool.label();
      if (label !== tool.button.dataset.label) {
        tool.button.dataset.label = label; tool.button.setAttribute('aria-label', label);
      }
      const reason = tool.blocked();
      tool.button.disabled = !!reason;
      // Keep the toolbar label stable during a transient document switch.
      tool.button.title = reason && !this.readingSource ? `${label}：${reason}` : label;
      if (tool.pressed) tool.button.setAttribute('aria-pressed', String(tool.pressed()));
    }
    const state = this.viewMenuState();
    zoomIn.disabled = state['zoom-in'] === null;
    zoomOut.disabled = state['zoom-out'] === null;
    this.syncSearchMenu(); this.viewMenu.update(state); this.updateDiagnostics();
  }
  private layout(): void {
    const preference = this.splitPreview ?? this.settings.get().split;
    const ratio = effectiveSplitRatio(preference, this.body.clientWidth);
    const mode = this.fullscreenPreview || this.entry?.kind === 'pdf' ? 'preview' : this.textView()?.mode ?? 'preview';
    this.body.classList.toggle('rw-source-only', !!this.entry && isSourceOnly(this.entry.kind));
    this.body.dataset.mode = mode; this.body.classList.toggle('rw-unavailable', !this.entry || this.unavailable);
    this.source.hidden = !this.text || mode === 'preview'; this.preview.hidden = !this.entry || this.unavailable || mode === 'source'; this.separator.hidden = !this.text || mode !== 'split'; this.empty.hidden = !!this.entry && !this.unavailable;
    const effective = ratio; this.body.style.setProperty('--rw-ratio', String(effective));
    const available = Math.max(520, this.body.clientWidth - 1); this.body.style.setProperty('--rw-source-width', `${available * effective}px`);
    this.splitter?.update(preference); if (this.editor.mounted) this.editor.sourceViewport.layout();
  }
  private publishSplit(): void {
    const view = this.textView(); if (!view || !this.entry) return;
    this.view = { ...view, splitRatio: effectiveSplitRatio(this.settings.get().split, this.body.clientWidth) } as ViewState;
    this.layout(); this.options.onView(this.view, this.entry.id, 'layout');
  }
  private changeView(patch: Partial<TextView>): WorkspaceResult {
    const current = this.textView();
    if (!current || !this.entry) return this.blocked('VIEW_UNAVAILABLE');
    if (this.composing) return this.blocked('COMPOSING');
    if (current.kind === 'markdown' && current.syncEnabled && patch.mode && patch.mode !== current.mode) {
      // Capture before hiding the current pane, even if its last scroll frame is pending.
      this.captureView(this.options.capturePreview?.());
      // ensureEditor restores the initial mount; a previously hidden editor needs the new line too.
      if (current.mode === 'preview' && this.editor.mounted) this.restoreSourcePosition();
    }
    if (patch.mode && patch.mode !== 'preview' && !this.ensureEditor()) return this.blocked('EDITOR_BUSY');
    if (patch.wrap !== undefined && this.editor.mounted && !this.editor.setWrap(patch.wrap)) return this.blocked('EDITOR_BUSY');
    if (patch.mode !== undefined && patch.mode !== this.textView()?.mode) this.closeLayers(false);
    if (patch.mode === 'split') {
      patch = { ...patch, splitRatio: effectiveSplitRatio(this.settings.get().split, this.body.clientWidth) };
      if (this.textView()?.mode !== 'split') this.body.dataset.focusPane = 'preview';
    }

    this.view = { ...this.textView(), ...patch } as ViewState; this.layout(); this.updateControls();
    this.options.onView(this.view, this.entry.id, 'layout'); return { accepted: true };
  }
  private readonly paneFocus = (event: Event) => {
    if (!(event.target instanceof Node)) return;
    if (this.source.contains(event.target)) this.body.dataset.focusPane = 'source';
    else if (this.preview.contains(event.target)) this.body.dataset.focusPane = 'preview';
  };
  private readonly frameFocus = () => {
    // Focus inside an opaque HTML iframe appears as window blur in its parent.
    queueMicrotask(() => {
      if (!this.disposed && this.preview.contains(document.activeElement)) {
        if (this.search.isOpen) this.search.close(false);
        if (this.popupTrigger?.classList.contains('outline-levels')) this.closeChoices(this.popupTrigger);
        this.body.dataset.focusPane = 'preview';
      }
    });
  };
  private loadMenu() {
    return this.loadingMenu ??= import('./editor-menu').then(({ EditorMenu }) => {
      if (this.disposed) return;
      return this.menu = new EditorMenu({
        editor: this.editor, buffers: this.options.buffers,
        available: toolbar => {
          if (this.sourceBlocked() || this.entry?.id !== this.editor.documentId) return false;
          if (toolbar) return true;
          return this.popup.hidden && (this.editor.view.hasFocus ||
            this.textView()?.mode === 'source' && this.inToolbar(document.activeElement));
        },
        formatButton: this.toolButtons.format, formatting: () => !!this.formatTask, format: () => { void this.formatSource(); },
        updateStyles: ({ enabled, checked }) => {
          for (const { button } of this.tools) {
            const style = button.dataset.style;
            if (!style || button.hidden) continue;
            button.disabled = !enabled.includes(style);
            button.setAttribute('aria-pressed', String(checked.includes(style)));
          }
        },
        owner: () => this.entry?.registrationId,
        stale: () => this.showFeedback(messageRef('editor.changed')),
        popup: (label, trigger, render) => {
          this.openPopup(trigger ?? this.toolbar, 'tool', label);
          if (!trigger) this.popupReturn = this.editor.view.contentDOM;
          const result = render(this.popup, () => this.closePopup());
          if (!result) return this.finishPopup();
          const epoch = this.popupEpoch;
          this.popup.setAttribute('aria-busy', 'true');
          this.reposition(); this.popup.focus({ preventScroll: true });
          void result.then(() => {
            if (epoch !== this.popupEpoch) return;
            const focus = this.popup.contains(document.activeElement);
            this.popup.removeAttribute('aria-busy'); this.finishPopup(focus);
            if (focus) this.popup.querySelector('input')?.select();
          }).catch(() => {
            if (epoch === this.popupEpoch) { this.closePopup(); this.showFeedback(messageRef('common.failed')); }
          });
        },
      });
    }).catch(() => {
      this.loadingMenu = undefined;
      this.showFeedback(messageRef('common.failed'));
      return undefined;
    });
  }
  menuCommand(intent: CommandIntent): void { this.menu?.nativeCommand(intent); }
  private viewMenuState(): Record<DocumentViewCommand | ZoomCommand, boolean | null> {
    const view = !this.disposed && this.text && !this.composing && !this.fullscreenPreview ? this.textView() : null;
    const mode = view && !isSourceOnly(view.kind) ? view.mode : null;
    const pdf = this.entry?.kind === 'pdf';
    const percent = this.composing || pdf && (this.pdfHistoryBusy || !this.options.actions.pdf) ? undefined : this.zoomPercent;
    return {
      'zoom-in': percent !== undefined && nextZoomPercent(percent, 'zoom-in') !== undefined ? false : null,
      'zoom-out': percent !== undefined && nextZoomPercent(percent, 'zoom-out') !== undefined ? false : null,
      'zoom-reset': percent !== undefined && (percent !== 100 || pdf && this.status?.zoomMode !== 'fixed') ? false : null,
      'view-preview': mode && mode === 'preview',
      'view-source': mode && mode === 'source',
      'view-split': mode && mode === 'split',
      'view-sync': view?.kind === 'markdown' ? view.syncEnabled : null,
      'view-wrap': view && view.kind !== 'html' ? view.wrap : null,
    };
  }
  private syncViewMenu(): void { this.viewMenu.update(this.viewMenuState()); }
  viewCommand(command: DocumentViewCommand, allowed = true): void {
    const state = this.viewMenuState();
    const checked = state[command];
    if (allowed && checked != null) {
      if (command === 'view-sync') this.changeView({ syncEnabled: !checked });
      else if (command === 'view-wrap') this.changeView({ wrap: !checked });
      else if (!checked) this.changeView({ mode: command.slice(5) as ViewMode });
    }
    // Native checkboxes toggle before dispatch, even for an already selected mode.
    if (this.viewMenuState()[command] === checked) this.viewMenu.update(state, true);
  }
  private runTool(action: EditorAction, button: HTMLElement) {
    if (this.menu) return this.menu.run(action, button);
    const generation = this.generation;
    void this.loadMenu().then(menu => { if (menu && generation === this.generation && !this.sourceBlocked()) menu.run(action, button); });
  }
  private async formatSource(): Promise<void> {
    if (this.editBlocked() || !this.entry || !this.ensureEditor()) return;
    const id = this.entry.id, snapshot = this.options.buffers.capturePreview(id), language = snapshot.kind === 'html' ? 'html' : snapshot.language;
    if (!language) { this.showFeedback(messageRef('editor.unsupportedFormat')); return; }
    this.cancelFormat(); const task = this.formatTask = { id, abort: new AbortController() }; this.sourceActivity();
    const stamp = { documentId: id, rendererGeneration: this.generation, bufferRevision: snapshot.bufferRevision, requestId: crypto.randomUUID() };
    const signal = task.abort.signal, deadline = performance.now() + FORMAT_LIMITS.deadlineMs;
    const expire = () => {
      this.showFeedback(messageRef('editor.formatFailed', { detail: 'TIMEOUT' }));
      task.abort.abort();
    };
    const timer = setTimeout(expire, FORMAT_LIMITS.deadlineMs);
    this.updateControls();
    try {
      const outcome = await Promise.race([
        new Promise<undefined>(resolve => signal.addEventListener('abort', () => resolve(undefined), { once: true })),
        Promise.all([this.formatter.format({ stamp, language, text: snapshot.text }, signal), import('./source-format')]),
      ]);
      if (!outcome || signal.aborted || this.formatTask !== task) return;
      if (performance.now() >= deadline) { expire(); return; }
      const [reply, { applySourceFormat }] = outcome;
      applySourceFormat(reply, stamp, { buffers: this.options.buffers, editor: this.editor, diagnostics: this.diagnostics,
        feedback: message => this.showFeedback(message), reason: code => this.reason(code) });
    } catch (cause) {
      if (!signal.aborted) {
        if (performance.now() >= deadline) expire();
        else this.showFeedback(cause instanceof Error ? messageRef('editor.formatFailed', { detail: cause.message }) : messageRef('common.failed'));
      }
    } finally {
      clearTimeout(timer);
      task.abort.abort();
      if (this.formatTask === task) { this.formatTask = undefined; this.updateControls(); this.sourceActivity(); }
    }
  }
  private searchBlocked(command: SearchCommand): string | null {
    if (this.disposed || !this.entry || this.unavailable) return uiText('editor.notReady');
    if (command === 'replace') return this.fullscreenPreview ? uiText('editor.needSource') : this.editBlocked();
    if (this.composing) return uiText('editor.composing');
    if (this.findInPreview) return this.options.actions.findPreview ? null : uiText('error.adapter_unavailable');
    return this.text ? null : uiText('editor.notReady');
  }
  private syncSearchMenu(): void {
    if (!isNative()) return;
    const find = !this.searchBlocked('find'), replace = !this.searchBlocked('replace');
    if (this.searchMenu?.find === find && this.searchMenu.replace === replace) return;
    const state = this.searchMenu = { find, replace };
    void invoke('sync_search_menu', state).catch(() => {
      if (this.searchMenu === state) this.searchMenu = undefined;
    });
  }
  get previewFindSession(): FindSession { return this.findSession; }
  findCurrent(command: SearchCommand = 'find'): void {
    if (this.searchBlocked(command)) return;
    if (command === 'find' && this.findInPreview) {
      this.action(() => this.options.actions.findPreview!(this.entry!.id));
      return;
    }
    this.closePopup(false);
    if (this.textView()?.mode === 'preview' && !this.changeView({ mode: 'source' }).accepted) return;
    this.search.open(this.toolButtons.find, command === 'replace');
  }
  private get findInPreview(): boolean {
    return this.fullscreenPreview || this.entry?.kind === 'pdf' || this.textView()?.mode === 'preview';
  }
  private openPdfPage(): void {
    if (!this.options.actions.pdf) return;
    this.openPopup(this.pdfPageButton, 'tool', uiText("pdf.goTo")); const form = document.createElement('form'), input = document.createElement('input'), button = document.createElement('button');
    input.type = 'number'; input.min = '1'; if (this.status?.pageCount) input.max = String(this.status.pageCount); input.required = true; input.value = String(this.status?.page ?? 1); input.setAttribute('aria-label', uiText("pdf.pageNumber")); button.type = 'submit'; button.textContent = uiText("common.go"); form.append(input, button);
    form.addEventListener('submit', event => { event.preventDefault(); this.pdfAction('go-to-page', Number(input.value)); this.closePopup(); }); this.popup.append(form); this.finishPopup(); input.focus(); input.select();
  }
  private pdfAction(command: PdfWorkspaceCommand, value?: number): void { if (this.entry && this.options.actions.pdf) this.action(() => this.options.actions.pdf!(this.entry!.id, command, value)); }
  private updateDiagnostics(showCheck = false): void {
    const issues = this.entry ? this.diagnostics.list(this.entry.id) : [];
    // A disk check can outlast the first paint. Only defer the button when
    // the check is the sole message, so errors and recovery actions stay visible.
    const key = issues.length === 1 && issues[0].severity === 'info' && issues[0].messageKey;
    if (!showCheck && this.diagnosticButton.hidden && (key === 'external.checking' || key === 'external.deferred')) {
      // Before the first read the watcher is waiting for a buffer to compare.
      if (!this.readingSource) this.checkTimer ??= window.setTimeout(() => this.updateDiagnostics(true), LOAD_FEEDBACK_DELAY_MS);
      return;
    }
    clearTimeout(this.checkTimer);
    this.checkTimer = undefined;
    this.diagnosticButton.hidden = !issues.length;
    this.diagnosticButton.dataset.count = String(issues.length); this.diagnosticButton.dataset.severity = issues[0]?.severity ?? '';
    const label = uiText('diagnostics.count', { count: issues.length }); this.diagnosticButton.setAttribute('aria-label', label); this.diagnosticButton.title = label;
    if (!issues.length && this.popupKind === 'diagnostics') this.closePopup();
  }
  private openDiagnostics(): void {
    if (this.popupKind === 'diagnostics' && !this.popup.hidden) { this.closePopup(); return; }
    if (!this.entry || !this.diagnostics.list(this.entry.id).length) return;
    this.openPopup(this.diagnosticButton, 'diagnostics', uiText("toolbar.diagnostics")); this.diagnosticButton.setAttribute('aria-expanded', 'true');
    const title = document.createElement('strong'); title.textContent = uiText('toolbar.diagnostics'); chromeLabel(title, title.textContent);
    this.popup.append(title); this.popup.setAttribute('aria-busy', 'true'); this.finishPopup();
    this.loadDiagnostics(this.entry.id, this.popupEpoch);
  }
  private loadDiagnostics(documentId: string, epoch: number): void {
    const current = () => !this.disposed && epoch === this.popupEpoch && this.entry?.id === documentId
      && this.popupKind === 'diagnostics' && !this.popup.hidden && this.popup.isConnected && !!this.diagnostics.list(documentId).length;
    const loading = this.diagnosticsLoad ??= import('./diagnostics-popup');
    void loading.then(module => {
      if (!current()) return;
      const ownedFocus = this.popup.contains(document.activeElement);
      this.diagnosticsPopup = new module.DiagnosticsPopup(this.popup, { place, reposition: () => this.reposition(), run: action => { if (current()) this.action(action); } });
      this.popup.removeAttribute('aria-busy'); this.renderDiagnostics(); if (ownedFocus && current()) this.finishPopup();
    }, () => {
      if (this.diagnosticsLoad === loading) this.diagnosticsLoad = undefined;
      if (!current()) return;
      const ownedFocus = this.popup.contains(document.activeElement), message = document.createElement('p'), retry = document.createElement('button');
      message.textContent = uiText('common.failed'); chromeLabel(message, message.textContent);
      retry.type = 'button'; retry.textContent = uiText('common.retry'); chromeLabel(retry, retry.textContent);
      retry.onclick = () => { if (current()) { retry.disabled = true; this.popup.setAttribute('aria-busy', 'true'); this.loadDiagnostics(documentId, epoch); } };
      this.popup.setAttribute('aria-busy', 'false'); this.popup.replaceChildren(message, retry); this.reposition(); if (ownedFocus) retry.focus({ preventScroll: true });
    });
  }
  private renderDiagnostics(): void {
    if (!this.entry || this.popupKind !== 'diagnostics') return;
    this.popup.setAttribute('aria-label', uiText('toolbar.diagnostics'));
    this.diagnosticsPopup?.render(this.diagnostics.list(this.entry.id));
  }
  private async openHistory(): Promise<void> {
    if (this.popupKind === 'history') { this.closePopup(); return; }
    const id = this.entry?.id;
    const context = id && this.options.actions.history?.(id);
    if (!id || !context || this.historyButton.disabled) return;
    this.openPopup(this.historyButton, 'history', uiText('documentHistory.title'));
    this.historyButton.setAttribute('aria-expanded', 'true');
    this.popup.setAttribute('aria-busy', 'true');
    const epoch = this.popupEpoch;
    this.reposition();
    this.popup.focus({ preventScroll: true });
    try {
      const { DocumentHistoryPopup } = await import('./document-history-popup');
      if (epoch !== this.popupEpoch) return;
      this.historyPopup = new DocumentHistoryPopup(this.popup, this.options.buffers, context, {
        reposition: () => this.reposition(),
        rejected: reason => this.reason(reason),
        applied: message => {
          this.closePopup();
          if (message) this.showFeedback(message);
          else this.feedback.hidden = true;
        },
      });
    } catch {
      if (epoch !== this.popupEpoch) return;
      this.closePopup();
      this.showFeedback(messageRef('documentHistory.loadFailed'));
    }
  }
  private openPopup(trigger: HTMLElement, kind: NonNullable<ReadingWorkspace['popupKind']>, label: string): void {
    this.closeLayers(false); this.popupKind = kind; this.popupTrigger = trigger; this.popupReturn = trigger;
    this.popup.replaceChildren(); this.popup.setAttribute('role', 'dialog'); this.popup.setAttribute('aria-label', label); this.popup.hidden = false;
  }
  private finishPopup(focus = true): void { if (this.popupKind !== 'diagnostics') this.popupLocaleCleanup = bindPopupChrome(this.popup); this.reposition(); if (focus) (this.popup.querySelector<HTMLElement>('input,button:enabled') ?? this.popup).focus({ preventScroll: true }); }
  private closePopup(restore = true): void {
    this.popupEpoch++;
    if (this.popup.hidden) return;
    this.popupLocaleCleanup?.(); this.popupLocaleCleanup = undefined;
    const ownedFocus = this.popup.contains(document.activeElement);
    if (this.popup.role === 'menu') {
      this.popupTrigger?.setAttribute('aria-expanded', 'false');
      this.popup.classList.remove('rw-choices');
      this.popup.replaceChildren();
      this.popup.role = 'dialog';
    }
    this.historyPopup?.dispose(); this.historyPopup = undefined;
    this.popup.hidden = true; this.popupKind = undefined; this.diagnosticButton.setAttribute('aria-expanded', 'false');
    this.historyButton.setAttribute('aria-expanded', 'false');
    this.diagnosticsPopup?.dispose(); this.diagnosticsPopup = undefined; this.popup.removeAttribute('aria-busy');
    if (restore && ownedFocus) this.focusVisible(this.popupReturn);
  }
  private focusVisible(preferred?: HTMLElement): void {
    const visible = (node: HTMLElement) => node.isConnected && !node.closest('[hidden],[inert]') && !!node.getClientRects().length && !(node instanceof HTMLButtonElement && node.disabled);
    const target = preferred && visible(preferred) ? preferred : [...this.toolbar.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')].find(visible);
    if (target) target.focus({ preventScroll: true }); else { this.node.tabIndex = -1; this.node.focus({ preventScroll: true }); }
  }
  private closeLayers(restore = true): void { this.closePopup(restore); this.search.close(restore); }
  private reposition(): void { if (!this.popup.hidden && this.popupTrigger) positionWorkspaceLayer(this.popup, this.popupTrigger); this.search.reposition(); }
  private renderEmpty(state: WorkspaceEmptyState): void {
    this.emptyState = state;
    if (state.content) { this.empty.replaceChildren(state.content); return; }
    const title = document.createElement('h2'), message = document.createElement('p'), actions = document.createElement('div'); title.textContent = state.title ? displayMessage(state.title) : uiText("error.render_failed"); message.textContent = state.message ? displayMessage(state.message) : '';
    for (const action of state.actions ?? []) { const button = document.createElement('button'); button.type = 'button'; button.textContent = displayMessage(action.label); button.addEventListener('click', () => this.action(action.run)); actions.append(button); }
    this.empty.replaceChildren(title, message, actions);
  }
  private action(run: () => void | Promise<unknown>): void {
    const owner = this.entry;
    const failed = (cause: unknown) => {
      const message = cause instanceof Error ? cause.message : messageRef('common.failed');
      this.showFeedback(message, owner && owner.id !== this.entry?.id ? owner.displayName : undefined);
    };
    try { void Promise.resolve(run()).catch(failed); } catch (cause) { failed(cause); }
  }
  private blocked(reason: string): WorkspaceResult { this.options.onBlocked?.(reason, this.entry?.id ?? null); if (reason === 'COMPOSING') this.showFeedback(this.reason(reason)); return { accepted: false, reason }; }
  private reason(reason: string): MessageRef {
    const keys: Readonly<Record<string, MessageKey>> = { COMPOSING: 'editor.composing', CONTENT_CHANGED: 'editor.changed', READ_ONLY: 'editor.readonly', HISTORY_UNAVAILABLE: 'editor.noHistory', DOCUMENT_LIMIT: 'editor.limit', DIRTY_LIMIT: 'editor.dirtyLimit', HISTORY_LIMIT: 'editor.historyLimit' };
    const key = Object.hasOwn(keys, reason) ? keys[reason] : undefined;
    return key ? messageRef(key) : messageRef('editor.rejected', { reason });
  }
  private readonly key = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && this.closeTopLayer()) { event.preventDefault(); event.stopPropagation(); return; }
    this.menu?.keyboard(event);
    const command = searchShortcut(event);
    if (command) {
      event.preventDefault(); event.stopPropagation();
      if (!event.repeat) this.findCurrent(command);
    }
  };
  private inToolbar(target: Node | null): boolean {
    return this.toolbar.contains(target) || this.fileActions.contains(target);
  }
  private readonly outside = (event: PointerEvent) => {
    const target = event.target as Node | null; if (!target) return;
    if (!this.popup.hidden && !this.popup.contains(target) && !this.popupTrigger?.contains(target)) this.closePopup(false);
    if (this.search.isOpen && !this.search.contains(target) && !this.toolButtons.find.contains(target)) this.search.close(false);
  };
  private readonly resize = () => this.reposition();
  private readonly menuKey = (event: KeyboardEvent) => {
    const menu = event.currentTarget as HTMLElement;
    if (event.key === 'Tab') { this.closePopup(); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault(); const enabled = [...menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')], index = enabled.indexOf(document.activeElement as HTMLButtonElement);
    enabled[event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length]?.focus();
  };
}
