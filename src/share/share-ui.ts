import type { EditorView } from '@codemirror/view';
import type { DocumentEntry } from '../domain/document';
import { appI18n } from '../i18n/app';
import { shareText, type ShareReason } from './messages';
import { frameSelectionEvent, type FrameSelectionEvent } from '../renderers/html/share-selection';
import { clamp, positionWorkspaceLayer } from '../ui/layout';
import { button, ShareComposer } from './composer';
import { AgentTasksUI } from './agent-tasks-ui';
import type { AgentQueue } from './agent-queue';
import { shareFile, ShareFlow, usesClipboard, type ShareContext, type ShareDependencies, type ShareMenu, type ShareTarget } from './flow';
import { frameSelection, intersects, previewSelection, sourceSelection, type ReaderSelection, type SelectionRect } from './selection';
import './share-ui.css';

interface ReaderState {
  readonly entry?: DocumentEntry;
  readonly dirty: boolean;
  readonly generation: number;
}
interface ReaderSurfaces {
  readonly editor?: EditorView;
  readonly preview?: HTMLElement;
  readonly scriptedHtml?: boolean;
}
export interface ShareUIOptions {
  readonly toolbar: HTMLElement;
  readonly reader: HTMLElement;
  readonly overlay: HTMLElement;
  readonly state: () => ReaderState;
  readonly surfaces: (documentId: string, generation: number) => ReaderSurfaces;
  readonly bounds: () => SelectionRect;
  readonly canConfirm: () => boolean;
}
let nextId = 0;

export class ShareUI {
  private readonly toolbar = button('share-trigger');
  private readonly selection = button('share-trigger share-selection');
  private readonly menu = document.createElement('div');
  private readonly selectionStatus = document.createElement('div');
  private readonly scriptedHint = document.createElement('div');
  private readonly flow: ShareFlow;
  private readonly composer: ShareComposer;
  private readonly tasks?: AgentTasksUI;
  private readonly events = new AbortController();
  private readonly unsubscribes: (() => void)[] = [];
  private readonly observer: ResizeObserver;
  private current?: ReaderSelection;
  private frameEvent?: FrameSelectionEvent;
  private opener?: { node: HTMLButtonElement; documentId: string; generation: number };
  private observed?: { documentId: string; registrationId: string; generation: number };
  private readonly mutation: MutationObserver;
  private selectionFrame = 0;
  private ignoreSelection = false;
  private held?: ShareContext;

  constructor(private readonly options: ShareUIOptions, dependencies: ShareDependencies, private readonly queue?: AgentQueue) {
    const id = `share-${++nextId}`;
    this.flow = new ShareFlow(dependencies, () => this.render(), queue);
    if (queue) this.tasks = new AgentTasksUI(options.toolbar, options.overlay, `${id}-tasks`, queue);
    this.composer = new ShareComposer(options.overlay, id, this.flow, dependencies.preferences, options.canConfirm, queue, () => this.tasks?.show());
    if (queue) this.unsubscribes.push(queue.subscribe(() => {
      this.tasks?.render();
      this.composer.update();
    }));
    this.menu.id = `${id}-targets`;
    this.menu.className = 'share-menu';
    this.menu.setAttribute('role', 'menu');
    this.menu.hidden = true;
    this.menu.tabIndex = -1;
    this.selection.hidden = true;
    this.selectionStatus.className = 'share-selection-status';
    this.selectionStatus.setAttribute('role', 'status');
    this.selectionStatus.hidden = true;
    this.scriptedHint.className = 'share-scripted-hint';
    this.scriptedHint.hidden = true;
    for (const trigger of [this.toolbar, this.selection]) {
      trigger.setAttribute('aria-haspopup', 'menu');
      trigger.setAttribute('aria-expanded', 'false');
      trigger.setAttribute('aria-controls', this.menu.id);
      trigger.onclick = () => this.open(trigger);
      trigger.addEventListener('keydown', event => {
        if (event.key === 'ArrowDown' && !this.inComposition(event)) { event.preventDefault(); this.open(trigger); }
      });
    }
    // Preserve selection across the browser's pointer-induced focus change.
    this.selection.addEventListener('pointerdown', event => {
      if (event.button === 0) { this.held = this.context(this.selection); event.preventDefault(); }
    });
    this.selection.addEventListener('pointercancel', () => { this.held = undefined; });
    this.selection.addEventListener('pointerleave', () => { this.held = undefined; });
    options.toolbar.prepend(this.toolbar);
    options.overlay.append(this.selection, this.selectionStatus, this.scriptedHint, this.menu);
    options.reader.tabIndex = -1;
    const signal = this.events.signal;
    document.addEventListener('selectionchange', this.schedule, { signal });
    document.addEventListener('scroll', this.schedule, { capture: true, signal });
    document.addEventListener('pointerdown', this.pointer, { capture: true, signal });
    document.addEventListener('pointerup', this.schedule, { signal });
    document.addEventListener('focusin', this.schedule, { signal });
    document.addEventListener('keydown', this.key, { capture: true, signal });
    window.addEventListener('blur', this.schedule, { signal });
    window.addEventListener('focus', () => {
      const menu = this.flow.menu;
      if (menu?.fileShare?.state === 'settings') void this.flow.open(menu.context, true);
    }, { signal });
    window.addEventListener('resize', this.schedule, { signal });
    options.reader.addEventListener(frameSelectionEvent, this.receiveFrame, { signal });
    this.menu.addEventListener('keydown', this.menuKey, { signal });
    this.observer = new ResizeObserver(this.schedule);
    this.observer.observe(options.reader);
    this.mutation = new MutationObserver(() => { if (this.current || this.frameEvent) this.schedule(); });
    this.mutation.observe(options.reader, { childList: true, subtree: true });
    this.unsubscribes.push(appI18n.subscribe(() => this.render()),
      dependencies.preferences.subscribe(() => this.composer.update()));
    this.render();
    this.update();
  }

