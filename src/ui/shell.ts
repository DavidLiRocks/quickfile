import { invoke } from '@tauri-apps/api/core';
import { appI18n, uiText, displayMessage, type MessageRef } from '../i18n/app';
import { chromeLabel, refreshChrome } from '../i18n/dom';
import { documentEntry, type DocumentAction, type DocumentState } from '../app/document-store';
import type { SidebarMenu, SidebarSearch } from './sidebar-search';
import type { ListSearchRun } from '../app/reading-list-search';
import type { DocumentEntry, LayoutState } from '../domain/document';
import type { MountedShare } from '../share/mount';
import type { ReaderError } from '../domain/errors';
import type { OutlineItem, OutlineTarget } from '../domain/outline';
import type { ReaderFullscreenStatus } from '../app/fullscreen-coordinator';
import { isNative } from '../native/client';
import { preventWebViewMenu } from '../shared/context-menu';
import { ViewMenu, type PanelCommand } from './view-menu';
import { errorMessage, errorMessageRef } from './messages';
import { FilenameLabel } from './filename-label';
import { TitlePath } from './title-path';
import { setButtonIcon, setTypeIcon } from './icons';
import { effectiveLayout, WidthSplitter, type EffectiveLayout } from './layout';
import { SidebarDrag, type MoveTarget } from './sidebar-drag';
import { SidebarListModel, SIDEBAR_ROW_HEIGHT } from './sidebar-list-model';
import { OutlineController } from './outline-controller';
import type { OutlineTreeView, OutlineLabels } from './outline-tree-view';
import brandMark from '../assets/brand/mark-64.png';
import emptyBrandMark from '../assets/brand/mark-192.png';

export interface ShellActions {
  open(): void;
  listSearch?: () => Promise<ListSearchRun>;
  activate(id: string): void; adjacent(direction: 'previous' | 'next'): void;
  move(target: MoveTarget): void; pin(id: string): void; close(id: string): void;
  reload(): void; reselect(keepSourcePosition?: boolean): void; fullscreen?(): void; layout(layout: LayoutState): void;
  navigateFile?(direction: -1 | 1): void;
  backToSource?(): void; exitFullscreen?(): void; reveal?(): void;
  navigate(target: OutlineTarget): void; collapse(ids: ReadonlySet<string>): void;
}
function button(label: string, action: () => void, className = ''): HTMLButtonElement {
  const node = document.createElement('button'); node.type = 'button'; node.textContent = label; node.className = className;
  node.addEventListener('click', action); chromeLabel(node, label); return node;
}

