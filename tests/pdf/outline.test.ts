import { describe, expect, it, vi } from 'vitest';
import { buildPdfOutline, currentBookmark, destinationHorizontalCoordinate, destinationPoint, DestinationResolver, safeExternalUrl, type CoordinateViewport } from '../../src/renderers/pdf/outline';
import { passiveWorkerSource } from '../../src/renderers/pdf/worker-policy';
const xyz = (page: unknown, x: number | null = null, y: number | null = null) => [page, { name: 'XYZ' }, x, y, null];

describe('native bookmarks and PDF destinations', () => {
  it('resolves references and named destinations once, preserves duplicate labels and bad targets', async () => {
    const ref = { num: 8, gen: 0 };
    const document = { numPages: 200, getPageIndex: vi.fn(async () => 12), getDestination: vi.fn(async () => xyz(ref, 100, 600)) };
    const signal = new AbortController().signal; const resolver = new DestinationResolver(document, signal);
    const outline = await buildPdfOutline([
      { title: 'same', dest: 'chapter', items: [{ title: 'same', dest: 'chapter' }] },
      { title: 'bad', dest: xyz(200) }, { title: 'missing', dest: [0, { name: 'Launch' }] },
      { title: 'same', dest: xyz(ref, 100, 600) },
    ], resolver, signal);
    expect(outline.map(item => item.id)).toEqual(['pdf-bookmark-1', 'pdf-bookmark-2', 'pdf-bookmark-3', 'pdf-bookmark-4']);
    expect(outline[0].children[0].id).toBe('pdf-bookmark-1-1');
    expect(outline[0].target).toEqual({ kind: 'pdf', page: 13, x: 100, y: 600 });
    expect(outline[1].target).toBeNull(); expect(outline[2].target).toBeNull();
    expect(document.getDestination).toHaveBeenCalledTimes(1); expect(document.getPageIndex).toHaveBeenCalledTimes(1);
  });
  it('handles Fit families and rejects malformed and nonfinite coordinate forms', async () => {
    const resolver = new DestinationResolver({ numPages: 3, getPageIndex: async () => 0, getDestination: async () => null }, new AbortController().signal);
    expect(await resolver.resolve([0, { name: 'Fit' }])).toEqual({ kind: 'pdf', page: 1, x: null, y: null });
    expect(await resolver.resolve([1, { name: 'FitH' }, 500])).toEqual({ kind: 'pdf', page: 2, x: null, y: 500 });
    expect(await resolver.resolve([2, { name: 'FitR' }, 10, 20, 40, 60])).toEqual({ kind: 'pdf', page: 3, x: 10, y: 60 });
    for (const value of [xyz(-1), xyz(3), xyz(0, NaN, 200), [0, { name: 'XYZ' }, 10], [0, { name: 'FitH' }, Infinity], [0, { name: 'FitR' }, 10, 20, 0, 40], 'missing']) expect(await resolver.resolve(value)).toBeNull();
  });
  it('transforms PDF coordinates with crop/rotation, and chooses first duplicate at the closest earlier position', () => {
    const rotated: CoordinateViewport = { width: 800, height: 600, transform: [0, 1, 1, 0, -20, -10], convertToViewportPoint: (x, y) => [y - 20, x - 10], convertToPdfPoint: (x, y) => [y + 10, x + 20] };
    expect(destinationPoint({ kind: 'pdf', page: 1, x: 310, y: 220 }, rotated)).toEqual({ x: 200, y: 300, ratio: .5 });
    expect(destinationPoint({ kind: 'pdf', page: 1, x: null, y: null }, rotated).ratio).toBe(0);
    expect(destinationPoint({ kind: 'pdf', page: 1, x: 10000, y: 10000 }, rotated).ratio).toBe(1);
    const positions = [{ id: 'first', page: 2, ratio: .2, order: 0 }, { id: 'duplicate', page: 2, ratio: .2, order: 1 }, { id: 'later', page: 2, ratio: .6, order: 2 }];
    expect(currentBookmark(positions, 1, .9)).toBeNull(); expect(currentBookmark(positions, 2, .4)).toBe('first');
    expect(currentBookmark(positions, 2, .8)).toBe('later'); expect(currentBookmark(positions, 3, 0)).toBe('later');
  });
  it('maps explicit destination axes through 0/90/180/270 degree viewport transforms', async () => {
    const resolver = new DestinationResolver({ numPages: 1, getPageIndex: async () => 0, getDestination: async () => null }, new AbortController().signal);
    const fitH = (await resolver.resolve([0, { name: 'FitH' }, 732]))!;
    const fitBH = (await resolver.resolve([0, { name: 'FitBH' }, 60]))!;
    const fitV = (await resolver.resolve([0, { name: 'FitV' }, 300]))!;
    const matrices = [[1, 0, 0, -1, 0, 792], [0, 1, 1, 0, 0, 0], [-1, 0, 0, 1, 612, 0], [0, -1, -1, 0, 792, 612]];
    for (let i = 0; i < matrices.length; i++) {
      const [a, b, c, d, e, f] = matrices[i]; const det = a * d - b * c;
      const viewport: CoordinateViewport = { width: i % 2 ? 792 : 612, height: i % 2 ? 612 : 792, transform: matrices[i],
        convertToViewportPoint: (x, y) => [a * x + c * y + e, b * x + d * y + f],
        convertToPdfPoint: (x, y) => [(d * (x - e) - c * (y - f)) / det, (-b * (x - e) + a * (y - f)) / det] };
      expect(destinationHorizontalCoordinate(fitH, viewport)).toBe([null, 732, null, 60][i]);
      expect(destinationHorizontalCoordinate(fitBH, viewport)).toBe([null, 60, null, 732][i]);
      expect(destinationHorizontalCoordinate(fitV, viewport)).toBe([300, null, 312, null][i]);
      expect(destinationHorizontalCoordinate({ kind: 'pdf', page: 1, x: null, y: null }, viewport)).toBeNull();
    }
  });
  it('cancels even when destination resolution rejects late', async () => {
    const abort = new AbortController(); let reject!: (reason: unknown) => void;
    const resolver = new DestinationResolver({ numPages: 1, getPageIndex: async () => 0, getDestination: () => new Promise((_, r) => { reject = r; }) }, abort.signal);
    const pending = resolver.resolve('chapter'); abort.abort(); reject(new Error('late'));
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('only registers explicit http(s) URLs and blocks active action types before PDF.js normalizes URLs', () => {
    expect(safeExternalUrl('https://example.com/a')).toBe('https://example.com/a');
    for (const url of ['javascript:alert(1)', 'file:///tmp/a.pdf', 'https://u:p@example.com', '//example.com', 'data:text/plain,a', 'https://example.com/\nfoo']) expect(safeExternalUrl(url)).toBeNull();
    const source = passiveWorkerSource();
    expect(source).toContain('if (actionName !== "URI" && actionName !== "GoTo") { return; }');
    expect(() => passiveWorkerSource('changed upstream')).toThrow('PDF_WORKER_POLICY_VERSION');
    expect(() => passiveWorkerSource('const actionName = actionType.name; const actionName = actionType.name;')).toThrow('PDF_WORKER_POLICY_VERSION');
  });
});
