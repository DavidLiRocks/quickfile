import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { NativeRangeTransport, type RangeSource } from './range-transport';
GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
export async function probePdf(source: RangeSource, container: HTMLElement, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const initialAbort = () => controller.abort(); signal?.addEventListener('abort', initialAbort, { once: true });
  let initial: Uint8Array;
  try {
    signal?.throwIfAborted();
    if (!Number.isSafeInteger(source.size) || source.size <= 0 || source.size > 100*1024*1024) throw new Error('PDF_BYTE_LIMIT');
    initial = new Uint8Array(await source.read(0, Math.min(262144,source.size), controller.signal));
    controller.signal.throwIfAborted();
    if (initial.byteLength !== Math.min(262144,source.size)) throw new Error('PDF_RANGE_SHORT_READ');
  } catch (error) { await source.close(); throw error; }
  finally { signal?.removeEventListener('abort', initialAbort); }
  const transport = new NativeRangeTransport(source,initial);
  const resources = new URL('/pdf/',location.href).href;
  const task = getDocument({ range: transport, rangeChunkSize: 262144, disableAutoFetch: true, disableStream: true,
    cMapUrl: `${resources}cmaps/`, cMapPacked: true, standardFontDataUrl: `${resources}standard_fonts/`, wasmUrl: `${resources}wasm/`,
    useSystemFonts: false, useWorkerFetch: true, enableXfa: false });
  transport.onFailure(() => { void task.destroy(); });
  const abort = () => { transport.abort(); void task.destroy(); };
  signal?.addEventListener('abort', abort, { once:true });
  if (signal?.aborted) abort();
  const start = performance.now();
  const canvas = document.createElement('canvas'); container.append(canvas);
  try {
    const document = await task.promise;
    if(document.numPages > 1000) throw new Error('PAGE_LIMIT');
    const page = await document.getPage(1); const viewport = page.getViewport({ scale: 1 });
    canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    await page.render({ canvas, canvasContext:context, viewport }).promise;
    const text = await page.getTextContent();
    const rgba = context.getImageData(0,0,canvas.width,canvas.height).data;
    let darkPixels = 0; for(let i=0;i<rgba.length;i+=4) if(rgba[i]<220 && rgba[i+1]<220 && rgba[i+2]<220 && rgba[i+3]) darkPixels++;
    return { pages: document.numPages, text: text.items.map(item=>'str' in item ? item.str : '').join(' '), darkPixels,
      elapsedMs: performance.now()-start, workerUrl: pdfWorkerUrl, initialBufferBytesAfterLoad: initial.byteLength,
      size: source.size, ...transport.metrics };
  } finally {
    signal?.removeEventListener('abort', abort);
    try { await task.destroy(); } finally {
      try { await transport.dispose(); } finally {canvas.width = canvas.height = 0; canvas.remove();}
    }
  }
}