function place(parent: HTMLElement, children: readonly HTMLElement[]): void {
  const keep = new Set(children);
  for (const child of [...parent.children]) if (!keep.has(child as HTMLElement)) child.remove();
  children.forEach((child, index) => { if (parent.children[index] !== child) parent.insertBefore(child, parent.children[index] ?? null); });
}
function revealLabel(): string {
  return uiText(isNative() && navigator.platform.startsWith('Win') ? 'toolbar.revealExplorer' : 'toolbar.reveal');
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
  private readonly headerName: TitlePath;
  private readonly saveStatus = document.createElement('span');
  private saved?: { id: string; timer: number };
  private homeDirectory = '';
  private readonly kind: HTMLElement;
  private readonly status: HTMLElement;
  private readonly searchInput: HTMLInputElement;
  private search?: SidebarSearch;
  private loadSearch?: Promise<SidebarSearch>;
  private readonly emptyOpenButton: HTMLButtonElement;
  private reloadMenuEnabled?: boolean;
  private readonly revealButton: HTMLButtonElement;
  private readonly sidebarButton: HTMLButtonElement;
  private readonly panelMenu = new ViewMenu<PanelCommand>();
  private readonly outlineButton: HTMLButtonElement;
  private readonly fullscreenButton: HTMLButtonElement;
  private readonly exitFullscreenButton: HTMLButtonElement;
  private readonly toolbar: HTMLElement;
  private readerControls?: HTMLElement;
  private readonly linkBackButton: HTMLButtonElement;
  private readonly forwardButton?: HTMLButtonElement;
  private navigationNames: [string?, string?] = [];
  private readonly empty: HTMLElement;
  private readonly missingFile: HTMLElement;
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
  private outlineDismissed = false;
  private readonly outlineControllers = new Map<string, OutlineController>();
  private treeView?: OutlineTreeView;
  private loadingTree = false;
  private treeDocument: string | null = null;
  private currentHeading: string | null = null;
  private readonly listModel = new SidebarListModel();
  private readonly list: HTMLElement;
  private listFrame = 0;
  private actionFocus?: { id: string; control: HTMLElement };
  private focusFrame = 0;
  private readonly diagnostics = new Map<string, ReaderError>();
  private readonly diagnosticPanel: HTMLDetailsElement;
  private menu?: SidebarMenu;
  private openingMenu?: { offset: number };
  private exitReturn: HTMLElement | null = null;
  private readonly cleanup: Array<() => void> = [];
  private share?: MountedShare;
  private readerFeedback?: { notice(message: string | MessageRef): void; diagnostic(error: ReaderError): void; closeLayer(): boolean };
  private dirty = new Set<string>();
  private fullscreenState?: ReaderFullscreenStatus;
  private linkSource: string | null = null;
  private noticeMessage?: string | MessageRef;
  private exitMessage?: string | MessageRef;
  private exitChoices: readonly { label: string | MessageRef; action: () => void }[] = [];
  private refreshLabels(): void {
    this.root.dir = appI18n.snapshot().direction;
    const text = (selector: string, key: Parameters<typeof uiText>[0]) => { const node = this.root.querySelector(selector); if (node) node.textContent = uiText(key); };
    const label = (selector: string, key: Parameters<typeof uiText>[0]) => this.root.querySelector(selector)?.setAttribute('aria-label', uiText(key));
    label('.sidebar', 'sidebar.label'); text('.pinned h2', 'sidebar.pinned'); text('.recent h2', 'sidebar.reading');
    text('.pinned .group-empty', 'sidebar.pinnedEmpty'); text('.recent .group-empty', 'sidebar.empty');
    text('.empty-state h2', 'home.title'); text('.empty-state p', 'home.hint');
    text('.missing-file-state h2', 'reader.missingFileTitle'); text('.missing-file-state p', 'reader.missingFileHint');
    label('.outline-panel', 'outline.title');
    label('.sidebar-separator', 'sidebar.resize'); label('.outline-separator', 'outline.resize'); text('#exit-title', 'exit.title');
    refreshChrome(this.root);
    if (this.forwardButton) this.setFileNavigation(...this.navigationNames);
    else this.setLinkSource(this.linkSource);
    this.searchInput.setAttribute('aria-label', this.searchInput.placeholder = uiText('sidebar.search'));
    this.search?.labels();
    setButtonIcon(this.revealButton, 'reveal', revealLabel());
    setButtonIcon(this.outlineButton, 'outline', uiText('outline.title')); setButtonIcon(this.exitFullscreenButton, 'exit-fullscreen', uiText('toolbar.exitFullscreen'));
    if (this.state) this.render(this.state);
    if (!this.notice.hidden && this.noticeMessage && typeof this.noticeMessage !== 'string') this.showNotice(this.noticeMessage);
    if (this.exitMessage) this.exitText.textContent = displayMessage(this.exitMessage);
    [...this.exitActions.querySelectorAll('button')].forEach((button, index) => { const choice = this.exitChoices[index]; if (choice) button.textContent = displayMessage(choice.label); });
    if (this.diagnostics.size) { const item = [...this.diagnostics.values()].at(-1)!; this.diagnostics.delete(item.detail?.resourceLabel ?? item.code); this.addDiagnostic(item); }
    this.treeView?.setLabels(this.outlineLabels());
  }
  private outlineLabels(): OutlineLabels {
    return this.treeOptions.labels ?? { tree: uiText('outline.title'), untitled: uiText('outline.untitled'), empty: documentEntry(this.state!, this.treeDocument)?.kind === 'pdf' ? uiText('outline.pdfEmpty') : uiText('outline.empty'),
      expand: title => uiText('outline.expand', { title }), collapse: title => uiText('outline.collapse', { title }), unavailable: title => uiText('outline.unavailable', { title }) };
  }

  constructor(private readonly root: HTMLElement, private readonly actions: ShellActions, private readonly treeOptions: { labels?: OutlineLabels; direction?: () => 'ltr' | 'rtl' } = {}) {
    root.innerHTML = '<div class="app-shell"><aside class="sidebar"><div class="brand">QuickFile</div><div class="list-search-slot"><input role="searchbox" maxlength="1024" autocomplete="off" spellcheck="false"></div><div class="document-list"><section class="pinned" data-reading-group="pinned"><h2></h2><div></div><p class="group-empty"></p></section><section class="recent" data-reading-group="reading"><h2></h2><div></div><p class="group-empty"></p></section></div></aside><main class="workspace"><header class="toolbar"><div class="document-title"><span class="header-type"></span><h1></h1></div><div class="toolbar-end"></div></header><div class="notice" role="status" hidden></div><div class="document-error" role="alert" hidden><p></p><div></div></div><div class="load-status" role="status"></div><section class="reader-area"><div class="renderer-mount"></div><div class="empty-state"><div class="empty-mark" aria-hidden="true"></div><h2></h2><p></p><div></div></div><div class="missing-file-state" hidden><div role="status"><h2></h2><p></p></div><div class="missing-file-actions"></div></div></section></main><aside class="outline-panel"><div class="outline-tree"></div></aside><div class="sidebar-separator"></div><div class="sidebar-toggle-slot"></div><div class="outline-separator"></div><div class="exit-panel" role="dialog" aria-modal="true" aria-labelledby="exit-title" hidden><div><h2 id="exit-title"></h2><p></p><div class="exit-actions"></div></div></div></div>';
    const find = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
    const brandImage = (source: string, size: number) => {
      const image = document.createElement('img'); image.src = source; image.alt = ''; image.draggable = false;
      image.width = size; image.height = size; image.decoding = 'async'; return image;
    };
    root.addEventListener('contextmenu', preventWebViewMenu);
    this.cleanup.push(() => root.removeEventListener('contextmenu', preventWebViewMenu));
    this.toolbar = find('.toolbar');
    if (actions.navigateFile) {
      const shell = find('.app-shell');
      shell.classList.add('macos-titlebar');
      shell.style.setProperty('--frame-inset', `${this.frameInset}px`);
      shell.prepend(this.toolbar);
      this.toolbar.setAttribute('data-tauri-drag-region', '');
      find('.brand').remove();
      find('.sidebar-toggle-slot').remove();
    } else find('.brand').prepend(brandImage(brandMark, 24));
    find('.empty-mark').replaceChildren(brandImage(emptyBrandMark, 80));
    this.workspace = find('.workspace'); this.sidebar = find('.sidebar'); this.sidebar.tabIndex = 0;
    this.pinnedSection = find('.pinned'); this.recentSection = find('.recent'); this.pinned = find('.pinned > div'); this.recent = find('.recent > div');
    this.kind = find('.header-type');
    const title = find('.document-title');
    this.saveStatus.className = 'save-status';
    this.saveStatus.setAttribute('role', 'status');
    this.saveStatus.hidden = true;
    title.append(this.saveStatus);
    this.cleanup.push(() => clearTimeout(this.saved?.timer));
    this.headerName = new TitlePath(title, this.kind, this.saveStatus);
    find('.document-title h1').append(this.headerName.node);
    this.status = find('.load-status'); this.rendererRoot = find('.renderer-mount'); this.empty = find('.empty-state');
    this.missingFile = find('.missing-file-state');
    this.error = find('.document-error'); this.errorText = find('.document-error p'); this.outline = find('.outline-tree'); this.notice = find('.notice');
    this.exitPanel = find('.exit-panel'); this.exitText = find('.exit-panel p'); this.exitActions = find('.exit-actions');
    this.diagnosticPanel = document.createElement('details'); this.diagnosticPanel.className = 'resource-diagnostics'; this.diagnosticPanel.hidden = true;
    this.workspace.insertBefore(this.diagnosticPanel, this.error);
    this.searchInput = find('.list-search-slot input');
    find('.list-search-slot').hidden = !actions.listSearch;
    if (actions.listSearch) {
      this.searchInput.setAttribute('aria-keyshortcuts', 'Meta+K');
      const shortcut = document.createElement('kbd');
      shortcut.textContent = '⌘K';
      shortcut.dir = 'ltr';
      shortcut.setAttribute('aria-hidden', 'true');
      this.searchInput.after(shortcut);
    }
    for (const type of ['focus', 'compositionstart', 'compositionend', 'input']) {
      this.searchInput.addEventListener(type, event => {
        if (!this.search) void this.startSearch().then(search => search.inputEvent(event)).catch(() => {});
      });
    }
    this.emptyOpenButton = button(uiText("common.open"), actions.open, 'open-primary');
    find('.empty-state > div:last-child').append(this.emptyOpenButton);
    this.sidebarButton = button('', () => this.changeLayout({ sidebarVisible: !this.effective.sidebar, sidebarAutoExpand: false }), 'sidebar-toggle icon-button');
    this.outlineButton = button('', () => {
      this.outlineDismissed = false;
      this.changeLayout({ outlineVisible: !this.effective.outline, outlineAuto: false });
    }, 'toolbar-button icon-button outline-toggle');
    this.revealButton = button('', () => this.actions.reveal?.(), 'toolbar-button icon-button');
    setButtonIcon(this.revealButton, 'reveal', revealLabel());
    this.fullscreenButton = button('', () => this.actions.fullscreen?.(), 'toolbar-button icon-button fullscreen-toggle'); this.fullscreenButton.disabled = true;
    const navigate = actions.navigateFile;
    if (navigate) {
      const controls = document.createElement('div');
      controls.className = 'titlebar-controls';
      this.linkBackButton = button('', () => navigate(-1), 'file-back icon-button');
      this.forwardButton = button('', () => navigate(1), 'file-forward icon-button');
      setButtonIcon(this.linkBackButton, 'left', uiText('toolbar.fileBack'));
      setButtonIcon(this.forwardButton, 'right', uiText('toolbar.fileForward'));
      controls.append(this.sidebarButton, this.linkBackButton, this.forwardButton);
      this.toolbar.prepend(controls);
    } else {
      find('.sidebar-toggle-slot').append(this.sidebarButton);
      this.linkBackButton = button('', () => this.actions.backToSource?.(), 'link-back icon-button');
      this.linkBackButton.hidden = true;
      setButtonIcon(this.linkBackButton, 'left', uiText('toolbar.back'));
      this.toolbar.prepend(this.linkBackButton);
    }
    this.exitFullscreenButton = button('', () => this.actions.exitFullscreen?.(), 'reader-fullscreen-exit icon-button'); this.exitFullscreenButton.hidden = true;
    setButtonIcon(this.exitFullscreenButton, 'exit-fullscreen', uiText("toolbar.exitFullscreen")); find('.app-shell').append(this.exitFullscreenButton);
    setButtonIcon(this.outlineButton, 'outline', uiText("outline.title"));
    setButtonIcon(this.fullscreenButton, 'fullscreen', uiText("toolbar.fullscreen"));
    find('.toolbar-end').append(this.revealButton, this.outlineButton, this.fullscreenButton);
    const removeActive = () => {
      if (this.state?.activeDocumentId) actions.close(this.state.activeDocumentId);
    };
    find('.document-error > div').append(button(uiText('common.retry'), actions.reload),
      button(uiText('common.reselect'), () => actions.reselect()), button(uiText('common.remove'), removeActive));
    find('.missing-file-actions').append(button(uiText('reader.closeFile'), removeActive),
      button(uiText('reader.reopenFile'), () => actions.reselect(true)), button(uiText('common.reload'), actions.reload));
    const list = this.list = find('.document-list'); list.classList.add('windowed-list');
    list.style.setProperty('--sidebar-row-height', `${SIDEBAR_ROW_HEIGHT}px`);
    this.drag = new SidebarDrag(list, target => this.actions.move(target), dragging => {
      find('.app-shell').classList.toggle('list-dragging', dragging); this.renderRows();
    }, { model: this.listModel, enabled: () => !this.search?.view, refresh: () => this.renderRows(), fallbackFocus: () => this.sidebar.focus({ preventScroll: true }) });
    const scroll = () => { if (!this.listFrame) this.listFrame = requestAnimationFrame(() => { this.listFrame = 0; this.renderRows(); }); };
    list.addEventListener('scroll', scroll); const listObserver = new ResizeObserver(scroll); listObserver.observe(list);
    this.cleanup.push(() => { list.removeEventListener('scroll', scroll); listObserver.disconnect(); cancelAnimationFrame(this.listFrame); });
    this.sidebar.addEventListener('click', event => {
      const target = event.target as Element;
      if (target.closest('button,a,input,textarea,select,[contenteditable],[role=separator],[role=menu],[role=dialog]') || this.drag.active || document.documentElement.classList.contains('qf-interacting')) return;
      const selection = document.getSelection(); if (selection && !selection.isCollapsed) return;
      this.sidebar.focus({ preventScroll: true });
    });
    const splitter = (side: 'sidebar' | 'outline') => new WidthSplitter(find(`.${side}-separator`), {
      value: () => this.effective[side], direction: () => (side === 'sidebar' ? 1 : -1) * (appI18n.snapshot().direction === 'rtl' ? -1 : 1) as 1 | -1, defaultValue: side === 'sidebar' ? 228 : 216,
      bounds: () => {
        const { minimum, overlay, outline, sidebar } = this.effective;
        const otherPanel = side === 'sidebar' ? (overlay ? 0 : outline) : sidebar;
        const available = side === 'outline' && overlay ? this.layoutWidth - 320 : this.layoutWidth - minimum - otherPanel;
        return [180, Math.max(180, Math.min(side === 'sidebar' ? 420 : 400, available))];
      },
      preview: value => { if (this.state) { this.previewLayout = { ...this.state.layout, [`${side}Width`]: value }; this.renderLayout(); } },
      commit: value => { this.previewLayout = undefined; this.changeLayout({ [`${side}Width`]: value }); },
      end: () => { this.previewLayout = undefined; this.renderLayout(); },
    });
    this.sidebarSplitter = splitter('sidebar'); this.outlineSplitter = splitter('outline');
    this.sidebar.addEventListener('keydown', event => {
      if (!['ArrowUp', 'ArrowDown'].includes(event.key) || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing || event.keyCode === 229 || this.drag.active || document.documentElement.classList.contains('qf-interacting') || !this.sidebar.contains(document.activeElement)) return;
      const target = event.target as HTMLElement;
      if (target.closest('input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=menu],[role=dialog],[role=separator]') || document.querySelector('dialog[open],[aria-modal=true]:not(dialog,[hidden])') || !this.state) return;
      event.preventDefault();
      if (this.openingMenu) { this.openingMenu.offset += event.key === 'ArrowUp' ? -1 : 1; return; }
      if (this.search?.view) this.search.focusResult(target.closest<HTMLElement>('.doc-row')?.dataset.documentId ?? null, event.key === 'ArrowUp' ? -1 : 1);
      else this.actions.adjacent(event.key === 'ArrowUp' ? 'previous' : 'next');
    });
    this.exitPanel.addEventListener('keydown', event => {
      if (event.key !== 'Tab') return;
      const controls = [...this.exitActions.querySelectorAll<HTMLButtonElement>('button')];
      if (!controls.length) { event.preventDefault(); return; }
      const index = controls.indexOf(document.activeElement as HTMLButtonElement);
      if ((event.shiftKey && index <= 0) || (!event.shiftKey && index === controls.length - 1)) { event.preventDefault(); controls[event.shiftKey ? controls.length - 1 : 0].focus(); }
    });
    this.cleanup.push(appI18n.subscribe(() => this.refreshLabels())); this.refreshLabels();
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      this.openingMenu = undefined;
      if (this.menu && !this.menu.node.contains(target)) this.menu.close(false);
      const panel = find('.outline-panel');
      if (this.effective.overlay && !panel.contains(target) && !this.outlineButton.contains(target) && !find('.outline-separator').contains(target)) {
        this.dismissOutline(panel.contains(document.activeElement));
      }
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 && this.closeTopLayer()) { event.preventDefault(); event.stopPropagation(); } };
    const resize = () => { this.previewLayout = undefined; this.renderLayout(false); };
    window.addEventListener('pointerdown', outside); window.addEventListener('keydown', escape); window.addEventListener('resize', resize);
    this.cleanup.push(() => window.removeEventListener('pointerdown', outside), () => window.removeEventListener('keydown', escape), () => window.removeEventListener('resize', resize));
  }
  setInitialized(value: boolean): void { this.initialized = value; if (this.state) this.render(this.state); }
  setOpenPending(pending: boolean): void {
    // Keep the opener focusable so opening or cancelling the native sheet
    // does not disrupt keyboard navigation.
    if (pending) this.emptyOpenButton.setAttribute('aria-disabled', 'true');
    else this.emptyOpenButton.removeAttribute('aria-disabled');
  }
  setHomeDirectory(path: string): void { this.homeDirectory = path; }
  render(state: DocumentState): void {
    this.state = state;
    this.renderRows();
    const active = documentEntry(state, state.activeDocumentId);
    this.kind.hidden = !active;
    if (active) setTypeIcon(this.kind, active.kind, active.language);
    this.headerName.setPath(active?.displayPath || active?.displayName || '', this.homeDirectory, state.documents);
    this.syncFileMenu();
    this.outlineButton.disabled = !active;
    this.revealButton.disabled = !active?.registrationId || !this.initialized || !this.actions.reveal;
    this.searchInput.disabled = !this.initialized || !this.actions.listSearch;
    this.emptyOpenButton.disabled = !this.initialized;
    this.status.textContent = !this.initialized ? uiText("status.restoring") : state.pending?.mode === 'reload' ? uiText("status.reloading") : state.pending ? uiText("status.loading") : ''; this.status.hidden = !this.status.textContent;
    this.empty.hidden = !!active; const error = active?.reloadError ?? active?.lastError;
    this.errorText.textContent = error ? errorMessage(error) : '';
    this.renderReaderState(active);
    this.updateFullscreen(); this.renderOutline(); this.renderLayout();
    if (this.menu?.id && !documentEntry(state, this.menu.id)) this.menu.close(false);
    this.share?.update();
  }
  private renderReaderState(active?: DocumentEntry): void {
    this.renderSaveStatus();
    const showMissingFile = !!active?.fileMissing && !active.reloadError && !this.state?.pending && !this.dirty.has(active.id);
    this.missingFile.hidden = !showMissingFile;
    this.error.hidden = !!this.readerFeedback || !(active?.reloadError ?? active?.lastError) || showMissingFile;
    this.rendererRoot.hidden = !active || showMissingFile;
    if (this.readerControls) this.readerControls.hidden = this.rendererRoot.hidden;
  }
  mountWorkspaceActions(controls: HTMLElement): void {
    this.readerControls = controls;
    controls.hidden = this.rendererRoot.hidden;
    controls.append(this.outlineButton, this.fullscreenButton);
    this.revealButton.after(controls);
  }
  // Keep the split editor's minimum width and the drag limits in the same
  // coordinate space as the inset macOS window grid.
  private get frameInset(): number { return this.actions.navigateFile ? 4 : 0; }
  private get layoutWidth(): number { return window.innerWidth - 2 * this.frameInset; }
  private renderLayout(animate = true): void {
    if (!this.state) return;
    const layout = this.previewLayout ?? this.state.layout;
    const active = documentEntry(this.state, this.state.activeDocumentId);
    const outlineVisible = !!active && !this.outlineDismissed && (layout.outlineAuto
      ? active.status !== 'error' && !!this.outlineModel?.hasItems : layout.outlineVisible);
    const previous = this.effective;
    this.effective = effectiveLayout({ ...layout, outlineVisible }, this.layoutWidth, !!active && active.viewState.kind !== 'pdf' && active.viewState.mode === 'split');
    if (this.effective.outline && !this.treeView && !this.loadingTree) void this.mountOutline();
    const shell = this.root.querySelector<HTMLElement>('.app-shell')!;
    const sidebarHadFocus = this.sidebar.contains(document.activeElement);
    const { sidebar, outline, overlay } = this.effective;
    // Keep each sliding panel at its open width. Only the space it occupies
    // in the reader changes, so labels don't reflow during the transition.
    if (!animate || this.previewLayout || previous.sidebar !== sidebar || previous.outline !== outline || previous.overlay !== overlay) {
      const toggled = !!previous.sidebar !== !!sidebar || !!previous.outline !== !!outline;
      shell.classList.toggle('panel-motion', animate && this.initialized && !this.previewLayout && toggled);
    }
    if (sidebar) shell.style.setProperty('--sidebar-size', `${sidebar}px`);
    if (outline) shell.style.setProperty('--outline-size', `${outline}px`);
    shell.style.setProperty('--sidebar-width', `${sidebar}px`); shell.style.setProperty('--outline-width', `${outline}px`);
    shell.classList.toggle('sidebar-hidden', !this.effective.sidebar); shell.classList.toggle('outline-hidden', !this.effective.outline); shell.classList.toggle('outline-overlay', this.effective.overlay);
    const sidebarLabel = uiText(this.effective.sidebar ? 'sidebar.collapse' : 'sidebar.expand');
    if (this.sidebarButton.title !== sidebarLabel) {
      const icon = this.actions.navigateFile ? 'sidebar' : this.effective.sidebar ? 'left' : 'right';
      setButtonIcon(this.sidebarButton, icon, sidebarLabel);
    }
    this.sidebarButton.setAttribute('aria-expanded', String(!!this.effective.sidebar));
    this.outlineButton.setAttribute('aria-expanded', String(!!this.effective.outline));
    this.outlineButton.setAttribute('aria-pressed', String(!!this.effective.outline));
    this.syncPanelMenu();
    this.sidebarSplitter.update(); this.outlineSplitter.update();
    if (!this.effective.sidebar && sidebarHadFocus) this.sidebarButton.focus({ preventScroll: true });
  }
  private startSearch(): Promise<SidebarSearch> {
    return this.loadSearch ??= import('./sidebar-search').then(({ SidebarSearch }) => this.search = new SidebarSearch({
      input: this.searchInput, list: this.list, model: this.listModel,
      load: this.actions.listSearch, state: () => this.state!,
      enter: () => { this.drag.stop(); this.menu?.close(false); },
      render: scroll => this.renderRows(scroll), focus: id => this.focusDocument(id),
    })).catch(cause => { this.loadSearch = undefined; throw cause; });
  }
  focusSearch(): void {
    if (this.searchInput.disabled || this.sidebar.inert) return;
    if (!this.effective.sidebar) this.changeLayout({ sidebarVisible: true, sidebarAutoExpand: false });
    if (!this.effective.sidebar) this.changeLayout({ sidebarWidth: 228 });
    this.searchInput.focus({ preventScroll: true });
  }
  searchDiskChanged(id: string): void { this.search?.query?.diskChanged(id); }
  stopSearch(): void { this.searchInput.disabled = true; this.search?.query?.dispose(); }
  searchMembershipChanged(action: DocumentAction['type']): void { this.search?.membershipChanged(action); }
  private renderRows(scroll?: number): void {
    const state = this.state; if (!state) return;
    const sidebarHadFocus = this.sidebar.contains(document.activeElement);
    const order = this.search?.order(state.order) ?? state.order;
    this.listModel.setOrder(order, this.drag.active);
    for (const group of ['pinned', 'reading'] as const) {
      const section = group === 'pinned' ? this.pinnedSection : this.recentSection;
      const body = group === 'pinned' ? this.pinned : this.recent;
      const ids = group === 'pinned' ? order.pinnedIds : order.readingIds;
      section.hidden = group === 'pinned' && !ids.length && !this.drag.active;
      body.setAttribute('role', 'list'); body.setAttribute('aria-label', group === 'pinned' ? uiText("sidebar.pinned") : uiText("sidebar.reading"));
      body.style.height = `${ids.length ? ids.length * SIDEBAR_ROW_HEIGHT : 48}px`;
      section.querySelector<HTMLElement>('.group-empty')!.hidden = !!ids.length || !!this.search?.view;
    }
    if (typeof scroll === 'number') this.list.scrollTop = scroll;
    else this.search?.restoreScroll();
    const visibleRows = this.listModel.visible(this.list.scrollTop, this.list.clientHeight || 600), keep = new Set(visibleRows.map(row => row.id));
    for (const [id, row] of this.rows) if (!keep.has(id)) {
      if (row.root.contains(document.activeElement)) this.focusSidebar();
      row.name.dispose(); row.root.remove(); this.rows.delete(id);
    }
    for (const visible of visibleRows) {
      const entry = documentEntry(state, visible.id); if (!entry) continue;
      let row = this.rows.get(entry.id);
      if (!row) {
        const rowRoot = document.createElement('div'); rowRoot.className = 'doc-row'; rowRoot.setAttribute('role', 'listitem'); rowRoot.dataset.documentId = entry.id;
        const live = () => this.rows.get(entry.id)?.root === rowRoot && this.root.contains(rowRoot);
        const activate = button('', () => { if (live()) { this.actions.activate(entry.id); this.focusDocument(entry.id); } }, 'doc-activate');
        const name = new FilenameLabel(), type = document.createElement('span'); activate.append(type, name.node);
        const pin = button('', () => { if (live()) this.actions.pin(entry.id); }, 'doc-action icon-button');
        const close = button('', () => { if (live()) this.actions.close(entry.id); }, 'doc-action close-document icon-button');
        const operations = document.createElement('div'); operations.className = 'doc-actions'; operations.append(pin, close); rowRoot.append(activate, operations);
        rowRoot.addEventListener('focusin', event => {
          const control = (event.target as Element).closest<HTMLElement>('.doc-action');
          if (control) this.actionFocus = { id: entry.id, control };
        });
        rowRoot.addEventListener('focusout', event => {
          if (this.actionFocus?.control === event.target && event.relatedTarget) this.actionFocus = undefined;
        });
        rowRoot.addEventListener('pointerleave', () => { this.repairActionFocus(); this.scheduleFocusRepair(); });
        rowRoot.addEventListener('contextmenu', event => { event.preventDefault(); void this.openMenu(entry.id, activate, event.clientX, event.clientY); });
        rowRoot.addEventListener('keydown', event => {
          if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) { event.preventDefault(); const rect = activate.getBoundingClientRect(); void this.openMenu(entry.id, activate, rect.left + 12, rect.bottom); }
        });
        row = { root: rowRoot, activate, name, type, pin, close }; this.rows.set(entry.id, row);
      }
      row.root.style.top = `${visible.index * SIDEBAR_ROW_HEIGHT}px`;
      row.root.setAttribute('aria-posinset', String(visible.index + 1)); row.root.setAttribute('aria-setsize', String(visible.total));
      const active = entry.id === state.activeDocumentId;
      const missing = !!entry.fileMissing;
      row.name.node.classList.toggle('filename-missing', missing);
      row.root.classList.toggle('active', active); row.activate.tabIndex = active ? 0 : -1;
      row.activate.setAttribute('aria-current', active ? 'page' : 'false');
      const status = missing ? uiText('reader.missingFileTitle') : entry.status === 'loading' ? uiText('status.loading')
        : entry.status === 'error' ? uiText('status.needsAttention') : '';
      row.activate.setAttribute('aria-label', uiText('sidebar.row', { name: entry.displayName, path: entry.displayPath, status }));
      row.activate.title = `${entry.displayName}\n${entry.displayPath}`; row.name.set(entry.displayName, entry.displayPath); setTypeIcon(row.type, entry.kind, entry.language);
      setButtonIcon(row.pin, entry.group === 'reading' ? 'pin' : 'unpin', uiText(entry.group === 'reading' ? 'sidebar.pin' : 'sidebar.unpin', { name: entry.displayName }));
      row.pin.setAttribute('aria-pressed', String(entry.group === 'pinned')); setButtonIcon(row.close, 'remove', uiText('sidebar.remove', { name: entry.displayName }));
      row.root.dataset.kind = entry.kind; row.root.dataset.dirty = String(this.dirty.has(entry.id));
    }
    place(this.pinned, visibleRows.filter(row => row.group === 'pinned').map(row => this.rows.get(row.id)!.root));
    place(this.recent, visibleRows.filter(row => row.group === 'reading').map(row => this.rows.get(row.id)!.root));
    if (sidebarHadFocus && document.activeElement === document.body) this.focusSidebar();
    this.repairActionFocus(); this.scheduleFocusRepair();
  }
  private focusSidebar(): void {
    (this.effective.sidebar ? this.search?.view ? this.searchInput : this.sidebar : this.sidebarButton).focus({ preventScroll: true });
  }
  private repairActionFocus(): void {
    const owner = this.actionFocus; if (!owner) return;
    const active = document.activeElement;
    if (active !== owner.control && active !== document.body) { this.actionFocus = undefined; return; }
    if (!owner.control.isConnected || !owner.control.getClientRects().length) {
      this.actionFocus = undefined;
      if (document.hasFocus()) this.focusSidebar();
    }
  }
  private scheduleFocusRepair(): void {
    if (!this.actionFocus || this.focusFrame) return;
    this.focusFrame = requestAnimationFrame(() => { this.focusFrame = 0; this.repairActionFocus(); });
  }
  setOutlineLabels(labels: OutlineLabels): void { this.treeOptions.labels = labels; this.treeView?.setLabels(labels); }
  ensureDocumentVisible(id: string | null): void {
    if (!id) return;
    const offset = this.listModel.offset(id); if (offset === null) return;
    if (offset < this.list.scrollTop) this.list.scrollTop = offset;
    else if (offset + SIDEBAR_ROW_HEIGHT > this.list.scrollTop + this.list.clientHeight) this.list.scrollTop = offset + SIDEBAR_ROW_HEIGHT - this.list.clientHeight;
    this.renderRows();
  }
  focusDocument(id: string | null): void {
    this.ensureDocumentVisible(id); const target = id ? this.rows.get(id)?.activate : this.searchInput;
    if (target) target.focus({ preventScroll: true }); else this.focusSidebar();
  }
  setOutline(items: readonly OutlineItem[], phase: 'pending' | 'committed' = 'committed'): void {
    if (phase === 'pending') return;
    this.outlineModel?.update(items);
    this.outlineModel?.setCurrent(this.currentHeading);
    if (this.state?.layout.outlineAuto) this.renderLayout();
  }
  setCurrentHeading(id: string | null): void { this.currentHeading = id; this.outlineModel?.setCurrent(id); }
  shareSlots() {
    const overlay = this.workspace;
    const reader = overlay.querySelector<HTMLElement>('.reader-area')!;
    return { toolbar: this.toolbar.querySelector<HTMLElement>('.toolbar-end')!, reader, overlay, bounds: () => {
      const bounds = reader.getBoundingClientRect();
      const outline = this.root.querySelector<HTMLElement>('.outline-panel')!;
      if (!this.effective.outline) return bounds;
      const panel = outline.getBoundingClientRect();
      return { top: bounds.top, bottom: bounds.bottom,
        left: panel.left <= bounds.left ? Math.max(bounds.left, panel.right) : bounds.left,
        right: panel.left > bounds.left ? Math.min(bounds.right, panel.left) : bounds.right };
    } };
  }
  setShare(share: MountedShare): void { this.share = share; }
  setReaderFeedback(feedback: NonNullable<AppShell['readerFeedback']>): void { this.readerFeedback = feedback; this.notice.hidden = true; this.diagnosticPanel.hidden = true; }
  setDirty(ids: Set<string>): void {
    this.dirty = ids;
    for (const [id, row] of this.rows) row.root.dataset.dirty = String(ids.has(id));
    if (this.state) this.renderReaderState(documentEntry(this.state, this.state.activeDocumentId));
    this.share?.update();
  }
  showSaved(id: string): void {
    if (this.state?.activeDocumentId !== id || this.dirty.has(id)) return;
    clearTimeout(this.saved?.timer);
    this.saved = { id, timer: window.setTimeout(() => {
      this.saved = undefined;
      this.renderSaveStatus();
    }, 2_000) };
    this.renderSaveStatus();
  }
  private renderSaveStatus(): void {
    const id = this.state?.activeDocumentId;
    const dirty = id && this.dirty.has(id);
    if (this.saved && (dirty || this.saved.id !== id)) {
      clearTimeout(this.saved.timer);
      this.saved = undefined;
    }
    const label = dirty ? uiText('status.unsaved') : this.saved ? uiText('status.saved') : '';
    if (this.saveStatus.textContent === label) return;
    this.saveStatus.hidden = !label;
    this.saveStatus.textContent = label;
  }
  setClosing(closing: boolean): void {
    for (const node of this.root.querySelectorAll<HTMLElement>('.sidebar,.workspace,.outline-panel,.sidebar-toggle-slot,.macos-titlebar > .toolbar')) node.inert = closing;
  }
  get canReload(): boolean {
    return this.initialized && !!this.state?.activeDocumentId && !this.state.pending;
  }
  private syncFileMenu(): void {
    const reload = this.canReload;
    if (!isNative() || this.reloadMenuEnabled === reload) return;
    this.reloadMenuEnabled = reload;
    void invoke('sync_file_menu', { reload }).catch(() => {
      if (this.reloadMenuEnabled === reload) this.reloadMenuEnabled = undefined;
    });
  }
  private syncPanelMenu(force = false): void {
    const available = this.initialized && !this.fullscreenState?.active;
    this.panelMenu.update({
      'view-sidebar': available ? !!this.effective.sidebar : null,
      'view-outline': available && !this.outlineButton.disabled ? !!this.effective.outline : null,
    }, force);
  }
  panelCommand(command: PanelCommand, allowed: boolean): void {
    if (allowed && !this.fullscreenState?.active) {
      (command === 'view-sidebar' ? this.sidebarButton : this.outlineButton).click();
    }
    this.syncPanelMenu(true);
  }
  setFullscreen(status: ReaderFullscreenStatus): void { this.fullscreenState = status; this.updateFullscreen(); this.syncPanelMenu(); }
  setFileNavigation(back?: string, forward?: string): void {
    if (!this.forwardButton) return;
    this.navigationNames = [back, forward];
    const update = (node: HTMLButtonElement, label: string, shortcut: string, name?: string) => {
      node.disabled = !name;
      node.setAttribute('aria-label', label);
      node.title = name ? `${label} · ${name} (${shortcut})` : label;
    };
    update(this.linkBackButton, uiText('toolbar.fileBack'), '⌥←', back);
    update(this.forwardButton, uiText('toolbar.fileForward'), '⌥→', forward);
  }
  setLinkSource(name: string | null): void {
    this.linkSource = name;
    this.linkBackButton.hidden = !name;
    // Position reports can arrive between pointer down/up. Keep the icon DOM
    // stable so they cannot replace the pressed child and swallow the click.
    const label = name ? uiText('toolbar.backNamed', { name, shortcut: 'Alt+←' }) : uiText("toolbar.back");
    this.linkBackButton.title = label; this.linkBackButton.setAttribute('aria-label', label);
  }
  private updateFullscreen(): void {
    if (!this.readerFeedback || !this.actions.fullscreen) return;
    this.fullscreenButton.disabled = !this.initialized || !this.state?.activeDocumentId;
    const active = this.fullscreenState?.actual === true || this.fullscreenState?.desired || this.fullscreenState?.active;
    this.exitFullscreenButton.hidden = !active;
    this.exitFullscreenButton.disabled = this.fullscreenState?.phase === 'exiting';
    setButtonIcon(this.fullscreenButton, active ? 'exit-fullscreen' : 'fullscreen', active ? uiText("toolbar.exitFullscreen") : uiText("toolbar.fullscreen"));
    this.fullscreenButton.setAttribute('aria-pressed', String(!!active));
  }
  showNotice(message: string | MessageRef): void {
    this.noticeMessage = message;
    if (this.readerFeedback && this.state?.activeDocumentId) { this.readerFeedback.notice(message); return; }
    this.notice.replaceChildren(); this.notice.append(document.createTextNode(displayMessage(message)), button(uiText("notice.close"), () => { this.notice.hidden = true; }, 'text-button'));
    this.notice.hidden = false;
  }
  showError(error: ReaderError): void { this.showNotice(errorMessageRef(error)); }
  resetReader(): void { this.setCurrentHeading(null); this.commitDiagnostics(); this.notice.hidden = true; }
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
    const summary = document.createElement('summary'); summary.textContent = uiText('diagnostics.resourceCount', { count: this.diagnostics.size });
    const list = document.createElement('ul');
    for (const item of this.diagnostics.values()) {
      const row = document.createElement('li');
      row.textContent = uiText('diagnostics.resourceMessage', { resource: item.detail?.resourceLabel ?? uiText('diagnostics.resource'), base: item.detail?.resourceBase ?? '', reason: errorMessage(item) }); list.append(row);
    }
    this.diagnosticPanel.replaceChildren(summary, list); this.diagnosticPanel.hidden = false; this.diagnosticPanel.open = expanded;
  }
  /** Close one layer. Dispatching cancel lets the diagram owner restore its
   * image, node reservation and trigger focus through its existing cleanup. */
  closeTopLayer(): boolean {
    if (this.share?.closeLayer()) return true;
    if (this.readerFeedback?.closeLayer()) return true;
    const dialog = document.querySelector<HTMLDialogElement>('dialog[open]');
    if (dialog) { dialog.dispatchEvent(new Event('cancel', { cancelable: true })); return true; }
    if (this.openingMenu) { this.openingMenu = undefined; return true; }
    if (this.menu?.close()) return true;
    if (this.effective.overlay) { this.dismissOutline(true); return true; }
    return false;
  }
  private dismissOutline(focusButton: boolean): void {
    // Closing an overlay to reach the reader should not change the next file's preference.
    this.outlineDismissed = true;
    this.renderLayout();
    if (focusButton) this.outlineButton.focus();
  }
  showExit(message: string | MessageRef, choices: readonly { label: string | MessageRef; action: () => void }[]): void {
    this.exitMessage = message; this.exitChoices = choices;
    if (this.exitPanel.hidden) this.exitReturn = document.activeElement as HTMLElement | null;
    const dialog = document.querySelector<HTMLDialogElement>('dialog[open]');
    dialog?.dispatchEvent(new Event('cancel', { cancelable: true }));
    this.menu?.close(false);
    this.exitText.textContent = displayMessage(message); this.exitActions.replaceChildren(...choices.map(choice => button(displayMessage(choice.label), choice.action)));
    this.exitPanel.hidden = false; this.toolbar.inert = this.workspace.inert = this.sidebar.inert = true;
    this.root.querySelector<HTMLElement>('.outline-panel')!.inert = true;
    this.exitActions.querySelector('button')?.focus();
    if (!choices.length) { this.exitPanel.tabIndex = -1; this.exitPanel.focus(); }
  }
  hideExit(): void {
    this.exitPanel.hidden = true; this.toolbar.inert = this.workspace.inert = this.sidebar.inert = false;
    this.root.querySelector<HTMLElement>('.outline-panel')!.inert = false;
    if (this.exitReturn?.isConnected) this.exitReturn.focus({ preventScroll: true });
  }

  dispose(): void { this.share?.dispose(); this.stopSearch(); this.initialized = false; cancelAnimationFrame(this.focusFrame); this.actionFocus = undefined; for (const cleanup of this.cleanup.splice(0)) cleanup(); this.menu?.close(false); this.drag.dispose(); this.sidebarSplitter.dispose(); this.outlineSplitter.dispose(); this.headerName.dispose(); this.treeView?.dispose(); this.outlineControllers.clear(); for (const row of this.rows.values()) row.name.dispose(); }

  private async openMenu(id: string, trigger: HTMLElement, x: number, y: number): Promise<void> {
    // Arrows immediately after Shift+F10 belong to the menu, even on its first lazy load.
    const request = this.openingMenu = { offset: 0 };
    const module = await import('./sidebar-search').catch(() => undefined);
    if (this.openingMenu !== request) return;
    this.openingMenu = undefined;
    if (!module || !this.initialized || !this.state || this.sidebar.inert || !trigger.isConnected) return;
    const entry = documentEntry(this.state, id);
    if (!entry) return;
    this.menu ??= new module.SidebarMenu(this.root, { focus: id => this.focusDocument(id), fallback: () => this.focusSidebar(),
      move: this.actions.move, pin: this.actions.pin, remove: this.actions.close });
    this.menu.open(entry, this.state.order, !!this.search?.view, trigger, x, y, request.offset);
  }

  private changeLayout(patch: Partial<LayoutState>): void {
    if (this.state) this.actions.layout({ ...this.state.layout, ...patch });
  }
  private get outlineModel(): OutlineController | undefined {
    return this.treeDocument ? this.outlineControllers.get(this.treeDocument) : undefined;
  }
  private async mountOutline(): Promise<void> {
    this.loadingTree = true;
    try {
      const { OutlineTreeView } = await import('./outline-tree-view');
      // The user may have switched files, hidden the panel or closed the window while loading.
      const model = this.outlineModel;
      if (!model || !this.effective.outline) return;
      this.treeView = new OutlineTreeView(this.outline, model, {
        ...this.treeOptions, direction: this.treeOptions.direction ?? (() => appI18n.snapshot().direction),
        labels: this.outlineLabels(), navigate: target => this.actions.navigate(target),
      });
    } catch {
      if (this.outlineModel && this.effective.outline) this.outline.textContent = uiText('common.failed');
    } finally { this.loadingTree = false; }
  }
  private renderOutline(): void {
    const id = this.state?.activeDocumentId ?? null;
    const alive = new Set(this.state?.documents.map(entry => entry.id));
    for (const key of this.outlineControllers.keys()) if (!alive.has(key)) this.outlineControllers.delete(key);
    if (id !== this.treeDocument) {
      this.outlineDismissed = false; this.currentHeading = null;
      this.treeView?.dispose(); this.treeView = undefined; this.treeDocument = id;
      this.outline.replaceChildren();
      if (id && !this.outlineControllers.has(id)) this.outlineControllers.set(id, new OutlineController());
      this.outlineModel?.setCurrent(null);
    }
    if (!this.treeView && !this.outlineModel?.hasItems) {
      const empty = document.createElement('p'); empty.className = 'outline-empty';
      empty.textContent = id ? this.outlineLabels().empty : uiText('outline.openHint');
      this.outline.replaceChildren(empty);
    }
  }
}
