import type { PreviewStamp } from '../formatters/contracts';
import { SEARCH_LIMITS, yieldSearch, type PreviewSearchTarget } from './contracts';
import { findLiteral } from './literal';
import { textPieceAt } from './pieces';
import { createPreviewSearchTarget } from './target';
import { RangeHighlight, revealRange } from './range-highlight';

export interface DomPreviewSearchOptions {
  /** A renderer may move inline wrappers without replacing or reordering text nodes. */
  reflow?: { preservesText(record: MutationRecord): boolean; beforeHighlight(first: Text, last: Text): void };
  highlight?: { show(range: Range): boolean; clear(): void; dispose(): void };
  root: HTMLElement; stamp: PreviewStamp; signal?: AbortSignal; isCurrent?(): boolean; exclude?: string;
}
interface Piece { node: Text; start: number; end: number; value: string }
export const PREVIEW_TEXT_EXCLUSIONS = 'script,style,title,noscript,template,button,input,textarea,select,[hidden],[inert],[aria-hidden="true"],[role="toolbar"],[data-qf-search-overlay],.cm-gutters,.qf-md-source,.qf-md-controls,[data-qf-diagram],.qf-diagram-source,.qf-diagram-toolbar,.qf-diagram-status,.qf-diagram-surface,svg,canvas';
/** Index only committed visible body text; no layout reads per match or author DOM rewrites. */
export function createDomPreviewSearchTarget(options: DomPreviewSearchOptions): PreviewSearchTarget {
  let pieces: Piece[] = [], cachedText: string | undefined, limited = false, indexVersion = 0, resultVersion = -1;
  const excluded = options.exclude ? `${PREVIEW_TEXT_EXCLUSIONS},${options.exclude}` : PREVIEW_TEXT_EXCLUSIONS;
  const indexedMutation = (record: MutationRecord): boolean => {
    const element = record.target.nodeType === 1 ? record.target as Element : record.target.parentElement;
    if (element?.closest(excluded)) return false;
    if (record.type === 'childList') {
      if (options.reflow?.preservesText(record)) return false;
      const nodes = [...record.addedNodes, ...record.removedNodes];
      if (nodes.length && nodes.every(node => node.nodeType === 1 && (node as Element).matches(excluded))) return false;
    }
    return true;
  };
  const highlight = options.highlight ?? new RangeHighlight(options.root);
  const invalidate = () => { cachedText = undefined; indexVersion++; };
  const resize = new ResizeObserver(() => { cachedText = undefined; }); resize.observe(options.root);
  const changes = new MutationObserver(records => { if (records.some(indexedMutation)) invalidate(); });
  changes.observe(options.root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['hidden', 'style', 'class', 'aria-hidden', 'open'] });
  options.signal?.addEventListener('abort', () => { resize.disconnect(); changes.disconnect(); }, { once: true });
  options.signal?.addEventListener('abort', () => highlight.dispose(), { once: true });
  const index = async (signal: AbortSignal) => {
    if (cachedText !== undefined) return cachedText;
    limited = false;
    const root = options.root, doc = root.ownerDocument, win = doc.defaultView!;
    const walker = doc.createTreeWalker(root, 4 /* SHOW_TEXT */), chunks: string[] = [], next: Piece[] = [];
    const visibility = new WeakMap<Element, boolean>(); let length = 0, visited = 0; let lastBlock: Element | null = null;
    const visible = (element: Element): boolean => {
      const known = visibility.get(element); if (known !== undefined) return known;
      const style = win.getComputedStyle(element);
      const yes = style.display !== 'none' && !['hidden', 'collapse'].includes(style.visibility) && style.opacity !== '0' && style.contentVisibility !== 'hidden'
        && (!element.parentElement || visible(element.parentElement));
      visibility.set(element, yes); return yes;
    };
    while (walker.nextNode()) {
      signal.throwIfAborted();
      if (visited && visited % 256 === 0) await yieldSearch(signal);
      if (++visited > SEARCH_LIMITS.nodes || length >= SEARCH_LIMITS.text) { limited = true; break; }
      const node = walker.currentNode as Text, parent = node.parentElement;
      if (!parent || parent.closest(excluded) || !visible(parent) || !node.data) continue;
      const style = win.getComputedStyle(parent), collapsedDetails = parent.closest('details:not([open])');
      if (style.fontSize === '0px' || (collapsedDetails && !collapsedDetails.querySelector('summary')?.contains(parent))
        || (style.display !== 'contents' && ![...parent.getClientRects()].some(rect => rect.width > 0 && rect.height > 0))) continue;
      let block: Element | null = parent;
      while (block && block !== root && ['inline', 'contents'].includes(win.getComputedStyle(block).display)) block = block.parentElement;
      if (lastBlock && block !== lastBlock) { chunks.push('\n'); length++; } lastBlock = block;
      const value = node.data.slice(0, SEARCH_LIMITS.text - length);
      next.push({ node, start: length, end: length + value.length, value: node.data }); chunks.push(value); length += value.length;
      if (value.length < node.data.length) { limited = true; break; }
    }
    signal.throwIfAborted(); pieces = next; cachedText = chunks.join(''); return cachedText;
  };
  return createPreviewSearchTarget({ ...options, scope: 'preview', clearHighlight: () => highlight.clear(),
    async collect(query, signal) {
      const version = indexVersion, text = await index(signal), found = await findLiteral(text, query, signal);
      if (version !== indexVersion) throw new DOMException('Preview text changed during search', 'AbortError'); resultVersion = version;
      return { locations: found.offsets.map(from => ({ kind: 'dom' as const, from, to: from + query.text.length })),
        status: limited ? 'limited' : text.trim() ? 'ok' : 'no-text', truncated: limited || found.truncated, searchedUnits: pieces.length, totalUnits: limited ? SEARCH_LIMITS.nodes : pieces.length };
    },
    async locate(location, signal) {
      signal.throwIfAborted(); if (changes.takeRecords().some(indexedMutation)) invalidate();
      if (resultVersion !== indexVersion) return { accepted: false, reason: 'STALE_TEXT' };
      if (location.kind !== 'dom') return { accepted: false, reason: 'INVALID_LOCATION' };
      const first = textPieceAt(pieces, location.from), last = textPieceAt(pieces, location.to, true);
      if (!first || !last || !first.node.isConnected || !last.node.isConnected || first.node.data !== first.value || last.node.data !== last.value) return { accepted: false, reason: 'STALE_TEXT' };
      options.reflow?.beforeHighlight(first.node, last.node);
      const range = options.root.ownerDocument.createRange(); range.setStart(first.node, location.from - first.start); range.setEnd(last.node, location.to - last.start);
      revealRange(range, options.root); signal.throwIfAborted();
      return highlight.show(range) ? { accepted: true } : { accepted: false, reason: 'MATCH_NOT_VISIBLE' };
    },
  });
}
