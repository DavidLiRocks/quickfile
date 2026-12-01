import { sameStamp, type PreviewStamp } from '../formatters/contracts';
import { createDomPreviewSearchTarget } from './dom-target';
import { validHtmlSearchEnvelope, type HtmlSearchEnvelope } from './html-protocol';
import { HtmlRangeHighlight, type HtmlHighlightGeometry } from './html-range-highlight';
import type { PreviewSearchResult, PreviewSearchTarget } from './contracts';

/** Bundled local bridge only; no eval, IPC, raw DOM export, or author DOM mutation. */
export function runHtmlSearchBridge(config: { token: string; generation: number }): () => void {
  const lifetime = new AbortController(); let target: PreviewSearchTarget | undefined, result: PreviewSearchResult | undefined, stamp: PreviewStamp | undefined;
  let since = 0, count = 0, activeSearch = '', latestNavigation = '';
  let geometry: HtmlHighlightGeometry | undefined, activeNavigation: { request: HtmlSearchEnvelope; index: number } | undefined;
  const send = (request: HtmlSearchEnvelope, payload: Record<string, unknown>) => {
    if (!lifetime.signal.aborted) parent.postMessage({ ...request, type: 'SEARCH_RESULT', payload }, '*');
  };
  const paint = new HtmlRangeHighlight(document.body, next => {
    geometry = next;
    if (activeNavigation && result && activeSearch && !lifetime.signal.aborted) send(activeNavigation.request,
      { operation: 'geometry', searchRequestId: activeSearch, index: activeNavigation.index, geometry: next });
  });
  const receive = async (event: MessageEvent) => {
    if (event.source !== parent || !validHtmlSearchEnvelope(event.data, 'parent') || event.data.sessionToken !== config.token || event.data.generation !== config.generation) return;
    const now = performance.now(); if (now - since > 1000) { since = now; count = 0; } if (++count > 60) return;
    const request = event.data;
    if (stamp && !sameStamp(stamp, request.stamp)) return;
    stamp ??= Object.freeze({ ...request.stamp });
    target ??= createDomPreviewSearchTarget({ root: document.body, stamp, signal: lifetime.signal, isCurrent: () => !lifetime.signal.aborted, highlight: paint });
    if (request.type === 'CLEAR_SEARCH') { activeNavigation = undefined; latestNavigation = ''; target.clear(); result = undefined; activeSearch = ''; return; }
    if (request.type === 'SEARCH') {
      activeNavigation = undefined; latestNavigation = ''; activeSearch = request.requestId; result = undefined;
      try {
        const found = await target.search({ text: request.payload.text as string, caseSensitive: request.payload.caseSensitive as boolean, requestId: request.requestId }, lifetime.signal);
        if (activeSearch !== request.requestId || lifetime.signal.aborted) return; result = found;
        send(request, { operation: 'search', count: found.matches.length, status: found.status, truncated: found.truncated, searchedUnits: found.searchedUnits, totalUnits: found.totalUnits });
      } catch (cause) {
        if (activeSearch === request.requestId && !lifetime.signal.aborted && !(cause instanceof Error && cause.name === 'AbortError')) send(request, { operation: 'search', count: 0, status: 'error', truncated: false, searchedUnits: 0, totalUnits: 0 });
      }
    } else if (request.type === 'NAVIGATE_MATCH') {
      activeNavigation = undefined; latestNavigation = request.requestId;
      const found = result;
      if (!found || request.payload.searchRequestId !== activeSearch) { send(request, { operation: 'navigate', accepted: false, reason: 'STALE_RESULT', geometry: null }); return; }
      try {
        const index = request.payload.index as number, outcome = await target.navigate(found, index, lifetime.signal);
        if (found !== result || latestNavigation !== request.requestId) { send(request, { operation: 'navigate', accepted: false, reason: 'STALE_RESULT', geometry: null }); return; }
        const reason = outcome.accepted ? 'OK' : ['STALE_RESULT', 'MATCH_NOT_FOUND', 'MATCH_NOT_VISIBLE', 'STALE_TEXT', 'CANCELLED'].includes(outcome.reason) ? outcome.reason : 'ERROR';
        if (outcome.accepted && geometry) activeNavigation = { request, index };
        send(request, { operation: 'navigate', accepted: outcome.accepted, reason, geometry: outcome.accepted ? geometry : null });
      } catch { send(request, { operation: 'navigate', accepted: false, reason: 'ERROR', geometry: null }); }
    }
  };
  const listener = (event: MessageEvent) => { void receive(event); };
  addEventListener('message', listener);
  const dispose = () => { activeNavigation = undefined; lifetime.abort(); target?.clear(); paint.dispose(); result = undefined; target = undefined; removeEventListener('message', listener); };
  addEventListener('pagehide', dispose, { once: true }); return dispose;
}
