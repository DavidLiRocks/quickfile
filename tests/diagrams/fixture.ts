import { createMarkdownAdapter, type MarkdownDiagramHandle } from '../../src/renderers/markdown';
import { defaultViewState } from '../../src/domain/document';
import { createMarkdownDiagramService, type DiagramServiceEvent, type DiagramCommittedOutput } from '../../src/renderers/diagrams';
import type { DiagramInput, DiagramOutput } from '../../src/renderers/diagrams/contracts';
import { domRendererSurface } from '../../src/app/renderer-host';

const fake = location.search.includes('fake');
const reader = document.querySelector<HTMLElement>('#reader')!;
const events: DiagramServiceEvent[] = [];
const observed: { output: DiagramCommittedOutput; immutable: boolean; committed: boolean }[] = [];
let observedCount = 0, throwOutput = false, cancelOnReady = false;
const calls: { input: DiagramInput; resolve: (output: DiagramOutput) => void; reject: (error: Error) => void; settled: boolean }[] = [];
let active = 0, peak = 0, frameDisposals = 0, generation = 0, mountMs = 0, attachAsync = false;
let created = 0, revoked = 0;
const imageUrls = new Set<string>();
const createURL = URL.createObjectURL.bind(URL), revokeURL = URL.revokeObjectURL.bind(URL);
URL.createObjectURL = blob => { const url = createURL(blob); if (blob instanceof Blob && blob.type === 'image/svg+xml') { imageUrls.add(url); created++; } return url; };
URL.revokeObjectURL = url => { if (imageUrls.delete(url)) revoked++; revokeURL(url); };
const service = createMarkdownDiagramService({
  onEvent: event => { events.push({ ...event }); if (cancelOnReady && event.state === 'ready') abort.abort(); },
  ...(location.search.includes('observe') ? { onOutput(output: DiagramCommittedOutput) {
    observedCount++;
    const image = reader.querySelector<HTMLImageElement>(`[data-diagram-state="ready"] img`);
    // Test capture is bounded and cleared by the fixture's document lifecycle.
    observed.push({ output, immutable: Object.isFrozen(output) && !Reflect.set(output, 'svg', 'mutated'),
      committed: !!image?.isConnected && image.naturalWidth > 0 && image.naturalHeight > 0 });
    if (observed.length > 4) observed.shift();
    if (throwOutput) throw Error('Observer failed');
  } } : {}),
  ...(fake ? {
    createFrameEngine: () => ({
      render(input: DiagramInput) {
        active++; peak = Math.max(peak, active);
        // Deliberately ignores dispose, emulating an uninterruptible late result.
        return new Promise<DiagramOutput>((resolve, reject) => calls.push({ input, resolve, reject, settled: false }));
      },
      dispose() { frameDisposals++; },
    }),
  } : {}),
});
let adapter: ReturnType<typeof createMarkdownAdapter> | undefined;
let abort = new AbortController();
let handles: MarkdownDiagramHandle[] = [];
let reservations = new Map<string, number>();
let maxNodes = 50_000;
let commitStage: (() => void) | undefined;
const reserve = (id: string, nodes: number): boolean => {
  let total = nodes;
  for (const [key, count] of reservations) if (key !== id) total += count;
  if (total > maxNodes) return false; reservations.set(id, nodes); return true;
};
async function reset() {
  commitStage = undefined;
  abort.abort(); handles.forEach(handle => { void handle.dispose(); }); handles = [];
  await adapter?.dispose(); adapter = undefined; reader.replaceChildren();
  abort = new AbortController(); abort.signal.addEventListener('abort', () => { observed.length = 0; }, { once: true });
  generation++; reservations = new Map(); maxNodes = 50_000;
}
async function mount(source: string, staged = false) {
  await reset(); const bytes = new TextEncoder().encode(source);
  adapter = createMarkdownAdapter({ diagrams: {
    attach(placeholder, element, context) {
      const handle = service.attach(placeholder, element, { ...context, reserveDecodedNodes(nodes) {
        const accepted = context.reserveDecodedNodes(nodes); if (accepted) reservations.set(placeholder.id, nodes); return accepted;
      } });
      attachAsync ||= handle instanceof Promise; handles.push(handle); return handle;
    },
  } });
  const documentId = `fixture-${generation}`;
  await adapter.prepare({ documentId, kind: 'markdown', readToken: 'fixture-only', sizeBytes: bytes.length, modifiedMs: 1, resourceRootLabel: 'Fixture',
    async readRange(offset, length) { return bytes.slice(offset, offset + length).buffer; },
  }, { documentId, generation, signal: abort.signal, resources: { own() {}, async dispose() {} }, publish() {} });
  const surface = staged ? domRendererSurface(reader) : undefined;
  const container = surface?.stage() ?? reader;
  commitStage = surface ? () => { surface.commit(container); commitStage = undefined; } : undefined;
  const started = performance.now(); await adapter.mount(container); mountMs = performance.now() - started;
  await adapter.restore(defaultViewState('markdown'));
}
async function direct(definitions: { language: string; source: string }[], budget = 50_000) {
  await reset(); maxNodes = budget;
  const root = document.createElement('div'); root.className = 'direct-scroll'; reader.append(root);
  for (const [index, definition] of definitions.entries()) {
    const element = document.createElement('div'); element.className = 'slot'; element.dataset.index = String(index); root.append(element);
    const id = `direct-${index}`;
    handles.push(service.attach({ id, ...definition, sourceLine: index * 10, endLineExclusive: index * 10 + 5 }, element, {
      documentId: `fixture-${generation}`, generation, signal: abort.signal,
      reserveDecodedNodes: count => reserve(id, count), layoutChanged() {},
    }));
  }
}
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
const settle = async () => { for (let i = 0; i < 8; i++) await frame(); };
window.diagramFixture = {
  ready: true, mount, direct, settle, commitStage: () => commitStage?.(),
  resolve(index, options = {}) {
    const call = calls[index]!; if (call.settled) throw Error('already settled'); call.settled = true; active--;
    const { label = `result-${index}`, width = 400, height = 160, raw } = options;
    call.resolve({ svg: raw ?? `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#d6e8fa"/><text x="20" y="40">${label}</text></svg>`,
      model: { diagramType: 'flowchart', itemCount: 2, edgeCount: 1, warnings: [] }, parseMs: 1, layoutMs: 1, svgNodes: 9999 });
  },
  reject(index, message = 'Syntax error') { const call = calls[index]!; if (call.settled) throw Error('already settled'); call.settled = true; active--; call.reject(Error(message)); },
  prioritize: index => handles[index]?.prioritize?.(),
  abort: () => abort.abort(),
  theme: theme => service.setTheme(theme),
  observation: () => ({ count: observedCount, records: [...observed] }),
  observerOptions(options) { throwOutput = options.throwOutput ?? false; cancelOnReady = options.cancelOnReady ?? false; },
  async dispose() { await reset(); service.dispose(); },
  staleAttach(oldGeneration) {
    const slot = document.createElement('div'); slot.id = 'stale'; reader.append(slot);
    return service.attach({ id: 'stale', language: 'mermaid', source: 'flowchart LR\nOld-->Stale', sourceLine: 0, endLineExclusive: 4 }, slot,
      { documentId: `fixture-${oldGeneration}`, generation: oldGeneration, signal: new AbortController().signal, reserveDecodedNodes: () => true, layoutChanged() {} });
  },
  stats: () => ({ ...service.snapshot(), fakeCalls: calls.map(c => ({ source: c.input.source, engine: c.input.engine, settled: c.settled })), active, peak,
    generation, created, revoked, frameDisposals, mountMs, attachAsync, reservations: [...reservations.values()], events: [...events] }),
  headings: () => adapter?.getOutline().map(item => ({ id: item.id, label: item.label, target: item.target })) ?? [],
  async navigate(index) { const item = adapter?.getOutline()[index]; if (item?.target) await adapter!.navigate(item.target); },
  sync: value => adapter?.setSyncEnabled(value), capture: () => adapter?.capture(),
};

