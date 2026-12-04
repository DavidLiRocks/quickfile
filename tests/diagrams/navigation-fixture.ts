import '../../src/style.css';
import { AppShell } from '../../src/ui/shell';
import { createDocumentState } from '../../src/app/document-store';
import { defaultViewState, type DocumentEntry } from '../../src/domain/document';
import { domRendererSurface } from '../../src/app/renderer-host';
import { createMarkdownAdapter, type MarkdownDiagramHandle } from '../../src/renderers/markdown';
import { createMarkdownDiagramService, type DiagramServiceEvent } from '../../src/renderers/diagrams';
import matrix from '../fixtures/diagrams/matrix.json';

// Same MD-D source as generate-fixtures.mjs; no extra padding after the last fence.
const source = '# Diagram matrix\n\n' + matrix.map(sample => `## ${sample.id}\n\n\`\`\`${sample.engine}\n${sample.source}\n\`\`\`\n`).join('\n');
const bytes = new TextEncoder().encode(source), abort = new AbortController();
const documentId = 'outline-matrix';
const entry: DocumentEntry = { id: documentId, fileRef: 'fixture-only', displayName: 'diagrams.md', displayPath: 'diagrams.md', kind: 'markdown',
  language: null, group: 'reading', addedAt: 0, addedSequence: 1, groupJoinedAt: 0, pinnedAt: null, pinOrder: null, lastActivatedAt: 1, lastActivatedOrder: 1, status: 'ready', lastError: null, reloadError: null,
  viewState: defaultViewState('markdown'), collapsedOutlineIds: new Set() };
let state = createDocumentState([entry], documentId);
let navigations = 0;
const priorities: string[] = [], events: DiagramServiceEvent[] = [];
const handles: MarkdownDiagramHandle[] = [];
const outputs = new Set<string>();
const shell = new AppShell(document.querySelector<HTMLElement>('#app')!, {
  open() {}, activate() {}, adjacent() {}, move() {}, pin() {}, close() {}, reload() {}, reselect() {},
  layout(layout) { state = { ...state, layout }; shell.render(state); },
  collapse(ids) { state = { ...state, documents: [{ ...state.documents[0], collapsedOutlineIds: ids }] }; shell.render(state); },
  navigate(target) { navigations++; void adapter.navigate(target); },
});
shell.render(state); shell.setInitialized(true);
const service = createMarkdownDiagramService({
  onEvent: event => events.push(event), onOutput: output => outputs.add(output.blockId),
});
const adapter = createMarkdownAdapter({
  diagrams: { attach(placeholder, element, context) {
    const handle = service.attach(placeholder, element, context);
    handles.push(handle);
    return { dispose: () => handle.dispose(), prioritize() { priorities.push(placeholder.id); handle.prioritize?.(); } };
  } }, onCurrentHeading: id => shell.setCurrentHeading(id),
});
await adapter.prepare({ documentId, kind: 'markdown', readToken: 'fixture-only', sizeBytes: bytes.length, modifiedMs: 1, resourceRootLabel: 'Fixture',
  async readRange(offset, length) { return bytes.slice(offset, offset + length).buffer; },
}, { documentId, generation: 1, signal: abort.signal, resources: { own() {}, async dispose() {} }, publish() {} });
const surface = domRendererSurface(shell.rendererRoot), container = surface.stage();
await adapter.mount(container); await adapter.restore(defaultViewState('markdown')); surface.commit(container); shell.setOutline(adapter.getOutline());
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
window.diagramNavigationFixture = {
  ready: true,
  async settled() { for (let i = 0; i < 8; i++) await frame(); },
  sync(enabled: boolean) { adapter.setSyncEnabled(enabled); },
  prioritize(index: number) {
    // Diagnostic control only. The actual navigation test never invokes this.
    handles[index]?.prioritize?.();
  },
  snapshot() {
    const preview = document.querySelector<HTMLElement>('.qf-md-preview')!, sourcePane = document.querySelector<HTMLElement>('.qf-md-source')!;
    const viewport = preview.getBoundingClientRect();
    return { navigations, priorities: [...priorities], controller: service.snapshot(), outputCount: outputs.size,
      current: document.querySelector('.outline-item.current-heading')?.textContent,
      focus: document.activeElement?.textContent, source: { top: sourcePane.scrollTop, max: sourcePane.scrollHeight - sourcePane.clientHeight, height: sourcePane.clientHeight },
      preview: { top: preview.scrollTop, max: preview.scrollHeight - preview.clientHeight, height: preview.clientHeight },
      blocks: [...document.querySelectorAll<HTMLElement>('.qf-md-diagram')].map((block, index) => {
        const rect = block.getBoundingClientRect(); const image = block.querySelector('img');
        return { label: matrix[index].id, id: block.dataset.qfDiagram, state: block.dataset.diagramState,
          top: rect.top - viewport.top, bottom: rect.bottom - viewport.top, visible: rect.bottom > viewport.top && rect.top < viewport.bottom,
          decoded: !!image?.naturalWidth, started: events.filter(event => event.blockId === block.dataset.qfDiagram && event.state === 'rendering').length };
      }),
    };
  },
  async dispose() { abort.abort(); await adapter.dispose(); service.dispose(); shell.dispose(); },
};

declare global {
  interface Window {
    diagramNavigationFixture: {
      ready: boolean; settled(): Promise<void>; sync(enabled: boolean): void; prioritize(index: number): void;
      snapshot(): { navigations: number; priorities: string[]; controller: ReturnType<typeof service.snapshot>; outputCount: number;
        current: string | null | undefined; focus: string | null | undefined;
        source: { top: number; max: number; height: number }; preview: { top: number; max: number; height: number };
        blocks: { label: string; id: string | undefined; state: string | undefined; top: number; bottom: number; visible: boolean; decoded: boolean; started: number }[] };
      dispose(): Promise<void>;
    };
  }
}
