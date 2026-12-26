import { describe, expect, it, vi } from 'vitest';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { findLiteral } from '../../src/search/literal';
import { SEARCH_LIMITS } from '../../src/search/contracts';
import { FindSession } from '../../src/search/find-session';
import { createTextPreviewSearchTarget } from '../../src/search/text-target';
import { createPdfSearchTarget } from '../../src/renderers/pdf/search';
import { validHtmlSearchEnvelope } from '../../src/search/html-protocol';
import { validHtmlEnvelope } from '../../src/renderers/html/product-protocol';

const stamp = { documentId: 'doc', rendererGeneration: 4, bufferRevision: 9, requestId: 'render-9' };
const query = (text: string, caseSensitive = false, requestId = 'search-1') => ({ text, caseSensitive, requestId });
const signal = () => new AbortController().signal;
const deferred = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { resolve, promise }; };

describe('document find session', () => {
  it('only restores a match in the original view and document version', () => {
    const session = new FindSession();
    session.rememberSource(stamp.bufferRevision, 0);
    expect(session.sourceIndex(stamp.bufferRevision)).toBe(0);
    expect(session.sourceIndex(stamp.bufferRevision + 1)).toBeUndefined();
    expect(session.previewIndex(stamp)).toBeUndefined();

    session.rememberPreview(stamp, 2);
    expect(session.previewIndex({ ...stamp })).toBe(2);
    expect(session.previewIndex({ ...stamp, requestId: 'new-render' })).toBeUndefined();
    expect(session.sourceIndex(stamp.bufferRevision)).toBeUndefined();
  });

  it('keeps both inputs and match case when discarding an invalid position', () => {
    const session = new FindSession();
    session.text = 'abc';
    session.replacement = 'xyz';
    session.caseSensitive = true;
    session.rememberSource(1, 2);
    session.clearPosition();
    expect(session.sourceIndex(1)).toBeUndefined();
    expect(session).toMatchObject({ text: 'abc', replacement: 'xyz', caseSensitive: true });
  });
});

