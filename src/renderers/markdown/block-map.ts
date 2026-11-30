import type { RatioAnchor } from '../../domain/document';
import { clamp, type MeasuredBlock } from './model';

interface Point { source: number; preview: number }

/** A monotone piecewise map, including blank/filtered gaps and document sentinels. */
export class BlockMap {
  readonly blocks: readonly MeasuredBlock[];
  private readonly points: Point[] = [];
  constructor(blocks: readonly MeasuredBlock[], readonly lineHeight: number, readonly sourceHeight: number, readonly previewHeight: number) {
    this.blocks = blocks.filter(b => b.previewHeight > 0 && b.source.endLineExclusive > b.source.startLine);
    this.add(0, 0);
    for (const b of this.blocks) {
      this.add(b.source.startLine * lineHeight, b.previewTop);
      this.add(b.source.endLineExclusive * lineHeight, b.previewTop + b.previewHeight);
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
    y = clamp(y, 0, from === 'source' ? this.sourceHeight : this.previewHeight);
    let lo = 0; let hi = points.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (points[mid]![from] <= y) lo = mid + 1; else hi = mid; }
    const a = points[Math.max(0, lo - 1)]!; const b = points[Math.min(points.length - 1, lo)]!;
    return a[to] + (b[to] - a[to]) * clamp((y - a[from]) / (b[from] - a[from] || 1), 0, 1);
  }
  anchor(y: number): RatioAnchor {
    const b = this.findPreview(y);
    return { id: b?.id ?? null, ratio: b ? clamp((y - b.previewTop) / b.previewHeight, 0, 1) : 0,
      fallbackRatio: clamp(y / (this.previewHeight || 1), 0, 1) };
  }
  resolve(anchor: RatioAnchor, nearbySourceY?: number): number {
    const b = this.blocks.find(b => b.id === anchor.id);
    if (b) return b.previewTop + clamp(anchor.ratio, 0, 1) * b.previewHeight;
    if (nearbySourceY !== undefined) return this.sourceToPreview(nearbySourceY);
    return clamp(anchor.fallbackRatio, 0, 1) * this.previewHeight;
  }
  private findPreview(y: number): MeasuredBlock | undefined {
    let lo = 0; let hi = this.blocks.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (this.blocks[mid]!.previewTop <= y) lo = mid + 1; else hi = mid; }
    const b = this.blocks[lo - 1];
    // A gap has no block-local anchor: use its mapped source position on reflow.
    return b && y <= b.previewTop + b.previewHeight ? b : undefined;
  }
}
