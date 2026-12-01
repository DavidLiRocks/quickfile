import { TextPreviewHost, type TextPreviewHostEvent } from '../../src/app/text-preview-host';
import { createTextProductRendererFactory } from '../../src/app/text-product-renderers';
import { domRendererSurface } from '../../src/app/renderer-host';
import { BufferStore } from '../../src/editor/buffers';
import { defaultViewState, type DocumentEntry } from '../../src/domain/document';
import { resourceAuthorityToken } from '../../src/renderers/contracts';
import type { HtmlWebPageService } from '../../src/renderers/html/services';

let generation = 0, store = new BufferStore(); const events: TextPreviewHostEvent[] = [], links: string[] = [];
let releaseCreate: (() => void) | undefined, hold = false;
const webPages: HtmlWebPageService = { async create(authority, html) {
  if (resourceAuthorityToken(authority) !== 'private-resource-authority') throw new Error('TOKEN_EXPIRED');
  const id = await (await fetch('/__html-preview-create', { method: 'POST', body: html })).text();
  if (hold) await new Promise<void>(resolve => { releaseCreate = resolve; });
  return { url: `${location.origin}/__html-preview/${id}/__document__.html`, async dispose() { await fetch(`/__html-preview-close/${id}`, { method: 'POST' }); } };
} };
const client = {
  async resolveResource(): Promise<never> { throw new Error('NO_RESOURCE'); }, async readResource(): Promise<never> { throw new Error('NO_RESOURCE'); },
  async registerLink(_token: string, reference: string) { links.push(reference); return { linkId: 'link', kind: 'external' as const }; },
  async issueLinkGesture() { links.push('gesture'); return 'gesture'; }, async resolveDocumentLink(): Promise<never> { throw new Error('NO_LINK'); }, async openExternalLink() { links.push('activate'); },
};
const host = new TextPreviewHost({ factory: createTextProductRendererFactory({ client, webPages }), surface: domRendererSurface(document.querySelector('#preview')!), onEvent: event => events.push(event) });
const api = {
  events, links,
  async open(text: string) {
    await host.clear(++generation); store = new BufferStore();
    store.open({ documentId: 'local-html', bytes: new TextEncoder().encode(text), baseVersion: 'baseline', kind: 'html', language: null, writable: true });
    await host.activate({ id: 'local-html', kind: 'html', viewState: defaultViewState('html') } as DocumentEntry, ++generation,
      { snapshot: store.capturePreview('local-html'), resources: { own() {}, async dispose() {} }, resourceScopeToken: 'private-resource-authority' });
  },
  async update(text: string) { store.apply('local-html', { changes: { from: 0, to: store.get('local-html').state.doc.length, insert: text } }); await host.update(store.capturePreview('local-html')); },
  reload: () => host.reload(), clear: () => host.clear(++generation),
  holdCreate() { hold = true; }, releaseCreate() { hold = false; releaseCreate?.(); },
  async search(query: string) { const target = host.getSearchTarget(); if (!target) throw new Error('NO_SEARCH'); return target.search({ text: query, caseSensitive: false, requestId: crypto.randomUUID() }, new AbortController().signal); },
};
window.localHtml = api;
declare global { interface Window { localHtml: typeof api } }