describe('literal preview search', () => {
  it('treats regex metacharacters literally and preserves case-insensitive Unicode UTF-16 offsets', async () => {
    expect(await findLiteral('a.* A.* aXX', query('a.*'), signal())).toEqual({ offsets: [0, 4], truncated: false });
    expect((await findLiteral('a.* A.*', query('a.*', true), signal())).offsets).toEqual([0]);
    expect((await findLiteral('İ x K k 😀K', query('k'), signal())).offsets).toEqual([4, 6, 10]);
  });
  it('finds literals crossing task chunks without duplicate or overlapping matches', async () => {
    const text = 'x'.repeat(SEARCH_LIMITS.chunk - 2) + 'abcabcab';
    expect((await findLiteral(text, query('abcab'), signal())).offsets).toEqual([SEARCH_LIMITS.chunk - 2]);
    expect(await findLiteral('aaaaa', query('aa'), signal(), 1)).toEqual({ offsets: [0], truncated: true });
  });
  it('cancels between chunks instead of finishing a blocking full-text loop', async () => {
    const controller = new AbortController(); const task = findLiteral('x'.repeat(SEARCH_LIMITS.text), query('absent'), controller.signal);
    controller.abort(); await expect(task).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('rejects stale, forged, wrong-scope, cleared, cancelled and superseded result navigation', async () => {
    let current = true; const navigate = vi.fn(), clear = vi.fn();
    const target = createTextPreviewSearchTarget({ stamp, text: 'formatted Needle needle', isCurrent: () => current, navigate, clear });
    const old = await target.search(query('needle')); expect(old.matches.map(m => m.location)).toEqual([{ kind: 'text', from: 10, to: 16 }, { kind: 'text', from: 17, to: 23 }]);
    expect(await target.navigate({ ...old }, 0)).toMatchObject({ accepted: false });
    const fresh = await target.search(query('Needle', true, 'search-2'));
    expect(await target.navigate(old, 0)).toMatchObject({ accepted: false }); expect(navigate).not.toHaveBeenCalled();
    expect(await target.navigate(fresh, 0)).toEqual({ accepted: true }); expect(navigate).toHaveBeenCalledWith(10, 16, expect.any(AbortSignal));
    current = false; expect(await target.navigate(fresh, 0)).toMatchObject({ accepted: false });
    await expect(target.search(query('needle'))).rejects.toMatchObject({ name: 'AbortError' });
    current = true; target.clear(); expect(await target.navigate(fresh, 0)).toMatchObject({ accepted: false });
    const controller = new AbortController(); controller.abort(); await expect(target.search(query('needle'), controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('reports capacity truncation and no searchable text honestly', async () => {
    const target = createTextPreviewSearchTarget({ stamp, text: 'a'.repeat(SEARCH_LIMITS.matches + 1), navigate() {}, clear() {} });
    const result = await target.search(query('a')); expect(result.matches).toHaveLength(SEARCH_LIMITS.matches); expect(result.truncated).toBe(true);
    const blank = createTextPreviewSearchTarget({ stamp, text: ' \n', navigate() {}, clear() {} }); expect((await blank.search(query('a'))).status).toBe('no-text');
    await expect(target.search(query('x'.repeat(SEARCH_LIMITS.query + 1)))).rejects.toThrow('SEARCH_QUERY_LIMIT');
  });
});

function fakePdf(items: Array<Array<{ str: string; hasEOL?: boolean }>>) {
  const getTextContent = items.map(page => vi.fn(async () => ({ items: page }))), cleanup = vi.fn();
  const getPage = vi.fn(async (page: number) => ({ getTextContent: getTextContent[page - 1], cleanup }) as unknown as PDFPageProxy);
  return { pdf: { numPages: items.length, getPage } as Pick<PDFDocumentProxy, 'numPages' | 'getPage'>, getPage, getTextContent, cleanup };
}
it('PDF indexes text only, maps cross-item hits, reuses extracted pages and distinguishes scan/limits', async () => {
  const f = fakePdf([[{ str: 'First ' }, { str: 'Need' }, { str: 'le', hasEOL: true }], [{ str: 'Second needle' }]]), navigate = vi.fn(async () => ({ accepted: true as const }));
  const target = createPdfSearchTarget({ pdf: f.pdf, stamp, signal: signal(), isCurrent: () => true, releasePage: page => page.cleanup(), navigate, clear() {} });
  const result = await target.search(query('needle')); expect(result.matches.map(m => m.location)).toEqual([
    { kind: 'pdf', page: 1, textItem: 1, offset: 0, endTextItem: 2, endOffset: 2 }, { kind: 'pdf', page: 2, textItem: 0, offset: 7, endTextItem: 0, endOffset: 13 },
  ]);
  expect(await target.navigate(result, 1)).toEqual({ accepted: true }); await target.search(query('First', true, 'new'));
  expect(f.getPage).toHaveBeenCalledTimes(2); expect(f.cleanup).toHaveBeenCalledTimes(2);
  const scan = fakePdf([[]]); const scanTarget = createPdfSearchTarget({ pdf: scan.pdf, stamp, signal: signal(), isCurrent: () => true, navigate, clear() {} });
  expect((await scanTarget.search(query('text'))).status).toBe('no-text');
  const dense = fakePdf([Array.from({ length: SEARCH_LIMITS.pdfItems + 1 }, () => ({ str: 'text' }))]);
  const limited = createPdfSearchTarget({ pdf: dense.pdf, stamp, signal: signal(), isCurrent: () => true, navigate, clear() {} });
  expect(await limited.search(query('absent'))).toMatchObject({ status: 'limited', truncated: true });
});
it('PDF cancellation stops the serial extraction pipeline before the next page', async () => {
  const f = fakePdf([[{ str: 'one' }], [{ str: 'two' }]]), gate = deferred<{ items: {str:string}[] }>();
  f.getTextContent[0].mockImplementation(() => gate.promise); const controller = new AbortController();
  const target = createPdfSearchTarget({ pdf: f.pdf, stamp, signal: signal(), isCurrent: () => true, navigate: async () => ({ accepted: true }), clear() {} });
  const task = target.search(query('one'), controller.signal); await vi.waitFor(() => expect(f.getPage).toHaveBeenCalledTimes(1));
  controller.abort(); await expect(task).rejects.toMatchObject({ name: 'AbortError' }); gate.resolve({ items: [{ str: 'one' }] }); await new Promise(r => setTimeout(r, 5)); expect(f.getPage).toHaveBeenCalledTimes(1);
});
it('HTML search validates finite schemas and keeps original channel isolation', () => {
  const envelope = { channel: 'qf-preview-search', version: 1, sessionToken: 'secure-token-123456', generation: 4, stamp, requestId: 'search-1', type: 'SEARCH', payload: { text: 'literal', caseSensitive: true } };
  expect(validHtmlSearchEnvelope(envelope, 'parent')).toBe(true); expect(validHtmlEnvelope(envelope, 'parent')).toBe(false);
  for (const bad of [{ ...envelope, evil: true }, { ...envelope, generation: 5 }, { ...envelope, payload: { text: 'x'.repeat(1025), caseSensitive: false } }, { ...envelope, payload: { text: 'x', caseSensitive: false, eval: 'alert(1)' } }, { ...envelope, type: 'SEARCH_RESULT' }]) expect(validHtmlSearchEnvelope(bad, 'parent')).toBe(false);
  const response = { ...envelope, type: 'SEARCH_RESULT', payload: { operation: 'search', count: 1, status: 'ok', truncated: false, searchedUnits: 5, totalUnits: 5 } };
  expect(validHtmlSearchEnvelope(response, 'frame')).toBe(true); expect(validHtmlSearchEnvelope({ ...response, payload: { ...response.payload, count: 5001 } }, 'frame')).toBe(false);
});

it('HTML parent rejects forged source/token/generation/revision/request IDs and times out unavailable bridges', async () => {
  const { createHtmlPreviewSearchTarget } = await import('../../src/search/html-target');
  const win = new EventTarget(), postMessage = vi.fn(), frameWindow = { postMessage }, lifetime = new AbortController();
  const frame = { ownerDocument: { defaultView: win }, contentWindow: frameWindow } as unknown as HTMLIFrameElement;
  const target = createHtmlPreviewSearchTarget({ frame, token: 'secure-token-123456', stamp, signal: lifetime.signal, isCurrent: () => true, timeoutMs: 100 });
  const task = target.search(query('needle')); const request = postMessage.mock.calls.at(-1)![0]; let done = false; void task.then(() => { done = true; });
  const data = { ...request, type: 'SEARCH_RESULT', payload: { operation: 'search', count: 1, status: 'ok', truncated: false, searchedUnits: 1, totalUnits: 1 } };
  const dispatch = (value: unknown, source: unknown = frameWindow) => win.dispatchEvent(Object.assign(new Event('message'), { source, data: value }));
  dispatch(data, {}); dispatch({ ...data, sessionToken: 'wrong-token-123456' }); dispatch({ ...data, generation: 5 }); dispatch({ ...data, stamp: { ...stamp, bufferRevision: 10 } }); dispatch({ ...data, requestId: 'obsolete' });
  await Promise.resolve(); expect(done).toBe(false); dispatch(data); const result = await task; expect(result.matches).toHaveLength(1);
  const move = target.navigate(result, 0); const navigation = postMessage.mock.calls.at(-1)![0];
  expect(navigation.payload.searchRequestId).toBe(request.requestId);
  dispatch({ ...navigation, type: 'SEARCH_RESULT', payload: { operation: 'navigate', accepted: true, reason: 'OK', geometry: { mode: 'css', sequence: 1, viewport: { width: 800, height: 600 }, rects: [{ x: 10, y: 20, width: 30, height: 18 }] } } }); expect(await move).toEqual({ accepted: true });
  const aborted = new AbortController(), cancelled = target.search(query('same-id', false, 'search-1'), aborted.signal);
  const secondRequest = postMessage.mock.calls.at(-1)![0]; expect(secondRequest.requestId).not.toBe(request.requestId); aborted.abort();
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' }); expect(postMessage.mock.calls.at(-1)![0].type).toBe('CLEAR_SEARCH');
  await expect(target.search(query('no-bridge'))).rejects.toThrow('HTML_SEARCH_TIMEOUT'); lifetime.abort();
});

it('HTML geometry is finite, viewport-bound, limited and tied to a valid navigation envelope', () => {
  const stamp = { documentId: 'doc', rendererGeneration: 4, bufferRevision: 9, requestId: 'render-9' };
  const geometry = { mode: 'rects', sequence: 1, viewport: { width: 800, height: 600 }, rects: [{ x: 10, y: 20, width: 30, height: 18 }] };
  const envelope = { channel: 'qf-preview-search', version: 1, sessionToken: 'secure-token-123456', generation: 4, stamp, requestId: 'html-nav-1', type: 'SEARCH_RESULT', payload: { operation: 'geometry', searchRequestId: 'search-1', index: 0, geometry } };
  expect(validHtmlSearchEnvelope(envelope, 'frame')).toBe(true); expect(validHtmlEnvelope(envelope, 'frame')).toBe(false);
  for (const invalid of [{ ...geometry, rects: Array(201).fill(geometry.rects[0]) }, { ...geometry, rects: [{ x: -1, y: 0, width: 5, height: 5 }] }, { ...geometry, rects: [{ x: 799, y: 0, width: 5, height: 5 }] }, { ...geometry, rects: [{ x: 0, y: Infinity, width: 5, height: 5 }] }, { ...geometry, viewport: { width: 1e9, height: 600 } }, { ...geometry, sequence: 0 }, { ...geometry, html: '<script/>' }]) {
    expect(validHtmlSearchEnvelope({ ...envelope, payload: { ...envelope.payload, geometry: invalid } }, 'frame')).toBe(false);
  }
});
