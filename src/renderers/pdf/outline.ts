import type { OutlineItem, OutlineTarget } from '../../domain/outline';
import { LIMITS } from '../../domain/limits';

export type PdfTarget = Extract<OutlineTarget, { kind: 'pdf' }>;
export interface DestinationDocument {
  readonly numPages: number;
  getDestination(name: string): Promise<unknown[] | null>;
  getPageIndex(ref: { num: number; gen: number }): Promise<number>;
}
export interface CoordinateViewport {
  readonly width: number; readonly height: number;
  readonly transform: readonly number[];
  convertToViewportPoint(x: number, y: number): number[];
  convertToPdfPoint(x: number, y: number): number[];
}
export interface Bookmark { readonly title?: string; readonly dest?: unknown; readonly items?: readonly Bookmark[] }
const finiteOrNull = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isFinite(v));

/** Named destinations and object references are resolved once; no document actions run. */
export class DestinationResolver {
  private names = new Map<string, Promise<PdfTarget | null>>();
  private refs = new Map<string, Promise<number>>();
  constructor(private readonly document: DestinationDocument, private readonly signal: AbortSignal) {}
  async resolve(destination: unknown): Promise<PdfTarget | null> {
    this.signal.throwIfAborted();
    if (typeof destination === 'string') {
      let result = this.names.get(destination);
      if (!result) {
        result = this.document.getDestination(destination).then(value => this.explicit(value)).catch(() => {
          this.signal.throwIfAborted(); return null;
        }); this.names.set(destination, result);
      }
      return result;
    }
    return this.explicit(destination);
  }
  private async explicit(destination: unknown): Promise<PdfTarget | null> {
    if (!Array.isArray(destination) || destination.length < 2) return null;
    const [reference, type] = destination;
    if (!type || typeof type !== 'object' || typeof type.name !== 'string') return null;
    let pageIndex: number;
    if (Number.isInteger(reference)) pageIndex = reference;
    else if (reference && Number.isInteger(reference.num) && reference.num >= 0 && Number.isInteger(reference.gen) && reference.gen >= 0) {
      const key = `${reference.num}:${reference.gen}`;
      let pending = this.refs.get(key);
      if (!pending) { pending = this.document.getPageIndex({ num: reference.num, gen: reference.gen }); this.refs.set(key, pending); }
      try { pageIndex = await pending; } catch { this.signal.throwIfAborted(); return null; }
    } else return null;
    this.signal.throwIfAborted();
    if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= this.document.numPages) return null;
    let x: number | null = null, y: number | null = null;
    const args = destination.slice(2);
    switch (type.name) {
      case 'XYZ':
        if (args.length !== 3 || !args.every(finiteOrNull)) return null;
        [x, y] = args; break;
      case 'Fit': case 'FitB': if (args.length !== 0) return null; break;
      case 'FitH': case 'FitBH':
        if (args.length !== 1 || !finiteOrNull(args[0])) return null; y = args[0]; break;
      case 'FitV': case 'FitBV':
        if (args.length !== 1 || !finiteOrNull(args[0])) return null; x = args[0]; break;
      case 'FitR':
        if (args.length !== 4 || !args.every(v => typeof v === 'number' && Number.isFinite(v)) || args[2] <= args[0] || args[3] <= args[1]) return null;
        x = args[0]; y = args[3]; break;
      default: return null;
    }
    return Object.freeze({ kind: 'pdf', page: pageIndex + 1, x, y });
  }
}

export async function buildPdfOutline(bookmarks: readonly Bookmark[] | null, resolver: DestinationResolver, signal: AbortSignal): Promise<readonly OutlineItem[]> {
  const root: OutlineItem[] = [];
  const stack = [...(bookmarks ?? [])].reverse().map((item, i, all) => ({ item, parent: root, path: `${all.length - i}`, level: 1 }));
  let count = 0;
  while (stack.length) {
    signal.throwIfAborted();
    if (++count > LIMITS.renderedNodes) throw new RangeError('PDF_OUTLINE_NODE_LIMIT');
    const { item, parent, path, level } = stack.pop()!;
    const children: OutlineItem[] = [];
    parent.push({ id: `pdf-bookmark-${path}`, label: typeof item.title === 'string' && item.title.trim() ? item.title : '未命名书签',
      level, target: await resolver.resolve(item.dest), children });
    const items = item.items ?? [];
    for (let i = items.length - 1; i >= 0; i--) stack.push({ item: items[i], parent: children, path: `${path}-${i + 1}`, level: level + 1 });
  }
  return root;
}

/** Targets use PDF user coordinates; viewport transforms include crop and rotation. */
export function destinationPoint(target: PdfTarget, viewport: CoordinateViewport): { x: number; y: number; ratio: number } {
  if (target.x === null && target.y === null) return { x: 0, y: 0, ratio: 0 };
  const origin = viewport.convertToPdfPoint(0, 0);
  const [x, y] = viewport.convertToViewportPoint(target.x ?? origin[0], target.y ?? origin[1]);
  const safeY = Math.min(viewport.height, Math.max(0, y));
  return { x: Math.min(viewport.width, Math.max(0, x)), y: safeY, ratio: safeY / viewport.height };
}
/** A null PDF axis can still specify viewport x after a quarter-turn rotation. */
export function destinationHorizontalCoordinate(target: PdfTarget, viewport: CoordinateViewport): number | null {
  const [fromPdfX, , fromPdfY] = viewport.transform;
  if ((target.x === null || fromPdfX === 0) && (target.y === null || fromPdfY === 0)) return null;
  return destinationPoint(target, viewport).x;
}
export interface BookmarkPosition { readonly id: string; readonly page: number; readonly ratio: number; readonly order: number }
export function currentBookmark(positions: readonly BookmarkPosition[], page: number, ratio: number): string | null {
  let best: BookmarkPosition | undefined;
  for (const position of positions) {
    if (position.page > page || (position.page === page && position.ratio > ratio + 0.00001)) continue;
    if (!best || position.page > best.page || (position.page === best.page && position.ratio > best.ratio + 0.00001)
      || (position.page === best.page && Math.abs(position.ratio - best.ratio) < 0.00001 && position.order < best.order)) best = position;
  }
  return best?.id ?? null;
}
export function safeExternalUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 16_384 || /[\u0000-\u001f\u007f]/.test(value)) return null;
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null; }
  catch { return null; }
}
