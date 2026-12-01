import { documentGroups, type DocumentState } from '../app/document-store';
import type { LayoutState } from '../domain/document';
import type { ReaderError } from '../domain/errors';
import type { OutlineItem, OutlineTarget } from '../domain/outline';
import type { ReaderFullscreenStatus } from '../app/fullscreen-coordinator';
import { errorMessage } from './messages';
import { FilenameLabel } from './filename-label';
import { setButtonIcon, setTypeIcon } from './icons';
import { effectiveLayout, WidthSplitter, type EffectiveLayout } from './layout';
import { SidebarDrag, type MoveTarget } from './sidebar-drag';

export interface ShellActions {
  open(): void; activate(id: string): void; adjacent(direction: 'previous' | 'next'): void;
  move(target: MoveTarget): void; pin(id: string): void; close(id: string): void;
  reload(): void; reselect(): void; fullscreen?(): void; layout(layout: LayoutState): void;
  backToSource?(): void; exitFullscreen?(): void;
  navigate(target: OutlineTarget): void; collapse(ids: ReadonlySet<string>): void;
}
function button(label: string, action: () => void, className = ''): HTMLButtonElement {
  const node = document.createElement('button'); node.type = 'button'; node.textContent = label; node.className = className;
  node.addEventListener('click', action); return node;
}
function place(parent: HTMLElement, children: readonly HTMLElement[]): void {
  const keep = new Set(children);
  for (const child of [...parent.children]) if (!keep.has(child as HTMLElement)) child.remove();
  children.forEach((child, index) => { if (parent.children[index] !== child) parent.insertBefore(child, parent.children[index] ?? null); });
}
interface Row { root: HTMLElement; activate: HTMLButtonElement; pin: HTMLButtonElement; close: HTMLButtonElement; name: FilenameLabel; type: HTMLElement }
export class AppShell {
  readonly rendererRoot: HTMLElement;
  private state?: DocumentState;
  private initialized = false;
  private readonly rows = new Map<string, Row>();
  private readonly sidebar: HTMLElement;
  private readonly pinned: HTMLElement;
  private readonly recent: HTMLElement;
  private readonly pinnedSection: HTMLElement;
  private readonly recentSection: HTMLElement;
  private readonly headerName = new FilenameLabel();
  private readonly kind: HTMLElement;
  private readonly status: HTMLElement;
  private readonly openButton: HTMLButtonElement;
  private readonly reloadButton: HTMLButtonElement;
  private readonly sidebarButton: HTMLButtonElement;
  private readonly outlineButton: HTMLButtonElement;
  private readonly fullscreenButton: HTMLButtonElement;
  private readonly exitFullscreenButton: HTMLButtonElement;
  private readonly linkBackButton: HTMLButtonElement;
  private readonly empty: HTMLElement;
  private readonly error: HTMLElement;
  private readonly errorText: HTMLElement;
  private readonly outline: HTMLElement;
  private readonly notice: HTMLElement;
  private readonly exitPanel: HTMLElement;
  private readonly exitText: HTMLElement;
  private readonly exitActions: HTMLElement;
  private readonly workspace: HTMLElement;
  private readonly drag: SidebarDrag;
  private readonly sidebarSplitter: WidthSplitter;
  private readonly outlineSplitter: WidthSplitter;
  private effective: EffectiveLayout = { sidebar: 228, outline: 216, overlay: false, minimum: 521 };
  private previewLayout?: LayoutState;
  private outlineItems: readonly OutlineItem[] = [];
  private currentHeading: string | null = null;
  private outlineFocus: string | null = null;
  private outlineDocument: string | null = null;
  private readonly diagnostics = new Map<string, ReaderError>();
  private readonly diagnosticPanel: HTMLDetailsElement;
  private readonly menu: HTMLElement;
  private menuReturn: HTMLElement | null = null;
  private menuDocument: string | null = null;
  private exitReturn: HTMLElement | null = null;
  private readonly cleanup: Array<() => void> = [];
  private readerFeedback?: { notice(message: string): void; diagnostic(error: ReaderError): void; closeLayer(): boolean };
  private dirty = new Set<string>();
  private fullscreenState?: ReaderFullscreenStatus;

