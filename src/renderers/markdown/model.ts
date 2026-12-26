import type { OutlineItem } from '../../domain/outline';
import type { MathExpression } from './math';

export type BlockKind = 'heading' | 'paragraph' | 'list' | 'table' | 'code' | 'diagram' | 'html' | 'image' | 'other';
export interface EdgeRef { nodeId: string; edge: 'top' | 'bottom' }
export interface MarkdownBlock {
  id: string;
  kind: BlockKind;
  source: { startLine: number; endLineExclusive: number };
  start: EdgeRef;
  end: EdgeRef;
}
export interface MeasuredBlock extends MarkdownBlock {
  previewTop: number;
  previewHeight: number;
  measurementRevision: number;
}
export interface ResourceReference { id: string; kind: 'image' | 'link'; destination: string; label: string }
export interface DiagramPlaceholder { id: string; language: string; source: string; sourceLine: number; endLineExclusive: number }
export interface MarkdownHeading { id: string; slug: string; label: string; level: number; sourceLine: number }
export interface ParsedMarkdown {
  text: string;
  lineStarts: number[];
  chunks: string[];
  /** Chunk indices sharing exactly the same simple inline formatting. */
  paragraphWindows?: number[][];
  blocks: MarkdownBlock[];
  headings: MarkdownHeading[];
  outline: OutlineItem[];
  resources: ResourceReference[];
  diagrams: DiagramPlaceholder[];
  math?: MathExpression[];
}
export interface ParseStamp { documentId: string; generation: number }
export interface MarkdownParseService {
  parse(bytes: ArrayBuffer, stamp: ParseStamp, signal: AbortSignal): Promise<ParsedMarkdown>;
  dispose(): void;
}
export type MarkdownWorkerRequest = ParseStamp & { bytes: ArrayBuffer };
export type MarkdownWorkerResponse = ParseStamp & ({ result: ParsedMarkdown } | { error: string; detail?: { limit: number; actual: number } });

export const clamp = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, Number.isFinite(n) ? n : min));
export function abortError(): DOMException { return new DOMException('Markdown operation cancelled', 'AbortError'); }
