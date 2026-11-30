import type { DiagramOutput } from './contracts';
import type { CachedDiagram } from './cache';
import { cleanSvg } from './svg-policy';

/** Recheck the presentation boundary, including cached/injected engine outputs. */
export function prepareDiagramOutput(output: DiagramOutput): CachedDiagram {
  const clean = cleanSvg(output.svg);
  const doc = new DOMParser().parseFromString(clean.svg, 'image/svg+xml');
  const svg = doc.documentElement;
  const box = (svg.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  const length = (name: string): number => {
    const match = svg.getAttribute(name)?.match(/^([\d.]+)(px|pt)?$/);
    return match ? Number(match[1]) * (match[2] === 'pt' ? 4 / 3 : 1) : 0;
  };
  const hasBox = box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0;
  const width = length('width') || (hasBox ? box[2] : 0);
  const height = length('height') || (hasBox ? box[3] : 0);
  if (!(width > 0 && height > 0 && Number.isFinite(width * height))) throw new Error('SVG_DIMENSIONS_INVALID');
  // Percent-sized Mermaid SVGs need intrinsic dimensions when decoded as images.
  svg.setAttribute('width', String(width)); svg.setAttribute('height', String(height));
  const serialized = new XMLSerializer().serializeToString(doc);
  if (new TextEncoder().encode(serialized).length > 2 * 1024 * 1024) throw new Error('SVG_BYTE_LIMIT');
  return Object.freeze({ svg: serialized, nodes: clean.nodes, width, height,
    diagramType: output.model.diagramType, warnings: Object.freeze([...output.model.warnings]) });
}