  constructor(private readonly root: HTMLElement, private readonly actions: ShellActions) {
    root.innerHTML = '<div class="app-shell"><aside class="sidebar" aria-label="打开的文档"><div class="brand">Fast File</div><div class="open-slot"></div><div class="document-list"><section class="pinned" data-reading-group="pinned"><h2>固定阅读</h2><div></div><p class="group-empty">拖到此处固定阅读</p></section><section class="recent" data-reading-group="reading"><h2>阅读列表</h2><div></div><p class="group-empty">尚未添加文档</p></section></div></aside><main class="workspace"><header class="toolbar"><div class="document-title"><span class="header-type"></span><h1></h1></div><div class="toolbar-end"></div></header><div class="notice" role="status" hidden></div><div class="document-error" role="alert" hidden><p></p><div></div></div><div class="load-status" role="status"></div><section class="reader-area"><div class="renderer-mount"></div><div class="empty-state"><div class="empty-mark" aria-hidden="true">▤</div><h2>从一份文档开始</h2><p>打开本地文件，或将多个文件拖到窗口中。</p><div></div></div></section></main><aside class="outline-panel" aria-label="文档大纲"><header><h2>文档大纲</h2></header><div class="outline-tree"></div></aside><div class="sidebar-separator" aria-label="调整侧栏宽度"></div><div class="sidebar-toggle-slot"></div><div class="outline-separator" aria-label="调整大纲宽度"></div><div class="exit-panel" role="dialog" aria-modal="true" aria-labelledby="exit-title" hidden><div><h2 id="exit-title">正在保存会话</h2><p></p><div class="exit-actions"></div></div></div></div>';
    const find = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
    this.workspace = find('.workspace'); this.sidebar = find('.sidebar');
    this.pinnedSection = find('.pinned'); this.recentSection = find('.recent'); this.pinned = find('.pinned > div'); this.recent = find('.recent > div');
    find('.document-title h1').append(this.headerName.node); this.kind = find('.header-type');
    this.status = find('.load-status'); this.rendererRoot = find('.renderer-mount'); this.empty = find('.empty-state');
    this.error = find('.document-error'); this.errorText = find('.document-error p'); this.outline = find('.outline-tree'); this.notice = find('.notice');
    this.exitPanel = find('.exit-panel'); this.exitText = find('.exit-panel p'); this.exitActions = find('.exit-actions');
    this.diagnosticPanel = document.createElement('details'); this.diagnosticPanel.className = 'resource-diagnostics'; this.diagnosticPanel.hidden = true;
    this.workspace.insertBefore(this.diagnosticPanel, this.error);
    this.menu = document.createElement('div'); this.menu.className = 'document-menu'; this.menu.setAttribute('role', 'menu'); this.menu.hidden = true; root.append(this.menu);
    this.openButton = button('打开文件', actions.open, 'open-primary'); find('.open-slot').append(this.openButton);
    find('.empty-state > div:last-child').append(button('打开文件', actions.open, 'open-primary'));
    this.sidebarButton = button('', () => this.changeLayout({ sidebarVisible: !this.effective.sidebar }), 'sidebar-toggle icon-button');
    this.outlineButton = button('', () => this.changeLayout({ outlineVisible: !this.state?.layout.outlineVisible }), 'toolbar-button icon-button');
    this.reloadButton = button('', actions.reload, 'toolbar-button icon-button');
    this.fullscreenButton = button('', () => this.actions.fullscreen?.(), 'toolbar-button icon-button'); this.fullscreenButton.disabled = true;
    this.linkBackButton = button('', () => this.actions.backToSource?.(), 'link-back icon-button'); this.linkBackButton.hidden = true;
    setButtonIcon(this.linkBackButton, 'left', '返回来源文件'); find('.document-title').prepend(this.linkBackButton);
    this.exitFullscreenButton = button('', () => this.actions.exitFullscreen?.(), 'reader-fullscreen-exit icon-button'); this.exitFullscreenButton.hidden = true;
    setButtonIcon(this.exitFullscreenButton, 'exit-fullscreen', '退出全屏预览（Esc）'); find('.app-shell').append(this.exitFullscreenButton);
    setButtonIcon(this.reloadButton, 'reload', '重新加载'); setButtonIcon(this.outlineButton, 'outline', '大纲');
    setButtonIcon(this.fullscreenButton, 'fullscreen', '全屏预览（尚未接入）');
    find('.sidebar-toggle-slot').append(this.sidebarButton); find('.toolbar-end').append(this.reloadButton, this.outlineButton, this.fullscreenButton);
    find('.document-error > div').append(button('重试', actions.reload), button('重新选择文件', actions.reselect), button('从列表移除', () => {
      if (this.state?.activeDocumentId) actions.close(this.state.activeDocumentId);
    }));
    const list = find('.document-list');
    this.drag = new SidebarDrag(list, target => this.actions.move(target), dragging => {
      find('.app-shell').classList.toggle('list-dragging', dragging); this.pinnedSection.hidden = !dragging && !this.pinned.children.length;
    });
    const splitter = (side: 'sidebar' | 'outline') => new WidthSplitter(find(`.${side}-separator`), {
      value: () => this.effective[side], direction: side === 'sidebar' ? 1 : -1, defaultValue: side === 'sidebar' ? 228 : 216,
      bounds: () => [180, Math.max(180, Math.min(side === 'sidebar' ? 420 : 400, side === 'outline' && this.effective.overlay ? window.innerWidth - 320 : window.innerWidth - this.effective.minimum - (side === 'sidebar' ? (this.effective.overlay ? 0 : this.effective.outline) : this.effective.sidebar)))],
      preview: value => { if (this.state) { this.previewLayout = { ...this.state.layout, [`${side}Width`]: value }; this.renderLayout(); } },
      commit: value => { this.previewLayout = undefined; this.changeLayout({ [`${side}Width`]: value }); },
      end: () => { this.previewLayout = undefined; this.renderLayout(); },
    });
    this.sidebarSplitter = splitter('sidebar'); this.outlineSplitter = splitter('outline');
    this.sidebar.addEventListener('keydown', event => {
      if (!['ArrowUp', 'ArrowDown'].includes(event.key) || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || this.drag.active) return;
      const target = event.target as HTMLElement;
      if (target.closest('input,textarea,select,[contenteditable=true],[role=menu],[role=dialog]') || !this.state?.activeDocumentId) return;
      event.preventDefault(); this.actions.adjacent(event.key === 'ArrowUp' ? 'previous' : 'next');
    });
    this.exitPanel.addEventListener('keydown', event => {
      if (event.key !== 'Tab') return;
      const controls = [...this.exitActions.querySelectorAll<HTMLButtonElement>('button')];
      if (!controls.length) { event.preventDefault(); return; }
      const index = controls.indexOf(document.activeElement as HTMLButtonElement);
      if ((event.shiftKey && index <= 0) || (!event.shiftKey && index === controls.length - 1)) { event.preventDefault(); controls[event.shiftKey ? controls.length - 1 : 0].focus(); }
    });
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!this.menu.hidden && !this.menu.contains(target)) this.closeMenu(false);
      const panel = find('.outline-panel');
      if (this.effective.overlay && this.state?.layout.outlineVisible && !panel.contains(target) && !this.outlineButton.contains(target) && !find('.outline-separator').contains(target)) {
        const hadFocus = panel.contains(document.activeElement); this.changeLayout({ outlineVisible: false }); if (hadFocus) this.outlineButton.focus();
      }
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented && this.closeTopLayer()) { event.preventDefault(); event.stopPropagation(); } };
    const resize = () => { this.previewLayout = undefined; this.renderLayout(); };
    window.addEventListener('pointerdown', outside); window.addEventListener('keydown', escape); window.addEventListener('resize', resize);
    this.cleanup.push(() => window.removeEventListener('pointerdown', outside), () => window.removeEventListener('keydown', escape), () => window.removeEventListener('resize', resize));
  }
  setInitialized(value: boolean): void { this.initialized = value; if (this.state) this.render(this.state); }
  render(state: DocumentState): void {
    this.state = state;
    const focus = document.activeElement as HTMLElement | null, groups = documentGroups(state);
    for (const entry of state.documents) {
      let row = this.rows.get(entry.id);
      if (!row) {
        const rowRoot = document.createElement('div'); rowRoot.className = 'doc-row'; rowRoot.dataset.documentId = entry.id;
        const activate = button('', () => { this.actions.activate(entry.id); this.focusDocument(entry.id); }, 'doc-activate');
        const name = new FilenameLabel(), type = document.createElement('span'); activate.append(type, name.node);
        const pin = button('', () => this.actions.pin(entry.id), 'doc-action icon-button');
        const close = button('', () => this.actions.close(entry.id), 'doc-action close-document icon-button');
        const operations = document.createElement('div'); operations.className = 'doc-actions'; operations.append(pin, close); rowRoot.append(activate, operations);
        rowRoot.addEventListener('contextmenu', event => { event.preventDefault(); this.openMenu(entry.id, activate, event.clientX, event.clientY); });
        rowRoot.addEventListener('keydown', event => {
          if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) { event.preventDefault(); const rect = activate.getBoundingClientRect(); this.openMenu(entry.id, activate, rect.left + 12, rect.bottom); }
        });
        row = { root: rowRoot, activate, name, type, pin, close }; this.rows.set(entry.id, row);
      }
      const active = entry.id === state.activeDocumentId;
      row.root.classList.toggle('active', active); row.activate.tabIndex = active ? 0 : -1;
      row.activate.setAttribute('aria-current', active ? 'page' : 'false'); row.activate.setAttribute('aria-label', `${entry.displayName}，${entry.displayPath}${entry.status === 'loading' ? '，加载中' : entry.status === 'error' ? '，需处理' : ''}`);
      row.activate.title = `${entry.displayName}\n${entry.displayPath}`; row.name.set(entry.displayName, entry.displayPath); setTypeIcon(row.type, entry.kind, entry.language);
      setButtonIcon(row.pin, entry.group === 'reading' ? 'pin' : 'unpin', (entry.group === 'reading' ? '固定 ' : '取消固定 ') + entry.displayName);
      row.pin.setAttribute('aria-pressed', String(entry.group === 'pinned')); setButtonIcon(row.close, 'remove', '从列表移除 ' + entry.displayName);
      row.root.dataset.kind = entry.kind; row.root.dataset.dirty = String(this.dirty.has(entry.id));
    }
    for (const [id, row] of this.rows) if (!state.documents.some(entry => entry.id === id)) { row.name.dispose(); row.root.remove(); this.rows.delete(id); }
    place(this.pinned, groups.pinned.map(entry => this.rows.get(entry.id)!.root)); place(this.recent, groups.reading.map(entry => this.rows.get(entry.id)!.root));
    this.pinnedSection.hidden = !this.drag.active && !groups.pinned.length;
    this.pinnedSection.querySelector<HTMLElement>('.group-empty')!.hidden = !!groups.pinned.length;
    this.recentSection.querySelector<HTMLElement>('.group-empty')!.hidden = !!groups.reading.length;
    if (focus?.isConnected && document.activeElement !== focus && this.root.contains(focus)) focus.focus({ preventScroll: true });
    const active = state.documents.find(entry => entry.id === state.activeDocumentId);
    this.headerName.set(active?.displayName ?? 'Fast File', active?.displayPath ?? ''); this.kind.hidden = !active;
    if (active) setTypeIcon(this.kind, active.kind, active.language);
    this.reloadButton.disabled = !active || !!state.pending || !this.initialized; this.outlineButton.disabled = !active;
    this.openButton.disabled = !this.initialized; for (const control of this.empty.querySelectorAll('button')) control.disabled = !this.initialized;
    this.status.textContent = !this.initialized ? '正在恢复会话…' : state.pending?.mode === 'reload' ? '正在重新加载，仍可继续阅读…' : state.pending ? '正在加载文档…' : ''; this.status.hidden = !this.status.textContent;
    this.empty.hidden = !!active; const error = active?.reloadError ?? active?.lastError;
    this.error.hidden = !!this.readerFeedback || !error; this.errorText.textContent = error ? errorMessage(error) : ''; this.rendererRoot.hidden = !active;
    this.updateFullscreen(); this.renderLayout();
    if (this.menuDocument && !state.documents.some(entry => entry.id === this.menuDocument)) this.closeMenu(false);
    if (this.outlineDocument !== state.activeDocumentId) { this.outlineDocument = state.activeDocumentId; this.outlineFocus = null; }
    this.renderOutline();
  }
  private renderLayout(): void {
    if (!this.state) return;
    const layout = this.previewLayout ?? this.state.layout;
    const active = this.state.documents.find(entry => entry.id === this.state?.activeDocumentId);
    this.effective = effectiveLayout(layout, window.innerWidth, !!active && active.viewState.kind !== 'pdf' && active.viewState.mode === 'split');
    const shell = this.root.querySelector<HTMLElement>('.app-shell')!;
    shell.style.setProperty('--sidebar-width', `${this.effective.sidebar}px`); shell.style.setProperty('--outline-width', `${this.effective.outline}px`);
    shell.classList.toggle('sidebar-hidden', !this.effective.sidebar); shell.classList.toggle('outline-hidden', !this.effective.outline); shell.classList.toggle('outline-overlay', this.effective.overlay);
    setButtonIcon(this.sidebarButton, this.effective.sidebar ? 'left' : 'right', this.effective.sidebar ? '收起侧栏' : '展开侧栏');
    this.sidebarButton.setAttribute('aria-expanded', String(!!this.effective.sidebar)); this.outlineButton.setAttribute('aria-expanded', String(layout.outlineVisible)); this.outlineButton.setAttribute('aria-pressed', String(layout.outlineVisible));
    this.sidebarSplitter.update(); this.outlineSplitter.update();
  }
  focusDocument(id: string | null): void { const target = id ? this.rows.get(id)?.activate : this.openButton; target?.focus({ preventScroll: true }); target?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
  setOutline(items: readonly OutlineItem[]): void { this.outlineItems = items; this.renderOutline(); }
  setCurrentHeading(id: string | null): void {
    this.currentHeading = id;
    const ancestors: string[] = [];
    const find = (items: readonly OutlineItem[], trail: readonly string[]): boolean => items.some(item => {
      if (item.id === id) { ancestors.push(...trail, item.id); return true; }
      return find(item.children, [...trail, item.id]);
    });
    find(this.outlineItems, []);
    const controls = [...this.outline.querySelectorAll<HTMLButtonElement>('.outline-item')];
    const visible = [...ancestors].reverse().find(candidate => controls.some(control => control.dataset.outlineId === candidate));
    for (const control of controls) {
      const current = control.dataset.outlineId === visible;
      control.classList.toggle('current-heading', current);
      if (current) control.setAttribute('aria-current', 'location'); else control.removeAttribute('aria-current');
    }
  }
  setReaderFeedback(feedback: NonNullable<AppShell['readerFeedback']>): void { this.readerFeedback = feedback; this.notice.hidden = true; this.diagnosticPanel.hidden = true; }
  setDirty(ids: Set<string>): void { this.dirty = ids; for (const [id, row] of this.rows) row.root.dataset.dirty = String(ids.has(id)); }
  setClosing(closing: boolean): void {
    for (const node of this.root.querySelectorAll<HTMLElement>('.sidebar,.workspace,.outline-panel,.sidebar-toggle-slot')) node.inert = closing;
  }
  setFullscreen(status: ReaderFullscreenStatus): void { this.fullscreenState = status; this.updateFullscreen(); }
  setLinkSource(name: string | null): void {
    this.linkBackButton.hidden = !name;
    // Position reports can arrive between pointer down/up. Keep the icon DOM
    // stable so they cannot replace the pressed child and swallow the click.
    const label = name ? `返回来源：${name}（Alt+←）` : '返回来源文件';
    this.linkBackButton.title = label; this.linkBackButton.setAttribute('aria-label', label);
  }
  private updateFullscreen(): void {
    if (!this.readerFeedback || !this.actions.fullscreen) return;
    this.fullscreenButton.disabled = !this.initialized || !this.state?.activeDocumentId;
    const active = this.fullscreenState?.actual === true || this.fullscreenState?.desired || this.fullscreenState?.active;
    this.exitFullscreenButton.hidden = !active;
    this.exitFullscreenButton.disabled = this.fullscreenState?.phase === 'exiting';
    setButtonIcon(this.fullscreenButton, active ? 'exit-fullscreen' : 'fullscreen', active ? '退出全屏预览' : '全屏预览');
    this.fullscreenButton.setAttribute('aria-pressed', String(!!active));
  }
  showNotice(message: string): void {
    if (this.readerFeedback && this.state?.activeDocumentId) { this.readerFeedback.notice(message); return; }
    this.notice.replaceChildren(); this.notice.append(document.createTextNode(message), button('关闭提示', () => { this.notice.hidden = true; }, 'text-button'));
    this.notice.hidden = false;
  }
  showError(error: ReaderError): void { this.showNotice(errorMessage(error)); }
  resetReader(): void { this.currentHeading = null; this.setOutline([]); this.commitDiagnostics(); this.notice.hidden = true; }
  commitDiagnostics(): void { this.diagnostics.clear(); this.diagnosticPanel.replaceChildren(); this.diagnosticPanel.hidden = true; }
  addDiagnostic(error: ReaderError): void {
    if (this.readerFeedback) { this.readerFeedback.diagnostic(error); return; }
    if (error.code === 'CANCELLED') return;
    if (error.scope !== 'resource') { this.showError(error); return; }
    // Adapters also emit a generic fallback after a service has reported the
    // concrete reference. Keep the concrete diagnostic once per reference.
    if (!error.detail?.resourceLabel && ['RESOURCE_FAILED', 'RESOURCE_UNAVAILABLE', 'LINK_FAILED'].includes(error.code)
      && [...this.diagnostics.values()].some(item => item.detail?.resourceLabel)) return;
    const key = error.detail?.resourceLabel ?? error.code;
    const existing = this.diagnostics.get(key);
    if (existing?.detail?.resourceReason && !error.detail?.resourceReason) return;
    this.diagnostics.set(key, error);
    const expanded = this.diagnosticPanel.open;
    const summary = document.createElement('summary'); summary.textContent = `有 ${this.diagnostics.size} 项资源未加载`;
    const list = document.createElement('ul');
    for (const item of this.diagnostics.values()) {
      const row = document.createElement('li');
      const base = item.detail?.resourceBase ? `（引用自 ${item.detail.resourceBase}）` : '';
      row.textContent = `${item.detail?.resourceLabel ?? '文档资源'}${base}：${item.detail?.resourceReason ?? errorMessage(item)}`; list.append(row);
    }
    this.diagnosticPanel.replaceChildren(summary, list); this.diagnosticPanel.hidden = false; this.diagnosticPanel.open = expanded;
  }
  /** Close one layer. Dispatching cancel lets the diagram owner restore its
   * image, node reservation and trigger focus through its existing cleanup. */
  closeTopLayer(): boolean {
    if (this.readerFeedback?.closeLayer()) return true;
    const dialog = document.querySelector<HTMLDialogElement>('dialog[open]');
    if (dialog) { dialog.dispatchEvent(new Event('cancel', { cancelable: true })); return true; }
    if (!this.menu.hidden) { this.closeMenu(); return true; }
    if (this.effective.overlay && this.state?.layout.outlineVisible) {
      this.changeLayout({ outlineVisible: false }); this.outlineButton.focus(); return true;
    }
    return false;
  }
  showExit(message: string, choices: readonly { label: string; action: () => void }[]): void {
    if (this.exitPanel.hidden) this.exitReturn = document.activeElement as HTMLElement | null;
    const dialog = document.querySelector<HTMLDialogElement>('dialog[open]');
    dialog?.dispatchEvent(new Event('cancel', { cancelable: true }));
    this.closeMenu(false);
    this.exitText.textContent = message; this.exitActions.replaceChildren(...choices.map(choice => button(choice.label, choice.action)));
    this.exitPanel.hidden = false; this.workspace.inert = true; this.sidebar.inert = true;
    this.root.querySelector<HTMLElement>('.outline-panel')!.inert = true;
    this.exitActions.querySelector('button')?.focus();
    if (!choices.length) { this.exitPanel.tabIndex = -1; this.exitPanel.focus(); }
  }
  hideExit(): void {
    this.exitPanel.hidden = true; this.workspace.inert = false; this.sidebar.inert = false;
    this.root.querySelector<HTMLElement>('.outline-panel')!.inert = false;
    if (this.exitReturn?.isConnected) this.exitReturn.focus({ preventScroll: true });
  }

  dispose(): void { for (const cleanup of this.cleanup.splice(0)) cleanup(); this.closeMenu(false); this.drag.dispose(); this.sidebarSplitter.dispose(); this.outlineSplitter.dispose(); this.headerName.dispose(); for (const row of this.rows.values()) row.name.dispose(); }

  private openMenu(id: string, trigger: HTMLElement, x: number, y: number): void {
    const entry = this.state?.documents.find(document => document.id === id); if (!entry || !this.state) return;
    this.menuDocument = id; this.menuReturn = trigger;
    const group = entry.group === 'pinned' ? this.state.order.pinnedIds : this.state.order.readingIds;
    const index = group.indexOf(id);
    const move = (beforeId: string | null) => { this.closeMenu(); this.actions.move({ documentId: id, targetGroup: entry.group, beforeId }); this.focusDocument(id); };
    const up = button('上移', () => move(group[index - 1])); up.disabled = index <= 0;
    const down = button('下移', () => move(group[index + 2] ?? null)); down.disabled = index >= group.length - 1;
    const pin = button(entry.group === 'reading' ? '移至固定阅读' : '移至阅读列表', () => { this.closeMenu(); this.actions.pin(id); this.focusDocument(id); });
    const close = button('从列表移除', () => { this.closeMenu(); this.actions.close(id); });
    const controls = [up, down, pin, close];
    for (const item of controls) item.setAttribute('role', 'menuitem');
    this.menu.replaceChildren(...controls); this.menu.hidden = false;
    this.menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - this.menu.offsetWidth - 4))}px`;
    this.menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - this.menu.offsetHeight - 4))}px`;
    this.menu.onkeydown = event => {
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault(); const enabled = controls.filter(control => !control.disabled), index = enabled.indexOf(document.activeElement as HTMLButtonElement);
        enabled[event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length]?.focus();
      } else if (event.key === 'Tab') this.closeMenu();
    };
    controls.find(control => !control.disabled)?.focus();
  }
  private closeMenu(restore = true): void {
    if (this.menu.hidden) return;
    this.menu.hidden = true; this.menuDocument = null;
    if (restore && this.menuReturn?.isConnected) this.menuReturn.focus({ preventScroll: true });
  }

  private changeLayout(patch: Partial<LayoutState>): void {
    if (this.state) this.actions.layout({ ...this.state.layout, ...patch });
  }
  private renderOutline(): void {
    const entry = this.state?.documents.find(document => document.id === this.state?.activeDocumentId);
    const collapsed = entry?.collapsedOutlineIds ?? new Set<string>();
    const focus = document.activeElement as HTMLElement | null;
    const focusId = this.outline.contains(focus) ? focus?.dataset.outlineId : null;
    this.outline.replaceChildren();
    if (!this.outlineItems.length) {
      const empty = document.createElement('p'); empty.className = 'outline-empty';
      empty.textContent = !entry ? '打开文档后查看大纲' : entry.kind === 'pdf' ? '此 PDF 未提供大纲' : '未找到标题';
      this.outline.append(empty); return;
    }
    const tree = document.createElement('div'); tree.setAttribute('role', 'tree');
    tree.setAttribute('aria-label', '文档大纲');
    const controls = new Map<string, HTMLElement>();
    const parents = new Map<string, string | null>();
    const itemsById = new Map<string, OutlineItem>();
    const setFocus = (id: string) => {
      this.outlineFocus = id;
      for (const [key, node] of controls) node.tabIndex = key === id ? 0 : -1;
      controls.get(id)?.focus({ preventScroll: true });
    };
    const add = (items: readonly OutlineItem[], parent: HTMLElement, depth: number, parentId: string | null) => {
      for (const item of items) {
        const node = document.createElement('div'); node.setAttribute('role', 'none');
        const toggle = () => {
          const ids = new Set(collapsed); if (ids.has(item.id)) ids.delete(item.id); else ids.add(item.id);
          this.actions.collapse(ids);
        };
        const control = button(item.label,
          () => { if (item.target) this.actions.navigate(item.target); }, 'outline-item');
        control.dataset.outlineId = item.id; control.title = item.target ? item.label : item.label + '（无有效目标）';
        control.setAttribute('role', 'treeitem'); control.setAttribute('aria-level', String(depth));
        if (!item.target) control.setAttribute('aria-disabled', 'true');
        control.tabIndex = -1; controls.set(item.id, control); parents.set(item.id, parentId); itemsById.set(item.id, item);
        control.addEventListener('focus', () => { this.outlineFocus = item.id; for (const [id, row] of controls) row.tabIndex = id === item.id ? 0 : -1; });
        control.style.paddingInlineStart = String(10 + (depth - 1) * 14) + 'px';
        if (item.children.length) {
          control.setAttribute('aria-expanded', String(!collapsed.has(item.id)));
          const fold = button(collapsed.has(item.id) ? '▸' : '▾', () => { this.outlineFocus = item.id; toggle(); }, 'outline-fold');
          fold.dataset.outlineId = item.id;
          fold.tabIndex = -1; fold.setAttribute('aria-label', `${collapsed.has(item.id) ? '展开' : '折叠'} ${item.label}`); node.append(fold);
        }
        node.append(control);
        parent.append(node);
        if (item.children.length && !collapsed.has(item.id)) {
          const children = document.createElement('div'); children.setAttribute('role', 'group'); node.append(children); add(item.children, children, depth + 1, item.id);
        }
      }
    };
    add(this.outlineItems, tree, 1, null);
    tree.addEventListener('keydown', event => {
      const id = (document.activeElement as HTMLElement | null)?.dataset.outlineId;
      const item = id ? itemsById.get(id) : undefined; if (!item || !id) return;
      const ids = [...controls.keys()], index = ids.indexOf(id);
      if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        setFocus(ids[event.key === 'Home' ? 0 : event.key === 'End' ? ids.length - 1 : Math.max(0, Math.min(ids.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))]);
      } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault();
        if (event.key === 'ArrowRight') {
          if (item.children.length && collapsed.has(id)) { const ids = new Set(collapsed); ids.delete(id); this.actions.collapse(ids); }
          else if (item.children[0]) setFocus(item.children[0].id);
        } else if (item.children.length && !collapsed.has(id)) { const ids = new Set(collapsed); ids.add(id); this.actions.collapse(ids); }
        else { const parent = parents.get(id); if (parent) setFocus(parent); }
      }
    });
    this.outline.append(tree);
    this.setCurrentHeading(this.currentHeading);
    const nextFocus = focusId && controls.has(focusId) ? focusId : this.outlineFocus && controls.has(this.outlineFocus) ? this.outlineFocus : controls.keys().next().value;
    if (nextFocus) { this.outlineFocus = nextFocus; controls.get(nextFocus)!.tabIndex = 0; if (focusId) setFocus(nextFocus); }
  }
}
