import { BufferStore } from '../../src/editor/buffers';
import { defaultViewState, type DocumentEntry, type ViewState } from '../../src/domain/document';
import type { OutlineItem } from '../../src/domain/outline';
import { TextPreviewHost, type TextPreviewHostEvent } from '../../src/app/text-preview-host';
import { createTextProductRendererFactory } from '../../src/app/text-product-renderers';
import { domRendererSurface } from '../../src/app/renderer-host';
import { ReadingWorkspace } from '../../src/ui/reading-workspace';

const buffers = new BufferStore(), events: TextPreviewHostEvent[] = [];
const resourceReads: unknown[] = [], activations: string[] = [], urls = new Set<string>(), workers = new Set<Worker>();
const createURL = URL.createObjectURL.bind(URL), revokeURL = URL.revokeObjectURL.bind(URL);
URL.createObjectURL = blob => { const url = createURL(blob); urls.add(url); return url; };
URL.revokeObjectURL = url => { urls.delete(url); revokeURL(url); };
const NativeWorker = Worker;
window.Worker = class extends NativeWorker { constructor(url: string | URL, options?: WorkerOptions) { super(url, options); workers.add(this); } terminate() { workers.delete(this); super.terminate(); } };
const entries = new Map<string, DocumentEntry>();
let current: DocumentEntry | undefined, generation = 0, outline: readonly OutlineItem[] = [];
const client = {
  async resolveResource(_token: string, reference: string, base?: string | null): Promise<never> { resourceReads.push({ reference, base }); throw Error('RESOURCE_OUTSIDE_ROOT'); },
  async readResource(): Promise<never> { throw Error('RESOURCE_OUTSIDE_ROOT'); },
  async registerLink(_token: string, reference: string) { return { linkId: reference, kind: 'local' as const }; },
  async issueLinkGesture(_token: string, reference: string) { activations.push(reference); return 'fixture-gesture'; },
  async resolveDocumentLink(): Promise<never> { throw Error('RESOURCE_MISSING'); },
  async openExternalLink() {},
};
const workspace = new ReadingWorkspace(document.querySelector('#root')!, { buffers,
  actions: { save() {}, reload: () => host.reload(++generation) },
  onView(view, id) {
    const previous = entries.get(id)!;
    current = { ...previous, viewState: view }; entries.set(id, current);
  },
});
const host: TextPreviewHost = new TextPreviewHost({ surface: domRendererSurface(workspace.previewRoot),
  factory: createTextProductRendererFactory({ client, interactive: context => host.isInteractive(context.documentId, context.generation) }),
  onEvent(event) { events.push(event); if (event.type === 'ready') outline = event.outline; },
});
const resources = { own() {}, async dispose() {} };
async function activate() {
  const entry = current!;
  await host.activate(entry, ++generation, { snapshot: buffers.capturePreview(entry.id), resources, resourceScopeToken: 'fixture-resource-scope', sourceViewport: workspace.editor.sourceViewport });
}
const flatten = (items: readonly OutlineItem[]): OutlineItem[] => items.flatMap(item => [item, ...flatten(item.children)]);
const api = {
  async open(id: string, kind: 'html' | 'markdown', text: string) {
    await host.clear(++generation); workspace.setDocument(null); outline = []; events.length = 0; resourceReads.length = 0; activations.length = 0;
    if (!buffers.has(id)) buffers.open({ documentId: id, kind, language: kind === 'html' ? 'html' : null, bytes: new TextEncoder().encode(text), writable: true, baseVersion: `fixture-${id}` });
    current = { id, kind, language: null, fileRef: id, registrationId: id, displayName: id, displayPath: '/fixtures/' + id, group: 'reading', addedAt: 1, addedSequence: 1, groupJoinedAt: 1, pinnedAt: null, pinOrder: null, lastActivatedAt: 1, lastActivatedOrder: 1, status: 'ready', lastError: null, reloadError: null, viewState: defaultViewState(kind), collapsedOutlineIds: new Set() };
    entries.set(id, current); workspace.setDocument(current); await activate(); return api.status();
  },
  async mode(mode: 'preview' | 'source' | 'split') {
    const view = workspace.captureView(host.capture())!;
    if (view.kind === 'pdf') throw Error('NOT_TEXT');
    // Like EditingRuntime, a mode-only change lays out the existing preview;
    // parsing hidden frames here would test a different lifecycle than product.
    current = { ...current!, viewState: { ...view, mode } as ViewState }; entries.set(current.id, current); workspace.setDocument(current);
  },
  async settled() { for (let i = 0; i < 3; i++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); },
  headings: () => flatten(outline).map(item => ({ id: item.id, label: item.label, target: item.target })),
  async navigate(index: number) { const item = flatten(outline)[index]; if (!item?.target) throw Error('HEADING_MISSING'); await host.navigate(item.target); return { id: item.id, capture: host.capture() }; },
  async reload() { await host.reload(++generation); },
  async update(text: string) { const id = current!.id; const result = buffers.apply(id, { changes: { from: 0, to: buffers.get(id).state.doc.length, insert: text } }); if (!result.accepted) throw Error(result.reason); await host.update(buffers.capturePreview(id)); },
  async clear() { await host.clear(++generation); workspace.setDocument(null); current = undefined; outline = []; },
  async dispose() { await host.dispose(); workspace.dispose(); current = undefined; buffers.dispose(); },
  source: () => current ? buffers.get(current.id).state.doc.toString() : null,
  status: () => ({ current: current?.id, outlineCount: flatten(outline).length, events: events.map(e => ({ type: e.type, ...(e.type === 'failed' ? { code: e.error.code } : {}), ...(e.type === 'renderer' && e.event.type === 'diagnostic' ? { code: e.event.error.code, detail: e.event.error.detail } : {}) })), resourceReads, activations,
    urls: urls.size, workers: workers.size, iframes: document.querySelectorAll('iframe').length, dirty: current ? buffers.get(current.id).dirty : null, revision: current ? buffers.get(current.id).revision : null }),
};
window.previewRegression = api;
declare global { interface Window { previewRegression: typeof api } }
