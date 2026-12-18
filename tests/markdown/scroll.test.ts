import { expect, it } from 'vitest';
import { BlockMap } from '../../src/renderers/markdown/block-map';
import { ScrollCoordinator } from '../../src/renderers/markdown/scroll';
import { LayoutAnchor } from '../../src/renderers/markdown/layout-anchor';
import type { MeasuredBlock } from '../../src/renderers/markdown/model';
import { defaultViewState } from '../../src/domain/document';
import { parseViewState } from '../../src/session/schema';
const block = (id: string, start: number, end: number, top: number, height: number): MeasuredBlock => ({ id, kind: 'paragraph', source: { startLine: start, endLineExclusive: end },
  start: { nodeId: id, edge: 'top' }, end: { nodeId: id, edge: 'bottom' }, previewTop: top, previewHeight: height, measurementRevision: 1 });

it('maps a huge image by its own block rather than by document percentage', () => {
  const m = new BlockMap([block('a', 0, 4, 0, 80), block('image', 4, 5, 80, 1600), block('b', 5, 20, 1680, 300)], 20, 400, 1980);
  expect(m.sourceToPreview(90)).toBe(880); expect(m.previewToSource(880)).toBe(90);
  expect(m.previewToSource(1780)).toBeCloseTo(200); expect(m.sourceToPreview(200)).toBeCloseTo(1780);
});
it('interpolates blank/reference gaps, skips zero height, and clamps sentinels', () => {
  const m = new BlockMap([block('a', 2, 4, 40, 60), block('zero', 5, 6, 100, 0), block('b', 8, 10, 180, 40)], 20, 240, 260);
  expect(m.sourceToPreview(120)).toBe(140); expect(m.previewToSource(140)).toBe(120);
  expect(m.sourceToPreview(-100)).toBe(0); expect(m.sourceToPreview(Infinity)).toBe(0);
  expect(m.sourceToPreview(1000)).toBe(260); expect(m.previewToSource(1000)).toBe(240);
  expect(m.sourceToPreview(20)).toBe(20); expect(m.sourceToPreview(220)).toBe(240);
});
it('keeps the document start when the preview omits leading source lines', () => {
  const m = new BlockMap([block('first', 2, 4, 0, 60)], 20, 80, 60);
  expect(m.previewToSource(0)).toBe(0);
  expect(m.previewToSource(30)).toBe(60);
});
it('handles empty maps and stable block anchors with source fallback after content changes', () => {
  expect(new BlockMap([], 20, 20, 0).previewToSource(0)).toBe(20);
  const old = new BlockMap([block('x', 2, 4, 40, 100)], 20, 200, 240);
  const next = new BlockMap([block('x', 2, 4, 1040, 100)], 20, 200, 1240);
  expect(next.resolve(old.anchor(90))).toBe(1090);
  expect(next.resolve({ id: 'gone', ratio: 0, fallbackRatio: 0.8 }, 60)).toBe(1090);
  expect(old.anchor(160).id).toBe('qf-md-gap:x:');
});
it('is monotone and round trips ordinary unequal blocks and gaps in both directions', () => {
  const m = new BlockMap([block('a', 1, 4, 10, 110), block('b', 8, 10, 200, 350), block('c', 12, 18, 600, 140)], 20, 400, 800);
  let previous = -1;
  for (let y = 0; y <= 400; y++) { const p = m.sourceToPreview(y); expect(p).toBeGreaterThanOrEqual(previous); expect(m.previewToSource(p)).toBeCloseTo(y, 5); previous = p; }
});
it('suppresses programmatic feedback without relying on event trust and permits immediate takeover', () => {
  const s = new ScrollCoordinator(); s.intent('source');
  expect(s.onScroll('source', 100)).toBe(true);
  s.write('preview', 800); expect(s.onScroll('preview', 800)).toBe(false); expect(s.onScroll('preview', 800)).toBe(false);
  s.intent('preview'); expect(s.onScroll('preview', 850)).toBe(true); expect(s.driver).toBe('preview');
  s.write('source', 120); expect(s.onScroll('source', 120)).toBe(false);
});
it('keeps the latest driver while disabled, ignores horizontal events and clears navigation writes', () => {
  const s = new ScrollCoordinator(); s.setEnabled(false); s.intent('preview'); expect(s.onScroll('preview', 900)).toBe(false);
  expect(s.driver).toBe('preview'); s.setEnabled(true); expect(s.onScroll('preview', 900)).toBe(false);
  expect(s.onScroll('preview', 901)).toBe(true); s.write('source', 50); const old = s.intentEpoch;
  s.navigation(); expect(s.intentEpoch).toBeGreaterThan(old); expect(s.navigationEpoch).toBe(1);
});

