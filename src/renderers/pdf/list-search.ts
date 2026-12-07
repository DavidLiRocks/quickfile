import { getDocument, PDFWorker, type PDFDocumentLoadingTask, type PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PdfSearchFinish, PdfSearchTask } from '../../native/list-search-client';
import { assertReadRange, LIMITS } from '../../domain/limits';
import { SEARCH_LIMITS } from '../../search/contracts';
import { createPdfDomResources } from './dom-resources';
import { NativeRangeTransport, type RangeSource } from './range-transport';
import { abortable, settleWithin } from './task-lifetime';
import { createPassivePdfWorker } from './worker-policy';

interface Extraction {
  task: PdfSearchTask;
  signal: AbortSignal;
  read(offset: number, length: number): Promise<ArrayBuffer>;
  push(text: string): Promise<void>;
}

const RANGE_CHUNK = 262_144;
const SEND_CHARS = 32_768;

export class PdfSearchExtraction {
  private worker?: ReturnType<typeof createPassivePdfWorker>;
  private pdfWorker?: PDFWorker;

  async extract({ task, signal: parent, read, push }: Extraction): Promise<PdfSearchFinish> {
    if (!task.sizeBytes || task.sizeBytes > LIMITS.pdfBytes) return 'failed';
    const lifetime = new AbortController();
    const abort = () => lifetime.abort();
    parent.addEventListener('abort', abort, { once: true });
    if (parent.aborted) abort();
    const deadline = setTimeout(abort, 20_000);
    const signal = lifetime.signal;
    const dom = createPdfDomResources(document);
    const source: RangeSource = {
      size: task.sizeBytes,
      async read(offset, length, request) {
        assertReadRange(offset, length, task.sizeBytes);
        signal.throwIfAborted(); request.throwIfAborted();
        const bytes = await abortable(abortable(read(offset, length), request), signal);
        if (bytes.byteLength !== length) throw new Error('PDF_RANGE_SHORT_READ');
        return bytes;
      },
      async close() {},
    };
    let transport: NativeRangeTransport | undefined;
    let loading: PDFDocumentLoadingTask | undefined;
    try {
      const initial = new Uint8Array(await source.read(0, Math.min(RANGE_CHUNK, task.sizeBytes), signal));
      signal.throwIfAborted();
      transport = new NativeRangeTransport(source, initial);
      this.worker ??= createPassivePdfWorker();
      this.pdfWorker ??= PDFWorker.create({ port: this.worker.worker, verbosity: 0 });
      const resources = new URL(`${import.meta.env.BASE_URL}pdf/`, window.location.href).href;
      loading = getDocument({
        range: transport, worker: this.pdfWorker, ownerDocument: dom.ownerDocument, rangeChunkSize: RANGE_CHUNK,
        disableAutoFetch: true, disableStream: true, cMapUrl: `${resources}cmaps/`, cMapPacked: true,
        standardFontDataUrl: `${resources}standard_fonts/`, wasmUrl: `${resources}wasm/`,
        useSystemFonts: false, useWorkerFetch: true, enableXfa: false, disableWorkerRendering: true,
        stopAtErrors: true, disableFontFace: true, verbosity: 0,
      });
      const failed = new Promise<never>((_, reject) => {
        loading!.onPassword = () => reject(new Error('PDF_ENCRYPTED'));
        transport!.onFailure(reject);
      });
      const wait = <T>(operation: Promise<T>) => abortable(Promise.race([operation, failed]), signal);
      const pdf = await wait(loading.promise.then(value => { dom.ownFilterFactory(value.filterFactory); return value; }));
      const pages = Math.min(pdf.numPages, SEARCH_LIMITS.pdfPages);
      let remaining = SEARCH_LIMITS.text;
      let status: PdfSearchFinish = pages < pdf.numPages ? 'limited' : 'complete';
      for (let number = 1; number <= pages; number++) {
        signal.throwIfAborted();
        let page: PDFPageProxy | undefined;
        try {
          page = await wait(pdf.getPage(number));
          const extracted = await pageText(page, remaining, wait);
          remaining -= extracted.text.length;
          await wait(sendPage(extracted.text, push, signal));
          if (extracted.limited) status = 'limited';
        } catch {
          signal.throwIfAborted();
          status = 'failed';
        } finally { page?.cleanup(); }
        if (remaining <= 0 && number < pages) return 'limited';
      }
      return status;
    } finally {
      clearTimeout(deadline);
      parent.removeEventListener('abort', abort);
      await transport?.dispose();
      if (loading) {
        let released = false;
        await settleWithin(loading.destroy().then(() => { released = true; }), 120);
        if (!released) this.dispose();
      }
      dom.dispose();
    }
  }

  dispose(): void {
    this.pdfWorker?.destroy();
    this.worker?.dispose();
    this.pdfWorker = undefined; this.worker = undefined;
  }
}

async function pageText(page: PDFPageProxy, limit: number, wait: <T>(operation: Promise<T>) => Promise<T>) {
  const reader = page.streamTextContent().getReader();
  const chunks: string[] = [];
  let limited = false, items = 0;
  try {
    readPage: for (;;) {
      const next = await wait(reader.read());
      if (next.done) break;
      for (const item of next.value.items) {
        if (++items > SEARCH_LIMITS.pdfItems) { limited = true; break readPage; }
        if (!('str' in item)) continue;
        const text = item.str + (item.hasEOL ? '\n' : '');
        chunks.push(text.slice(0, limit));
        if (text.length > limit) { limited = true; break readPage; }
        limit -= text.length;
      }
    }
  } finally { void reader.cancel().catch(() => {}); }
  return { text: chunks.join('').replace(/[\uD800-\uDFFF]/gu, '\uFFFD'), limited };
}

async function sendPage(text: string, push: Extraction['push'], signal: AbortSignal): Promise<void> {
  text += '\n';
  for (let from = 0; from < text.length;) {
    signal.throwIfAborted();
    let end = Math.min(from + SEND_CHARS, text.length);
    if (text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end--;
    await push(text.slice(from, end));
    from = end;
  }
}
