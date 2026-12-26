import { LIMITS } from '../../domain/limits';
import type { ParsedMarkdown } from './model';

// One permanent size reference and a bounded pool of identical inline elements.
// All paragraph elements and ALL text nodes remain charged even off screen.
export const PARAGRAPH_WINDOW = 256;

function nodes(html: string): number {
  return (html.match(/<[^>]*>|[^<]+/g) ?? []).filter(part => !part.startsWith('</')).length;
}

// Match the entire serialized paragraph, never a hash or a substring of user
// markup. No attributes, links, resources, nested tags or layout-sensitive runs.
export const simpleParagraph = /^<p data-qf-node="(qf-md-paragraph-[a-z0-9]+-\d+)">([^<]*<(strong|em|s|mark)>[^<]+<\/\3>[^<]*)<\/p>$/;

// Only join complete, independent siblings. Never let the HTML parser carry
// an open tag or formatting context from one Markdown block into another.
const plainHeading = /^<(h[1-6]) data-qf-node="qf-md-heading-[a-z0-9]+-\d+">[^<]*<\/\1>$/;
const flatList = /^<([ou]l) data-qf-node="qf-md-list-[a-z0-9]+-\d+">(?:<li>[^<]*(?:<a data-qf-resource="r\d+">[^<]*<\/a>[^<]*)*<\/li>)+<\/\1>$/;

/** Keep the ordinary parser output until it would exceed the document cap.
 * Then account for the compact representation from the beginning, including
 * every wrapper in every pool. Never reset the budget between sections. */
export class ParagraphBudget {
  private total = 0;
  private groups?: Map<string, number[]>;
  private batchSize = 0;

  private compact(chunks: string[], index: number, input: string): number {
    const html = withoutSeparators(input);
    const key = simpleParagraph.exec(html)?.[2];
    let count = nodes(html);
    if (key) {
      const group = this.groups!.get(key) ?? [];
      if (!group.length) this.groups!.set(key, group);
      group.push(index);
      if (group.length > PARAGRAPH_WINDOW) count--; // the single inline element
    }
    this.total += count;
    if (this.total > LIMITS.renderedNodes) throw new Error('TOO_MANY_NODES');

    // DOMPurify creates a temporary document for each call. Share that cost
    // across small siblings without changing their charges, IDs or DOM order.
    const batchable = html.length <= 2048 && (plainHeading.test(html) || flatList.test(html));
    if (batchable && this.batchSize > 0 && this.batchSize < 16 && chunks[index - 1].length + html.length <= 2048) {
      chunks[index - 1] += html;
      this.batchSize++;
      return index;
    }
    this.batchSize = batchable ? 1 : 0;
    chunks[index] = html;
    return index + 1;
  }

  add(chunks: string[], html: string): void {
    if (!this.groups) {
      this.total += nodes(html);
      if (this.total <= LIMITS.renderedNodes) { chunks.push(html); return; }
      this.groups = new Map();
      this.total = 0;
      // Compact in place. Window indices refer to the output slots.
      let write = 0;
      for (const chunk of chunks) write = this.compact(chunks, write, chunk);
      chunks.length = write;
    }
    this.compact(chunks, chunks.length, html);
  }

  finish(result: ParsedMarkdown): void {
    for (const expression of result.math ?? []) {
      this.total += nodes(expression.html);
      if (this.total > LIMITS.renderedNodes) throw new Error('TOO_MANY_NODES');
    }
    if (this.groups) {
      const windows = [...this.groups.values()].filter(group => group.length > PARAGRAPH_WINDOW);
      if (!windows.length) throw new Error('TOO_MANY_NODES');
      result.paragraphWindows = windows;
    }
  }
}

// markdown-it separates block siblings with a generated LF. It has no layout
// effect. Never trim inside an element (notably pre/code) or author text.
function withoutSeparators(html: string): string {
  if (html.endsWith('>\n')) html = html.slice(0, -1);
  // Remove only separators between list containers/items. Leave raw HTML
  // blocks and preformatted list content alone.
  if (/^<[ou]l\b/.test(html) && !html.includes('<pre')) {
    html = html.replace(/(<[ou]l\b[^>]*>|<\/li>)\n(?=<li\b|<\/[ou]l>)/g, '$1');
  }
  return html;
}
