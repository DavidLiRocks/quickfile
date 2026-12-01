import { sameStamp, type PreviewStamp } from '../formatters/contracts';
import { cancelledSearch, type PreviewSearchTarget } from './contracts';
import { validHtmlSearchEnvelope, type HtmlSearchEnvelope } from './html-protocol';
import { createPreviewSearchTarget } from './target';
import { HtmlParentHighlight } from './html-parent-highlight';
import type { HtmlHighlightGeometry } from './html-range-highlight';

export interface HtmlPreviewSearchOptions {
  frame: HTMLIFrameElement; token: string; stamp: PreviewStamp; signal: AbortSignal; isCurrent(): boolean; timeoutMs?: number;
}
export function createHtmlPreviewSearchTarget(options: HtmlPreviewSearchOptions): PreviewSearchTarget {
  const win = options.frame.ownerDocument.defaultView!, pending = new Map<string, { resolve(payload: Record<string, unknown>): void; reject(cause: unknown): void; operation: 'search' | 'navigate' }>();
  let serial = 0, searchRequestId = '', since = 0, count = 0;
  let overlay: HtmlParentHighlight | undefined;
  let navigation: { id: string; index: number; searchRequestId: string; sequence: number } | undefined;
  const paint = (geometry: HtmlHighlightGeometry) => {
    if (!navigation || geometry.sequence <= navigation.sequence || options.signal.aborted || !options.isCurrent()) return;
    navigation.sequence = geometry.sequence;
    if (geometry.mode === 'rects' && geometry.rects.length) overlay ??= new HtmlParentHighlight(options.frame, () => options.isCurrent() && !options.signal.aborted);
    overlay?.show(geometry);
  };
  const receive = (event: MessageEvent) => {
    if (event.source !== options.frame.contentWindow || !validHtmlSearchEnvelope(event.data, 'frame')) return;
    const data = event.data;
    if (data.sessionToken !== options.token || data.generation !== options.stamp.rendererGeneration || !sameStamp(data.stamp, options.stamp)) return;
    const now = performance.now(); if (now - since > 1000) { since = now; count = 0; } if (++count > 120) return;
    if (!options.isCurrent() || options.signal.aborted) { overlay?.clear(); return; }
    if (data.payload.operation === 'geometry') {
      if (navigation && navigation.id === data.requestId && navigation.index === data.payload.index && searchRequestId === data.payload.searchRequestId && navigation.searchRequestId === searchRequestId) paint(data.payload.geometry as unknown as HtmlHighlightGeometry);
      return;
    }
    const job = pending.get(data.requestId); if (!job || data.payload.operation !== job.operation) return;
    pending.delete(data.requestId); job.resolve(data.payload);
  };
  win.addEventListener('message', receive, { signal: options.signal });
  const post = (type: HtmlSearchEnvelope['type'], payload: Record<string, unknown>, requestId: string) => {
    if (!options.frame.contentWindow || options.signal.aborted) return;
    options.frame.contentWindow.postMessage({ channel: 'ff-preview-search', version: 1, sessionToken: options.token,
      generation: options.stamp.rendererGeneration, stamp: options.stamp, requestId, type, payload }, '*');
  };
  const send = (type: 'SEARCH' | 'NAVIGATE_MATCH', payload: Record<string, unknown>, requestId: string, signal: AbortSignal): Promise<Record<string, unknown>> => new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const release = () => { clearTimeout(timer); pending.delete(requestId); signal.removeEventListener('abort', cancel); };
    const cancelFrame = () => { if (type === 'SEARCH') { searchRequestId = ''; post('CLEAR_SEARCH', {}, `html-cancel-${++serial}`); } };
    const cancel = () => { release(); cancelFrame(); reject(cancelledSearch()); };
    const timer = setTimeout(() => { release(); cancelFrame(); reject(new Error('HTML_SEARCH_TIMEOUT')); }, options.timeoutMs ?? 8000);
    pending.set(requestId, { operation: type === 'SEARCH' ? 'search' : 'navigate', resolve: data => { release(); resolve(data); }, reject: cause => { release(); reject(cause); } });
    signal.addEventListener('abort', cancel, { once: true }); post(type, payload, requestId);
  });
  options.signal.addEventListener('abort', () => { navigation = undefined; overlay?.dispose(); overlay = undefined; for (const job of [...pending.values()]) job.reject(cancelledSearch()); pending.clear(); }, { once: true });
  return createPreviewSearchTarget({ stamp: options.stamp, scope: 'preview', signal: options.signal, isCurrent: options.isCurrent,
    clearHighlight() { navigation = undefined; overlay?.clear(); searchRequestId = ''; for (const job of [...pending.values()]) job.reject(cancelledSearch()); post('CLEAR_SEARCH', {}, `html-clear-${++serial}`); },
    async collect(query, signal) {
      if (!query.text) return { locations: [], status: 'ok', truncated: false, searchedUnits: 0, totalUnits: 0 };
      const wireId = searchRequestId = `html-search-${++serial}-${crypto.randomUUID()}`;
      const reply = await send('SEARCH', { text: query.text, caseSensitive: query.caseSensitive }, wireId, signal);
      if (reply.status === 'error') throw new Error('HTML_SEARCH_FAILED');
      return { locations: Array.from({ length: reply.count as number }, (_, index) => ({ kind: 'html' as const, index })), status: reply.status as 'ok' | 'no-text' | 'limited',
        truncated: reply.truncated as boolean, searchedUnits: reply.searchedUnits as number, totalUnits: reply.totalUnits as number };
    },
    async locate(location, signal) {
      if (location.kind !== 'html') return { accepted: false, reason: 'INVALID_LOCATION' };
      const current = navigation = { id: `html-nav-${++serial}`, index: location.index, searchRequestId, sequence: 0 };
      const reply = await send('NAVIGATE_MATCH', { index: location.index, searchRequestId }, current.id, signal);
      if (navigation !== current || current.searchRequestId !== searchRequestId) return { accepted: false, reason: 'STALE_RESULT' };
      if (reply.accepted) { paint(reply.geometry as HtmlHighlightGeometry); return { accepted: true }; }
      navigation = undefined; overlay?.clear(); return { accepted: false, reason: reply.reason as string };
    },
  });
}
