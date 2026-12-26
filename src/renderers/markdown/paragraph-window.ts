import { PARAGRAPH_WINDOW, simpleParagraph } from './paragraph-budget';

interface Run {
  paragraph: HTMLElement;
  text: Text;
  wrapper?: Element;
}

/** Only the inline wrappers move. Stable paragraph boxes, text nodes, selection
 * endpoints, link targets and block IDs stay in document order. No background
 * parsing, detached rendering tree or additional node allocation on scroll. */
class ParagraphWindow {
  private readonly runs: Run[] = [];
  private readonly active = new Set<Run>();
  private key?: string;
  private height = 0;
  constructor(private readonly variable: string, private readonly owners: WeakSet<Node>) {}

  // Clone only the DOMPurify result of a byte-identical body. The parser's
  // block ID is the only varying attribute. Recheck both on the DOM side.
  clone(html: string): DocumentFragment | undefined {
    const match = simpleParagraph.exec(html);
    if (!match || (this.key !== undefined && match[2] !== this.key)) throw new Error('INVALID_PARAGRAPH_WINDOW');
    this.key = match[2];
    const first = this.runs[0];
    if (!first) return;
    const fragment = first.paragraph.ownerDocument.createDocumentFragment();
    const paragraph = first.paragraph.cloneNode(false) as HTMLElement;
    paragraph.dataset.qfNode = match[1];
    paragraph.style.height = `var(${this.variable}, auto)`;
    const expanded = this.runs.length < PARAGRAPH_WINDOW;
    for (let child = first.paragraph.firstChild; child; child = child.nextSibling) {
      const node = child === first.wrapper && !expanded ? first.text : child;
      paragraph.append(node.cloneNode(true));
    }
    fragment.append(paragraph);
    return fragment;
  }

  register(paragraph: HTMLElement): void {
    const wrapper = paragraph.firstElementChild ?? undefined;
    const first = this.runs[0];
    // The run is either first or follows a single text node. Avoid creating
    // a live childNodes list for each unwrapped paragraph.
    const text = wrapper ? wrapper.firstChild :
      first?.wrapper?.previousSibling ? paragraph.firstChild?.nextSibling : paragraph.firstChild;
    if (paragraph.localName !== 'p' || text?.nodeType !== Node.TEXT_NODE ||
        (!first && (!wrapper || wrapper.childNodes.length !== 1 || paragraph.childElementCount !== 1))) {
      throw new Error('INVALID_PARAGRAPH_WINDOW');
    }
    const run = { paragraph, text: text as Text, wrapper };
    this.runs.push(run);
    this.owners.add(paragraph); this.owners.add(text);
    if (wrapper) { this.owners.add(wrapper); this.active.add(run); }
  }

  readHeight(): number {
    // At the first yield a group may be absent or its first paragraph
    // only partly inserted. A second occurrence guarantees a complete sample.
    if (this.runs.length < 2) return 0;
    // All occurrences are identical top-level paragraphs at the same width.
    // Preserve exact wrapping height even when the inline weight changes.
    // A viewport-relative DOMRect loses subpixel precision near EOF. A small
    // rounding error here accumulates over thousands of identical boxes.
    return Number.parseFloat(getComputedStyle(this.runs[0].paragraph).height);
  }

  applyHeight(root: HTMLElement, height: number): void {
    if (height > 0 && this.height !== height) {
      this.height = height;
      root.style.setProperty(this.variable, `${height}px`);
    }
  }

  update(box: DOMRect, pinned: readonly Node[]): void {
    if (!box.height) return;
    const runs = this.runs;
    let lo = 0, hi = runs.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (runs[mid].paragraph.getBoundingClientRect().bottom < box.top) lo = mid + 1;
      else hi = mid;
    }
    if (lo === runs.length || runs[lo].paragraph.getBoundingClientRect().top > box.bottom) return;
    // Keep one size reference, up to two selection and two search endpoints.
    const keep = new Set<Run>([runs[0]]);
    for (const run of this.active) if (pinned.some(node => run.paragraph.contains(node))) keep.add(run);
    const from = Math.max(0, lo - 8);
    const end = Math.min(runs.length, from + PARAGRAPH_WINDOW - 5);
    for (let i = from; i < end; i++) {
      if (i >= lo && runs[i].paragraph.getBoundingClientRect().top > box.bottom + box.height) break;
      keep.add(runs[i]);
    }
    const available = [...this.active].filter(run => !keep.has(run));
    for (const run of keep) {
      if (run.wrapper) continue;
      const previous = available.pop()!;
      const wrapper = previous.wrapper!;
      wrapper.replaceWith(previous.text);
      previous.wrapper = undefined;
      this.active.delete(previous);
      run.text.replaceWith(wrapper);
      wrapper.append(run.text);
      run.wrapper = wrapper;
      this.active.add(run);
    }
  }
}

export class ParagraphWindows {
  private readonly list: ParagraphWindow[];
  private readonly pending = new Map<number, { group: ParagraphWindow; indices: readonly number[]; next: number }>();
  private readonly owners = new WeakSet<Node>();
  private match: Text[] = [];

  constructor(groups: number[][]) {
    this.list = groups.map((indices, i) => {
      const group = new ParagraphWindow(`--qf-md-run-${i}`, this.owners);
      if (indices.length) this.pending.set(indices[0], { group, indices, next: 1 });
      return group;
    });
  }
  // Mount visits each chunk once in order. Keep only the next occurrence of
  // each group, leaving the parser's frozen indices intact for later mounts.
  at(index: number): ParagraphWindow | undefined {
    const entry = this.pending.get(index);
    if (!entry) return;
    this.pending.delete(index);
    if (entry.next < entry.indices.length) this.pending.set(entry.indices[entry.next++], entry);
    return entry.group;
  }
  measure(root: HTMLElement): void {
    // Read all references before changing any inherited CSS variable.
    const heights = this.list.map(group => group.readHeight());
    this.list.forEach((group, i) => group.applyHeight(root, heights[i]));
  }
  update(preview: HTMLElement): void {
    const box = preview.getBoundingClientRect();
    const selection = preview.ownerDocument.getSelection();
    const pinned: Node[] = [...this.match];
    if (selection?.anchorNode && selection.focusNode && !selection.isCollapsed) pinned.push(selection.anchorNode, selection.focusNode);
    for (const group of this.list) group.update(box, pinned);
  }
  pin(first: Text, last: Text, preview: HTMLElement): void {
    this.match = [first, last];
    if (first.parentElement && this.owners.has(first.parentElement)) {
      first.parentElement.scrollIntoView({ block: 'center', behavior: 'instant' });
      this.update(preview);
    }
  }
  rewraps(record: MutationRecord): boolean {
    return this.owners.has(record.target) && [...record.addedNodes, ...record.removedNodes].every(node => this.owners.has(node));
  }
}
