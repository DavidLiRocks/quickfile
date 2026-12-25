import { createPdfAdapter, type PdfAdapter } from '../../src/renderers/pdf/adapter';
import type { AuthorizedDocument, RenderContext, RendererEvent } from '../../src/renderers/contracts';
import { defaultViewState, type ViewState } from '../../src/domain/document';
import type { OutlineItem, OutlineTarget } from '../../src/domain/outline';
import { pdfSample } from './samples';
import { createPdfDomResources } from '../../src/renderers/pdf/dom-resources';

type SampleKind = 'range' | 'rotated-270' | 'filtered' | 'scan' | 'plain' | 'encrypted' | 'damaged' | 'pages-limit' | 'size-limit';
const samples = new Map<SampleKind, Uint8Array>();
function sample(kind: SampleKind): Uint8Array {
  let bytes = samples.get(kind);
  if (!bytes) {
    bytes = kind === 'damaged' ? new TextEncoder().encode('%PDF-1.7\nnot a document') : pdfSample(kind === 'range'
      ? { pages: 200, padding: 50_500, outline: true }
      : { pages: kind === 'pages-limit' ? 1001 : kind === 'rotated-270' ? 20 : 3, pageRotation: kind === 'rotated-270' ? 270 : 90,
        scan: kind === 'scan', encrypted: kind === 'encrypted', transferFilter: kind === 'filtered' });
    samples.set(kind, bytes);
  }
  return bytes;
}
const NativeWorker = window.Worker; const activeWorkers = new Set<Worker>();
const stalledWorkers = new WeakSet<Worker>();
let pauseNextPaint = false;
let pausedPaint: (() => void) | undefined;
let holdOutline = false;
let resumeOutline: (() => void) | undefined;
window.Worker = class extends NativeWorker {
  constructor(url: string | URL, options?: WorkerOptions) {
    super(url, options); activeWorkers.add(this);
    this.addEventListener('message', event => {
      if (!pauseNextPaint || event.data?.action !== 'StartRenderPage') return;
      pauseNextPaint = false;
      event.stopImmediatePropagation();
      pausedPaint = () => this.dispatchEvent(new MessageEvent('message', { data: event.data }));
    });
  }
  override terminate(): void { activeWorkers.delete(this); super.terminate(); }
  override postMessage(message: unknown, transfer: Transferable[] | StructuredSerializeOptions = []): void {
    if (holdOutline && message && typeof message === 'object' && 'action' in message && message.action === 'GetOutline') {
      holdOutline = false;
      resumeOutline = () => this.postMessage(message, transfer);
      return;
    }
    if (stalledWorkers.has(this) && message && typeof message === 'object' && 'action' in message && message.action === 'Terminate') return;
    if (Array.isArray(transfer)) super.postMessage(message, transfer); else super.postMessage(message, transfer);
  }
};
const createUrl = URL.createObjectURL.bind(URL), revokeUrl = URL.revokeObjectURL.bind(URL); const urls = new Set<string>();
URL.createObjectURL = value => { const url = createUrl(value); urls.add(url); return url; };
URL.revokeObjectURL = url => { urls.delete(url); revokeUrl(url); };
let adapter: PdfAdapter | undefined; let abort: AbortController | undefined; let generation = 0;
let reads: Array<{ offset: number; length: number }> = []; let events: RendererEvent[] = []; let intents: string[] = [];
const savedCanvases: HTMLCanvasElement[] = []; let error: { code: string; retryable: boolean } | null = null;
let currentOutline: string | null = null;
let phase: 'idle' | 'prepare' | 'mount' | 'restore' | 'ready' = 'idle';
function flatten(items: readonly OutlineItem[]): OutlineItem[] { return items.flatMap(item => [item, ...flatten(item.children)]); }
async function dispose() {
  pauseNextPaint = false; pausedPaint = undefined;
  resumeOutline = undefined;
  savedCanvases.push(...document.querySelectorAll<HTMLCanvasElement>('.qf-pdf-canvas')); abort?.abort();
  await adapter?.dispose(); await adapter?.dispose(); adapter = undefined;
}
async function open(kind: SampleKind = 'range', hidden = false, delay = 0, restore?: ViewState) {
  await dispose(); generation++; const runGeneration = generation; abort = new AbortController();
  reads = []; events = []; intents = []; error = null; currentOutline = null;
  const bytes = sample(kind); const root = document.querySelector<HTMLElement>('#reader')!;
  root.replaceChildren(); root.dataset.ready = 'false'; root.dataset.error = '';
  const stage = document.createElement('div'); stage.style.cssText = hidden ? 'position:absolute;inset:0;visibility:hidden;pointer-events:none' : 'height:100%'; root.append(stage);
  const input: AuthorizedDocument = { documentId: `sample-${generation}`, kind: 'pdf', readToken: `lease-${generation}`, sizeBytes: kind === 'size-limit' ? 100 * 1024 * 1024 + 1 : bytes.byteLength,
    modifiedMs: 1, resourceRootLabel: 'fixtures', async readRange(offset, length, signal) {
      reads.push({ offset, length }); if (delay) await new Promise(resolve => setTimeout(resolve, delay)); signal.throwIfAborted();
      return bytes.buffer.slice(bytes.byteOffset + offset, bytes.byteOffset + offset + length) as ArrayBuffer;
    } };
  const context: RenderContext = { documentId: input.documentId, generation, signal: abort.signal,
    resources: { own: () => { throw new Error('PDF must not own Host scope'); }, dispose: async () => { throw new Error('PDF must not dispose Host scope'); } },
    publish(event) { if (runGeneration === generation && !abort?.signal.aborted) events.push(event); } };
  const candidate = adapter = createPdfAdapter({ onExternalLinkIntent: intent => { intents.push(intent.url); }, onCurrentOutline: id => { currentOutline = id; } });
  try {
    phase = 'prepare'; await candidate.prepare(input, context);
    if (hidden) candidate.setInteractive(false);
    phase = 'mount'; await candidate.mount(stage);
    phase = 'restore'; await candidate.restore(restore ?? defaultViewState('pdf')); phase = 'ready';
    if (hidden) { stage.inert = true; root.dataset.staged = 'true'; }
    root.dataset.ready = 'true';
  } catch (cause) {
    const value = cause as { error?: { code: string; retryable: boolean }; name?: string };
    error = value.error ?? { code: value.name ?? 'UNKNOWN', retryable: false }; root.dataset.error = error.code;
  }
}
function stats() {
  const canvas = [...document.querySelectorAll<HTMLCanvasElement>('.qf-pdf-canvas')];
  const view = adapter?.capture(); const first = view?.kind === 'pdf' ? view.page : 1;
  const page = document.querySelector<HTMLElement>(`[data-page="${first}"]`);
  let dark = 0; const currentCanvas = page?.querySelector('canvas');
  if (currentCanvas?.width) {
    const context = currentCanvas.getContext('2d')!; const data = context.getImageData(0, 0, currentCanvas.width, currentCanvas.height).data;
    for (let i = 0; i < data.length; i += 4) if (data[i] < 220 && data[i + 1] < 220 && data[i + 2] < 220) dark++;
  }
  return { view, reads: [...reads], readBytes: reads.reduce((sum, read) => sum + read.length, 0), size: sample('range').byteLength,
    canvases: canvas.map(node => ({ page: Number(node.closest<HTMLElement>('[data-page]')!.dataset.page), pixels: node.width * node.height, state: node.closest<HTMLElement>('[data-page]')!.dataset.state })),
    text: page?.querySelector('.qf-pdf-text')?.textContent ?? '', dark, events, intents, currentOutline,
    outline: flatten(adapter?.getOutline() ?? []).map(item => ({ id: item.id, label: item.label, level: item.level, target: item.target, reason: adapter?.getOutlineDisabledReason(item.id) })),
    workers: activeWorkers.size, urls: urls.size, released: savedCanvases.every(node => node.width === 0 && node.height === 0), error, phase };
}
const api = { open, dispose, stats, capture: () => adapter!.capture(), restore: (state: ViewState) => adapter!.restore(state), navigate: (target: OutlineTarget) => adapter!.navigate(target),
  zoom: (value: number | 'fit-width') => adapter!.setZoom(value === 'fit-width' ? { mode: 'fit-width' } : { mode: 'fixed', value }),
  commit() { const stage = document.querySelector<HTMLElement>('#reader>div')!; stage.style.cssText = 'height:100%'; stage.inert = false; adapter!.setInteractive(true); },
  holdNextOutline() { holdOutline = true; },
  outlinePaused: () => !!resumeOutline,
  resumeOutline() { const resume = resumeOutline; resumeOutline = undefined; resume?.(); },
  stallTerminate() { for (const worker of activeWorkers) stalledWorkers.add(worker); },
  pausePaint() { pauseNextPaint = true; },
  failWorker() {
    if (activeWorkers.size !== 1) throw new Error('Expected one active worker');
    for (const worker of activeWorkers) worker.dispatchEvent(new Event('messageerror'));
  },
  paintPaused: () => pausedPaint !== undefined,
  resumePaint() { const resume = pausedPaint; pausedPaint = undefined; resume?.(); },
  async extractSearchText() {
    const { PdfSearchExtraction } = await import('../../src/renderers/pdf/list-search');
    const bytes = pdfSample({ pages: 4, padding: 88_000 });
    const extractor = new PdfSearchExtraction();
    let ranges = 0, text = '';
    try {
      const status = await extractor.extract({
        task: { documentId: 'synthetic', leaseId: 'fixture', sizeBytes: bytes.byteLength },
        signal: new AbortController().signal,
        read: async (offset, length) => { ranges++; return bytes.slice(offset, offset + length).buffer; },
        push: async piece => { text += piece; },
      });
      return { status, text, ranges };
    } finally { extractor.dispose(); }
  },
  async probeResourceOwnership() {
    const beforeFonts = [...document.fonts], beforeSheets = [...document.adoptedStyleSheets];
    const old = createPdfDomResources(document), newer = createPdfDomResources(document);
    const oldFace = new FontFace('m4-same-name', 'local("Arial")'), newFace = new FontFace('m4-same-name', 'local("Arial")');
    const oldSheet = new CSSStyleSheet(), newSheet = new CSSStyleSheet();
    const oldStyle = old.ownerDocument.createElement('style'), newStyle = newer.ownerDocument.createElement('style');
    const filters = [document.createElementNS('http://www.w3.org/2000/svg', 'svg'), document.createElementNS('http://www.w3.org/2000/svg', 'svg')];
    try {
      old.ownerDocument.fonts.add(oldFace); newer.ownerDocument.fonts.add(newFace);
      old.ownerDocument.adoptedStyleSheets.push(oldSheet);
      const stale = old.ownerDocument.adoptedStyleSheets;
      newer.ownerDocument.adoptedStyleSheets.push(newSheet);
      document.head.append(oldStyle, newStyle); document.body.append(...filters);
      old.ownFilterFactory({ destroy: () => filters[0].remove() }); newer.ownFilterFactory({ destroy: () => filters[1].remove() });
      old.ownerDocument.adoptedStyleSheets = stale.filter(sheet => sheet !== oldSheet);
      old.dispose(); old.dispose();
      const isolated = !document.fonts.has(oldFace) && document.fonts.has(newFace) && !oldStyle.isConnected && newStyle.isConnected
        && !document.adoptedStyleSheets.includes(oldSheet) && document.adoptedStyleSheets.includes(newSheet)
        && !filters[0].isConnected && filters[1].isConnected;
      old.ownerDocument.fonts.add(oldFace); old.ownerDocument.adoptedStyleSheets.push(oldSheet);
      const lateStyle = old.ownerDocument.createElement('style'); document.head.append(lateStyle); await Promise.resolve();
      const lateBlocked = !document.fonts.has(oldFace) && !document.adoptedStyleSheets.includes(oldSheet) && !lateStyle.isConnected;
      newer.dispose();
      return { isolated, lateBlocked, baselinePreserved: beforeFonts.every(font => document.fonts.has(font))
        && beforeSheets.every(sheet => document.adoptedStyleSheets.includes(sheet)), afterFonts: document.fonts.size, beforeFonts: beforeFonts.length };
    } finally { old.dispose(); newer.dispose(); }
  },
};
declare global { interface Window { pdfTest: typeof api; PDF_ACTIVE_EXECUTED?: boolean } }
window.pdfTest = api;
void open();
