import { describe, expect, it, vi } from 'vitest';
import { assertReadingOrder, createDocumentState, displayedDocumentIds, documentEntry, DocumentStore } from '../../src/app/document-store';
import { defaultViewState, immutableIds, type DocumentEntry } from '../../src/domain/document';
import { sessionContent } from '../../src/session/snapshot';
import { parseSessionSnapshot } from '../../src/session/schema';
import { SessionCoordinator } from '../../src/session/coordinator';
import { OutlineController } from '../../src/ui/outline-controller';
import { SidebarListModel, SIDEBAR_ROW_HEIGHT } from '../../src/ui/sidebar-list-model';
import { effectiveSplitRatio } from '../../src/ui/reading-splitter';
import { MemorySettingsService } from '../../src/ui/reading-preferences';
import type { OutlineItem } from '../../src/domain/outline';

export const entries = (count: number): DocumentEntry[] => Array.from({ length: count }, (_, index) => ({
  id: `d${index}`, fileRef: `r${index}`, displayName: `Document ${index}.md`, displayPath: `/synthetic/${index}.md`, kind: 'markdown', language: null,
  group: index < count / 10 ? 'pinned' : 'reading', addedAt: 1, addedSequence: index + 1, groupJoinedAt: 1,
  pinnedAt: index < count / 10 ? 1 : null, pinOrder: index < count / 10 ? index + 1 : null,
  lastActivatedAt: 0, lastActivatedOrder: 0, status: 'idle', lastError: null, reloadError: null,
  viewState: defaultViewState('markdown'), collapsedOutlineIds: immutableIds(),
}));
const tree = (id: string, children: readonly OutlineItem[] = [], label = id): OutlineItem => ({ id, label, level: 1, children, target: { kind: 'markdown', blockId: id, sourceLine: 0 } });

