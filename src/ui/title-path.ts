import type { DocumentEntry } from '../domain/document';

function splitTitlePath(path: string, home: string, documents: readonly DocumentEntry[]) {
  const separator = /^(?:[A-Za-z]:\\|\\\\)/.test(path) ? '\\' : '/';
  const split = path.lastIndexOf(separator) + 1;
  const name = path.slice(split);
  const directory = path.slice(0, split);
  const homePrefix = directory.startsWith('~/') ? '~' : home;
  const atHome = homePrefix && directory.startsWith(homePrefix + separator);
  const root = atHome ? homePrefix.length : 0;
  const parentStart = Math.max(root, directory.lastIndexOf(separator, directory.length - 2));
  let start = parentStart;
  // Extend only ambiguous suffixes. A visible root or home alias already
  // distinguishes that path from an ellipsis followed by the same folders.
  for (const { displayPath: other } of documents) {
    if (start === root) break;
    if (other === path || !other.endsWith(path.slice(start))) continue;
    const otherRoot = homePrefix && other.startsWith(homePrefix + separator) ? homePrefix.length : 0;
    while (start > root && other.length - otherRoot > path.length - start && other.endsWith(path.slice(start))) {
      start = Math.max(root, directory.lastIndexOf(separator, start - 1));
    }
  }
  const prefix = (index: number) => ({
    marker: index > root ? '…' : atHome ? '~' : '',
    tail: directory.slice(index),
  });
  return { name, directory, preferred: prefix(start), compact: start === parentStart ? undefined : prefix(parentStart) };
}

export class TitlePath {
  readonly node = document.createElement('span');
  private readonly text = document.createElement('span');
  private readonly prefix = document.createElement('span');
  private readonly hidden = document.createElement('span');
  private readonly tail = document.createTextNode('');
  private readonly name = document.createElement('span');
  private readonly measure = document.createElement('span');
  private readonly observer = new ResizeObserver(() => this.fit());
  private path?: ReturnType<typeof splitTitlePath>;

  constructor(private readonly slot: HTMLElement, private readonly icon: HTMLElement, private readonly status: HTMLElement) {
    this.node.className = 'filename-label path-label';
    this.text.className = 'filename-text';
    this.prefix.className = 'path-prefix';
    this.hidden.className = 'path-hidden';
    this.name.className = 'path-basename';
    this.measure.className = 'filename-measure';
    this.measure.setAttribute('aria-hidden', 'true');
    this.prefix.append(this.hidden, this.tail);
    this.text.append(this.prefix, this.name);
    this.node.append(this.text, this.measure);
    this.node.addEventListener('mousedown', event => {
      if (event.button === 0 && event.detail === 3) event.preventDefault();
    });
    this.node.addEventListener('click', event => {
      if (event.button === 0 && event.detail === 3) document.getSelection()?.selectAllChildren(this.text);
    });
    this.observer.observe(this.slot);
    this.observer.observe(this.icon);
    this.observer.observe(this.status);
    this.observer.observe(this.measure);
    this.observer.observe(document.documentElement);
  }

  setPath(path: string, home: string, documents: readonly DocumentEntry[]): void {
    const parts = splitTitlePath(path, home, documents);
    const previous = this.path?.preferred;
    if (this.node.title === path && previous?.marker === parts.preferred.marker && previous.tail === parts.preferred.tail) return;
    this.node.title = path;
    this.node.closest('h1')?.setAttribute('aria-label', path);
    this.path = parts;
    this.name.textContent = parts.name;
    const measurePrefix = ({ marker, tail }: typeof parts.preferred) => {
      const span = document.createElement('span');
      span.className = 'path-prefix';
      span.textContent = marker + tail;
      return span;
    };
    this.measure.replaceChildren(measurePrefix(parts.preferred), this.name.cloneNode(true));
    if (parts.compact) this.measure.append(measurePrefix(parts.compact));
    this.fit();
  }

  private fit(): void {
    if (!this.path) return;
    const bounds = this.slot.getBoundingClientRect();
    const gap = parseFloat(getComputedStyle(this.slot).columnGap);
    const occupied = (node: HTMLElement) => node.hidden ? 0 : node.getBoundingClientRect().width + gap;
    const width = bounds.width - occupied(this.icon) - occupied(this.status) + 0.01;
    const preferredWidth = this.measure.getBoundingClientRect().width;
    // Start at the slot center. Shift to the window center only if the
    // complete group fits there without crossing either control group.
    const shift = (window.innerWidth - bounds.left - bounds.right) / 2;
    const offset = preferredWidth + 2 * Math.abs(shift) <= width ? shift : 0;
    this.slot.style.setProperty('--title-offset', `${offset}px`);
    let visible = this.path.preferred;
    if (preferredWidth > width) {
      const compact = this.path.compact;
      const fits = compact && this.measure.lastElementChild!.getBoundingClientRect().width + this.name.getBoundingClientRect().width <= width;
      visible = fits ? compact : { marker: '', tail: '' };
    }
    // Only the marker is generated content. Native selection and clipboard
    // still see the original path, including the visually collapsed portion.
    const { marker, tail } = visible;
    const hidden = this.path.directory.slice(0, this.path.directory.length - tail.length);
    if (this.prefix.dataset.marker !== marker) this.prefix.dataset.marker = marker;
    if (this.hidden.textContent !== hidden) this.hidden.textContent = hidden;
    if (this.tail.data !== tail) this.tail.data = tail;
  }

  dispose(): void { this.observer.disconnect(); }
}
