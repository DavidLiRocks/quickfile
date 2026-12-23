import type { PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';

export async function pageText(page: PDFPageProxy, limit: number, wait: <T>(operation: Promise<T>) => Promise<T>, itemLimit = Infinity) {
  const reader = page.streamTextContent().getReader();
  const chunks: string[] = [];
  let limited = false, items = 0;
  try {
    readPage: for (;;) {
      const next = await wait(reader.read());
      if (next.done) break;
      for (const item of next.value.items) {
        if (++items > itemLimit) { limited = true; break readPage; }
        if (!('str' in item)) continue;
        const text = item.str + (item.hasEOL ? '\n' : '');
        if (text) chunks.push(text.slice(0, limit));
        if (text.length > limit) { limited = true; break readPage; }
        limit -= text.length;
      }
    }
  } finally { void reader.cancel().catch(() => {}); }
  return { text: chunks.join('').replace(/[\uD800-\uDFFF]/gu, '\uFFFD'), limited };
}
