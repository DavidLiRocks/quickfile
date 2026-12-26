import type { OutlineItem } from '../domain/outline';

export interface OutlineNode { readonly item: OutlineItem; readonly parentId: string | null; readonly depth: number; readonly index: number; readonly identity: number }
export type OutlineLevels = 'auto' | number;
// Roughly one column of headings. Short documents never need an extra click.
const COMPACT_AFTER = 24;

/** Per-document/request runtime. Expansion is deliberately not session-persistent. */
export class OutlineController {
  initialized = false;
  focusedId: string | null = null;
  currentId: string | null = null;
  private nodes = new Map<string, OutlineNode>();
  private roots: readonly OutlineItem[] = [];
  get hasItems(): boolean { return this.roots.length > 0; }
  /** Document order, independent of tree expansion state. */
  get orderedNodes(): ReadonlyMap<string, OutlineNode> { return this.nodes; }
  private overrides = new Map<string, boolean>();
  private readonly readingPath = new Set<string>();
  private awaitingPosition = false;
  private maxDepth = 0;
  private titleId?: string;
  get usesLevels(): boolean { return this.levels !== undefined; }
  get depth(): number { return this.maxDepth; }
  get displayLevels(): OutlineLevels {
    return this.levels === 'auto' ? 'auto' : Math.min(this.levels ?? 2, this.depth);
  }
  private get visibleDepth(): number {
    return this.levels === 'auto' ? (this.nodes.size <= COMPACT_AFTER ? this.depth : 2) : this.levels ?? 2;
  }
  /** Rows above the chosen cutoff are always open. Deeper branches
   * revealed by the reader still need controls to close them again. */
  canFold(id: string): boolean {
    const node = this.nodes.get(id);
    return !!node?.item.children.length && (this.levels === undefined || node.depth >= this.visibleDepth);
  }
  private signature = '';
  private nextIdentity = 0;
  private readonly listeners = new Set<(positionOnly: boolean) => void>();
  constructor(private levels?: OutlineLevels) {}
  get explicitExpansion(): ReadonlyMap<string, boolean> { return new Map(this.overrides); }
  node(id: string): OutlineNode | undefined { return this.nodes.get(id); }
  subscribe(listener: (positionOnly: boolean) => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  private changed(positionOnly = false): void { for (const listener of this.listeners) listener(positionOnly); }
  update(items: readonly OutlineItem[], phase: 'pending' | 'committed' = 'committed'): void {
    if (phase === 'pending') return;
    const title = this.usesLevels && items.length === 1 && items[0].documentTitle ? items[0] : undefined;
    this.titleId = title?.id;
    if (title) items = title.children;
    const next = new Map<string, OutlineNode>(), labels = new Map<string, number>();
    let maxDepth = 0;
    const visit = (items: readonly OutlineItem[], parentId: string | null, depth: number) => {
      for (const item of items) {
        if (next.has(item.id)) throw new TypeError('Duplicate outline ID');
        maxDepth = Math.max(maxDepth, depth);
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
    for (const id of this.readingPath) {
      if (this.nodes.get(id)?.identity !== next.get(id)?.identity) this.readingPath.delete(id);
    }
    const oldParents = this.nodes;
    this.nodes = next; this.roots = items; this.signature = signature; this.initialized = true;
    this.maxDepth = maxDepth;
    for (const id of this.overrides.keys()) if (!this.canFold(id)) this.overrides.delete(id);
    if (this.currentId === this.titleId) this.currentId = items[0]?.id ?? null;
    else if (this.currentId && !next.has(this.currentId)) this.currentId = null;
    if (changed) this.prepareOverview();
    const visible = new Set(this.visible().map(node => node.item.id));
    let focused = this.focusedId;
    while (focused && !visible.has(focused)) focused = next.get(focused)?.parentId ?? oldParents.get(focused)?.parentId ?? null;
    this.focusedId = focused ?? this.roots[0]?.id ?? null;
    this.changed();
  }
  /** Snapshot the reading path on open, never follow it by folding rows during scroll. */
  prepareOverview(): void {
    if (this.overrides.size) return;
    this.readingPath.clear();
    this.awaitingPosition = false;
    if (this.levels !== 'auto' || this.nodes.size <= COMPACT_AFTER) return;
    this.awaitingPosition = !this.currentId;
    let id = this.currentId && this.nodes.get(this.currentId)?.parentId;
    while (id) {
      this.readingPath.add(id);
      id = this.nodes.get(id)?.parentId;
    }
  }
  setLevels(levels: OutlineLevels): void {
    this.levels = levels;
    this.overrides.clear();
    this.prepareOverview();
    this.focusedId = this.visibleCurrent() ?? this.roots[0]?.id ?? null;
    this.changed();
  }
  expanded(id: string): boolean {
    const node = this.nodes.get(id);
    if (!node?.item.children.length) return false;
    const preset = node.depth < this.visibleDepth || this.readingPath.has(id);
    return this.overrides.get(id) ?? preset;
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
    if (!this.canFold(id)) return;
    this.awaitingPosition = false;
    this.overrides.set(id, expanded);
    if (!expanded) {
      let ancestor = this.focusedId;
      while (ancestor) { if (ancestor === id) { this.focusedId = id; break; } ancestor = this.nodes.get(ancestor)?.parentId ?? null; }
    }
    this.changed();
  }
  toggle(id: string): void { this.setExpanded(id, !this.expanded(id)); }
  focus(id: string): void { if (this.nodes.has(id)) this.focusedId = id; }
  setCurrent(id: string | null): void {
    if (id === this.titleId) id = this.roots[0]?.id ?? null;
    if (id === this.currentId) return;
    this.currentId = id;
    const initial = this.awaitingPosition && !!id && this.nodes.has(id);
    if (initial) this.prepareOverview();
    this.changed(!initial);
  }
  visibleCurrent(): string | null {
    const current = this.currentId && this.nodes.get(this.currentId);
    if (!current) return null;
    let id = current.item.id, parent = current.parentId;
    while (parent) {
      if (!this.expanded(parent)) id = parent;
      parent = this.nodes.get(parent)?.parentId ?? null;
    }
    return id;
  }
  /** Compatibility for old collapsed-ID consumers; defaults still remain independent. */
  importCollapsed(ids: ReadonlySet<string>): void {
    for (const id of ids) if (this.canFold(id)) this.overrides.set(id, false);
    this.changed();
  }
}