describe('M1 complete metadata and lazy persistence', () => {
  for (const count of [1000, 10000]) it(`keeps full order, bounded windows and v2 for ${count} entries`, () => {
    const initial = createDocumentState(entries(count), 'd0'), store = new DocumentStore(initial);
    const order = displayedDocumentIds(initial), start = performance.now();
    for (let index = 1; index <= 100; index++) store.dispatch({ type: 'NAVIGATE_ADJACENT', direction: 'next', at: index });
    expect(store.getSnapshot().activeDocumentId).toBe('d100');
    expect(store.getSnapshot().order).toBe(initial.order); expect(displayedDocumentIds(store.getSnapshot())).toBe(order);
    expect(store.getSnapshot().orderRevision).toBe(0); expect(documentEntry(store.getSnapshot(), 'd100')?.id).toBe('d100');
    const content = sessionContent(store.getSnapshot()); expect(parseSessionSnapshot({ ...content, revision: 1 }).documents).toHaveLength(count);
    const geometry = new SidebarListModel(); geometry.setOrder(initial.order);
    for (let top = 0; top < count * SIDEBAR_ROW_HEIGHT; top += 500) expect(geometry.visible(top, 800).length).toBeLessThanOrEqual(200);
    console.info(JSON.stringify({ kind: 'synthetic-store-diagnostic', count, actions: 100, totalMs: performance.now() - start }));
  });
  it('validates membership without array includes and rejects corrupt boundary data', () => {
    const state = createDocumentState(entries(1000), 'd0');
    const trap = (ids: readonly string[]) => new Proxy(ids, { get(target, key, receiver) { if (key === 'includes') throw new Error('quadratic scan'); return Reflect.get(target, key, receiver); } });
    expect(() => assertReadingOrder(state.documents, { pinnedIds: trap(state.order.pinnedIds), readingIds: trap(state.order.readingIds) })).not.toThrow();
    expect(() => assertReadingOrder([...state.documents.slice(1), state.documents[1]], state.order)).toThrow();
    expect(() => assertReadingOrder(state.documents, { ...state.order, pinnedIds: [...state.order.pinnedIds.slice(1), state.order.readingIds[0]] })).toThrow();
  });
  it('materializes only the last immutable internal state and protects in-flight content', async () => {
    const store = new DocumentStore(createDocumentState(entries(20), 'd0'));
    const materialize = vi.fn(), saved: number[] = [];
    const coordinator = new SessionCoordinator({ writer: { async save(snapshot) { saved.push(snapshot.revision); return { committedRevision: snapshot.revision }; } } });
    for (let index = 0; index < 100; index++) {
      store.dispatch({ type: 'ACTIVATE', documentId: `d${index % 20}`, at: index }); const state = store.getSnapshot();
      coordinator.updateLazy(() => { materialize(); return sessionContent(state); }, 'view');
    }
    expect(materialize).not.toHaveBeenCalled(); await coordinator.flush();
    expect(materialize).toHaveBeenCalledTimes(1); expect(saved).toEqual([100]); expect(coordinator.hasPendingChanges).toBe(false);
  });
  it('models empty groups and complete offscreen drop targets', () => {
    const model = new SidebarListModel(); model.setOrder({ pinnedIds: [], readingIds: Array.from({ length: 1000 }, (_, i) => `d${i}`) }, true);
    expect(model.beforeIdAt(40, 'd0')).toEqual({ documentId: 'd0', targetGroup: 'pinned', beforeId: null });
    const last = model.offset('d999')!; expect(model.beforeIdAt(last + 10, 'd0')?.beforeId).toBe('d999');
    expect(model.beforeIdAt(last + 30, 'd0')?.beforeId).toBe(null);
    expect(model.beforeIdAt(last + 5000, 'd0')?.beforeId).toBe(null);
    const source = model.offset('d500')!; expect(model.beforeIdAt(source, 'd500')?.beforeId).toBe('d501');
  });
});
describe('M1 shared outline runtime', () => {
  it('opens roots only, retains explicit overrides through pending and reload, and prunes removed nodes', () => {
    const model = new OutlineController(), items = [tree('A', [tree('B', [tree('C')])])];
    model.update(items); expect(model.visible().map(n => n.item.id)).toEqual(['A', 'B']); expect(model.expanded('B')).toBe(false);
    model.setExpanded('B', true); model.focus('C'); model.setExpanded('A', false); expect(model.focusedId).toBe('A');
    model.update([], 'pending'); model.update(items); model.setExpanded('A', true);
    expect(model.visible().map(n => n.item.id)).toEqual(['A', 'B', 'C']);
    model.update([tree('A')]); expect(model.explicitExpansion.size).toBe(0);
  });
  it('separates exact current item from its visible ancestor and initialization from an empty override map', () => {
    const model = new OutlineController(); model.update([]); expect(model.initialized).toBe(true);
    model.update([tree('A', [tree('B', [tree('C')])])]); model.setCurrent('C');
    expect(model.visibleCurrent()).toBe('B'); expect(model.currentId).toBe('C');
    model.setExpanded('A', false); expect(model.visibleCurrent()).toBe('A'); expect(model.currentId).toBe('C');
  });
  it('does not transfer duplicate-title overrides across ambiguous insertions or changed semantics', () => {
    const model = new OutlineController(); model.update([tree('A', [tree('x')], 'same'), tree('B', [tree('y')], 'same')]);
    model.setExpanded('B', false); model.update([tree('A', [tree('x')], 'same'), tree('B', [tree('z')], 'same'), tree('C', [], 'same')]);
    expect(model.explicitExpansion.has('B')).toBe(false);
  });
});
describe('M1 split preference', () => {
  it('uses CSS minimum, clamps without changing the ratio and accepts a seeded native settings value', () => {
    const settings = new MemorySettingsService();
    expect(effectiveSplitRatio(settings.get().split, 736) * 735).toBe(260);
    settings.setSplit({ mode: 'ratio', sourceRatio: .7 });
    expect(effectiveSplitRatio(settings.get().split, 521) * 520).toBe(260);
    expect(settings.get().split).toEqual({ mode: 'ratio', sourceRatio: .7 });
    expect(effectiveSplitRatio(settings.get().split, 1001) * 1000).toBe(700);
    const reloaded = new MemorySettingsService({ ...settings.get() }); expect(reloaded.get()).toEqual(settings.get());
    expect(() => settings.setSplit({ mode: 'ratio', sourceRatio: NaN })).toThrow();
  });
});
