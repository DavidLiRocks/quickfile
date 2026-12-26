import { describe, expect, it } from 'vitest';
import type { OutlineItem } from '../../src/domain/outline';
import { OutlineController } from '../../src/ui/outline-controller';

const node = (id: string, level: number, children: OutlineItem[] = []): OutlineItem => ({
  id, label: level === 6 ? 'Example' : id, level, children, target: { kind: 'html', anchorId: id },
});
// The source skips H2 and H5. The selector counts actual nesting, not HTML ranks.
const guide = [node('Guide', 1, Array.from({ length: 9 }, (_, chapter) =>
  node(`C${chapter}`, 3, Array.from({ length: 4 }, (_, section) => {
    const id = `C${chapter}.${section}`;
    return node(id, 4, [node(`${id}.a`, 6), node(`${id}.b`, 6)]);
  }))))];

describe('reading outline levels', () => {
  it('resolves an early or late title position to the first section without dropping the original anchor', () => {
    const book = [{ ...guide[0], documentTitle: true as const }];
    const model = new OutlineController('auto');
    model.setCurrent('Guide');
    model.update(book);
    expect(model.depth).toBe(3);
    expect(model.visibleCurrent()).toBe('C0');
    expect(model.orderedNodes.has('Guide')).toBe(false);
    model.setCurrent('C2');
    model.setCurrent('Guide');
    expect(model.visibleCurrent()).toBe('C0');
    const flat = new OutlineController();
    flat.update(book);
    expect(flat.orderedNodes.has('Guide')).toBe(true);
  });
  it('shows the chapter map and just the initial reading path, including its siblings', () => {
    const model = new OutlineController('auto');
    model.update(guide);
    expect(model.orderedNodes.size).toBe(118);
    expect(model.depth).toBe(4);
    expect(model.visible()).toHaveLength(10);
    expect(model.canFold('Guide')).toBe(false);
    expect(model.canFold('C1')).toBe(true);
    model.setCurrent('C1.2.b');
    const ids = model.visible().map(n => n.item.id);
    expect(ids).toHaveLength(16);
    expect(ids.slice(2, 9)).toEqual(['C1', 'C1.0', 'C1.1', 'C1.2', 'C1.2.a', 'C1.2.b', 'C1.3']);
    model.setCurrent('C7.1.b');
    model.update(guide);
    expect(model.visible().map(n => n.item.id)).toEqual(ids);
    expect(model.visibleCurrent()).toBe('C7');
    model.prepareOverview();
    expect(model.visibleCurrent()).toBe('C7.1.b');
    expect(model.expanded('C1')).toBe(false);
  });

  it('keeps manual choices through reopening and resets them only for a new preset', () => {
    const model = new OutlineController('auto');
    model.update(guide);
    model.setCurrent('C1.2.b');
    model.toggle('C1');
    model.prepareOverview();
    expect(model.displayLevels).toBe('auto');
    expect(model.visibleCurrent()).toBe('C1');
    model.setLevels(1);
    expect(model.canFold('Guide')).toBe(true);
    expect(model.visibleCurrent()).toBe('Guide');
    model.setLevels(3);
    expect(model.canFold('C1')).toBe(false);
    expect(model.canFold('C1.2')).toBe(true);
    expect(model.visible()).toHaveLength(46);
    expect(model.visibleCurrent()).toBe('C1.2');
    model.setLevels(4);
    expect(model.canFold('C1.2')).toBe(false);
    expect(model.visible()).toHaveLength(118);
    expect(model.visibleCurrent()).toBe('C1.2.b');
    model.setLevels('auto');
    expect(model.visible()).toHaveLength(16);
  });

  it('keeps short and flat outlines complete and respects a fold before the first position', () => {
    const model = new OutlineController('auto');
    model.update([node('Book', 1, [node('Section', 3, [node('End', 6)])])]);
    expect(model.visible()).toHaveLength(3);
    expect(model.canFold('Book')).toBe(false);
    expect(model.canFold('Section')).toBe(false);
    model.update(Array.from({ length: 80 }, (_, i) => node(String(i), 4)));
    expect(model.visible()).toHaveLength(80);
    model.update(guide);
    model.toggle('C1');
    model.setCurrent('C1.2.a');
    expect(model.visible()).toHaveLength(14);
    expect(model.currentId).toBe('C1.2.a');
  });

  it('drops stale manual folds when a long outline becomes short', () => {
    const model = new OutlineController('auto');
    model.update(guide);
    model.setCurrent('C1.2.a');
    model.toggle('C1');
    model.update([node('Guide', 1, [guide[0].children[1]])]);
    expect(model.visible()).toHaveLength(14);
    expect(model.explicitExpansion.size).toBe(0);
    expect(model.canFold('C1')).toBe(false);
  });
});