declare global {
  interface Window {
    diagramFixture: {
      ready: boolean; mount(source: string, staged?: boolean): Promise<void>; commitStage(): void;
      direct(definitions: { language: string; source: string }[], budget?: number): Promise<void>; settle(): Promise<void>;
      resolve(index: number, options?: { label?: string; width?: number; height?: number; raw?: string }): void;
      reject(index: number, message?: string): void; prioritize(index: number): void; abort(): void; dispose(): Promise<void>;
      theme(theme: 'light' | 'dark' | 'system'): void;
      observation(): { count: number; records: { output: DiagramCommittedOutput; immutable: boolean; committed: boolean }[] };
      observerOptions(options: { throwOutput?: boolean; cancelOnReady?: boolean }): void;
      staleAttach(oldGeneration: number): MarkdownDiagramHandle;
      stats(): ReturnType<typeof service.snapshot> & { fakeCalls: { source: string; engine: string; settled: boolean }[]; active: number; peak: number;
        generation: number; created: number; revoked: number; frameDisposals: number; mountMs: number; attachAsync: boolean; reservations: number[]; events: DiagramServiceEvent[] };
      headings(): { id: string; label: string; target: import('../../src/domain/outline').OutlineTarget | null }[];
      navigate(index: number): Promise<void>; sync(value: boolean): void; capture(): import('../../src/domain/document').ViewState | undefined;
    };
  }
}
