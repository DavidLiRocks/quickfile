import type { OutlineTarget } from '../domain/outline';
import { icon } from './icons';
import { OutlineController, type OutlineLevels } from './outline-controller';
import type { ReadingWorkspace } from './reading-workspace';

export interface OutlineLabels {
  tree: string; empty: string; expand(label: string): string; collapse(label: string): string; unavailable(label: string): string;
  untitled?: string;
  levels?: { name: string; auto: string; through(level: number): string; contains: string };
}
export const defaultOutlineLabels: OutlineLabels = {
  tree: '文档大纲', empty: '未找到标题', expand: label => `展开 ${label}`,
  collapse: label => `折叠 ${label}`, unavailable: label => `${label}（无有效目标）`,
};
interface Row { identity: number; root: HTMLElement; label: HTMLButtonElement; fold: HTMLButtonElement; group: HTMLElement }
function place(parent: HTMLElement, nodes: readonly HTMLElement[]): void {
  const keep = new Set(nodes); for (const node of [...parent.childNodes]) if (!keep.has(node as HTMLElement)) node.remove();
  nodes.forEach((node, index) => { if (parent.children[index] !== node) parent.insertBefore(node, parent.children[index] ?? null); });
}
/** DOM-only tree. All callbacks use the current model, never a previous parse's target. */
export class OutlineTreeView {
  private readonly tree = document.createElement('div');
  private readonly levels = document.createElement('button');
  private readonly resize = new ResizeObserver(() => this.placeControls());
  private titles: HTMLButtonElement[] = [];
  private besideControls: HTMLButtonElement[] = [];
  private readonly rows = new Map<string, Row>();
  private marked?: HTMLButtonElement;
  private entry?: Row;
  private readonly unsubscribe: () => void;
  private disposed = false;
  constructor(private readonly host: HTMLElement, readonly controller: OutlineController, private readonly options: {
    navigate(target: OutlineTarget): void; labels?: OutlineLabels; direction?: () => 'ltr' | 'rtl';
    toolbarButton?: HTMLButtonElement; choices?: Pick<ReadingWorkspace, 'openChoices' | 'closeChoices'>;
  }) {
    this.tree.setAttribute('role', 'list'); this.tree.addEventListener('keydown', this.key);
    this.levels.type = 'button';
    this.levels.className = 'outline-levels';
    this.levels.setAttribute('aria-haspopup', 'menu');
    this.levels.setAttribute('aria-expanded', 'false');
    this.levels.append(icon('ordered-list'));
    this.levels.onclick = () => {
      const labels = this.labels.levels;
      if (!labels || !this.levels.isConnected) return;
      const choice = (value: OutlineLevels) => ({
        label: value === 'auto' ? labels.auto : labels.through(value),
        checked: value === controller.displayLevels,
        run: () => {
          if (this.disposed) return;
          controller.setLevels(value);
          this.revealCurrent();
        },
      });
      this.options.choices?.openChoices(this.levels, labels.name, [
        choice('auto'), ...Array.from({ length: controller.depth }, (_, i) => choice(i + 1)),
      ]);
    };
    this.levels.onkeydown = event => {
      if (event.key === 'ArrowDown') { event.preventDefault(); this.levels.click(); }
    };
    host.addEventListener('scroll', this.fitControls);
    this.resize.observe(host);
    if (options.toolbarButton) this.resize.observe(options.toolbarButton);
    this.unsubscribe = controller.subscribe(positionOnly => {
      if (positionOnly) this.markCurrent(true);
      else this.render();
    });
    this.render();
    this.revealCurrent();
  }
  private get labels(): OutlineLabels { return this.options.labels ?? defaultOutlineLabels; }
  /** The workspace mounts this menu outside the floating panel. */
  get levelMenu(): HTMLElement | null {
    const id = this.levels.getAttribute('aria-controls');
    return id && this.levels.getAttribute('aria-expanded') === 'true' ? document.getElementById(id) : null;
  }
  setLabels(labels: OutlineLabels): void { this.options.labels = labels; this.render(); }
  private renderLevels(): void {
    const labels = this.labels.levels;
    const { choices } = this.options;
    if (!labels || !choices || this.controller.depth < 2) {
      this.removeControls();
      return;
    }
    choices.closeChoices(this.levels);
    this.levels.setAttribute('aria-label', labels.name);
    const level = this.controller.displayLevels;
    this.levels.title = `${labels.name} · ${level === 'auto' ? labels.auto : labels.through(level)}`;
    this.placeControls();
  }
  private placeControls(): void {
    const { toolbarButton, choices } = this.options;
    if (this.disposed || !choices || !this.labels.levels || this.controller.depth < 2) return;
    // Keep the first heading readable in a narrow HTML split pane.
    const toolbar = toolbarButton?.closest('.rw-toolbar');
    const anchor = toolbar && toolbarButton && this.host.clientWidth < 142 ? toolbarButton : this.host;
    if (this.levels.parentNode === anchor.parentNode) return;
    choices.closeChoices(this.levels);
    this.levels.classList.toggle('rw-icon-button', anchor === toolbarButton);
    anchor.after(this.levels);
    this.fitControls();
  }
  private removeControls(): void {
    this.options.choices?.closeChoices(this.levels);
    this.levels.remove();
  }
  // Only shorten the one or two rows currently under the fixed buttons.
  private readonly fitControls = () => {
    const height = this.levels.parentNode === this.host.parentNode ? this.levels.offsetHeight : 0;
    const first = height ? Math.max(0, this.host.scrollTop) / height : 0;
    const next = height ? this.titles.slice(Math.floor(first), Math.ceil(first) + 1) : [];
    for (const title of this.besideControls) if (!next.includes(title)) title.classList.remove('beside-controls');
    for (const title of next) title.classList.add('beside-controls');
    this.besideControls = next;
  };
  private revealCurrent(): void {
    const id = this.controller.visibleCurrent();
    if (id) this.ensureVisible(id);
    else this.host.scrollTop = 0;
  }
  private markCurrent(follow = false): void {
    const id = this.controller.visibleCurrent();
    this.marked?.removeAttribute('aria-current');
    this.marked?.removeAttribute('aria-description');
    this.marked?.classList.remove('contains-current');
    const label = this.marked = id ? this.rows.get(id)?.label : undefined;
    if (label && id) {
      if (id === this.controller.currentId) label.setAttribute('aria-current', 'location');
      else {
        label.classList.add('contains-current');
        if (this.labels.levels) label.setAttribute('aria-description', this.labels.levels.contains);
      }
      if (follow && !this.host.matches(':hover, :focus-within')) this.ensureVisible(id);
    }
    if (!this.tree.contains(document.activeElement)) this.setEntry(id ?? this.tree.firstElementChild?.getAttribute('data-outline-id'));
  }
  private focus(id: string): void {
    this.rows.get(id)?.label.focus({ preventScroll: true });
    this.ensureVisible(id);
  }
  private ensureVisible(id: string): void {
    // A branch owns its whole group, so its box may span thousands of pixels.
    // Keep the title visible using only the outline viewport's scroll offset.
    const label = this.rows.get(id)?.label; if (!label) return;
    const bounds = label.getBoundingClientRect(), viewport = this.host.getBoundingClientRect();
    const top = viewport.top + this.host.clientTop, bottom = top + this.host.clientHeight;
    if (bounds.top < top) this.host.scrollTop += bounds.top - top;
    else if (bounds.bottom > bottom) this.host.scrollTop += bounds.bottom - bottom;
  }
  private render(): void {
    if (this.disposed) return;
    const ownedFocus = this.tree.contains(document.activeElement);
    const visible = this.controller.visible(), keep = new Set(visible.map(node => node.item.id));
    this.renderLevels();
    this.tree.setAttribute('aria-label', this.labels.tree);
    const groups = new Map<HTMLElement, HTMLElement[]>(); groups.set(this.tree, []);
    for (const { item, parentId, depth, identity } of visible) {
      let row = this.rows.get(item.id);
      if (row && row.identity !== identity) { row.root.remove(); this.rows.delete(item.id); row = undefined; }
      if (!row) {
        const root = document.createElement('div'), label = document.createElement('button'), fold = document.createElement('button'), group = document.createElement('div');
        root.setAttribute('role', 'listitem'); root.className = 'outline-node'; root.dataset.outlineId = item.id;
        label.className = 'outline-item'; label.type = 'button'; label.tabIndex = -1;
        fold.className = 'outline-fold'; fold.type = 'button'; fold.tabIndex = -1;
        group.setAttribute('role', 'list');
        group.id = `${this.host.parentElement!.id}-group-${identity}`;
        fold.setAttribute('aria-controls', group.id);
        root.append(label, fold, group); row = { identity, root, label, fold, group }; this.rows.set(item.id, row);
        const live = () => !this.disposed && this.rows.get(item.id)?.root === root && this.host.contains(root);
        label.onclick = () => {
          if (!live()) return;
          const target = this.controller.node(item.id)?.item.target;
          if (target) { this.controller.focus(item.id); this.controller.setCurrent(item.id); this.options.navigate(target); }
        };
        label.onfocus = () => { this.controller.focus(item.id); this.setEntry(item.id); };
        fold.onpointerdown = event => { if (event.button === 0) event.preventDefault(); };
        fold.onclick = () => {
          if (!live()) return;
          const focusedTitle = this.tree.contains(document.activeElement) && document.activeElement !== fold;
          this.controller.toggle(item.id);
          if (focusedTitle) this.focus(item.id);
        };
      }
      const label = item.label || this.labels.untitled || '…';
      row.label.textContent = label;
      row.label.title = item.target ? label : this.labels.unavailable(label);
      row.label.disabled = !item.target;
      row.root.style.setProperty('--outline-depth', String(depth));
      const expanded = this.controller.expanded(item.id);
      row.fold.hidden = !this.controller.canFold(item.id);
      row.group.hidden = !expanded;
      if (!row.fold.hidden) {
        row.fold.setAttribute('aria-expanded', String(expanded));
        if (!row.fold.firstChild) row.fold.append(icon('right'));
        row.fold.title = expanded ? this.labels.collapse(label) : this.labels.expand(label);
        row.fold.setAttribute('aria-label', row.fold.title);
      }
      groups.set(row.group, []);
      const parent = parentId ? this.rows.get(parentId)!.group : this.tree; groups.get(parent)!.push(row.root);
    }
    for (const [id, row] of this.rows) if (!keep.has(id)) { row.root.remove(); this.rows.delete(id); }
    for (const [group, nodes] of groups) place(group, nodes);
    if (!visible.length) {
      const empty = document.createElement('p'); empty.className = 'outline-empty'; empty.textContent = this.labels.empty; place(this.host, [empty]);
    } else place(this.host, [this.tree]);
    this.titles = visible.map(node => this.rows.get(node.item.id)!.label);
    this.fitControls();
    // A restored position can arrive after the HTML column is already open.
    this.markCurrent(!this.marked);
    if (ownedFocus && !this.tree.contains(document.activeElement) && this.controller.focusedId) this.focus(this.controller.focusedId);
  }
  // Tab reaches both actions on one row, without requiring two stops per heading.
  private setEntry(id: string | null | undefined): void {
    if (this.entry) this.entry.label.tabIndex = this.entry.fold.tabIndex = -1;
    this.entry = id ? this.rows.get(id) : undefined;
    if (this.entry) {
      this.entry.label.tabIndex = 0;
      if (!this.entry.fold.hidden) this.entry.fold.tabIndex = 0;
    }
  }
  private readonly key = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const id = (event.target as HTMLElement).closest<HTMLElement>('.outline-node')?.dataset.outlineId;
    const node = id ? this.controller.node(id) : undefined; if (!id || !node) return;
    const rtl = (this.options.direction?.() ?? window.getComputedStyle(this.host).direction) === 'rtl';
    const open = rtl ? 'ArrowLeft' : 'ArrowRight', close = rtl ? 'ArrowRight' : 'ArrowLeft';
    if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
      const ids = this.controller.visible().map(node => node.item.id), index = ids.indexOf(id);
      event.preventDefault(); this.focus(ids[event.key === 'Home' ? 0 : event.key === 'End' ? ids.length - 1 : Math.max(0, Math.min(ids.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))]);
    } else if (event.key === open) {
      event.preventDefault(); if (node.item.children.length && !this.controller.expanded(id)) this.controller.setExpanded(id, true);
      else if (node.item.children[0]) this.focus(node.item.children[0].id);
      this.ensureVisible(this.controller.focusedId ?? id);
    } else if (event.key === close) {
      event.preventDefault();
      if (this.controller.canFold(id) && this.controller.expanded(id)) this.controller.setExpanded(id, false);
      else if (node.parentId) this.focus(node.parentId);
      this.ensureVisible(this.controller.focusedId ?? id);
    }
  };
  dispose(): void {
    this.disposed = true;
    this.unsubscribe();
    this.resize.disconnect();
    this.removeControls();
    this.host.removeEventListener('scroll', this.fitControls);
    this.tree.removeEventListener('keydown', this.key);
    this.rows.clear();
    this.host.replaceChildren();
  }
}
