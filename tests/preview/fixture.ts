import { TextPreviewHost, type TextPreviewHostEvent } from '../../src/app/text-preview-host';
import { createTextProductRendererFactory } from '../../src/app/text-product-renderers';
import { domRendererSurface } from '../../src/app/renderer-host';
import { defaultViewState, type DocumentEntry } from '../../src/domain/document';
import { BufferStore, type TextSnapshot } from '../../src/editor/buffers';
import { EditorHost } from '../../src/editor/host';
import { FormatterClient } from '../../src/formatters/client';
import type { FormatLanguage } from '../../src/formatters/contracts';
import type { ResourceScope } from '../../src/renderers/contracts';

let store = new BufferStore(), editor = new EditorHost(store), generation = 0;
const events: TextPreviewHostEvent[] = [], calls: string[] = [];
const client = {
  async resolveResource(token: string) { calls.push(token); throw new Error('NO_RESOURCE'); },
  async readResource() { throw new Error('NO_RESOURCE'); },
  async registerLink(token: string) { calls.push(token); return { linkId: 'link', kind: 'external' as const }; },
  async issueLinkGesture(token: string) { calls.push(token); return 'gesture'; },
  async resolveDocumentLink(): Promise<never> { throw new Error('NO_LINK'); },
  async openExternalLink(token: string) { calls.push(token); },
};
const resources: ResourceScope = { own() {}, async dispose() {} };
const host: TextPreviewHost = new TextPreviewHost({ surface: domRendererSurface(document.querySelector('#preview')!), factory: createTextProductRendererFactory({ client, interactive: context => host.isInteractive(context.documentId, context.generation) }), onEvent: event => events.push(event) });
const settled = async () => { for (let i = 0; i < 5; i++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); };
const api = {
  ready: true, events, calls, host,
  async reset(kind: TextSnapshot['kind'], text: string, language: FormatLanguage | null = null, formatting = true) {
    await host.clear(++generation); editor.destroy(); store = new BufferStore(); editor = new EditorHost(store);
    store.open({ documentId: 'draft', bytes: new TextEncoder().encode(text), baseVersion: 'baseline', writable: true, kind, language });
    editor.mount(document.querySelector('#source')!, 'draft', { wrap: kind !== 'code' });
    const entry = { id: 'draft', kind, viewState: defaultViewState(kind) } as DocumentEntry;
    await host.activate(entry, ++generation, { snapshot: store.capturePreview('draft'), resources, resourceScopeToken: 'actual-resource-scope', sourceViewport: editor.sourceViewport, formatting }); await settled();
  },
  async update(text: string) {
    const result = store.apply('draft', { changes: { from: 0, to: store.get('draft').state.doc.length, insert: text } });
    if (!result.accepted) throw new Error(result.reason);
    const view = editor.view;
    await host.update(store.capturePreview('draft')); await settled(); return view === editor.view;
  },
  async oversized() { const current = store.capturePreview('draft'); await host.update({ ...current, bufferRevision: current.bufferRevision + 1, text: 'x'.repeat(5 * 1024 * 1024 + 1) }); await settled(); },
  state() { const record = store.get('draft'); return { text: record.state.doc.toString(), dirty: record.dirty, revision: record.revision, writable: record.writable, selection: record.state.selection.toJSON() }; },
  sourceTo(line: number) { editor.view.scrollDOM.dispatchEvent(new WheelEvent('wheel', { deltaY: 1, bubbles: true })); editor.sourceViewport.scrollTo(editor.sourceViewport.lineToY(line)); },
  geometry() { return editor.sourceViewport.geometry(); },
  sourceLineY(line: number) { return editor.sourceViewport.lineToY(line); },
  settled,
  async formatHtml(text: string) { const f = new FormatterClient(); try { return await f.format({ stamp: { documentId: 'draft', rendererGeneration: generation, bufferRevision: 0, requestId: crypto.randomUUID() }, language: 'html', text }); } finally { f.dispose(); } },
};
window.previewFixture = api;
declare global { interface Window { previewFixture: typeof api } }