  update(): void {
    const { entry, dirty, generation } = this.options.state(), file = shareFile(entry, dirty);
    const changed = file?.documentId !== this.observed?.documentId || file?.registrationId !== this.observed?.registrationId ||
      file !== undefined && generation !== this.observed?.generation;
    if (changed) {
      this.observed = file && { documentId: file.documentId, registrationId: file.registrationId, generation };
      this.frameEvent = undefined;
      this.dismissSelection();
      this.ignoreSelection = false;
      this.flow.closeMenu();
    }
    this.toolbar.disabled = !file;
    this.schedule();
  }

  closeLayer(): boolean {
    if (this.flow.draft) { if (!this.composer.isComposing) this.flow.closeDraft(); return true; }
    if (this.tasks?.hide()) return true;
    if (this.flow.menu) { this.closeMenu(true); return true; }
    if (this.current || !this.selectionStatus.hidden) {
      const focused = document.activeElement === this.selection;
      this.dismissSelection();
      if (focused) this.options.reader.focus({ preventScroll: true });
      return true;
    }
    return false;
  }

  closeTransient(): void {
    this.dismissSelection();
    this.closeMenu(false);
  }

  setClosing(closing: boolean): void {
    this.queue?.setPaused(closing);
    this.composer.setSuspended(closing);
    if (!closing) return;
    this.tasks?.hide(false);
    this.closeTransient();
    const stage = this.flow.draft?.stage.state;
    if (stage === 'preparing' || stage === 'ready' || stage === 'blocked') this.flow.closeDraft();
  }

  dispose(): void {
    this.events.abort();
    this.observer.disconnect();
    this.mutation.disconnect();
    cancelAnimationFrame(this.selectionFrame);
    for (const unsubscribe of this.unsubscribes) unsubscribe();
    this.flow.dispose();
    this.composer.node.remove();
    this.tasks?.dispose();
    this.toolbar.remove();
    this.selection.remove();
    this.selectionStatus.remove();
    this.scriptedHint.remove();
    this.menu.remove();
  }

  private context(trigger: HTMLButtonElement): ShareContext | undefined {
    const { entry, dirty } = this.options.state(), file = shareFile(entry, dirty);
    if (!file) return;
    if (trigger === this.toolbar) return file;
    const current = this.readSelection();
    // Focusing the floating button can clear the browser's native selection.
    const text = (document.activeElement === this.selection ? current ?? this.current : current)?.text;
    return text === undefined ? undefined : { ...file, selection: text };
  }

