import { TextPreviewHost, type TextPreviewHostEvent } from '../../src/app/text-preview-host';
import { createTextProductRendererFactory } from '../../src/app/text-product-renderers';
import { domRendererSurface } from '../../src/app/renderer-host';
import { BufferStore } from '../../src/editor/buffers';
import { EditorHost } from '../../src/editor/host';
import { defaultViewState, type DocumentEntry } from '../../src/domain/document';
import { FormatterClient } from '../../src/formatters/client';
import type { FormatLanguage, FormatRequest } from '../../src/formatters/contracts';

const NativeWorker = window.Worker;
interface WorkerRecord { id: number; terminated: number; requests: FormatRequest['stamp'][]; replies: number }
const workers: WorkerRecord[] = []; let afterNextFormatPost: (() => void) | undefined;
window.Worker = class extends NativeWorker {
  private readonly record: WorkerRecord;
  constructor(url: string | URL, options?: WorkerOptions) {
    super(url, options); this.record = { id: workers.length + 1, terminated: 0, requests: [], replies: 0 }; workers.push(this.record);
    this.addEventListener('message', event => { if (event.data?.stamp && typeof event.data.ok === 'boolean') this.record.replies++; });
  }
  override terminate(): void { this.record.terminated++; super.terminate(); }
  override postMessage(message: unknown, transfer: Transferable[] | StructuredSerializeOptions = []): void {
    const request = message as Partial<FormatRequest>;
    if (request?.stamp && request.language) this.record.requests.push({ ...request.stamp });
    if (Array.isArray(transfer)) super.postMessage(message, transfer); else super.postMessage(message, transfer);
    if (request?.stamp && request.language && afterNextFormatPost) { const done = afterNextFormatPost; afterNextFormatPost = undefined; queueMicrotask(done); }
  }
};
const client = { async resolveResource(): Promise<never> { throw new Error('NO_RESOURCE'); }, async readResource(): Promise<never> { throw new Error('NO_RESOURCE'); }, async registerLink() { return { linkId: 'link', kind: 'external' as const }; }, async issueLinkGesture() { return 'gesture'; }, async resolveDocumentLink(): Promise<never> { throw new Error('NO_LINK'); }, async openExternalLink() {} };
let buffers = new BufferStore(), editor = new EditorHost(buffers), generation = 0, documentId = '';
const events: TextPreviewHostEvent[] = [], resources = { own() {}, async dispose() {} };
const host = new TextPreviewHost({ factory: createTextProductRendererFactory({ client }), surface: domRendererSurface(document.querySelector('#preview')!), onEvent: event => events.push(event) });
const update = (text: string) => {
  const record = buffers.get(documentId), changed = buffers.apply(documentId, { changes: { from: 0, to: record.state.doc.length, insert: text } });
  if (!changed.accepted) throw new Error(changed.reason); return host.update(buffers.capturePreview(documentId));
};
const stats = () => ({ workers: workers.map(worker => ({ ...worker, requests: [...worker.requests] })), live: workers.filter(worker => !worker.terminated).length,
  commits: events.filter(event => event.type === 'ready').map(event => event.stamp), source: documentId ? { text: buffers.get(documentId).state.doc.toString(), revision: buffers.get(documentId).revision } : null });
const api = {
  async reset(language: FormatLanguage = 'json', text = '{"x":1}') {
    await host.clear(++generation); editor.destroy(); buffers = new BufferStore(); editor = new EditorHost(buffers); documentId = `worker-doc-${generation}`;
    buffers.open({ documentId, kind: 'code', language, bytes: new TextEncoder().encode(text), baseVersion: 'baseline', writable: true }); editor.mount(document.querySelector('#source')!, documentId);
    await host.activate({ id: documentId, kind: 'code', viewState: defaultViewState('code') } as DocumentEntry, ++generation, { snapshot: buffers.capturePreview(documentId), resources, resourceScopeToken: 'independent-resource-authority', sourceViewport: editor.sourceViewport });
    if (!host.getSearchTarget()) throw new Error('PREVIEW_NOT_COMMITTED'); return stats();
  },
  update,
  async cancelQueued() { const task = update('{"queued":true}'); await host.clear(++generation); await task; return stats(); },
  async cancelInFlight() {
    const previousCommits = stats().commits.length; let cleared: Promise<void> | undefined;
    afterNextFormatPost = () => { cleared = host.clear(++generation); };
    await update('{"cancelled":true}'); await cleared;
    return { ...stats(), newCommits: stats().commits.length - previousCommits };
  },
  stats,
  async dispose() { await host.dispose(); await host.dispose(); editor.destroy(); return stats(); },
  async format(language: FormatLanguage, text: string) {
    const formatter = new FormatterClient();
    try { return await formatter.format({ stamp: { documentId: 'parser-check', rendererGeneration: 1, bufferRevision: 0, requestId: crypto.randomUUID() }, language, text }); }
    finally { formatter.dispose(); }
  },
  async timeout() {
    const formatter = new FormatterClient(() => new Worker(new URL('../editor/stall.worker.ts', import.meta.url), { type: 'module' }));
    let ticks = 0; const timer = setInterval(() => ticks++, 20), started = performance.now();
    try { const reply = await formatter.format({ stamp: { documentId: 'timeout', rendererGeneration: 0, bufferRevision: 0, requestId: 'timeout-1' }, language: 'python', text: 'x=1' }); return { reply, elapsed: performance.now() - started, ticks, ...stats() }; }
    finally { clearInterval(timer); formatter.dispose(); }
  },
};
window.previewWorkerFixture = api;
declare global { interface Window { previewWorkerFixture: typeof api } }
