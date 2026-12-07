import { Channel, invoke } from '@tauri-apps/api/core';
import type { ListSearchOutcome, ListSearchRun, ListSearchTarget } from '../app/reading-list-search';
import type { PdfSearchExtraction } from '../renderers/pdf/list-search';

export interface PdfSearchTask { documentId: string; leaseId: string; sizeBytes: number }
export type PdfSearchFinish = 'complete' | 'limited' | 'failed';
type Event = { requestId: number; seq: number } & (
  { type: 'results'; rows: ListSearchOutcome[] } | { type: 'pdf' } & PdfSearchTask | { type: 'textFinished' } | { type: 'finished' }
);

const TARGETS_PER_REQUEST = 8192;
const SEARCH_IDLE_MS = 35_000;
let lastRequest = 0;
export function createListSearchClient(): ListSearchRun {
  let pdfLane = Promise.resolve();
  const segment = (
    terms: readonly string[], targets: readonly ListSearchTarget[], signal: AbortSignal,
    results: (rows: ListSearchOutcome[]) => void, pathsOnly = false,
  ) => new Promise<void>((resolve, reject) => {
    const requestId = lastRequest = Math.max(lastRequest + 1, Date.now() * 1000);
    const pdfTasks = new Map<string, AbortController>();
    let extractor: PdfSearchExtraction | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let sequence = 0, settled = false;
    const end = (completed: boolean, cause?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer); signal.removeEventListener('abort', abort);
      for (const task of pdfTasks.values()) task.abort();
      pdfTasks.clear();
      extractor?.dispose();
      if (completed) resolve();
      else {
        void invoke('cancel_list_search', { requestId }).catch(() => {});
        reject(cause);
      }
    };
    const abort = () => end(false, signal.reason);
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => end(false, new Error('LIST_SEARCH_TIMEOUT')), SEARCH_IDLE_MS);
    };
    if (signal.aborted) { abort(); return; }
    signal.addEventListener('abort', abort, { once: true });
    refresh();
    const events = new Channel<Event>(event => {
      if (settled || event.requestId !== requestId || event.seq <= sequence) return;
      sequence = event.seq;
      refresh();
      if (event.type === 'results') {
        for (const row of event.rows) pdfTasks.get(row.documentId)?.abort();
        results(event.rows);
      } else if (event.type === 'pdf') {
        const task = new AbortController();
        pdfTasks.set(event.documentId, task);
        pdfLane = pdfLane.then(async () => {
          if (task.signal.aborted) return;
          const identity = { requestId, leaseId: event.leaseId };
          const send = async (command: string, args: Record<string, unknown>) => {
            while (true) {
              task.signal.throwIfAborted();
              if (await invoke<'accepted' | 'busy'>(command, { ...identity, ...args }) === 'accepted') return;
              await new Promise(done => setTimeout(done, 8));
            }
          };
          let status: PdfSearchFinish = 'failed';
          try {
            const { PdfSearchExtraction } = await import('../renderers/pdf/list-search');
            task.signal.throwIfAborted();
            extractor ??= new PdfSearchExtraction();
            status = await extractor.extract({
              task: event, signal: task.signal,
              read: (offset, length) => invoke<ArrayBuffer>('read_list_search_pdf', { ...identity, offset, length }),
              push: text => send('push_list_search_pdf_text', { text }),
            });
          } catch { /* Publish extraction failure if the lease is still current. */ }
          try { if (!task.signal.aborted) await send('finish_list_search_pdf', { status }); }
          catch { /* The native owner can already have reaped a match or timeout. */ }
        }).finally(() => { pdfTasks.delete(event.documentId); });
      } else if (event.type === 'finished') end(true);
    });
    void invoke('start_list_search', { request: { requestId, terms, targets, pathsOnly }, events }).catch(cause => end(false, cause));
  });
  return async (terms, targets, signal, results) => {
    if (targets.length <= TARGETS_PER_REQUEST) return segment(terms, targets, signal, results);
    const pathMatches = new Set<string>();
    for (let at = 0; at < targets.length; at += TARGETS_PER_REQUEST) {
      signal.throwIfAborted();
      await segment(terms, targets.slice(at, at + TARGETS_PER_REQUEST), signal, rows => {
        const matched = rows.filter(row => row.status === 'matched');
        for (const row of matched) pathMatches.add(row.documentId);
        if (matched.length) results(matched);
      }, true);
    }
    for (let at = 0; at < targets.length; at += TARGETS_PER_REQUEST) {
      signal.throwIfAborted();
      const remaining = targets.slice(at, at + TARGETS_PER_REQUEST).filter(target => !pathMatches.has(target.documentId));
      if (remaining.length) await segment(terms, remaining, signal, results);
    }
  };
}