  private open(trigger: HTMLButtonElement): void {
    if (this.flow.draft || trigger.disabled || trigger.hidden) return;
    if (this.flow.menu && this.opener?.node === trigger) { this.closeMenu(true); return; }
    const context = (trigger === this.selection && this.held) || this.context(trigger);
    this.held = undefined;
    if (!context) return;
    this.opener = { node: trigger, documentId: context.documentId, generation: this.options.state().generation };
    void this.flow.open(context);
  }

  private closeMenu(focus: boolean): void {
    if (!this.flow.menu) return;
    this.flow.closeMenu();
    if (focus) this.restoreFocus();
    this.schedule();
  }

  private render(): void {
    this.tasks?.render();
    this.toolbar.textContent = this.selection.textContent = shareText('label');
    this.menu.setAttribute('aria-label', shareText('label'));
    this.scriptedHint.textContent = shareText('scriptedHint');
    const { menu, draft } = this.flow;
    const returning = !menu && !draft && !!this.menu.querySelector('.share-file:focus');
    this.menu.hidden = !menu;
    if (menu && this.opener?.node === this.toolbar) this.dismissSelection();
    for (const trigger of [this.toolbar, this.selection]) trigger.setAttribute('aria-expanded', String(!!menu && this.opener?.node === trigger));
    if (menu) {
      this.renderMenu(menu);
      if (this.opener) positionWorkspaceLayer(this.menu, this.opener.node);
      const activeId = menu.fileShare?.targetId ?? (menu.recheckingWeChat ? 'wechat' : undefined);
      const active = activeId ? this.menu.querySelector<HTMLElement>(`[data-file-target="${activeId}"]`) : null;
      (active ?? this.menu.querySelector<HTMLElement>('[role=menuitem]') ?? this.menu).focus({ preventScroll: true });
    } else this.menu.replaceChildren();
    const wasOpen = this.composer.node.open;
    this.composer.update();
    if (draft && this.opener?.node !== this.selection) this.dismissSelection();
    if (returning || wasOpen && !draft) { this.restoreFocus(); this.schedule(); }
  }

  private renderMenu(menu: ShareMenu): void {
    const { context, discovery } = menu;
    this.menu.replaceChildren();
    if (discovery.state === 'loading') { this.menuStatus(shareText('discovering')); return; }
    if (discovery.state === 'ready') {
      if (!discovery.targets.length && !discovery.partial) this.menuStatus(shareText('empty'));
      for (const type of ['message', 'agents'] as const) {
        const targets = discovery.targets.filter(target => target.group === type);
        if (!targets.length) continue;
        const group = document.createElement('div');
        const label = document.createElement('p');
        label.className = 'share-menu-label';
        label.setAttribute('aria-hidden', 'true');
        label.textContent = shareText(type === 'message' ? 'groupMessage' : 'groupAgents');
        group.setAttribute('role', 'group');
        group.setAttribute('aria-label', label.textContent);
        group.append(label);
        for (const target of targets) {
          if (usesClipboard(target.id) && !target.reason ||
              target.id === 'wechat' && (!target.reason || target.reason === 'wechatSharingUnavailable')) {
            this.appendFileShare(group, menu, target);
            continue;
          }
          const item = this.menuItem(target.name, () => { void this.flow.select(target, this.options.canConfirm); });
          if (target.reason) {
            const reason = document.createElement('small'); reason.textContent = shareText(target.reason); item.append(reason);
            item.setAttribute('aria-disabled', 'true');
          }
          group.append(item);
        }
        this.menu.append(group);
      }
      if (!discovery.partial) return;
    }
    this.menuStatus(shareText(discovery.state === 'failed' ? 'discoveryFailed' : 'discoveryPartial'));
    this.menu.append(this.menuItem(shareText('common.retry'), () => { void this.flow.open(context); }));
  }

