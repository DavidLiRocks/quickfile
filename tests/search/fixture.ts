import { TextPreviewHost } from '../../src/app/text-preview-host';
import { RendererHost, domRendererSurface } from '../../src/app/renderer-host';
import { RendererRegistry } from '../../src/app/renderer-registry';
import { createTextProductRendererFactory } from '../../src/app/text-product-renderers';
import { defaultViewState, type DocumentEntry } from '../../src/domain/document';
import type { FormatLanguage } from '../../src/formatters/contracts';
import type { TextSnapshot } from '../../src/editor/buffers';
import type { ResourceScope } from '../../src/renderers/contracts';
import { createHtmlPreviewSearchTarget } from '../../src/search/html-target';
import { PreviewFindPanel } from '../../src/search/panel';
import type { PdfCommand, PdfPreviewStatus, PreviewSearchResult, PreviewSearchTarget } from '../../src/search/contracts';
import { pdfSample } from '../pdf/samples';

const root = document.querySelector<HTMLElement>('#reader')!, panel = new PreviewFindPanel(document.body);
let generation = 0, result: PreviewSearchResult | undefined, target: PreviewSearchTarget | undefined, stale: { target: PreviewSearchTarget; result: PreviewSearchResult } | undefined;
let snapshot: TextSnapshot | undefined, authorTarget: PreviewSearchTarget | undefined, authorLifetime: AbortController | undefined;
const statuses: Array<PdfPreviewStatus | null> = [];
const resources: ResourceScope = { own() {}, async dispose() {} };
const client = {
  async resolveResource(): Promise<never> { throw new Error('NO_RESOURCE'); }, async readResource(): Promise<never> { throw new Error('NO_RESOURCE'); },
  async registerLink() { return { linkId: 'link', kind: 'external' as const }; }, async issueLinkGesture() { return 'gesture'; },
  async resolveDocumentLink(): Promise<never> { throw new Error('NO_LINK'); }, async openExternalLink() {},
};
const textHost = new TextPreviewHost({ surface: domRendererSurface(root), factory: createTextProductRendererFactory({ client }), onEvent() {} });
let pdfScan = false;
const registry = new RendererRegistry();
registry.registerLoader('pdf', async () => { const { createPdfAdapter } = await import('../../src/renderers/pdf/adapter'); return createPdfAdapter({ showControls: false }); });
const pdfHost = new RendererHost({ surface: domRendererSurface(root), factory: registry.create, onEvent() {}, source: { async open(entry) {
  const bytes = pdfSample({ pages: pdfScan ? 3 : 40, scan: pdfScan });
  return { resources, async dispose() {}, document: { documentId: entry.id, kind: 'pdf', readToken: 'authorized-test-token', modifiedMs: 0, sizeBytes: bytes.length, resourceRootLabel: 'test',
    async readRange(offset, length, signal) { signal.throwIfAborted(); return bytes.buffer.slice(bytes.byteOffset + offset, bytes.byteOffset + offset + length) as ArrayBuffer; } } };
} } });
pdfHost.subscribePreviewStatus(status => statuses.push(status));
const getTarget = () => authorTarget ?? textHost.getSearchTarget() ?? pdfHost.getSearchTarget();
const settle = async () => { for (let i = 0; i < 3; i++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); };
const api = {
  async open(kind: TextSnapshot['kind'] | 'pdf', text = '', language: FormatLanguage | null = null, scan = false) {
    panel.close(); authorTarget?.clear(); authorTarget = undefined; authorLifetime?.abort(); await textHost.clear(++generation); pdfHost.clear(++generation); snapshot = undefined; result = undefined; target = undefined;
    const entry = { id: `doc-${generation}`, kind, fileRef: { opaque: 'fixture' }, viewState: defaultViewState(kind) } as unknown as DocumentEntry;
    if (kind === 'pdf') { pdfScan = scan; await pdfHost.activate(entry, ++generation); }
    else { const current: TextSnapshot = { documentId: entry.id, bufferRevision: 0, text, kind, language }; snapshot = current; await textHost.activate(entry, ++generation, { snapshot: current, resources, resourceScopeToken: 'real-resource-scope', formatting: true }); }
    await settle(); if (!getTarget()) throw new Error('SEARCH_UNAVAILABLE');
  },
  async openAuthorHtml(style: string, body: string) {
    panel.close(); authorTarget?.clear(); authorTarget = undefined; authorLifetime?.abort(); await textHost.clear(++generation); pdfHost.clear(++generation);
    const lifetime = authorLifetime = new AbortController(), frame = document.createElement('iframe'), token = crypto.randomUUID(), nonce = crypto.randomUUID();
    frame.sandbox.add('allow-scripts'); frame.style.cssText = 'width:100%;height:100%;border:0;display:block';
    const ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { window.removeEventListener('message', listener); reject(new Error('AUTHOR_FIXTURE_TIMEOUT')); }, 8000);
      const listener = (event: MessageEvent) => { if (event.source === frame.contentWindow && event.data?.type === 'READY' && event.data.sessionToken === token && event.data.generation === generation) { clearTimeout(timer); window.removeEventListener('message', listener); resolve(); } };
      window.addEventListener('message', listener);
    });
    // The trusted runner lives in head with defer, so the exact body > p:last-child
    // review sample starts with one body child and exercises the real opaque bridge.
    frame.srcdoc = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'none'; object-src 'none'"><style>${style}</style><script defer nonce="${nonce}" src="${location.origin}/runtime/html-product-bridge.js" data-qf-token="${token}" data-qf-generation="${generation}"></script></head><body>${body}</body></html>`;
    root.replaceChildren(frame); await ready;
    authorTarget = createHtmlPreviewSearchTarget({ frame, token, stamp: { documentId: 'author-fixture', rendererGeneration: generation, bufferRevision: 0, requestId: crypto.randomUUID() }, signal: lifetime.signal, isCurrent: () => !lifetime.signal.aborted });
    target = authorTarget; result = undefined; await settle();
  },
  async update(text: string) { panel.close(); snapshot = { ...snapshot!, text, bufferRevision: snapshot!.bufferRevision + 1 }; const task = textHost.update(snapshot); const unavailable = !textHost.getSearchTarget(); await task; return unavailable; },
  async search(text: string, caseSensitive = false) { target = getTarget()!; result = await target.search({ text, caseSensitive, requestId: crypto.randomUUID() }); return result; },
  async navigate(index: number) { const outcome = await target!.navigate(result!, index); await settle(); return outcome; },
  remember() { stale = { target: target!, result: result! }; },
  staleNavigate() { return stale!.target.navigate(stale!.result, 0); },
  panel() { panel.open(getTarget()!, document.querySelector<HTMLElement>('#return-focus')); },
  clear() { target?.clear(); },
  command(command: PdfCommand) { return pdfHost.command(command); },
  status() { return { current: pdfHost.getPreviewStatus(), statuses }; },
  stats() { return { canvases: [...document.querySelectorAll('.qf-pdf-canvas')].map(node => Number((node.closest('[data-page]') as HTMLElement).dataset.page)),
    overlays: [...document.querySelectorAll('[data-qf-search-overlay] span')].map(node => { const r = node.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; }), reading: textHost.capture() ?? pdfHost.capture() }; },
  async dispose() { authorTarget?.clear(); authorLifetime?.abort(); panel.dispose(); await textHost.dispose(); await pdfHost.dispose(); },
};
window.searchFixture = api;
declare global { interface Window { searchFixture: typeof api } }
