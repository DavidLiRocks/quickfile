import type { RatioAnchor } from '../../domain/document';
import { clamp, type MeasuredBlock } from './model';

interface Point { source: number; preview: number }
const GAP_PREFIX = 'qf-md-gap:';

/** A monotone piecewise map, including blank/filtered gaps and document sentinels. */
export class BlockMap {
  readonly blocks: readonly MeasuredBlock[];
  private readonly points: Point[] = [];
  constructor(blocks: readonly MeasuredBlock[], readonly lineHeight: number, readonly sourceHeight: number, readonly previewHeight: number, lineToY: (line: number) => number = line => line * lineHeight) {
    this.blocks = blocks.filter(b => b.previewHeight > 0 && b.source.endLineExclusive > b.source.startLine);
    this.add(0, 0);
    for (const b of this.blocks) {
      this.add(lineToY(b.source.startLine), b.previewTop);
      this.add(lineToY(b.source.endLineExclusive), b.previewTop + b.previewHeight);
    }
    this.add(sourceHeight, previewHeight);
  }
  private add(source: number, preview: number): void {
    const last = this.points.at(-1);
    const point = { source: clamp(source, last?.source ?? 0, this.sourceHeight), preview: clamp(preview, last?.preview ?? 0, this.previewHeight) };
    // Equal source boundaries use the later block's top (e.g. collapsed margins).
    if (last && last.source === point.source && last.preview === point.preview) return;
    this.points.push(point);
  }
  sourceToPreview(y: number): number { return this.interpolate(y, 'source', 'preview'); }
  previewToSource(y: number): number { return this.interpolate(y, 'preview', 'source'); }
  private interpolate(y: number, from: keyof Point, to: keyof Point): number {
    const points = this.points;
    const height = from === 'source' ? this.sourceHeight : this.previewHeight;
    y = clamp(y, 0, height);
    // At the top, prefer the document start over a later block at the same
    // coordinate (e.g. leading blank lines collapse in the preview).
    if (y === 0 && height > 0) return 0;
    let lo = 0; let hi = points.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (points[mid]![from] <= y) lo = mid + 1; else hi = mid; }
    const a = points[Math.max(0, lo - 1)]!; const b = points[Math.min(points.length - 1, lo)]!;
    return a[to] + (b[to] - a[to]) * clamp((y - a[from]) / (b[from] - a[from] || 1), 0, 1);
  }
  anchor(y: number): RatioAnchor {
    y = clamp(y, 0, this.previewHeight);
    const index = this.findPreviewIndex(y), b = this.blocks[index];
    const fallbackRatio = clamp(y / (this.previewHeight || 1), 0, 1);
    if (b && y <= b.previewTop + b.previewHeight) {
      return { id: b.id, ratio: clamp((y - b.previewTop) / b.previewHeight, 0, 1), fallbackRatio };
    }
    const next = this.blocks[index + 1];
    const start = b ? b.previewTop + b.previewHeight : 0, end = next?.previewTop ?? this.previewHeight;
    // Persist gaps as virtual intervals between stable block edges. A whole-page
    // fallback loses this independent pane position when a distant image has not
    // decoded on the next mount. The existing RatioAnchor schema needs no change.
    if ((b || next) && end > start) return {
      id: `${GAP_PREFIX}${b?.id ?? ''}:${next?.id ?? ''}`,
      ratio: clamp((y - start) / (end - start), 0, 1), fallbackRatio,
    };
    return { id: null, ratio: 0, fallbackRatio };
  }
  resolve(anchor: RatioAnchor, nearbySourceY?: number): number {
    const b = this.blocks.find(b => b.id === anchor.id);
    if (b) return b.previewTop + clamp(anchor.ratio, 0, 1) * b.previewHeight;
    if (anchor.id?.startsWith(GAP_PREFIX)) {
      const edges = anchor.id.slice(GAP_PREFIX.length).split(':');
      if (edges.length === 2) {
        const before = edges[0] ? this.blocks.find(b => b.id === edges[0]) : undefined;
        const after = edges[1] ? this.blocks.find(b => b.id === edges[1]) : undefined;
        const start = before ? before.previewTop + before.previewHeight : 0, end = after?.previewTop ?? this.previewHeight;
        if ((before || after) && (!edges[0] || before) && (!edges[1] || after) && end >= start) {
          return start + clamp(anchor.ratio, 0, 1) * (end - start);
        }
      }
    }
    if (nearbySourceY !== undefined) return this.sourceToPreview(nearbySourceY);
    return clamp(anchor.fallbackRatio, 0, 1) * this.previewHeight;
  }
  private findPreviewIndex(y: number): number {
    let lo = 0; let hi = this.blocks.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (this.blocks[mid]!.previewTop <= y) lo = mid + 1; else hi = mid; }
    return lo - 1;
  }
}