  private appendFileShare(group: HTMLElement, menu: ShareMenu, target: ShareTarget): void {
    const { context } = menu;
    const share = menu.fileShare?.targetId === target.id ? menu.fileShare : undefined;
    const settings = target.reason === 'wechatSharingUnavailable' || share?.state === 'settings' ||
      share?.state === 'settingsFailed' || share?.state === 'blocked' && share.reason === 'wechatSharingUnavailable';
    const busy = share?.state === 'preparing' || share?.state === 'submitting' || share?.state === 'checkingStatus';
    const disabled = busy || menu.fileShare?.state === 'submitting' ||
      !settings && share?.state === 'blocked' && !share.retryable;
    const item = this.menuItem(target.name, () => {
      if (disabled || menu !== this.flow.menu) return;
      if (settings) void this.flow.openWeChatSettings();
      else void this.flow.select(target, this.options.canConfirm);
    });
    item.className = 'share-file';
    item.dataset.fileTarget = target.id;
    if (disabled) item.setAttribute('aria-disabled', 'true');
    const action = settings ? 'wechatSettings' : share?.state === 'unknown' ? 'checkStatus'
      : share?.state === 'blocked' && share.retryable ? 'common.retry' : undefined;
    if (action) {
      const link = document.createElement('span');
      link.textContent = shareText(action);
      if (settings) link.className = 'share-settings-link';
      item.append(link);
    }
    let hint: ShareReason | undefined;
    if (settings) hint = share?.state === 'settingsFailed' ? 'wechatSettingsPath' : 'wechatSharingUnavailable';
    else if (share?.state === 'blocked') hint = share.reason;
    else if (share && (busy || share.state === 'unknown')) hint = share.state;
    else if (target.id === 'feishu') hint = context.dirty ? 'feishuDirty' : 'feishuPaste';
    else if (target.id === 'teams') hint = context.dirty ? 'teamsDirty' : 'teamsPaste';
    else if (context.dirty) hint = 'wechatDirty';
    if (hint) {
      const note = document.createElement('small');
      note.id = this.menu.id + '-' + target.id + '-note';
      note.textContent = shareText(hint);
      if (share) note.setAttribute('role', 'status');
      item.setAttribute('aria-describedby', note.id);
      item.append(note);
    }
    item.setAttribute('aria-label', action ? target.name + ' ' + shareText(action) : target.name);
    group.append(item);
    if (settings && (share || menu.recheckingWeChat)) {
      group.append(this.menuItem(shareText('wechatRecheck'), () => { void this.flow.open(context, true); }));
    }
  }

  private menuItem(label: string, action: () => void): HTMLButtonElement {
    const item = button();
    item.textContent = label;
    item.tabIndex = -1;
    item.setAttribute('role', 'menuitem');
    item.onclick = action;
    return item;
  }

  private menuStatus(label: string): void {
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    status.textContent = label;
    this.menu.append(status);
  }

  private readonly menuKey = (event: KeyboardEvent) => {
    const items = [...this.menu.querySelectorAll<HTMLElement>('[role=menuitem]')];
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
      event.key === 'ArrowDown' ? (index + 1) % items.length :
      event.key === 'ArrowUp' ? (index <= 0 ? items.length - 1 : index - 1) : undefined;
    if (next === undefined || this.inComposition(event)) return;
    event.preventDefault();
    items[next]?.focus();
  };

  private restoreFocus(): void {
    const opener = this.opener, current = this.options.state();
    if (opener && current.entry?.id === opener.documentId && current.generation === opener.generation &&
        !opener.node.disabled && opener.node.getClientRects().length) opener.node.focus({ preventScroll: true });
    else this.options.reader.focus({ preventScroll: true });
  }

  private readonly receiveFrame = (event: Event) => {
    const detail = (event as CustomEvent<FrameSelectionEvent>).detail;
    if (!detail) return;
    const { entry, generation } = this.options.state();
    if (!entry || entry.kind !== 'html') return;
    const { preview } = this.options.surfaces(entry.id, generation);
    if (!preview?.contains(detail.frame) || event.target !== detail.frame) return;
    if (detail.frame !== this.frameEvent?.frame || detail.selection?.text !== this.frameEvent?.selection?.text ||
        detail.selection?.tooLarge !== this.frameEvent?.selection?.tooLarge) this.ignoreSelection = false;
    this.frameEvent = detail;
    if (detail.key === 'Escape') { this.closeLayer(); this.dismissSelection(); return; }
    if (detail.key === 'Tab' && !this.flow.menu && !this.flow.draft) {
      this.refreshSelection();
      if (!this.selection.hidden) this.selection.focus({ preventScroll: true });
      else this.toolbar.focus({ preventScroll: true });
    } else this.schedule();
  };

  private readonly pointer = (event: PointerEvent) => {
    const target = event.target as Node;
    if (this.selection.contains(target) || this.toolbar.contains(target) || this.menu.contains(target) || this.composer.node.contains(target)) return;
    this.closeMenu(false);
    this.dismissSelection();
    if (this.options.reader.contains(target)) this.ignoreSelection = false;
  };

