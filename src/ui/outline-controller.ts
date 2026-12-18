import type { OutlineItem } from '../domain/outline';

export interface OutlineNode { readonly item: OutlineItem; readonly parentId: string | null; readonly depth: number; readonly index: number; readonly identity: number }
/** Per-document/request runtime. Expansion is deliberately not session-persistent. */
export class OutlineController {
  initialized = false;
  focusedId: string | null = null;
  currentId: string | null = null;
  private nodes = new Map<string, OutlineNode>();
  private roots: readonly OutlineItem[] = [];
  get hasItems(): boolean { return this.roots.length > 0; }
  /** Document order, independent of the Quick Look tree's expansion state. */
  get orderedNodes(): ReadonlyMap<string, OutlineNode> { return this.nodes; }
  private overrides = new Map<string, boolean>();
  private signature = '';
  private nextIdentity = 0;
  private readonly listeners = new Set<() => void>();
  get explicitExpansion(): ReadonlyMap<string, boolean> { return new Map(this.overrides); }
  node(id: string): OutlineNode | undefined { return this.nodes.get(id); }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  private changed(): void { for (const listener of this.listeners) listener(); }
  update(items: readonly OutlineItem[], phase: 'pending' | 'committed' = 'committed'): void {
    if (phase === 'pending') return;
    const next = new Map<string, OutlineNode>(), labels = new Map<string, number>();
    const visit = (items: readonly OutlineItem[], parentId: string | null, depth: number) => {
      for (const item of items) {
        if (next.has(item.id)) throw new TypeError('Duplicate outline ID');
        next.set(item.id, { item, parentId, depth, index: next.size, identity: 0 }); labels.set(item.label, (labels.get(item.label) ?? 0) + 1);
        visit(item.children, item.id, depth + 1);
      }
    };
    visit(items, null, 1);
    const identity = (node: OutlineNode) => JSON.stringify([node.item.label, node.item.level,
      node.item.target?.kind, node.item.target?.kind === 'pdf' ? node.item.target : null]);
    const signature = JSON.stringify([...next].map(([id, node]) => [id, node.parentId, identity(node)]));
    const changed = signature !== this.signature;
    const oldLabels = new Map<string, number>();
    for (const node of this.nodes.values()) oldLabels.set(node.item.label, (oldLabels.get(node.item.label) ?? 0) + 1);
    const groups = (nodes: ReadonlyMap<string, OutlineNode>) => {
      const grouped = new Map<string, string[]>();
      for (const [id, node] of nodes) {
        const list = grouped.get(node.item.label) ?? [];
        list.push(JSON.stringify([id, node.parentId, node.item.children.map(child => child.id), node.item.target?.kind === 'pdf' ? node.item.target : null]));
        grouped.set(node.item.label, list);
      }
      return grouped;
    };
    const previousGroups = groups(this.nodes), nextGroups = groups(next);
    const ambiguous = (after: OutlineNode) => changed && Math.max(labels.get(after.item.label) ?? 0, oldLabels.get(after.item.label) ?? 0) > 1
      && JSON.stringify(previousGroups.get(after.item.label)) !== JSON.stringify(nextGroups.get(after.item.label));
    const reliable = (before: OutlineNode | undefined, after: OutlineNode) => !!before && identity(before) === identity(after) && !ambiguous(after);
    for (const [id, after] of next) next.set(id, { ...after, identity: this.nodes.has(id) && !ambiguous(after) ? this.nodes.get(id)!.identity : ++this.nextIdentity });
    for (const [id] of this.overrides) {
      const before = this.nodes.get(id), after = next.get(id);
      if (!after?.item.children.length || !reliable(before, after)) this.overrides.delete(id);
    }
    const oldParents = this.nodes;
    this.nodes = next; this.roots = items; this.signature = signature; this.initialized = true;
    const visible = new Set(this.visible().map(node => node.item.id));
    let focused = this.focusedId;
    while (focused && !visible.has(focused)) focused = next.get(focused)?.parentId ?? oldParents.get(focused)?.parentId ?? null;
    this.focusedId = focused ?? this.visible()[0]?.item.id ?? null;
    if (this.currentId && !next.has(this.currentId)) this.currentId = null;
    this.changed();
  }
  expanded(id: string): boolean {
    const node = this.nodes.get(id);
    return !!node?.item.children.length && (this.overrides.get(id) ?? node.depth === 1);
  }
  visible(): readonly OutlineNode[] {
    const result: OutlineNode[] = [];
    const visit = (items: readonly OutlineItem[]) => { for (const item of items) {
      const node = this.nodes.get(item.id); if (!node) continue; result.push(node);
      if (this.expanded(item.id)) visit(item.children);
    } };
    visit(this.roots); return result;
  }
  setExpanded(id: string, expanded: boolean): void {
    const node = this.nodes.get(id); if (!node?.item.children.length) return;
    this.overrides.set(id, expanded);
    if (!expanded) {
      let ancestor = this.focusedId;
      while (ancestor) { if (ancestor === id) { this.focusedId = id; break; } ancestor = this.nodes.get(ancestor)?.parentId ?? null; }
    }
    this.changed();
  }
  toggle(id: string): void { this.setExpanded(id, !this.expanded(id)); }
  focus(id: string): void { if (this.nodes.has(id)) this.focusedId = id; }
  setCurrent(id: string | null): void { if (id === this.currentId) return; this.currentId = id; this.changed(); }
  visibleCurrent(): string | null {
    const visible = new Set(this.visible().map(node => node.item.id)); let id = this.currentId;
    while (id && !visible.has(id)) id = this.nodes.get(id)?.parentId ?? null;
    return id;
  }
  /** Compatibility for old collapsed-ID consumers; defaults still remain independent. */
  importCollapsed(ids: ReadonlySet<string>): void {
    for (const [id, node] of this.nodes) if (node.item.children.length && ids.has(id)) this.overrides.set(id, false);
    this.changed();
  }
}
