import type { RatioAnchor } from '../../domain/document';
import type { BlockMap } from './block-map';

/** Coordinates must be remembered only while they belong to the measured map.
 * After reflow browsers may already have clamped scrollTop before observation. */
export class LayoutAnchor {
  private saved?: { sourceY: number; preview: RatioAnchor; previewSourceY: number };
  remember(map: BlockMap, sourceY: number, previewY: number): void {
    this.saved = { sourceY, preview: map.anchor(previewY), previewSourceY: map.previewToSource(previewY) };
  }
  resolve(map: BlockMap): { sourceY: number; previewY: number } | undefined {
    const saved = this.saved;
    return saved && { sourceY: saved.sourceY, previewY: map.resolve(saved.preview, saved.previewSourceY) };
  }
}
