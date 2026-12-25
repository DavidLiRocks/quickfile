import type { EditorView } from '@codemirror/view';
import type { SourceViewport } from '../renderers/contracts';

type ViewportEvent = 'intent' | 'scroll' | 'layout';
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, Number.isFinite(value) ? value : min));

/** Logical line fractions use the height of that line's actual CM block, including wraps. */
export class SourceEditorViewport implements SourceViewport {
  private view?: EditorView;
  private detach?: () => void;
  private listeners = new Set<(event: ViewportEvent) => void>();
  attach(view?: EditorView): void {
    this.detach?.(); this.detach = undefined; this.view = view;
    if (view) {
      const scroll = () => this.emit('scroll');
      const intent = (event: Event) => {
        if (event.isTrusted && (!(event instanceof KeyboardEvent) || /^(Arrow(?:Up|Down|Left|Right)|PageUp|PageDown|Home|End)$/.test(event.key))) this.emit('intent');
      };
      view.scrollDOM.addEventListener('scroll', scroll, { passive: true });
      view.scrollDOM.addEventListener('wheel', intent, { passive: true });
      view.scrollDOM.addEventListener('pointerdown', intent, { passive: true });
      view.scrollDOM.addEventListener('keydown', intent);
      const resize = new ResizeObserver(() => this.layout()); resize.observe(view.scrollDOM); resize.observe(view.contentDOM);
      this.detach = () => {
        resize.disconnect(); view.scrollDOM.removeEventListener('scroll', scroll); view.scrollDOM.removeEventListener('wheel', intent);
        view.scrollDOM.removeEventListener('pointerdown', intent); view.scrollDOM.removeEventListener('keydown', intent);
      };
    }
    this.layout();
  }
  geometry(): ReturnType<SourceViewport['geometry']> {
    const view = this.view;
    if (!view) return { scrollTop: 0, scrollLeft: 0, clientHeight: 0, scrollHeight: 0, lineCount: 0 };
    const { scrollTop, scrollLeft, clientHeight, scrollHeight } = view.scrollDOM;
    return { scrollTop, scrollLeft, clientHeight, scrollHeight, lineCount: view.state.doc.lines };
  }
  private offset(view: EditorView): number {
    // Track the reading line below any overlaid chrome, not the dimmed text behind it.
    const covered = parseFloat(getComputedStyle(view.scrollDOM).scrollPaddingTop) || 0;
    return (view.documentTop - view.scrollDOM.getBoundingClientRect().top) / view.scaleY + view.scrollDOM.scrollTop - view.scrollDOM.clientTop - covered;
  }
  lineToY(line: number): number {
    const view = this.view; if (!view) return 0;
    const count = view.state.doc.lines, value = clamp(line, 0, count), offset = this.offset(view);
    if (value === count) return offset + view.lineBlockAt(view.state.doc.length).bottom;
    const index = Math.floor(value), block = view.lineBlockAt(view.state.doc.line(index + 1).from);
    return offset + block.top + (value - index) * block.height;
  }
  yToLine(y: number): number {
    const view = this.view; if (!view) return 0;
    const count = view.state.doc.lines, relative = clamp(y - this.offset(view), 0, view.lineBlockAt(view.state.doc.length).bottom);
    const block = view.lineBlockAtHeight(relative), index = view.state.doc.lineAt(block.from).number - 1;
    return clamp(index + (block.height ? (relative - block.top) / block.height : 0), 0, count);
  }
  scrollTo(y: number, x?: number): void {
    const view = this.view; if (!view) return;
    view.scrollDOM.scrollTop = clamp(y, 0, Math.max(0, view.scrollDOM.scrollHeight - view.scrollDOM.clientHeight));
    if (x !== undefined) view.scrollDOM.scrollLeft = clamp(x, 0, Math.max(0, view.scrollDOM.scrollWidth - view.scrollDOM.clientWidth));
  }
  subscribe(listener: (event: ViewportEvent) => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  layout(): void { this.emit('layout'); }
  private emit(event: ViewportEvent): void { for (const listener of [...this.listeners]) { try { listener(event); } catch { /* Synchronization observers cannot break editor updates. */ } } }
}