  private readonly key = (event: KeyboardEvent) => {
    if (this.flow.draft) {
      if (event.key === 'Escape' && (this.composer.isComposing || this.inComposition(event))) event.stopPropagation();
      return;
    }
    if (event.defaultPrevented || this.inComposition(event)) return;
    if (document.querySelector('dialog[open]')) return;
    if (event.key === 'Escape' && this.closeLayer()) { event.preventDefault(); event.stopImmediatePropagation(); return; }
    if (event.key === 'Tab' && this.flow.menu) { this.closeMenu(true); return; }
    if (event.key === 'Tab' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey &&
        this.options.reader.contains(event.target as Node)) {
      this.refreshSelection();
      if (!this.selection.hidden) {
        event.preventDefault();
        this.selection.focus({ preventScroll: true });
      }
    }
    if ((event.shiftKey || event.metaKey || event.ctrlKey) && this.options.reader.contains(event.target as Node)) this.ignoreSelection = false;
    this.schedule();
  };

  private inComposition(event: KeyboardEvent): boolean {
    return event.isComposing || event.keyCode === 229;
  }

  private dismissSelection(): void {
    this.current = undefined;
    this.held = undefined;
    this.ignoreSelection = true;
    this.selection.hidden = this.selectionStatus.hidden = true;
  }

  private readonly schedule = () => {
    if (!this.selectionFrame) this.selectionFrame = requestAnimationFrame(() => {
      this.selectionFrame = 0;
      this.refreshSelection();
      if (this.flow.menu && this.opener) positionWorkspaceLayer(this.menu, this.opener.node);
    });
  };

  private readSelection(): ReaderSelection | undefined {
    if (this.ignoreSelection || this.options.reader.closest('[inert]') || document.querySelector('dialog[open]')) return;
    const { entry, dirty, generation } = this.options.state();
    if (!entry || !shareFile(entry, dirty)) return;
    const { editor, preview } = this.options.surfaces(entry.id, generation);
    const focus = document.activeElement;
    if (editor && (editor.contentDOM.contains(focus) || focus === this.selection && this.current?.surface === editor.scrollDOM)) {
      return sourceSelection(editor);
    }
    if (!preview) return;
    if (entry.kind === 'html') {
      const event = this.frameEvent;
      if (event && preview.contains(event.frame) && (focus === event.frame || focus === this.selection)) return frameSelection(event);
      return;
    }
    const selection = document.getSelection();
    if (selection) return previewSelection(preview, entry.kind, selection);
  }

  private refreshSelection(): void {
    const { entry, generation } = this.options.state();
    this.scriptedHint.hidden = !entry || entry.kind !== 'html' || !this.options.surfaces(entry.id, generation).scriptedHtml;
    if (this.flow.menu || this.flow.draft) return;
    let current = this.readSelection();
    const focused = document.activeElement === this.selection;
    if (!current && focused && !this.ignoreSelection && this.current?.surface.isConnected &&
        this.current.surface.getClientRects().length) current = this.current;
    this.current = current;
    const bounds = this.options.bounds();
    const rect = current?.rect;
    const visible = rect && intersects(rect, bounds);
    this.selection.hidden = !visible || current?.text === undefined;
    this.selectionStatus.hidden = true;
    if (rect && visible && current?.tooLarge) {
      this.selectionStatus.textContent = shareText('selectionTooLarge');
      this.selectionStatus.hidden = false;
      this.place(this.selectionStatus, rect, bounds);
    } else if (!this.selection.hidden && rect) this.place(this.selection, rect, bounds);
    if (this.selection.hidden && focused) this.options.reader.focus({ preventScroll: true });
  }

  private place(node: HTMLElement, rect: SelectionRect, bounds: SelectionRect): void {
    const gap = 7;
    const height = node.offsetHeight, width = node.offsetWidth;
    const maxTop = Math.max(bounds.top + gap, bounds.bottom - height - gap);
    const y = rect.bottom + height + gap <= bounds.bottom ? rect.bottom + gap : rect.top - height - gap;
    node.style.left = `${clamp(rect.left, bounds.left + gap, Math.max(bounds.left + gap, bounds.right - width - gap))}px`;
    node.style.top = `${clamp(y, bounds.top + gap, maxTop)}px`;
  }
}
