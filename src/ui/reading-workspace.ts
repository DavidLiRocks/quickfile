import { indentLess, indentMore } from '@codemirror/commands';
import type { DocumentEntry, ViewMode, ViewState } from '../domain/document';
import { DiagnosticStore, type Diagnostic } from '../app/diagnostic-store';
import type { ApplyResult, BufferStore } from '../editor/buffers';
import { EditorHost } from '../editor/host';
import type { SourceCommand } from '../editor/commands';
import { FormatterClient } from '../formatters/client';
import { sameStamp } from '../formatters/contracts';
import { ReadingSplitter, clampRatio } from './reading-splitter';
import { readSplitRatio, rememberSplitRatio } from './reading-preferences';
import { SourceSearch, positionWorkspaceLayer } from './source-search';
import './reading-workspace.css';

export type WorkspaceResult = { readonly accepted: true } | { readonly accepted: false; readonly reason: string };
export interface WorkspaceEmptyState {
  readonly title?: string; readonly message?: string;
  readonly actions?: readonly { label: string; run: () => void | Promise<unknown> }[];
}
export type PdfWorkspaceCommand = 'previous-page' | 'next-page' | 'zoom-out' | 'zoom-in' | 'fit-width' | 'go-to-page';
export interface WorkspacePreviewStatus {
  readonly documentId: string; readonly pending?: boolean; readonly stale?: boolean; readonly message?: string;
  readonly page?: number; readonly pageCount?: number;
}
export interface ReadingWorkspaceOptions {
  readonly buffers: BufferStore;
  readonly diagnostics?: DiagnosticStore;
  readonly formatter?: Pick<FormatterClient, 'format'>;
  readonly actions: {
    save(documentId: string): void | Promise<unknown>;
    reload(documentId: string): void | Promise<unknown>;
    findPreview?(documentId: string): void | Promise<unknown>;
    pdf?(documentId: string, command: PdfWorkspaceCommand, value?: number): void | Promise<unknown>;
  };
  readonly onView: (viewState: ViewState, documentId: string) => void;
  readonly onEdit?: (result: ApplyResult, documentId: string) => void;
  readonly onBlocked?: (reason: string, documentId: string | null) => void;
}
type TextView = Exclude<ViewState, { kind: 'pdf' }>;
type Glyph = 'source' | 'preview' | 'split' | 'save' | 'undo' | 'redo' | 'search' | 'replace' | 'wrap' | 'indent' | 'outdent' | 'format' | 'format-preview' | 'heading' | 'bold' | 'italic' | 'link' | 'list' | 'ordered' | 'task' | 'code' | 'fence' | 'quote' | 'sync' | 'tag' | 'image' | 'line' | 'more' | 'warning' | 'previous' | 'next' | 'minus' | 'plus' | 'fit';
const paths: Record<Glyph, string> = {
  source: 'm8 5-6 7 6 7 M16 5l6 7-6 7', preview: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12 M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0', split: 'M3 4h18v16H3z M12 4v16',
  save: 'M4 3h13l4 4v14H3V3z M7 3v6h10V3 M7 21v-8h10v8', undo: 'M9 5 3 10l6 5 M3 10h11a6 6 0 0 1 0 12', redo: 'm15 5 6 5-6 5 M21 10H10a6 6 0 0 0 0 12',
  search: 'M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0 m-2 4 7 7', replace: 'M4 5h8 M8 2v6 M3 12h18 M13 17h8 m-3-3 3 3-3 3 M3 21l4-7 4 7 M4 19h6', wrap: 'M3 5h18 M3 10h13a4 4 0 0 1 0 8h-4 m3-3-3 3 3 3 M3 15h5',
  indent: 'M11 5h10 M11 12h10 M11 19h10 m-8-3 4-4-4-4', outdent: 'M11 5h10 M11 12h10 M11 19h10 m-4-3-4-4 4-4', format: 'M4 4h16 M12 4v16 M8 20h8 m8-9 4-4 4 4 M16 17l3 3 3-3',
  'format-preview': 'M3 4h8 M7 4v12 M4 16h6 M12 15s2-4 5-4 5 4 5 4-2 4-5 4-5-4-5-4 M17 14v2', heading: 'M5 4v16 M17 4v16 M5 12h12', bold: 'M6 3h7a5 5 0 0 1 0 9H6V3 M6 12h8a5 5 0 0 1 0 9H6v-9', italic: 'M11 3h9 M4 21h9 M15 3 8 21',
  link: 'm10 14 4-4 M9 17l-2 2a4 4 0 0 1-5-5l5-5a4 4 0 0 1 6 0 M15 7l2-2a4 4 0 0 1 5 5l-5 5a4 4 0 0 1-6 0', list: 'M8 5h13 M8 12h13 M8 19h13 M3 5h1 M3 12h1 M3 19h1', ordered: 'M9 5h12 M9 12h12 M9 19h12 M3 3h1v5 M2 11h3l-3 5h3 M2 19h3v3H2',
  task: 'M9 5h12 M9 12h12 M9 19h12 m-7-9 2 2 4-5 M2 3h4v4H2z M2 17h4v4H2z', code: 'm8 6-6 6 6 6 M16 6l6 6-6 6 M14 3l-4 18', fence: 'M3 3h18v18H3z m6 5-4 4 4 4 M15 8l4 4-4 4', quote: 'M3 5h7v7H3z M10 12c0 5-2 7-5 7 M14 5h7v7h-7z M21 12c0 5-2 7-5 7',
  sync: 'M4 8h16 m-4-4 4 4-4 4 M20 16H4 m4-4-4 4 4 4', tag: 'm8 5-6 7 6 7 M16 5l6 7-6 7', image: 'M3 3h18v18H3z m0 13 5-5 4 4 4-6 5 7 M9 7h.1', line: 'M10 5h11 M10 12h11 M10 19h11 M3 3h2v18 M2 21h5',
  more: 'M4 12h1 M11 12h1 M18 12h1', warning: 'm12 3 10 18H2z M12 9v5 M12 17v1', previous: 'm15 5-7 7 7 7', next: 'm9 5 7 7-7 7', minus: 'M4 12h16', plus: 'M4 12h16 M12 4v16', fit: 'M3 5v14 M21 5v14 M4 12h16 m-12-4-4 4 4 4 M16 8l4 4-4 4',
};
function iconButton(glyph: Glyph, label: string, run: () => void): HTMLButtonElement {
  const button = document.createElement('button'); button.type = 'button'; button.className = 'rw-icon-button';
  button.title = label; button.setAttribute('aria-label', label); button.dataset.label = label;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path'); path.setAttribute('d', paths[glyph]); svg.append(path); button.append(svg);
  button.addEventListener('click', run); return button;
}
function place(parent: HTMLElement, children: readonly HTMLElement[]): void {
  const keep = new Set(children); for (const child of [...parent.children]) if (!keep.has(child as HTMLElement)) child.remove();
  children.forEach((child, index) => { if (parent.children[index] !== child) parent.insertBefore(child, parent.children[index] ?? null); });
}
interface Tool { readonly button: HTMLButtonElement; readonly supported: () => boolean; readonly blocked: () => string | null; readonly pressed?: () => boolean }
interface DiagnosticRow {
  readonly node: HTMLLIElement; readonly message: HTMLParagraphElement; readonly location: HTMLElement;
  readonly details: HTMLElement;
  readonly actionsRoot: HTMLElement; readonly actions: Map<string, HTMLButtonElement>;
}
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
  private readonly end = document.createElement('div');
  private readonly body = document.createElement('div');
  private readonly source = document.createElement('div');
  private readonly separator = document.createElement('div');
  private readonly preview = document.createElement('div');
  private readonly empty = document.createElement('div');
  private readonly previewStatus = document.createElement('div');
  private readonly feedback = document.createElement('div');
  private readonly popup = document.createElement('div');
  private readonly moreMenu = document.createElement('div');
  private readonly diagnosticList = document.createElement('ul');
  private readonly diagnosticTitle = document.createElement('strong');
  private readonly diagnosticRows = new Map<string, DiagnosticRow>();
  private readonly saveButton: HTMLButtonElement;
  private readonly diagnosticButton: HTMLButtonElement;
  private readonly moreButton: HTMLButtonElement;
  private readonly pdfPageButton: HTMLButtonElement;
  private readonly modeButtons = new Map<ViewMode, HTMLButtonElement>();
  private readonly tools: Tool[] = [];
  private readonly splitter: ReadingSplitter;
  private readonly search: SourceSearch;
  private readonly observer: ResizeObserver;
  private readonly cleanup: (() => void)[] = [];
  private readonly formatter: Pick<FormatterClient, 'format'>;
  private formatTask?: { id: string; abort: AbortController };
  private entry: DocumentEntry | null = null;
  private view: ViewState | null = null;
  private unavailable = false;
  private disposed = false;
  private generation = 0;
  private status: WorkspacePreviewStatus | null = null;
  private feedbackTimer?: ReturnType<typeof setTimeout>;
  private popupKind?: 'diagnostics' | 'tool';
  private popupTrigger?: HTMLElement;
  private popupReturn?: HTMLElement;
  private moreReturn?: HTMLElement;
  constructor(private readonly root: HTMLElement, private readonly options: ReadingWorkspaceOptions) {
    this.diagnostics = options.diagnostics ?? new DiagnosticStore(); this.formatter = options.formatter ?? new FormatterClient();
    const id = `reading-workspace-${++workspaceSequence}`;
    this.node.className = 'rw-workspace'; this.node.setAttribute('aria-label', '阅读工作区'); this.toolbar.className = 'rw-toolbar'; this.toolbar.setAttribute('role', 'toolbar'); this.toolbar.setAttribute('aria-label', '文档操作');
    this.modeGroup.className = 'rw-modes'; this.modeGroup.setAttribute('role', 'group'); this.modeGroup.setAttribute('aria-label', '视图模式');
    this.secondary.className = 'rw-secondary'; this.end.className = 'rw-toolbar-end';
    this.body.className = 'rw-body'; this.source.className = 'rw-source'; this.source.setAttribute('aria-label', '源文');
    this.source.id = `${id}-source`; this.preview.className = 'rw-preview'; this.preview.setAttribute('aria-label', '文档预览'); this.preview.id = `${id}-preview`;
    this.previewRoot.className = 'rw-preview-root'; this.preview.append(this.previewRoot, this.previewStatus); this.previewStatus.className = 'rw-preview-status'; this.previewStatus.setAttribute('role', 'status'); this.previewStatus.hidden = true;
    this.separator.className = 'rw-separator'; this.separator.setAttribute('aria-controls', `${this.source.id} ${this.preview.id}`);
    this.empty.className = 'rw-empty'; this.body.append(this.source, this.separator, this.preview, this.empty);
    this.feedback.className = 'rw-feedback'; this.feedback.setAttribute('role', 'status'); this.feedback.setAttribute('aria-live', 'polite'); this.feedback.hidden = true;
    this.popup.className = 'rw-popover'; this.popup.hidden = true; this.popup.id = `${id}-popover`; this.popup.tabIndex = -1;
    this.moreMenu.className = 'rw-popover rw-more-menu'; this.moreMenu.setAttribute('role', 'menu'); this.moreMenu.setAttribute('aria-label', '更多文档工具'); this.moreMenu.hidden = true; this.moreMenu.id = `${id}-more`;
    this.editor = new EditorHost(options.buffers, undefined, undefined, result => {
      const documentId = this.editor.documentId; if (documentId) options.onEdit?.(result, documentId);
      if (!result.accepted) this.showFeedback(this.reason(result.reason));
    });
    this.search = new SourceSearch({ parent: this.node, host: this.editor, buffers: options.buffers, feedback: message => this.showFeedback(message) });
    for (const [mode, glyph, label] of [['source', 'source', '源文视图'], ['preview', 'preview', '预览视图'], ['split', 'split', '源文与预览对照']] as const) {
      const button = iconButton(glyph, label, () => this.changeView({ mode })); button.setAttribute('aria-pressed', 'false'); this.modeButtons.set(mode, button); this.modeGroup.append(button);
    }
    this.saveButton = iconButton('save', '保存', () => { if (this.entry) this.action(() => options.actions.save(this.entry!.id)); });
    this.diagnosticButton = iconButton('warning', '文档异常', () => this.openDiagnostics()); this.diagnosticButton.setAttribute('aria-expanded', 'false'); this.diagnosticButton.setAttribute('aria-controls', this.popup.id);
    this.moreButton = iconButton('more', '更多工具', () => this.toggleMore()); this.moreButton.setAttribute('aria-haspopup', 'menu'); this.moreButton.setAttribute('aria-expanded', 'false'); this.moreButton.setAttribute('aria-controls', this.moreMenu.id);
    this.pdfPageButton = document.createElement('button'); this.pdfPageButton.type = 'button'; this.pdfPageButton.className = 'rw-page-button'; this.pdfPageButton.setAttribute('aria-label', '跳转 PDF 页码'); this.pdfPageButton.addEventListener('click', () => this.openPdfPage());
    this.end.append(this.saveButton, this.diagnosticButton, this.moreButton); this.toolbar.append(this.modeGroup, this.pdfPageButton, this.secondary, this.end);
    this.node.prepend(this.toolbar, this.body); this.node.append(this.feedback, this.popup, this.moreMenu); this.root.classList.add('rw-host'); this.root.replaceChildren(this.node);
    this.splitter = new ReadingSplitter(this.separator, { body: this.body, value: () => this.textView()?.splitRatio ?? 0.5, preview: ratio => this.layout(ratio), commit: splitRatio => this.changeView({ splitRatio }) });
    this.buildTools(); this.renderEmpty({ title: '从一份文档开始', message: '打开本地文件，或将文件拖到窗口中。' });
    this.observer = new ResizeObserver(() => { this.layout(); this.layoutTools(); this.reposition(); }); this.observer.observe(this.node); this.observer.observe(this.body);
    this.cleanup.push(options.buffers.subscribe(event => {
      if (event.documentId !== this.entry?.id) return;
      this.updateControls(); globalThis.queueMicrotask(() => { if (!this.disposed) this.search.refresh(); });
    }), this.diagnostics.subscribe(documentId => {
      if (documentId !== this.entry?.id) return; this.updateDiagnostics();
      if (this.popupKind === 'diagnostics') this.renderDiagnostics();
    }));
    this.root.addEventListener('keydown', this.key, true); document.addEventListener('pointerdown', this.outside, true); window.addEventListener('resize', this.resize);
    this.body.addEventListener('focusin', this.paneFocus); this.body.addEventListener('pointerdown', this.paneFocus);
    window.addEventListener('blur', this.frameFocus);
    this.moreMenu.addEventListener('keydown', this.menuKey); this.updateControls(); this.layout();
  }
  setDocument(input: DocumentEntry | null, emptyState?: WorkspaceEmptyState): WorkspaceResult {
    if (this.disposed) return this.blocked('WORKSPACE_DISPOSED');
    const entry = input?.viewState.kind === 'html' && input.viewState.wrap ? { ...input, viewState: { ...input.viewState, wrap: false } } : input;
    const currentId = this.editor.documentId;
    const nextText = entry && entry.kind !== 'pdf' && !emptyState;
    const nextView = entry?.viewState;
    const viewChanged = nextView && nextView.kind !== 'pdf' && this.view?.kind !== 'pdf'
      && (nextView.mode !== this.textView()?.mode || nextView.wrap !== this.textView()?.wrap || nextView.codePreviewFormatting !== this.textView()?.codePreviewFormatting);
    if (currentId && this.options.buffers.has(currentId) && this.options.buffers.isComposing(currentId)
      && (entry?.id !== currentId || !nextText || viewChanged)) return this.blocked('COMPOSING');
    if (nextText && !this.options.buffers.has(entry.id)) return this.blocked('BUFFER_NOT_READY');
    if (nextText && this.options.buffers.isComposing(entry.id) && entry.id !== currentId) return this.blocked('COMPOSING');
    const changing = entry?.id !== this.entry?.id || !!emptyState !== this.unavailable;
    if (changing || viewChanged) { this.closeLayers(false); this.splitter.cancelDrag(); this.formatTask?.abort.abort(); this.formatTask = undefined; this.generation++; }
    if (changing) { this.status = null; this.previewStatus.hidden = true; this.feedback.hidden = true; }
    if (nextText) {
      const mounted = this.editor.mounted ? this.editor.switchDocument(entry.id) : this.editor.mount(this.source, entry.id, { wrap: (entry.viewState as TextView).wrap });
      if (!mounted) return this.blocked('EDITOR_BUSY');
      if (!this.options.buffers.isComposing(entry.id)) this.editor.setWrap((entry.viewState as TextView).wrap);
    } else if (!this.editor.unmount()) return this.blocked('COMPOSING');
    this.entry = entry; this.view = entry?.viewState ?? null; this.unavailable = !!emptyState;
    if (changing && this.view && this.view.kind !== 'pdf') this.view = { ...this.view, splitRatio: readSplitRatio() };
    if (changing) this.body.dataset.focusPane = 'preview';
    if (!entry || emptyState) this.renderEmpty(emptyState ? { ...emptyState, actions: emptyState.actions ?? (entry ? [{ label: '重新加载', run: () => this.options.actions.reload(entry.id) }] : []) } : { title: '从一份文档开始', message: '打开本地文件，或将文件拖到窗口中。' });
    this.updateControls(); this.layout(); return { accepted: true };
  }
  /** Merge renderer positions with the workspace's current durable display preferences. */
  captureView(previewState?: ViewState | null): ViewState | null {
    if (!this.view) return null;
    if (!previewState || previewState.kind !== this.view.kind) return this.view;
    if (previewState.kind === 'pdf' || this.view.kind === 'pdf') return this.view = previewState;
    return this.view = { ...previewState, mode: this.view.mode, wrap: this.view.wrap, splitRatio: this.view.splitRatio, codePreviewFormatting: this.view.codePreviewFormatting,
      ...('syncEnabled' in this.view ? { syncEnabled: this.view.syncEnabled } : {}) } as ViewState;
  }
  setPreviewStatus(status: WorkspacePreviewStatus | null): void {
    if (status && status.documentId !== this.entry?.id) return;
    this.status = status; const message = status?.message ?? (status?.stale ? '预览尚未更新' : status?.pending ? '正在更新预览…' : '');
    this.previewStatus.textContent = message; this.previewStatus.hidden = !message;
    this.updateControls();
  }
  showFeedback(message: string): void {
    if (this.disposed) return;
    clearTimeout(this.feedbackTimer); this.feedback.textContent = message; this.feedback.hidden = false;
    this.feedbackTimer = setTimeout(() => { this.feedback.hidden = true; }, 5_000);
  }
  closeTopLayer(): boolean {
    if (!this.popup.hidden) { this.closePopup(); return true; }
    if (this.search.isOpen) { this.search.close(); return true; }
    if (!this.moreMenu.hidden) { this.closeMore(); return true; }
    return false;
  }
  dispose(): WorkspaceResult {
    if (this.disposed) return { accepted: true };
    if (this.composing) return this.blocked('COMPOSING');
    this.closeLayers(false); if (!this.editor.destroy()) return this.blocked('COMPOSING');
    this.disposed = true; this.formatTask?.abort.abort(); if (!this.options.formatter) (this.formatter as FormatterClient).dispose();
    this.splitter.dispose(); this.observer.disconnect(); this.closeLayers(false); this.search.dispose();
    for (const cleanup of this.cleanup.splice(0)) cleanup(); clearTimeout(this.feedbackTimer);
    this.root.removeEventListener('keydown', this.key, true); document.removeEventListener('pointerdown', this.outside, true); window.removeEventListener('resize', this.resize);
    this.body.removeEventListener('focusin', this.paneFocus); this.body.removeEventListener('pointerdown', this.paneFocus); window.removeEventListener('blur', this.frameFocus);
    this.moreMenu.removeEventListener('keydown', this.menuKey); this.node.remove(); this.root.classList.remove('rw-host'); return { accepted: true };
  }
  private textView(): TextView | null { return this.view && this.view.kind !== 'pdf' ? this.view : null; }
  private get text(): boolean { return !!this.entry && this.entry.kind !== 'pdf' && !this.unavailable && this.options.buffers.has(this.entry.id) && this.editor.mounted; }
  private get composing(): boolean { return !!this.editor.documentId && this.options.buffers.has(this.editor.documentId) && this.options.buffers.isComposing(this.editor.documentId); }
  private sourceBlocked(): string | null {
    return this.editBlocked() ?? (this.textView()?.mode === 'preview' ? '切到源文或对照视图后使用' : null);
  }
  private editBlocked(): string | null {
    if (!this.text) return '源文尚未就绪'; if (this.composing) return '请先完成输入法组合';
    return !this.options.buffers.get(this.entry!.id).writable ? '磁盘文件只读' : null;
  }
  private buildTools(): void {
    const text = () => this.text, md = () => this.text && this.entry?.kind === 'markdown', html = () => this.text && this.entry?.kind === 'html';
    const sourceBlocked = () => this.sourceBlocked();
    const add = (glyph: Glyph, label: string, run: (button: HTMLButtonElement) => void, supported = text, blocked: () => string | null = sourceBlocked, pressed?: () => boolean) => {
      const button = iconButton(glyph, label, () => {
        const overflow = this.moreMenu.contains(button), trigger = overflow ? this.moreButton : button;
        // Direct commands keep a visible owner; a new layer may then take focus.
        this.closeMore(overflow); run(trigger);
      }); this.tools.push({ button, supported, blocked, pressed });
    };
    add('undo', '撤销', () => this.editor.undo(), text, () => this.editBlocked()); add('redo', '重做', () => this.editor.redo(), text, () => this.editBlocked());
    add('search', '查找', button => this.find(button), () => !!this.entry && !this.unavailable, () => this.composing ? '请先完成输入法组合' : this.entry?.kind === 'pdf' || this.textView()?.mode === 'preview' ? this.options.actions.findPreview ? null : '预览检索尚未接入' : this.text ? null : '源文尚未就绪');
    add('replace', '源文替换', button => this.openSearch(button, true), text, () => this.composing ? '请先完成输入法组合' : this.options.buffers.get(this.entry!.id).writable ? null : '磁盘文件只读');
    add('wrap', '软换行', () => this.changeView({ wrap: !this.textView()!.wrap }), () => text() && this.entry?.kind !== 'html', () => this.composing ? '请先完成输入法组合' : null, () => !!this.textView()?.wrap);
    add('indent', '增加缩进', () => indentMore(this.editor.view)); add('outdent', '减少缩进', () => indentLess(this.editor.view));
    add('line', '定位源文行', button => this.openLine(button), () => text() && ['text', 'code'].includes(this.entry!.kind), () => this.composing ? '请先完成输入法组合' : null);
    add('format', '格式化源文', () => { void this.formatSource(); }, () => text() && (this.entry?.kind === 'html' || this.entry?.kind === 'code'), () => this.editBlocked() ?? (this.formatTask ? '正在格式化源文' : null));
    add('format-preview', '格式化预览', () => this.changeView({ codePreviewFormatting: !this.textView()!.codePreviewFormatting }), () => text() && this.entry?.kind === 'code', () => this.composing ? '请先完成输入法组合' : null, () => !!this.textView()?.codePreviewFormatting);
    for (const [glyph, label, action] of [['bold', '加粗', 'bold'], ['italic', '斜体', 'italic'], ['link', 'Markdown 链接', 'link'], ['list', '无序列表', 'bullet-list'], ['ordered', '有序列表', 'ordered-list'], ['code', '行内代码', 'inline-code'], ['fence', '围栏代码', 'code-block'], ['quote', '引用', 'quote']] as const) add(glyph, label, () => this.execute({ type: 'markdown', action }), md);
    add('heading', '标题级别', button => this.openHeading(button), md);
    add('task', '任务列表', () => this.taskList(), md);
    add('sync', '同步滚动', () => {
      const view = this.textView(); if (view && 'syncEnabled' in view) this.changeView({ syncEnabled: !view.syncEnabled });
    }, () => text() && (md() || this.entry?.kind === 'text' || this.entry?.kind === 'code' && !this.textView()?.codePreviewFormatting), () => this.composing ? '请先完成输入法组合' : null, () => { const view = this.textView(); return !!view && 'syncEnabled' in view && view.syncEnabled; });
    add('tag', '包裹 HTML 标签', button => this.openHtml(button, 'tag'), html); add('link', '插入 HTML 链接', button => this.openHtml(button, 'link'), html); add('image', '插入 HTML 图片', button => this.openHtml(button, 'image'), html);
    const pdf = () => this.entry?.kind === 'pdf' && !this.unavailable;
    const pdfBlocked = () => this.options.actions.pdf ? null : 'PDF 阅读操作尚未接入';
    for (const [glyph, label, command] of [['previous', '上一页', 'previous-page'], ['next', '下一页', 'next-page'], ['minus', '缩小', 'zoom-out'], ['plus', '放大', 'zoom-in'], ['fit', '适合宽度', 'fit-width']] as const) add(glyph, label, () => this.pdfAction(command), pdf, () => pdfBlocked() ?? (command === 'previous-page' && (this.status?.page ?? 1) <= 1 || command === 'next-page' && this.status?.pageCount !== undefined && (this.status.page ?? 1) >= this.status.pageCount ? '已到页码边界' : null));
  }
  private updateControls(): void {
    const active = !!this.entry, text = this.text, view = this.textView(), buffer = text ? this.options.buffers.get(this.entry!.id) : null;
    this.modeGroup.hidden = !active || this.entry?.kind === 'pdf';
    for (const [mode, button] of this.modeButtons) { button.disabled = !text || this.composing; button.setAttribute('aria-pressed', String(view?.mode === mode)); }
    this.saveButton.hidden = !active || this.entry?.kind === 'pdf';
    const saveReason = !text ? '源文尚未就绪' : !buffer?.writable ? '磁盘文件只读，无法保存' : this.composing ? '请先完成输入法组合' : !buffer.dirty ? '没有未保存修改' : null;
    this.saveButton.disabled = !!saveReason; const saveLabel = buffer?.dirty ? '保存（有未保存修改）' : '保存'; this.saveButton.title = saveReason ?? saveLabel; this.saveButton.setAttribute('aria-label', saveReason ? `${saveLabel}：${saveReason}` : saveLabel); this.saveButton.classList.toggle('rw-dirty', !!buffer?.dirty);
    this.pdfPageButton.hidden = this.entry?.kind !== 'pdf' || this.unavailable;
    this.pdfPageButton.textContent = `${this.status?.page ?? '—'} / ${this.status?.pageCount ?? '—'}`; this.pdfPageButton.disabled = !this.options.actions.pdf;
    this.pdfPageButton.title = this.options.actions.pdf ? '跳转页码' : 'PDF 页码操作尚未接入';
    for (const tool of this.tools) {
      const supported = tool.supported(); tool.button.hidden = !supported;
      const reason = supported ? tool.blocked() : null; tool.button.disabled = !!reason; tool.button.title = reason ? `${tool.button.dataset.label}：${reason}` : tool.button.dataset.label!;
      if (tool.pressed) tool.button.setAttribute('aria-pressed', String(tool.pressed()));
    }
    this.updateDiagnostics(); this.layoutTools();
  }
  private layoutTools(): void {
    if (this.disposed) return;
    const visible = this.tools.filter(tool => tool.supported()).map(tool => tool.button);
    const fixed = (this.modeGroup.hidden ? 0 : 88) + (this.pdfPageButton.hidden ? 0 : 80) + (this.saveButton.hidden ? 0 : 30) + (this.diagnosticButton.hidden ? 0 : 36);
    const room = Math.max(0, this.toolbar.clientWidth - fixed - 20);
    let capacity = Math.floor(room / 30); if (visible.length > capacity) capacity = Math.max(0, Math.floor((room - 30) / 30));
    const inline = visible.slice(0, capacity), overflow = visible.slice(capacity);
    place(this.secondary, inline); place(this.moreMenu, overflow);
    for (const button of inline) button.removeAttribute('role'); for (const button of overflow) button.setAttribute('role', 'menuitem');
    this.moreButton.hidden = !overflow.length; if (!overflow.length) this.closeMore(false);
  }
  private layout(ratio = this.textView()?.splitRatio ?? 0.5): void {
    const mode = this.entry?.kind === 'pdf' ? 'preview' : this.textView()?.mode ?? 'preview';
    this.body.dataset.mode = mode; this.body.classList.toggle('rw-unavailable', !this.entry || this.unavailable);
    this.source.hidden = !this.text || mode === 'preview'; this.preview.hidden = !this.entry || this.unavailable || mode === 'source'; this.separator.hidden = !this.text || mode !== 'split'; this.empty.hidden = !!this.entry && !this.unavailable;
    const effective = clampRatio(ratio, this.body.clientWidth); this.body.style.setProperty('--rw-ratio', String(effective));
    const available = Math.max(520, this.body.clientWidth - 1); this.body.style.setProperty('--rw-source-width', `${available * effective}px`);
    this.splitter?.update(ratio); if (this.editor.mounted) this.editor.sourceViewport.layout();
  }
  private changeView(patch: Partial<TextView>): WorkspaceResult {
    if (!this.textView() || !this.entry) return this.blocked('VIEW_UNAVAILABLE');
    if (this.composing) return this.blocked('COMPOSING');
    if (patch.wrap !== undefined && !this.editor.setWrap(patch.wrap)) return this.blocked('EDITOR_BUSY');
    if (patch.mode !== undefined && patch.mode !== this.textView()?.mode) this.search.close(false);
    if (patch.mode === 'split') {
      patch = { ...patch, splitRatio: readSplitRatio() };
      if (this.textView()?.mode !== 'split') this.body.dataset.focusPane = 'preview';
    }
    if (patch.splitRatio !== undefined) rememberSplitRatio(patch.splitRatio);
    this.view = { ...this.textView(), ...patch } as ViewState; this.layout(); this.updateControls();
    this.options.onView(this.view, this.entry.id); return { accepted: true };
  }
  private readonly paneFocus = (event: Event) => {
    if (!(event.target instanceof Node)) return;
    if (this.source.contains(event.target)) this.body.dataset.focusPane = 'source';
    else if (this.preview.contains(event.target)) this.body.dataset.focusPane = 'preview';
  };
  private readonly frameFocus = () => {
    // Focus inside an opaque HTML iframe appears as window blur in its parent.
    queueMicrotask(() => { if (!this.disposed && this.preview.contains(document.activeElement)) this.body.dataset.focusPane = 'preview'; });
  };
  private execute(command: SourceCommand): void { this.editor.execute(command); this.updateControls(); }
  private taskList(): void {
    const buffer = this.options.buffers.get(this.entry!.id), state = buffer.state, lines = new Set<number>();
    for (const range of state.selection.ranges) {
      const end = range.to > range.from && state.doc.lineAt(range.to).from === range.to ? range.to - 1 : range.to;
      for (let line = state.doc.lineAt(range.from).number; line <= state.doc.lineAt(end).number; line++) lines.add(line);
    }
    this.execute({ type: 'replace', expectedRevision: buffer.revision, ranges: [...lines].sort((a, b) => a - b).map(line => ({ from: state.doc.line(line).from, to: state.doc.line(line).from, text: '- [ ] ' })) });
  }
  private async formatSource(): Promise<void> {
    if (this.editBlocked() || !this.entry) return;
    const id = this.entry.id, snapshot = this.options.buffers.capturePreview(id), language = snapshot.kind === 'html' ? 'html' : snapshot.language;
    if (!language) { this.showFeedback('此类型不支持格式化。'); return; }
    this.formatTask?.abort.abort(); const task = this.formatTask = { id, abort: new AbortController() };
    const stamp = { documentId: id, rendererGeneration: this.generation, bufferRevision: snapshot.bufferRevision, requestId: crypto.randomUUID() };
    this.updateControls();
    try {
      const reply = await this.formatter.format({ stamp, language, text: snapshot.text }, task.abort.signal);
      if (task.abort.signal.aborted || this.formatTask !== task || !sameStamp(reply.stamp, stamp)) return;
      if (!this.options.buffers.has(id) || this.options.buffers.get(id).revision !== snapshot.bufferRevision || this.options.buffers.isComposing(id)) { this.showFeedback(this.reason('CONTENT_CHANGED')); return; }
      if (!reply.ok) {
        if (reply.code !== 'CANCELLED') {
          this.showFeedback(`格式化源文失败：${reply.message}`);
          const identity = { documentId: id, category: 'format' as const, generation: this.diagnostics.currentIdentity(id, 'format')?.generation, bufferRevision: snapshot.bufferRevision, requestId: stamp.requestId };
          if (this.diagnostics.begin(identity)) this.diagnostics.add({ ...identity, id: 'workspace-source-format', code: `FORMAT_${reply.code}`, severity: 'error', message: `格式化源文：${reply.message}` });
        }
        return;
      }
      const result = this.editor.execute({ type: 'format', expectedRevision: snapshot.bufferRevision, text: reply.text });
      if (result.accepted) this.diagnostics.remove(id, 'format', 'workspace-source-format');
      else this.showFeedback(this.reason(result.reason));
    } catch (cause) {
      if (!task.abort.signal.aborted) this.showFeedback(`格式化源文失败：${cause instanceof Error ? cause.message : '格式化服务不可用'}`);
    } finally { if (this.formatTask === task) { this.formatTask = undefined; this.updateControls(); } }
  }
  private find(trigger: HTMLButtonElement): void {
    if (!this.entry) return;
    if (this.entry.kind === 'pdf' || this.textView()?.mode === 'preview') {
      if (this.options.actions.findPreview) this.action(() => this.options.actions.findPreview!(this.entry!.id));
      else this.showFeedback('预览检索尚未接入。');
    } else this.openSearch(trigger, false);
  }
  private openSearch(trigger: HTMLButtonElement, replace: boolean): void {
    if (this.composing || !this.text) return;
    this.closeLayers(false);
    if (replace && this.textView()?.mode === 'preview' && !this.changeView({ mode: 'source' }).accepted) return;
    this.search.open(trigger, replace);
  }
  private openHeading(trigger: HTMLButtonElement): void {
    this.openPopup(trigger, 'tool', 'Markdown 标题级别');
    for (const level of [1, 2, 3, 4, 5, 6] as const) {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = `H${level}`; button.setAttribute('aria-label', `${level} 级标题`);
      button.addEventListener('click', () => { this.execute({ type: 'heading', level }); this.closePopup(); }); this.popup.append(button);
    }
    this.finishPopup();
  }
  private openHtml(trigger: HTMLButtonElement, type: 'tag' | 'link' | 'image'): void {
    this.openPopup(trigger, 'tool', type === 'tag' ? '包裹 HTML 标签' : type === 'link' ? '插入 HTML 链接' : '插入 HTML 图片');
    const form = document.createElement('form'), input = document.createElement('input'); input.type = 'text'; input.required = true;
    input.value = type === 'tag' ? 'div' : ''; input.setAttribute('aria-label', type === 'tag' ? '标签名' : type === 'link' ? '链接地址' : '图片地址'); input.placeholder = type === 'tag' ? 'div' : '本地相对地址或 URL';
    const extra = document.createElement('input'); extra.type = 'text'; extra.setAttribute('aria-label', type === 'image' ? '替代文字' : '链接文字'); extra.placeholder = type === 'image' ? '替代文字' : '链接文字（可使用当前选区）';
    const submit = document.createElement('button'); submit.type = 'submit'; submit.textContent = '插入'; form.append(input); if (type !== 'tag') form.append(extra); form.append(submit);
    form.addEventListener('submit', event => {
      event.preventDefault(); if (this.sourceBlocked()) return;
      if (type === 'tag') {
        const result = this.editor.execute({ type: 'html-tag', tag: input.value.trim() }); if (!result.accepted) return;
      } else {
        const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const selected = this.editor.view.state.sliceDoc(this.editor.view.state.selection.main.from, this.editor.view.state.selection.main.to);
        this.execute({ type: 'insert', text: type === 'image' ? `<img src="${escape(input.value)}" alt="${escape(extra.value)}">` : `<a href="${escape(input.value)}">${extra.value ? escape(extra.value) : selected || '链接文字'}</a>` });
      }
      this.closePopup();
    });
    this.popup.append(form); this.finishPopup(); input.focus(); input.select();
  }
  private openLine(trigger: HTMLButtonElement): void {
    this.openPopup(trigger, 'tool', '定位源文行'); const form = document.createElement('form'), input = document.createElement('input'), button = document.createElement('button');
    input.type = 'number'; input.min = '1'; input.max = String(this.editor.view.state.doc.lines); input.required = true; input.value = String(this.editor.view.state.doc.lineAt(this.editor.view.state.selection.main.head).number); input.setAttribute('aria-label', '源文行号'); button.type = 'submit'; button.textContent = '定位'; form.append(input, button);
    form.addEventListener('submit', event => { event.preventDefault(); if (this.composing) return; if (this.textView()?.mode === 'preview') this.changeView({ mode: 'source' }); const line = this.editor.view.state.doc.line(Math.max(1, Math.min(this.editor.view.state.doc.lines, Number(input.value)))); this.editor.view.dispatch({ selection: { anchor: line.from }, scrollIntoView: true }); this.closePopup(); this.editor.view.focus(); });
    this.popup.append(form); this.finishPopup(); input.focus(); input.select();
  }
  private openPdfPage(): void {
    if (!this.options.actions.pdf) return;
    this.openPopup(this.pdfPageButton, 'tool', '跳转 PDF 页码'); const form = document.createElement('form'), input = document.createElement('input'), button = document.createElement('button');
    input.type = 'number'; input.min = '1'; if (this.status?.pageCount) input.max = String(this.status.pageCount); input.required = true; input.value = String(this.status?.page ?? 1); input.setAttribute('aria-label', 'PDF 页码'); button.type = 'submit'; button.textContent = '跳转'; form.append(input, button);
    form.addEventListener('submit', event => { event.preventDefault(); this.pdfAction('go-to-page', Number(input.value)); this.closePopup(); }); this.popup.append(form); this.finishPopup(); input.focus(); input.select();
  }
  private pdfAction(command: PdfWorkspaceCommand, value?: number): void { if (this.entry && this.options.actions.pdf) this.action(() => this.options.actions.pdf!(this.entry!.id, command, value)); }
  private updateDiagnostics(): void {
    const issues = this.entry ? this.diagnostics.list(this.entry.id) : [];
    this.diagnosticButton.hidden = !issues.length;
    this.diagnosticButton.dataset.count = String(issues.length); this.diagnosticButton.dataset.severity = issues[0]?.severity ?? '';
    const label = `文档异常：${issues.length} 项`; this.diagnosticButton.setAttribute('aria-label', label); this.diagnosticButton.title = label;
    if (!issues.length && this.popupKind === 'diagnostics') this.closePopup();
  }
  private openDiagnostics(): void {
    if (this.popupKind === 'diagnostics' && !this.popup.hidden) { this.closePopup(); return; }
    this.openPopup(this.diagnosticButton, 'diagnostics', '文档异常'); this.diagnosticButton.setAttribute('aria-expanded', 'true'); this.renderDiagnostics(); this.finishPopup();
  }
  private renderDiagnostics(): void {
    if (!this.entry || this.popupKind !== 'diagnostics') return;
    const focused = document.activeElement instanceof HTMLElement && this.popup.contains(document.activeElement) ? document.activeElement : null;
    const keep = new Set<string>(), rows: HTMLLIElement[] = [];
    for (const issue of this.diagnostics.list(this.entry.id)) {
      const key = JSON.stringify([issue.documentId, issue.category, issue.id ?? issue.code]); keep.add(key);
      let row = this.diagnosticRows.get(key);
      if (!row) {
        row = { node: document.createElement('li'), message: document.createElement('p'), location: document.createElement('small'), details: document.createElement('dl'), actionsRoot: document.createElement('div'), actions: new Map() };
        row.details.className = 'rw-diagnostic-details'; row.node.append(row.message, row.location, row.details, row.actionsRoot); this.diagnosticRows.set(key, row);
      }
      this.updateDiagnosticRow(row, issue); rows.push(row.node);
    }
    for (const key of this.diagnosticRows.keys()) if (!keep.has(key)) this.diagnosticRows.delete(key);
    this.diagnosticTitle.textContent = '文档异常'; this.diagnosticList.className = 'rw-diagnostics';
    place(this.diagnosticList, rows); place(this.popup, [this.diagnosticTitle, this.diagnosticList]); this.reposition();
    // Reordering may blur a surviving node; removal falls back inside the open
    // panel. Outside owners never receive an unsolicited focus change.
    if (focused && document.activeElement !== focused) {
      const target = this.popup.contains(focused) ? focused : this.popup.querySelector<HTMLElement>('button') ?? this.popup;
      target.focus({ preventScroll: true });
    }
  }
  private updateDiagnosticRow(row: DiagnosticRow, issue: Diagnostic): void {
    row.node.dataset.severity = issue.severity; const location = issue.location;
    row.message.textContent = `${location?.resourceLabel ? `${location.resourceLabel}：` : ''}${issue.message}${(issue.occurrences ?? 1) > 1 ? `（${issue.occurrences} 次）` : ''}`;
    row.location.hidden = location?.line === undefined;
    row.location.textContent = location?.line === undefined ? '' : `第 ${location.line} 行${location.column !== undefined ? `，第 ${location.column} 列` : ''}`;
    const categories = { read: '文件读取', edit: '源文编辑', parse: '文档渲染', format: '格式化', resource: '关联资源', save: '文件保存', system: '系统操作' };
    const entries: Array<[string, string | number | undefined]> = [['类型', categories[issue.category]], ['错误编号', issue.code], ['原因', issue.detail?.resourceReason],
      ['资源', location?.resourceLabel ?? issue.detail?.resourceLabel], ['引用来源', issue.detail?.resourceBase], ['操作', issue.operationId]];
    if (issue.detail?.limit !== undefined) entries.push(['限制', issue.detail.limit]);
    if (issue.detail?.actual !== undefined) entries.push(['实际', issue.detail.actual]);
    row.details.replaceChildren(...entries.filter(([, value]) => value !== undefined && value !== '').flatMap(([label, value]) => {
      const term = document.createElement('dt'), description = document.createElement('dd'); term.textContent = label; description.textContent = String(value); return [term, description];
    }));
    const keep = new Set<string>(), ordinals = new Map<string, number>(), buttons: HTMLButtonElement[] = [];
    for (const action of issue.actions ?? []) {
      const ordinal = ordinals.get(action.label) ?? 0; ordinals.set(action.label, ordinal + 1);
      const key = JSON.stringify([action.label, ordinal]); keep.add(key); let button = row.actions.get(key);
      if (!button) { button = document.createElement('button'); button.type = 'button'; row.actions.set(key, button); }
      button.textContent = action.label; button.onclick = () => this.action(action.run); buttons.push(button);
    }
    for (const key of row.actions.keys()) if (!keep.has(key)) row.actions.delete(key);
    place(row.actionsRoot, buttons);
  }
  private openPopup(trigger: HTMLElement, kind: 'diagnostics' | 'tool', label: string): void {
    this.closeLayers(false); this.popupKind = kind; this.popupTrigger = trigger; this.popupReturn = trigger;
    this.popup.replaceChildren(); this.popup.setAttribute('role', 'dialog'); this.popup.setAttribute('aria-label', label); this.popup.hidden = false;
  }
  private finishPopup(): void { this.reposition(); (this.popup.querySelector<HTMLElement>('input,button') ?? this.popup).focus({ preventScroll: true }); }
  private closePopup(restore = true): void {
    if (this.popup.hidden) return;
    const ownedFocus = this.popup.contains(document.activeElement);
    this.popup.hidden = true; this.popupKind = undefined; this.diagnosticButton.setAttribute('aria-expanded', 'false');
    this.diagnosticRows.clear(); this.diagnosticList.replaceChildren();
    if (restore && ownedFocus) this.focusVisible(this.popupReturn);
  }
  private toggleMore(): void {
    if (!this.moreMenu.hidden) { this.closeMore(); return; }
    this.closeLayers(false); this.moreReturn = this.moreButton; this.moreMenu.hidden = false; this.moreButton.setAttribute('aria-expanded', 'true'); this.reposition();
    this.moreMenu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }
  private closeMore(restore = true): void { if (this.moreMenu.hidden) return; this.moreMenu.hidden = true; this.moreButton.setAttribute('aria-expanded', 'false'); if (restore) this.focusVisible(this.moreReturn); }
  private focusVisible(preferred?: HTMLElement): void {
    const visible = (node: HTMLElement) => node.isConnected && !node.closest('[hidden],[inert]') && !!node.getClientRects().length && !(node instanceof HTMLButtonElement && node.disabled);
    const target = preferred && visible(preferred) ? preferred : [...this.toolbar.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')].find(visible);
    if (target) target.focus({ preventScroll: true }); else { this.node.tabIndex = -1; this.node.focus({ preventScroll: true }); }
  }
  private closeLayers(restore = true): void { this.closePopup(restore); this.search.close(restore); this.closeMore(restore); }
  private reposition(): void { if (!this.popup.hidden && this.popupTrigger) positionWorkspaceLayer(this.popup, this.popupTrigger); if (!this.moreMenu.hidden) positionWorkspaceLayer(this.moreMenu, this.moreButton); this.search.reposition(); }
  private renderEmpty(state: WorkspaceEmptyState): void {
    const title = document.createElement('h2'), message = document.createElement('p'), actions = document.createElement('div'); title.textContent = state.title ?? '无法读取文档'; message.textContent = state.message ?? '';
    for (const action of state.actions ?? []) { const button = document.createElement('button'); button.type = 'button'; button.textContent = action.label; button.addEventListener('click', () => this.action(action.run)); actions.append(button); }
    this.empty.replaceChildren(title, message, actions);
  }
  private action(run: () => void | Promise<unknown>): void {
    const owner = this.entry;
    const failed = (cause: unknown) => {
      const message = cause instanceof Error ? cause.message : '操作失败，请重试。';
      this.showFeedback(owner && owner.id !== this.entry?.id ? `${owner.displayName}：${message}` : message);
    };
    try { void Promise.resolve(run()).catch(failed); } catch (cause) { failed(cause); }
  }
  private blocked(reason: string): WorkspaceResult { this.options.onBlocked?.(reason, this.entry?.id ?? null); if (reason === 'COMPOSING') this.showFeedback(this.reason(reason)); return { accepted: false, reason }; }
  private reason(reason: string): string {
    return ({ COMPOSING: '请先完成输入法组合，再执行此操作。', CONTENT_CHANGED: '内容已变化，请重试格式化或替换。', READ_ONLY: '磁盘文件只读，无法修改。', HISTORY_UNAVAILABLE: '当前没有可用的撤销或重做记录。', DOCUMENT_LIMIT: '本次修改超过单文档容量限制，原内容已保留。', DIRTY_LIMIT: '未保存内容达到容量限制，请先保存其他文档。', HISTORY_LIMIT: '本次修改超过撤销记录容量限制，原内容已保留。' } as Record<string, string>)[reason] ?? `操作未执行：${reason}`;
  }
  private readonly key = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && this.closeTopLayer()) { event.preventDefault(); event.stopPropagation(); return; }
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.isComposing && (event.key.toLowerCase() === 'f' || event.key.toLowerCase() === 'h')) {
      event.preventDefault(); event.stopPropagation(); if (this.composing) return;
      const replace = event.key.toLowerCase() === 'h'; const trigger = this.tools.find(tool => tool.button.dataset.label === (replace ? '源文替换' : '查找'))?.button;
      if (trigger) { if (replace) this.openSearch(trigger, true); else this.find(trigger); }
    }
  };
  private readonly outside = (event: PointerEvent) => {
    const target = event.target as Node | null; if (!target) return;
    if (!this.popup.hidden && !this.popup.contains(target) && !this.popupTrigger?.contains(target)) this.closePopup(false);
    if (!this.moreMenu.hidden && !this.moreMenu.contains(target) && !this.moreButton.contains(target)) this.closeMore(false);
    if (this.search.isOpen && !this.search.node.contains(target) && !this.toolbar.contains(target)) this.search.close(false);
  };
  private readonly resize = () => this.reposition();
  private readonly menuKey = (event: KeyboardEvent) => {
    if (event.key === 'Tab') { this.closeMore(false); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault(); const enabled = [...this.moreMenu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')], index = enabled.indexOf(document.activeElement as HTMLButtonElement);
    enabled[event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length]?.focus();
  };
}
