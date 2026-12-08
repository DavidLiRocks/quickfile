import { TextPreviewHost, type TextPreviewHostEvent } from '../../src/app/text-preview-host';
import { createTextProductRendererFactory } from '../../src/app/text-product-renderers';
import { domRendererSurface } from '../../src/app/renderer-host';
import { BufferStore } from '../../src/editor/buffers';
import { defaultViewState, type DocumentEntry } from '../../src/domain/document';
import { resourceAuthorityToken, type TextPreviewFactory } from '../../src/renderers/contracts';
import { createHtmlAdapter } from '../../src/renderers/html';
import type { HtmlWebPageService } from '../../src/renderers/html/services';

let generation = 0, store = new BufferStore(); const events: TextPreviewHostEvent[] = [], links: string[] = [];
let releaseCreate: (() => void) | undefined, hold = false, allowScripts = false;
const webPages: HtmlWebPageService = { async create(authority, html, inlineScripts = [], allowEventHandlers = false) {
  if (resourceAuthorityToken(authority) !== 'private-resource-authority') throw new Error('TOKEN_EXPIRED');
  const response = await fetch('/__html-preview-create', { method: 'POST', body: JSON.stringify({ html, inlineScripts, allowEventHandlers }) });
  if (!response.ok) throw new Error('HTML_PREVIEW_FAILED');
  const id = await response.text();
  if (hold) await new Promise<void>(resolve => { releaseCreate = resolve; });
  return { url: `${location.origin}/__html-preview/${id}/__document__.html`, async dispose() { await fetch(`/__html-preview-close/${id}`, { method: 'POST' }); } };
} };
const client = {
  async resolveResource(): Promise<never> { throw new Error('NO_RESOURCE'); }, async readResource(): Promise<never> { throw new Error('NO_RESOURCE'); },
  async registerLink(_token: string, reference: string) { links.push(reference); return { linkId: 'link', kind: 'external' as const }; },
  async issueLinkGesture() { links.push('gesture'); return 'gesture'; }, async resolveDocumentLink(): Promise<never> { throw new Error('NO_LINK'); }, async openExternalLink() { links.push('activate'); },
};
const productFactory = createTextProductRendererFactory({ client, webPages });
const factory: TextPreviewFactory = (kind, context) => allowScripts ? createHtmlAdapter({ webPages, allowScripts: true }) : productFactory(kind, context);
Object.assign(factory, productFactory);
const host = new TextPreviewHost({
  factory,
  surface: domRendererSurface(document.querySelector('#preview')!), onEvent: event => events.push(event),
});
const api = {
  events, links,
  async open(text: string, grantScripts = false) {
    await host.clear(++generation); store = new BufferStore();
    allowScripts = grantScripts;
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
