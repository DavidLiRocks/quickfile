import type { ReadingOrder } from '../app/document-store';
import type { ReadingGroup } from '../domain/document';
import type { MoveTarget } from './sidebar-drag';
export const SIDEBAR_ROW_HEIGHT = 36;
const HEADER = 32, EMPTY = 48, FOOTER = 8;
export interface LogicalGroup { group: ReadingGroup; ids: readonly string[]; top: number; bodyTop: number; height: number }
/** CSS-pixel geometry for the complete sequence, independent of mounted rows. */
export class SidebarListModel {
  groups: readonly LogicalGroup[] = [];
  private order?: ReadingOrder;
  private reveal = false;
  private readonly locations = new Map<string, { group: LogicalGroup; index: number }>();
  setOrder(order: ReadingOrder, revealEmptyPinned = false): void {
    if (order === this.order && revealEmptyPinned === this.reveal) return;
    this.order = order; this.reveal = revealEmptyPinned; this.locations.clear();
    const groups: LogicalGroup[] = []; let top = 0;
    for (const group of ['pinned', 'reading'] as const) {
      const ids = group === 'pinned' ? order.pinnedIds : order.readingIds;
      if (group === 'pinned' && !ids.length && !revealEmptyPinned) continue;
      const value = { group, ids, top, bodyTop: top + HEADER, height: HEADER + Math.max(ids.length * SIDEBAR_ROW_HEIGHT, ids.length ? 0 : EMPTY) + FOOTER };
      groups.push(value); ids.forEach((id, index) => this.locations.set(id, { group: value, index })); top += value.height;
    }
    this.groups = groups;
  }
  offset(id: string): number | null { const at = this.locations.get(id); return at ? at.group.bodyTop + at.index * SIDEBAR_ROW_HEIGHT : null; }
  groupAtOffset(y: number): LogicalGroup | null { return y < 0 ? null : this.groups.find(group => y >= group.top && y < group.top + group.height) ?? this.groups.at(-1) ?? null; }
  itemAtOffset(y: number): string | null { const group = this.groupAtOffset(y); return group?.ids[Math.floor((y - group.bodyTop) / SIDEBAR_ROW_HEIGHT)] ?? null; }
  beforeIdAt(y: number, excludingId: string): MoveTarget | null {
    const group = this.groupAtOffset(y); if (!group) return null;
    let index = Math.max(0, Math.min(group.ids.length, Math.floor((y - group.bodyTop + SIDEBAR_ROW_HEIGHT / 2) / SIDEBAR_ROW_HEIGHT)));
    if (group.ids[index] === excludingId) index++;
    return { documentId: excludingId, targetGroup: group.group, beforeId: group.ids[index] ?? null };
  }
  insertionOffset(target: MoveTarget): number {
    return target.beforeId ? this.offset(target.beforeId) ?? 0 : (this.groups.find(group => group.group === target.targetGroup)?.bodyTop ?? 0)
      + (this.groups.find(group => group.group === target.targetGroup)?.ids.length ?? 0) * SIDEBAR_ROW_HEIGHT;
  }
  visible(scrollTop: number, height: number, overscan = 12): readonly { id: string; group: ReadingGroup; index: number; total: number }[] {
    const result: { id: string; group: ReadingGroup; index: number; total: number }[] = [];
    for (const group of this.groups) {
      const first = Math.max(0, Math.floor((scrollTop - group.bodyTop) / SIDEBAR_ROW_HEIGHT) - overscan);
      const end = Math.min(group.ids.length, Math.ceil((scrollTop + height - group.bodyTop) / SIDEBAR_ROW_HEIGHT) + overscan);
      for (let index = first; index < end; index++) result.push({ id: group.ids[index], group: group.group, index, total: group.ids.length });
    }
    return result;
  }
}
