import { sameStamp } from '../formatters/contracts';
import { cancelledSearch, checkSearchQuery, type PreviewMatchLocation, type PreviewNavigationResult,
  type PreviewSearchQuery, type PreviewSearchResult, type PreviewSearchScope, type PreviewSearchTarget } from './contracts';
import type { PreviewStamp } from '../formatters/contracts';

export interface CollectedSearch {
  locations: readonly PreviewMatchLocation[]; status: PreviewSearchResult['status']; truncated: boolean; searchedUnits: number; totalUnits: number;
}
export interface SearchTargetOptions {
  stamp: PreviewStamp; scope: PreviewSearchScope; signal?: AbortSignal; isCurrent?(): boolean;
  collect(query: PreviewSearchQuery, signal: AbortSignal): Promise<CollectedSearch>;
  locate(location: PreviewMatchLocation, signal: AbortSignal): Promise<PreviewNavigationResult>;
  clearHighlight(): void;
}
/** Every search and navigation has a real cancellation signal; result objects are run-local capabilities. */
export function createPreviewSearchTarget(options: SearchTargetOptions): PreviewSearchTarget {
  const stamp = Object.freeze({ ...options.stamp });
  let search: AbortController | undefined, navigation: AbortController | undefined, current: PreviewSearchResult | undefined;
  const alive = () => !options.signal?.aborted && (options.isCurrent?.() ?? true);
  const clear = () => { search?.abort(); navigation?.abort(); search = undefined; navigation = undefined; current = undefined; options.clearHighlight(); };
  options.signal?.addEventListener('abort', clear, { once: true });
  const linked = (signal?: AbortSignal) => {
    const abort = new AbortController();
    const cancel = () => abort.abort();
    for (const source of [signal, options.signal]) { if (source?.aborted) abort.abort(); else source?.addEventListener('abort', cancel, { once: true }); }
    return { abort, release: () => { signal?.removeEventListener('abort', cancel); options.signal?.removeEventListener('abort', cancel); } };
  };
  return {
    stamp, scope: options.scope, clear,
    async search(query, signal) {
      checkSearchQuery(query); clear();
      if (!alive()) throw cancelledSearch();
      const run = linked(signal); search = run.abort;
      try {
        run.abort.signal.throwIfAborted();
        const data = await options.collect(query, run.abort.signal);
        if (!alive() || search !== run.abort) throw cancelledSearch(); run.abort.signal.throwIfAborted();
        const { locations, ...summary } = data;
        current = Object.freeze({ stamp, scope: options.scope, requestId: query.requestId, query: query.text, caseSensitive: query.caseSensitive,
          ...summary, matches: Object.freeze(locations.map((location, id) => Object.freeze({ id, location: Object.freeze({ ...location }) }))) });
        return current;
      } finally { run.release(); }
    },
    async navigate(result, index, signal) {
      if (!alive() || current !== result || !sameStamp(stamp, result.stamp) || result.scope !== options.scope) return { accepted: false, reason: 'STALE_RESULT' };
      if (!Number.isSafeInteger(index) || index < 0 || index >= result.matches.length) return { accepted: false, reason: 'MATCH_NOT_FOUND' };
      navigation?.abort(); const run = linked(signal); navigation = run.abort;
      try {
        run.abort.signal.throwIfAborted();
        const located = await options.locate(result.matches[index].location, run.abort.signal);
        if (!alive() || current !== result || navigation !== run.abort) return { accepted: false, reason: 'STALE_RESULT' };
        run.abort.signal.throwIfAborted(); return located;
      } catch (cause) {
        if (run.abort.signal.aborted || !alive()) return { accepted: false, reason: 'CANCELLED' };
        throw cause;
      } finally { run.release(); }
    },
  };
}

/** Host-level generation guard also cancels in-flight work on a retained stale body. */
export function guardPreviewSearchTarget(target: PreviewSearchTarget, isCurrent: () => boolean, lifetime: AbortSignal): PreviewSearchTarget {
  // A caller can keep the handle past a refresh. Release both the adapter's
  // search index and the host run captured by isCurrent on revocation.
  let binding: { target: PreviewSearchTarget; isCurrent(): boolean } | undefined = { target, isCurrent };
  const live = () => !lifetime.aborted && binding?.isCurrent() ? binding.target : undefined;
  const revoke = () => {
    const previous = binding;
    binding = undefined;
    previous?.target.clear();
  };
  const link = (external?: AbortSignal) => {
    const controller = new AbortController(), abort = () => controller.abort();
    for (const source of [lifetime, external]) { if (source?.aborted) controller.abort(); else source?.addEventListener('abort', abort, { once: true }); }
    return { signal: controller.signal, release: () => { lifetime.removeEventListener('abort', abort); external?.removeEventListener('abort', abort); } };
  };
  if (lifetime.aborted) revoke();
  else lifetime.addEventListener('abort', revoke, { once: true });
  return {
    stamp: target.stamp, scope: target.scope, clear: () => binding?.target.clear(),
    async search(query, signal) {
      const active = live();
      if (!active) throw cancelledSearch(); const run = link(signal);
      try { const result = await active.search(query, run.signal); if (!live()) throw cancelledSearch(); run.signal.throwIfAborted(); return result; } finally { run.release(); }
    },
    async navigate(result, index, signal) {
      const active = live();
      if (!active) return { accepted: false, reason: 'STALE_RESULT' }; const run = link(signal);
      try { const outcome = await active.navigate(result, index, run.signal); return live() ? outcome : { accepted: false, reason: 'STALE_RESULT' }; } finally { run.release(); }
    },
  };
}
