import { EditorView } from '@codemirror/view';
import type { DocumentKind } from '../domain/document';
import { exceedsBytes } from './flow';

import { selectionBudget, type FrameSelectionEvent } from '../renderers/html/share-selection';
export type SelectionRect = Pick<DOMRectReadOnly, 'left' | 'top' | 'right' | 'bottom'>;
export interface ReaderSelection {
  readonly surface: HTMLElement;
  readonly rect: SelectionRect;
  readonly text?: string;
  readonly tooLarge?: true;
}
export function intersects(rect: SelectionRect, bounds: SelectionRect): boolean {
  return rect.right >= bounds.left && rect.left <= bounds.right && rect.bottom > bounds.top && rect.top < bounds.bottom;
}

export function domSelectionRect(selection: Selection, viewport: HTMLElement): SelectionRect | undefined {
  if (!selection.rangeCount || selection.isCollapsed) return;
  const bounds = viewport.getBoundingClientRect();
  const edge = viewport.ownerDocument.createRange();
  edge.setStart(selection.focusNode!, selection.focusOffset);
  const caret = edge.getBoundingClientRect();
  if (caret.height > 0 && intersects(caret, bounds)) return caret;
  const range = selection.getRangeAt(0);
  const visible = [...range.getClientRects()].filter(rect => rect.height > 0 && intersects(rect, bounds));
  if (!visible.length) return;
  return range.startContainer === selection.focusNode && range.startOffset === selection.focusOffset ? visible[0] : visible.at(-1);
}

function snapshot(surface: HTMLElement, rect: SelectionRect, text: string): ReaderSelection | undefined {
  if (!text) return;
  return exceedsBytes(text, selectionBudget) ? { surface, rect, tooLarge: true } : { surface, rect, text };
}

export function sourceSelection(view: EditorView): ReaderSelection | undefined {
  const { doc, selection } = view.state;
  const ranges = selection.ranges.filter(range => !range.empty);
  if (!ranges.length) return;
  const main = selection.main.empty ? ranges[ranges.length - 1] : selection.main;
  const rect = view.coordsAtPos(main.head, main.head === main.from ? 1 : -1);
  if (!rect || !intersects(rect, view.scrollDOM.getBoundingClientRect())) return;
  const length = ranges.reduce((sum, range) => sum + range.to - range.from, ranges.length - 1);
  if (length > selectionBudget) return { surface: view.scrollDOM, rect, tooLarge: true };
  return snapshot(view.scrollDOM, rect, ranges.map(range => doc.sliceString(range.from, range.to)).join('\n'));
}

function element(node: Node): Element | null { return node instanceof Element ? node : node.parentElement; }

export function previewSelection(container: HTMLElement, kind: DocumentKind, selection: Selection): ReaderSelection | undefined {
  const { anchorNode, focusNode } = selection;
  if (!anchorNode || !focusNode || selection.isCollapsed || !container.contains(anchorNode) || !container.contains(focusNode)) return;
  const a = element(anchorNode), b = element(focusNode);
  if (kind === 'markdown') {
    const content = a?.closest('.qf-md-preview-content');
    const viewport = content?.closest<HTMLElement>('.qf-md-preview');
    if (!viewport || b?.closest('.qf-md-preview-content') !== content ||
        [a, b].some(node => node?.closest('button,input,textarea,select,[contenteditable=true]'))) return;
    const rect = domSelectionRect(selection, viewport);
    if (rect) return snapshot(viewport, rect, selection.toString());
  } else if (kind === 'pdf') {
    const viewport = container.querySelector<HTMLElement>('.qf-pdf-scroll');
    const first = a?.closest('.qf-pdf-text'), last = b?.closest('.qf-pdf-text');
    if (!viewport || !first || !last || !viewport.contains(first) || !viewport.contains(last)) return;
    const rect = domSelectionRect(selection, viewport);
    if (!rect) return;
    if (first === last) return snapshot(viewport, rect, selection.toString());
    // Native Selection.toString() can also include CSS-disabled page notices
    // between endpoints. Read only the rendered text layers in range order.
    const range = selection.getRangeAt(0);
    const pages: string[] = [];
    for (const layer of viewport.querySelectorAll('.qf-pdf-text')) {
      if (!range.intersectsNode(layer)) continue;
      const part = range.cloneRange();
      if (layer !== first && layer !== last || !layer.contains(range.startContainer)) part.setStart(layer, 0);
      if (layer !== first && layer !== last || !layer.contains(range.endContainer)) part.setEnd(layer, layer.childNodes.length);
      const fragment = part.cloneContents();
      for (const br of fragment.querySelectorAll('br')) br.replaceWith('\n');
      pages.push(fragment.textContent ?? '');
    }
    return snapshot(viewport, rect, pages.join('\n'));
  } else if (kind === 'text' || kind === 'code') {
    const content = a?.closest<HTMLElement>('.qf-line-reading .cm-content');
    if (!content || b?.closest('.cm-content') !== content) return;
    const view = EditorView.findFromDOM(content);
    if (!view) return;
    const rect = domSelectionRect(selection, view.scrollDOM);
    if (!rect) return;
    const from = view.posAtDOM(anchorNode, selection.anchorOffset), to = view.posAtDOM(focusNode, selection.focusOffset);
    if (Math.abs(to - from) > selectionBudget) return { surface: view.scrollDOM, rect, tooLarge: true };
    return snapshot(view.scrollDOM, rect, view.state.doc.sliceString(Math.min(from, to), Math.max(from, to)));
  }
}

export function frameSelection(event: FrameSelectionEvent): ReaderSelection | undefined {
  const { frame, selection } = event;
  if (!selection || !frame.isConnected) return;
  const viewport = frame.getBoundingClientRect(), w = frame.clientWidth, h = frame.clientHeight;
  if (w <= 0 || h <= 0 || selection.right > w || selection.bottom > h) return;
  const scaleX = viewport.width / w, scaleY = viewport.height / h;
  const rect = {
    left: viewport.left + selection.left * scaleX, top: viewport.top + selection.top * scaleY,
    right: viewport.left + selection.right * scaleX, bottom: viewport.top + selection.bottom * scaleY,
  };
  return { surface: frame, rect, ...(selection.tooLarge ? { tooLarge: true } : { text: selection.text ?? undefined }) };
}
