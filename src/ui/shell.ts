import { documentGroups, type DocumentState } from '../app/document-store';
import type { LayoutState } from '../domain/document';
import type { ReaderError } from '../domain/errors';
import type { OutlineItem, OutlineTarget } from '../domain/outline';
import { documentPathLabels } from './document-labels';
import { errorMessage } from './messages';

export interface ShellActions {
  open(): void;
  activate(id: string): void;
  pin(id: string): void;
  close(id: string): void;
  reload(): void;
  reselect(): void;
  layout(layout: LayoutState): void;
  navigate(target: OutlineTarget): void;
  collapse(ids: ReadonlySet<string>): void;
}

function button(label: string, action: () => void, className = ''): HTMLButtonElement {
  const node = document.createElement('button');
  node.type = 'button'; node.textContent = label; node.className = className;
  node.addEventListener('click', action);
  return node;
}
function place(parent: HTMLElement, children: readonly HTMLElement[]): void {
  const keep = new Set(children);
  for (const child of [...parent.children]) if (!keep.has(child as HTMLElement)) child.remove();
  children.forEach((child, index) => {
    if (parent.children[index] !== child) parent.insertBefore(child, parent.children[index] ?? null);
  });
}
interface Row { root: HTMLElement; activate: HTMLButtonElement; pin: HTMLButtonElement; close: HTMLButtonElement; name: HTMLElement; path: HTMLElement; status: HTMLElement }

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
  private readonly filename: HTMLElement;
  private readonly kind: HTMLElement;
  private readonly status: HTMLElement;
  private readonly openButton: HTMLButtonElement;
  private readonly reloadButton: HTMLButtonElement;
  private readonly sidebarButton: HTMLButtonElement;
  private readonly outlineButton: HTMLButtonElement;
  private readonly empty: HTMLElement;
  private readonly error: HTMLElement;
  private readonly errorText: HTMLElement;
  private readonly outline: HTMLElement;
  private readonly notice: HTMLElement;
  private readonly exitPanel: HTMLElement;
  private readonly exitText: HTMLElement;
  private readonly exitActions: HTMLElement;
  private readonly workspace: HTMLElement;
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

  constructor(private readonly root: HTMLElement, private readonly actions: ShellActions) {
    root.innerHTML = '<div class="app-shell"><aside class="sidebar" aria-label="打开的文档"><div class="brand">Fast File<span>本地阅读</span></div><div class="open-slot"></div><div class="document-list"><section class="pinned"><h2>固定</h2><div></div></section><section class="recent"><h2>最近打开</h2><div></div></section></div><p class="sidebar-foot">PDF · Markdown · HTML</p></aside><main class="workspace"><header class="toolbar"><div class="toolbar-start"></div><div class="document-title"><h1></h1><span></span></div><div class="toolbar-end"></div></header><div class="notice" role="status" hidden></div><div class="document-error" role="alert" hidden><p></p><div></div></div><div class="load-status" role="status"></div><section class="reader-area"><div class="renderer-mount"></div><div class="empty-state"><div class="empty-mark" aria-hidden="true">▤</div><h2>从一份文档开始</h2><p>打开本地 PDF、Markdown 或 HTML。<br>也可以将多个文件拖到窗口中。</p><div></div></div></section></main><aside class="outline-panel" aria-label="文档大纲"><header><h2>文档大纲</h2></header><div class="outline-tree"></div></aside><div class="exit-panel" role="dialog" aria-modal="true" aria-labelledby="exit-title" hidden><div><h2 id="exit-title">正在保存会话</h2><p></p><div class="exit-actions"></div></div></div></div>';
    const find = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
    this.workspace = find('.workspace'); this.sidebar = find('.sidebar');
    this.pinnedSection = find('.pinned'); this.recentSection = find('.recent');
    this.pinned = find('.pinned > div'); this.recent = find('.recent > div');
    this.filename = find('.document-title h1'); this.kind = find('.document-title span');
    this.status = find('.load-status'); this.rendererRoot = find('.renderer-mount');
    this.empty = find('.empty-state'); this.error = find('.document-error'); this.errorText = find('.document-error p');
    this.outline = find('.outline-tree'); this.notice = find('.notice');
    this.exitPanel = find('.exit-panel'); this.exitText = find('.exit-panel p'); this.exitActions = find('.exit-actions');
    this.diagnosticPanel = document.createElement('details'); this.diagnosticPanel.className = 'resource-diagnostics'; this.diagnosticPanel.hidden = true;
    this.workspace.insertBefore(this.diagnosticPanel, this.error);
    this.menu = document.createElement('div'); this.menu.className = 'document-menu'; this.menu.setAttribute('role', 'menu'); this.menu.hidden = true;
    root.append(this.menu);
    this.openButton = button('打开文件', actions.open, 'open-primary');
    find('.open-slot').append(this.openButton);
    find('.empty-state > div:last-child').append(button('打开文件', actions.open, 'open-primary'));
    this.sidebarButton = button('收起侧栏', () => this.changeLayout({ sidebarVisible: !this.state?.layout.sidebarVisible }), 'toolbar-button');
    this.outlineButton = button('大纲', () => this.changeLayout({ outlineVisible: !this.state?.layout.outlineVisible }), 'toolbar-button');
    this.reloadButton = button('重新加载', actions.reload, 'toolbar-button');
    find('.toolbar-start').append(this.sidebarButton);
    find('.toolbar-end').append(this.reloadButton, this.outlineButton);
    find('.outline-panel header').append(button('关闭大纲', () => this.changeLayout({ outlineVisible: false }), 'text-button'));
    find('.document-error > div').append(button('重试', actions.reload), button('重新选择文件', actions.reselect), button('关闭文档', () => {
      if (this.state?.activeDocumentId) actions.close(this.state.activeDocumentId);
    }));
    this.sidebar.addEventListener('keydown', event => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      const buttons = [...this.sidebar.querySelectorAll<HTMLButtonElement>('.doc-activate')];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (index < 0) return;
      event.preventDefault();
      buttons[Math.max(0, Math.min(buttons.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus();
    });
    this.exitPanel.addEventListener('keydown', event => {
      if (event.key !== 'Tab') return;
      const controls = [...this.exitActions.querySelectorAll<HTMLButtonElement>('button')];
      if (!controls.length) { event.preventDefault(); return; }
      const index = controls.indexOf(document.activeElement as HTMLButtonElement);
      if ((event.shiftKey && index <= 0) || (!event.shiftKey && index === controls.length - 1)) {
        event.preventDefault(); controls[event.shiftKey ? controls.length - 1 : 0].focus();
      }
    });
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!this.menu.hidden && !this.menu.contains(target)) this.closeMenu(false);
      const panel = find('.outline-panel');
      if (window.innerWidth < 1100 && this.state?.layout.outlineVisible && !panel.contains(target) && !this.outlineButton.contains(target)) {
        const hadFocus = panel.contains(document.activeElement);
        this.changeLayout({ outlineVisible: false });
        if (hadFocus) this.outlineButton.focus();
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (this.closeTopLayer()) { event.preventDefault(); event.stopPropagation(); }
    };
    window.addEventListener('pointerdown', outside); window.addEventListener('keydown', escape);
    this.cleanup.push(() => window.removeEventListener('pointerdown', outside), () => window.removeEventListener('keydown', escape));
  }

  setInitialized(value: boolean): void { this.initialized = value; if (this.state) this.render(this.state); }

  render(state: DocumentState): void {
    this.state = state;
    const focus = document.activeElement as HTMLElement | null;
    const groups = documentGroups(state), labels = documentPathLabels(state.documents);
    for (const document of state.documents) {
      let row = this.rows.get(document.id);
      if (!row) {
        const rowRoot = window.document.createElement('div'); rowRoot.className = 'doc-row'; rowRoot.dataset.documentId = document.id;
        const activate = button('', () => this.actions.activate(document.id), 'doc-activate');
        const name = window.document.createElement('span'), path = window.document.createElement('small'), status = window.document.createElement('small');
        name.className = 'doc-name'; path.className = 'doc-path'; status.className = 'doc-status';
        activate.append(name, path, status);
        const pin = button('固定', () => this.actions.pin(document.id), 'doc-action');
        const close = button('×', () => this.actions.close(document.id), 'doc-action close-document');
        close.setAttribute('aria-label', '关闭 ' + document.displayName);
        rowRoot.append(activate, pin, close);
        rowRoot.addEventListener('contextmenu', event => {
          event.preventDefault(); this.openMenu(document.id, activate, event.clientX, event.clientY);
        });
        rowRoot.addEventListener('keydown', event => {
          if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) {
            event.preventDefault(); const rect = activate.getBoundingClientRect();
            this.openMenu(document.id, activate, rect.left + 12, rect.bottom);
          }
        });
        row = { root: rowRoot, activate, name, path, status, pin, close };
        this.rows.set(document.id, row);
      }
      const active = document.id === state.activeDocumentId;
      row.root.classList.toggle('active', active);
      row.activate.setAttribute('aria-current', active ? 'page' : 'false');
      row.activate.title = document.displayPath; row.name.textContent = document.displayName;
      row.path.textContent = labels.get(document.id) ?? ''; row.path.hidden = !labels.has(document.id);
      row.status.textContent = document.status === 'loading' ? '加载中' : document.status === 'error' ? '需处理' : active ? '当前文档' : '';
      row.pin.textContent = document.pinnedAt === null ? '固定' : '已固定';
      row.pin.setAttribute('aria-label', (document.pinnedAt === null ? '固定 ' : '取消固定 ') + document.displayName);
      row.pin.setAttribute('aria-pressed', String(document.pinnedAt !== null));
      row.root.dataset.kind = document.kind;
      row.close.setAttribute('aria-label', '关闭 ' + document.displayName);
    }
    for (const [id, row] of this.rows) if (!state.documents.some(document => document.id === id)) { row.root.remove(); this.rows.delete(id); }
    place(this.pinned, groups.pinned.map(document => this.rows.get(document.id)!.root));
    place(this.recent, groups.recent.map(document => this.rows.get(document.id)!.root));
    this.pinnedSection.hidden = !groups.pinned.length; this.recentSection.hidden = !groups.recent.length;
    if (focus?.isConnected && document.activeElement !== focus && this.root.contains(focus)) focus.focus({ preventScroll: true });
    const active = state.documents.find(document => document.id === state.activeDocumentId);
    this.filename.textContent = active?.displayName ?? 'Fast File'; this.filename.title = active?.displayPath ?? '';
    this.kind.textContent = active ? { markdown: 'Markdown', pdf: 'PDF', html: 'HTML' }[active.kind] : '本地文档阅读器';
    this.reloadButton.disabled = !active || !!state.pending || !this.initialized;
    this.openButton.disabled = !this.initialized;
    for (const control of this.empty.querySelectorAll('button')) control.disabled = !this.initialized;
    this.status.textContent = !this.initialized ? '正在恢复会话…' : state.pending?.mode === 'reload' ? '正在重新加载，仍可继续阅读…' : state.pending ? '正在加载文档…' : '';
    this.status.hidden = !this.status.textContent;
    this.empty.hidden = !!active;
    const error = active?.reloadError ?? active?.lastError;
    this.error.hidden = !error; this.errorText.textContent = error ? errorMessage(error) : '';
    this.rendererRoot.hidden = !active;
    const width = window.innerWidth;
    const sidebarVisible = state.layout.sidebarVisible && width - 228 - (state.layout.outlineVisible && width >= 1100 ? 216 : 0) >= 528;
    this.root.querySelector('.app-shell')!.classList.toggle('sidebar-hidden', !sidebarVisible);
    this.root.querySelector('.app-shell')!.classList.toggle('outline-hidden', !state.layout.outlineVisible);
    this.sidebarButton.textContent = sidebarVisible ? '收起侧栏' : '展开侧栏';
    this.sidebarButton.setAttribute('aria-expanded', String(sidebarVisible));
    this.outlineButton.setAttribute('aria-expanded', String(state.layout.outlineVisible));
    if (this.menuDocument && !state.documents.some(document => document.id === this.menuDocument)) this.closeMenu(false);
    if (this.outlineDocument !== state.activeDocumentId) {
      this.outlineDocument = state.activeDocumentId; this.outlineFocus = null;
    }
    this.renderOutline();
  }

  focusDocument(id: string | null): void { (id ? this.rows.get(id)?.activate : this.openButton)?.focus({ preventScroll: true }); }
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
  showNotice(message: string): void {
    this.notice.replaceChildren(); this.notice.append(document.createTextNode(message), button('关闭提示', () => { this.notice.hidden = true; }, 'text-button'));
    this.notice.hidden = false;
  }
  showError(error: ReaderError): void { this.showNotice(errorMessage(error)); }
  resetReader(): void { this.currentHeading = null; this.setOutline([]); this.commitDiagnostics(); this.notice.hidden = true; }
  commitDiagnostics(): void { this.diagnostics.clear(); this.diagnosticPanel.replaceChildren(); this.diagnosticPanel.hidden = true; }
  addDiagnostic(error: ReaderError): void {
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
    const dialog = document.querySelector<HTMLDialogElement>('dialog[open]');
    if (dialog) { dialog.dispatchEvent(new Event('cancel', { cancelable: true })); return true; }
    if (!this.menu.hidden) { this.closeMenu(); return true; }
    if (window.innerWidth < 1100 && this.state?.layout.outlineVisible) {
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

  dispose(): void { for (const cleanup of this.cleanup.splice(0)) cleanup(); this.closeMenu(false); }

  private openMenu(id: string, trigger: HTMLElement, x: number, y: number): void {
    const entry = this.state?.documents.find(document => document.id === id); if (!entry) return;
    this.menuDocument = id; this.menuReturn = trigger;
    const pin = button(entry.pinnedAt === null ? '固定' : '取消固定', () => { this.closeMenu(); this.actions.pin(id); });
    const close = button('关闭', () => { this.closeMenu(); this.actions.close(id); });
    for (const item of [pin, close]) item.setAttribute('role', 'menuitem');
    this.menu.replaceChildren(pin, close); this.menu.hidden = false;
    this.menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - this.menu.offsetWidth - 4))}px`;
    this.menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - this.menu.offsetHeight - 4))}px`;
    this.menu.onkeydown = event => {
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault(); const controls = [pin, close], index = controls.indexOf(document.activeElement as HTMLButtonElement);
        controls[event.key === 'Home' ? 0 : event.key === 'End' ? 1 : (index + 1) % 2].focus();
      } else if (event.key === 'Tab') this.closeMenu();
    };
    pin.focus();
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
