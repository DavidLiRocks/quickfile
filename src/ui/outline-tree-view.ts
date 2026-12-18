import type { OutlineTarget } from '../domain/outline';
import { icon } from './icons';
import { OutlineController } from './outline-controller';

export interface OutlineLabels {
  tree: string; empty: string; expand(label: string): string; collapse(label: string): string; unavailable(label: string): string;
  untitled?: string;
}
export const defaultOutlineLabels: OutlineLabels = {
  tree: '文档大纲', empty: '未找到标题', expand: label => `展开 ${label}`,
  collapse: label => `折叠 ${label}`, unavailable: label => `${label}（无有效目标）`,
};
interface Row { identity: number; root: HTMLElement; label: HTMLElement; fold: HTMLButtonElement; group: HTMLElement }
function place(parent: HTMLElement, nodes: readonly HTMLElement[]): void {
  const keep = new Set(nodes); for (const node of [...parent.childNodes]) if (!keep.has(node as HTMLElement)) node.remove();
  nodes.forEach((node, index) => { if (parent.children[index] !== node) parent.insertBefore(node, parent.children[index] ?? null); });
}
/** DOM-only tree. All callbacks use the current model, never a previous parse's target. */
export class OutlineTreeView {
  private readonly tree = document.createElement('div');
  private readonly rows = new Map<string, Row>();
  private readonly unsubscribe: () => void;
  private disposed = false;
  constructor(private readonly host: HTMLElement, readonly controller: OutlineController, private readonly options: {
    navigate(target: OutlineTarget): void; labels?: OutlineLabels; direction?: () => 'ltr' | 'rtl';
  }) {
    this.tree.setAttribute('role', 'tree'); this.tree.addEventListener('keydown', this.key);
    this.unsubscribe = controller.subscribe(() => this.render()); this.render();
  }
  private get labels(): OutlineLabels { return this.options.labels ?? defaultOutlineLabels; }
  refresh(): void { this.render(); }
  setLabels(labels: OutlineLabels): void { this.options.labels = labels; this.render(); }
  private focus(id: string): void {
    this.controller.focus(id); this.render(); this.rows.get(id)?.root.focus({ preventScroll: true });
    this.ensureVisible(id);
  }
  private ensureVisible(id: string): void {
    // A treeitem owns its whole group, so its box may span thousands of pixels.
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
    const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[role=treeitem]')?.dataset.outlineId;
    const visible = this.controller.visible(), current = this.controller.visibleCurrent(), keep = new Set(visible.map(node => node.item.id));
    this.tree.setAttribute('aria-label', this.labels.tree);
    const groups = new Map<HTMLElement, HTMLElement[]>(); groups.set(this.tree, []);
    for (const { item, parentId, depth, identity } of visible) {
      let row = this.rows.get(item.id);
      if (row && row.identity !== identity) { row.root.remove(); this.rows.delete(item.id); row = undefined; }
      if (!row) {
        const root = document.createElement('div'), label = document.createElement('span'), fold = document.createElement('button'), group = document.createElement('div');
        root.setAttribute('role', 'treeitem'); root.className = 'outline-node'; root.dataset.outlineId = item.id;
        label.className = 'outline-item'; label.setAttribute('role', 'button'); fold.className = 'outline-fold'; fold.type = 'button'; fold.tabIndex = -1; group.setAttribute('role', 'group');
        root.append(fold, label, group); row = { identity, root, label, fold, group }; this.rows.set(item.id, row);
        const live = () => !this.disposed && this.rows.get(item.id)?.root === root && this.host.contains(root);
        root.onclick = event => {
          if (!live() || (event.target as Element).closest('[role=treeitem]') !== root || fold.contains(event.target as Node)) return;
          const target = this.controller.node(item.id)?.item.target;
          if (target) { this.controller.focus(item.id); this.controller.setCurrent(item.id); this.options.navigate(target); }
        };
        root.onfocus = event => { if (event.target === root) { this.controller.focus(item.id); this.syncTabIndex(); } };
        fold.onpointerdown = event => { if (event.button === 0) event.preventDefault(); };
        fold.onclick = event => {
          event.stopPropagation(); if (!live()) return;
          const owned = this.tree.contains(document.activeElement); this.controller.toggle(item.id);
          if (owned) this.focus(item.id);
        };
      }
      const label = item.label || this.labels.untitled || '…';
      row.label.textContent = label; row.root.setAttribute('aria-label', label); row.root.title = item.target ? label : this.labels.unavailable(label);
      row.root.setAttribute('aria-level', String(depth)); row.root.style.setProperty('--outline-depth', String(depth));
      row.fold.hidden = !item.children.length; row.group.hidden = !this.controller.expanded(item.id);
      if (item.children.length) {
        const expanded = this.controller.expanded(item.id); row.root.setAttribute('aria-expanded', String(expanded));
        if (!row.fold.firstChild) row.fold.append(icon('right'));
        row.fold.setAttribute('aria-label', expanded ? this.labels.collapse(label) : this.labels.expand(label));
      } else row.root.removeAttribute('aria-expanded');
      row.root.removeAttribute('aria-disabled');
      if (!item.target) {
        row.label.setAttribute('aria-disabled', 'true'); row.label.setAttribute('aria-label', this.labels.unavailable(label));
        row.root.setAttribute('aria-description', this.labels.unavailable(label));
      } else { row.label.removeAttribute('aria-disabled'); row.label.removeAttribute('aria-label'); row.root.removeAttribute('aria-description'); }
      row.label.classList.toggle('current-heading', current === item.id);
      row.root.classList.toggle('current-heading', current === item.id);
      if (current === item.id) row.root.setAttribute('aria-current', 'location'); else row.root.removeAttribute('aria-current');
      groups.set(row.group, []);
      const parent = parentId ? this.rows.get(parentId)!.group : this.tree; groups.get(parent)!.push(row.root);
    }
    for (const [id, row] of this.rows) if (!keep.has(id)) { row.root.remove(); this.rows.delete(id); }
    for (const [group, nodes] of groups) place(group, nodes);
    if (!visible.length) {
      const empty = document.createElement('p'); empty.className = 'outline-empty'; empty.textContent = this.labels.empty; place(this.host, [empty]);
    } else place(this.host, [this.tree]);
    this.syncTabIndex();
    if (ownedFocus && (focused !== this.controller.focusedId || !this.tree.contains(document.activeElement))) {
      this.rows.get(this.controller.focusedId ?? '')?.root.focus({ preventScroll: true });
      if (this.controller.focusedId) this.ensureVisible(this.controller.focusedId);
    }
  }
  private syncTabIndex(): void { for (const [id, row] of this.rows) row.root.tabIndex = id === this.controller.focusedId ? 0 : -1; }
  private readonly key = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    if ((event.target as Element).closest('.outline-fold')) return;
    const id = (event.target as HTMLElement).closest<HTMLElement>('[role=treeitem]')?.dataset.outlineId;
    const node = id ? this.controller.node(id) : undefined; if (!id || !node) return;
    const ids = this.controller.visible().map(node => node.item.id), index = ids.indexOf(id);
    const rtl = (this.options.direction?.() ?? window.getComputedStyle(this.host).direction) === 'rtl';
    const open = rtl ? 'ArrowLeft' : 'ArrowRight', close = rtl ? 'ArrowRight' : 'ArrowLeft';
    if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
      event.preventDefault(); this.focus(ids[event.key === 'Home' ? 0 : event.key === 'End' ? ids.length - 1 : Math.max(0, Math.min(ids.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))]);
    } else if (event.key === open) {
      event.preventDefault(); if (node.item.children.length && !this.controller.expanded(id)) this.controller.setExpanded(id, true);
      else if (node.item.children[0]) this.focus(node.item.children[0].id);
      this.ensureVisible(this.controller.focusedId ?? id);
    } else if (event.key === close) {
      event.preventDefault(); if (this.controller.expanded(id)) this.controller.setExpanded(id, false); else if (node.parentId) this.focus(node.parentId);
      this.ensureVisible(this.controller.focusedId ?? id);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault(); if (node.item.target) { this.controller.setCurrent(id); this.options.navigate(node.item.target); }
    }
  };
  dispose(): void { this.disposed = true; this.unsubscribe(); this.tree.removeEventListener('keydown', this.key); this.rows.clear(); this.host.replaceChildren(); }
}
