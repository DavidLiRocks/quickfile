import { RendererHost, domRendererSurface } from '../../src/app/renderer-host';
import { defaultViewState, type DocumentEntry } from '../../src/domain/document';
import type { OutlineItem } from '../../src/domain/outline';
import { createMarkdownAdapter, type MarkdownAdapter } from '../../src/renderers/markdown';
import { createMarkdownDiagramService } from '../../src/renderers/diagrams';
import matrix from '../fixtures/diagrams/matrix.json';

const bytes = new TextEncoder().encode('# Diagram matrix\n\n' + matrix.map(sample => `## ${sample.id}\n\n\`\`\`${sample.engine}\n${sample.source}\n\`\`\`\n`).join('\n'));
const root = document.querySelector<HTMLElement>('#host')!;
const output = document.querySelector<HTMLElement>('#outline')!;
const priorities: string[] = [];
let adapter: MarkdownAdapter;
const service = createMarkdownDiagramService();
const host = new RendererHost({
  source: { async open() { return {
    document: { documentId: 'matrix', kind: 'markdown', readToken: 'authorized-matrix', sizeBytes: bytes.length, modifiedMs: 0, resourceRootLabel: 'matrix',
      async readRange(offset, count, signal) { signal.throwIfAborted(); return bytes.slice(offset, offset + count).buffer; } },
    resources: { own() {}, async dispose() {} }, async dispose() {},
  }; } },
  surface: domRendererSurface(root),
  factory() {
    return adapter = createMarkdownAdapter({ diagrams: { attach(placeholder, element, context) {
      const handle = service.attach(placeholder, element, context);
      return { dispose: () => handle.dispose(), prioritize() { priorities.push(placeholder.id); handle.prioritize?.(); } };
    } } });
  },
  onEvent(event) {
    if (event.type !== 'ready') return;
    const append = (items: readonly OutlineItem[]) => { for (const item of items) {
      const button = document.createElement('button'); button.textContent = item.label;
      const target = item.target;
      if (target) button.addEventListener('click', () => { void host.navigate(target); });
      output.append(button); append(item.children);
    } };
    append(event.outline);
  },
});
const entry: DocumentEntry = { id: 'matrix', fileRef: 'matrix', displayName: 'matrix.md', displayPath: 'matrix', kind: 'markdown',
  language: null, group: 'reading', addedAt: 0, addedSequence: 1, groupJoinedAt: 0, pinnedAt: null, pinOrder: null, lastActivatedAt: 0, lastActivatedOrder: 0, status: 'ready', lastError: null, reloadError: null,
  viewState: defaultViewState('markdown'), collapsedOutlineIds: new Set() };
await host.activate(entry, 1);
const api = {
  ready: true,
  sync(enabled: boolean) { adapter.setSyncEnabled(enabled); },
  async settled() { for (let i = 0; i < 8; i++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); },
  priorities: () => [...priorities],
  reflow(extra: number) { root.querySelector<HTMLElement>('.qf-md-diagram')!.style.marginBottom = `${extra}px`; },
  async dispose() { await host.dispose(); service.dispose(); },
};
declare global { interface Window { markdownNavigationHostFixture: typeof api } }
window.markdownNavigationHostFixture = api;