it('retains pre-clamp block identity across massive shrink rather than reading the new scroll range with the old map', () => {
  const old = new BlockMap([block('diagram', 0, 3, 0, 12_000), block('reading', 4, 8, 12_040, 200)], 20, 200, 12_500);
  const next = new BlockMap([block('diagram', 0, 3, 0, 120), block('reading', 4, 8, 160, 200)], 20, 200, 620);
  const anchor = new LayoutAnchor(); anchor.remember(old, 115, 12_140);
  expect(old.anchor(620).id).toBe('diagram'); // browser-clamped y misread by old geometry
  expect(anchor.resolve(next)).toEqual({ sourceY: 115, previewY: 260 });
});
it('retains independent source and gap anchors, then adopts the latest new user position', () => {
  const old = new BlockMap([block('a', 0, 1, 0, 12_000), block('b', 4, 5, 12_100, 100)], 20, 200, 12_500);
  const next = new BlockMap([block('a', 0, 1, 0, 120), block('b', 4, 5, 220, 100)], 20, 200, 620);
  const anchor = new LayoutAnchor(); expect(anchor.resolve(next)).toBeUndefined();
  anchor.remember(old, 177, 12_050);
  expect(anchor.resolve(next)).toEqual({ sourceY: 177, previewY: 170 });
  anchor.remember(next, 100, 270);
  expect(anchor.resolve(next)).toEqual({ sourceY: 100, previewY: 270 });
});

it('persists a gap by neighboring block edges when a distant pending image changes total height', () => {
  const ready = new BlockMap([block('a', 0, 1, 0, 100), block('b', 2, 3, 120, 100), block('image', 10, 11, 500, 1600)], 20, 300, 2200);
  const pending = new BlockMap([block('a', 0, 1, 0, 100), block('b', 2, 3, 120, 100), block('image', 10, 11, 500, 24)], 20, 300, 624);
  // A is independently at source line 1, while preview is between a and b.
  // Source fallback cannot stand in for this independent preview position.
  const persisted = parseViewState(JSON.parse(JSON.stringify({ ...defaultViewState('markdown'), preview: ready.anchor(110), syncEnabled: false })), 'markdown');
  if (persisted.kind !== 'markdown') throw new Error('wrong view kind');
  const saved = persisted.preview;
  expect(pending.resolve(saved, 20)).toBe(110);
  expect(ready.resolve(pending.anchor(pending.resolve(saved)))).toBe(110);
});

it('tracks a gap when preceding content reflows, and falls back if its neighboring block disappears', () => {
  const old = new BlockMap([block('a', 2, 3, 40, 100), block('b', 4, 5, 160, 100)], 20, 200, 300);
  const next = new BlockMap([block('a', 2, 3, 1040, 100), block('b', 4, 5, 1160, 100)], 20, 200, 1300);
  const gap = old.anchor(150);
  expect(next.resolve(gap, 20)).toBe(1150);
  expect(next.resolve(old.anchor(20))).toBe(520); // leading sentinel to first block
  expect(next.resolve(old.anchor(280))).toBe(1280); // last block to trailing sentinel
  const removed = new BlockMap([block('a', 2, 3, 40, 100)], 20, 200, 300);
  expect(removed.resolve(gap, 100)).toBe(removed.sourceToPreview(100));
  expect(removed.resolve(gap)).toBe(gap.fallbackRatio * removed.previewHeight);
  expect(removed.resolve({ id: 'qf-md-gap:missing:also:malformed', ratio: 1, fallbackRatio: .5 })).toBe(150);
});
