import { BufferStore } from '../../src/editor/buffers';
import { defaultViewState, type DocumentEntry } from '../../src/domain/document';
import { TextPreviewHost, type TextPreviewHostEvent } from '../../src/app/text-preview-host';
import { createTextProductRendererFactory } from '../../src/app/text-product-renderers';
import { domRendererSurface } from '../../src/app/renderer-host';
import { ReadingWorkspace } from '../../src/ui/reading-workspace';
import { NativeResourceScope } from '../../src/resources/scope';
import type { NativeClient } from '../../src/native/client';
import { parseMarkdownBytes } from '../../src/renderers/markdown/parser';
import type { OutlineItem } from '../../src/domain/outline';

const buffers = new BufferStore(), events: TextPreviewHostEvent[] = [];
let generation = 0, current: DocumentEntry | undefined, resources: NativeResourceScope | undefined;
let images: Record<string, string> = {};
let outline: readonly OutlineItem[] = [];
const client = {
  async resolveResource(_token: string, reference: string) {
    const data = images[reference]; if (!data) throw Error('RESOURCE_MISSING');
    return { resourceId: reference, resourceToken: reference, mime: 'image/png', role: 'image' as const, sizeBytes: atob(data).length };
  },
  async readResource(token: string, offset: number, length: number) { return Uint8Array.from(atob(images[token]!), c => c.charCodeAt(0)).slice(offset, offset + length).buffer; },
  async registerLink(_token: string, reference: string) { return { linkId: reference, kind: 'local' as const }; },
  async issueLinkGesture() { return 'gesture'; }, async resolveDocumentLink(): Promise<never> { throw Error('RESOURCE_MISSING'); }, async openExternalLink() {},
};
const workspace = new ReadingWorkspace(document.querySelector('#root')!, { buffers, actions: { save() {}, reload: () => host.reload(++generation) }, onView(view) { if (current) current = { ...current, viewState: view }; } });
const host: TextPreviewHost = new TextPreviewHost({ surface: domRendererSurface(workspace.previewRoot),
  factory: createTextProductRendererFactory({ client, interactive: context => host.isInteractive(context.documentId, context.generation) }), onEvent(event) { events.push(event); if (event.type === 'ready') outline = event.outline; } });
async function clear() { await host.clear(++generation); workspace.setDocument(null); await resources?.dispose(); resources = undefined; }
const api = {
  parse(text: string) { const parsed = parseMarkdownBytes(new TextEncoder().encode(text).buffer); return { headings: parsed.headings.length, blocks: parsed.blocks.length, diagrams: parsed.diagrams.length, math: parsed.math?.length, displayMath: parsed.math?.filter(m => m.display).length, mathErrors: parsed.math?.filter(m => /katex-error|qf-md-math-error/.test(m.html)).map(m => m.source), images: parsed.resources.filter(r => r.kind === 'image').map(r => r.destination) }; },
  async open(id: string, text: string, imageData: Record<string, string> = {}) {
    await clear(); images = imageData; events.length = 0;
    const documentId = `${id}-${generation}`;
    buffers.open({ documentId, kind: 'markdown', language: null, bytes: new TextEncoder().encode(text), writable: true, baseVersion: 'test' });
    current = { id: documentId, kind: 'markdown', language: null, fileRef: id, registrationId: id, displayName: id, displayPath: '/fixtures/' + id, group: 'reading', addedAt: 1, addedSequence: 1, groupJoinedAt: 1, pinnedAt: null, pinOrder: null, lastActivatedAt: 1, lastActivatedOrder: 1, status: 'ready', lastError: null, reloadError: null, viewState: defaultViewState('markdown'), collapsedOutlineIds: new Set() };
    workspace.setDocument(current);
    resources = new NativeResourceScope(client as unknown as NativeClient, 'test', new AbortController().signal, () => {});
    await host.activate(current, ++generation, { snapshot: buffers.capturePreview(current.id), resources, resourceScopeToken: 'test', sourceViewport: workspace.editor.sourceViewport });
  },
  mode(mode: 'source' | 'split' | 'preview') { if (!current || current.viewState.kind === 'pdf') throw Error('NO_DOCUMENT'); current = { ...current, viewState: { ...current.viewState, mode } }; workspace.setDocument(current); },
  async heading(last = false) { const flatten = (items: readonly OutlineItem[]): OutlineItem[] => items.flatMap(item => [item, ...flatten(item.children)]); const headings = flatten(outline); const item = headings[last ? headings.length - 1 : 0]; if (item?.target) await host.navigate(item.target); return item?.id; },
  status() { return { failures: events.filter(e => e.type === 'failed' || e.type === 'renderer' && e.event.type === 'diagnostic'), source: current ? buffers.get(current.id).state.doc.toString() : '', dirty: current ? buffers.get(current.id).dirty : false }; },
  clear,
};
window.documentPreview = api;
declare global { interface Window { documentPreview: typeof api } }
