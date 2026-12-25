import { documentEntry, type DocumentState } from './document-store';

export interface ListSearchTarget { documentId: string; registrationId?: string }
export type ListSearchOutcome = { documentId: string } & (
  { status: 'matched'; source: 'path' | 'content' } | { status: 'unmatched' } | { status: 'incomplete'; reason: string }
);
export type ListSearchRun = (terms: readonly string[], targets: readonly ListSearchTarget[], signal: AbortSignal,
  results: (rows: readonly ListSearchOutcome[]) => void) => Promise<void>;
export interface ListSearchView { matched: ReadonlySet<string>; incomplete: number; searching: boolean }

export function listSearchTerms(value: string): string[] {
  return [...new Set(value.split(/\p{White_Space}+/u).filter(Boolean))];
}

export class ReadingListSearch {
  private terms: readonly string[] = [];
  private scope = new Map<string, string | undefined>();
  private outcomes = new Map<string, ListSearchOutcome>();
  private pendingRefresh = new Set<string>();
  private search?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private frame = 0;
  private priority: readonly string[] = [];
  private inputReadyAt = 0;
  private disposed = false;

  constructor(private readonly run: ListSearchRun, private readonly state: () => DocumentState,
    private readonly publish: (view: ListSearchView | null) => void) {}

  setInput(value: string, visible: readonly string[]): void {
    if (this.disposed) return;
    const terms = listSearchTerms(value);
    if (terms.length === this.terms.length && terms.every((term, index) => term === this.terms[index])) return;
    this.stop();
    // Once filtered, the visible rows describe results, not the reading list.
    if (!this.terms.length) this.priority = visible;
    this.terms = terms;
    this.outcomes.clear();
    this.scope = terms.length ? this.currentScope() : new Map();
    if (!terms.length) {
      this.priority = [];
      this.publish(null);
      return;
    }
    this.inputReadyAt = performance.now() + 250;
    this.schedule();
  }

  membershipChanged(): void {
    if (!this.terms.length) return;
    const next = this.currentScope();
    const sameMembers = next.size === this.scope.size && [...next.keys()].every(id => this.scope.has(id));
    if (sameMembers) {
      const changed = [...next].filter(([id, owner]) => this.scope.get(id) !== owner);
      this.scope = next;
      for (const [id] of changed) this.diskChanged(id);
      return;
    }
    this.stop();
    this.scope = next;
    this.outcomes.clear();
    this.schedule();
  }

  diskChanged(id: string): void {
    if (!this.scope.has(id)) return;
    // During a full scan restart with the current registrations and disk. Once
    // complete, merge the confirmation into the same visible query by ID.
    if (this.search) {
      this.stop();
      this.outcomes.clear();
      this.schedule();
    } else if (!this.timer || this.pendingRefresh.size) {
      this.pendingRefresh.add(id);
      this.outcomes.delete(id);
      this.schedule();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.terms = [];
    this.scope.clear();
    this.priority = [];
    this.outcomes.clear();
    this.stop();
  }
  private stop(): void {
    this.search?.abort(); this.search = undefined;
    clearTimeout(this.timer); this.timer = undefined;
    cancelAnimationFrame(this.frame); this.frame = 0;
    this.pendingRefresh.clear();
  }

  private currentScope(): Map<string, string | undefined> {
    return new Map(this.state().documents.map(entry => [entry.id, entry.registrationId]));
  }

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const { order } = this.state();
      const ids = this.pendingRefresh.size ? [...this.pendingRefresh]
        : [...new Set([...this.priority, ...order.pinnedIds, ...order.readingIds])];
      this.pendingRefresh.clear();
      const targets = ids.filter(id => this.scope.has(id)).map(documentId => ({ documentId, registrationId: this.scope.get(documentId) }));
      void this.scan(targets);
    }, Math.max(0, this.inputReadyAt - performance.now()));
    this.render(true);
  }

  private async scan(targets: readonly ListSearchTarget[]): Promise<void> {
    const search = this.search = new AbortController();
    const byId = new Map(targets.map(target => [target.documentId, target]));
    const current = (target: ListSearchTarget) => {
      const entry = documentEntry(this.state(), target.documentId);
      return entry && entry.registrationId === target.registrationId;
    };
    const seen = new Set<string>();
    try {
      if (targets.length) await this.run(this.terms, targets, search.signal, rows => {
        if (search.signal.aborted) return;
        for (const row of rows) {
          const target = byId.get(row.documentId);
          if (target && current(target) && !seen.has(row.documentId)) {
            this.outcomes.set(row.documentId, row);
            seen.add(row.documentId);
          }
        }
        if (!this.frame) this.frame = requestAnimationFrame(() => { this.frame = 0; this.render(true); });
      });
    } catch { /* Unconfirmed targets become incomplete below. */ }
    if (search.signal.aborted) return;
    for (const target of targets) if (current(target) && !seen.has(target.documentId)) {
      this.outcomes.set(target.documentId, { documentId: target.documentId, status: 'incomplete', reason: 'LIST_SEARCH_UNAVAILABLE' });
    }
    this.search = undefined;
    cancelAnimationFrame(this.frame); this.frame = 0;
    this.render(false);
  }

  private render(searching: boolean): void {
    const matched = new Set<string>();
    let incomplete = 0;
    for (const outcome of this.outcomes.values()) {
      if (outcome.status === 'matched') matched.add(outcome.documentId);
      else if (outcome.status === 'incomplete') incomplete++;
    }
    this.publish({ matched, incomplete, searching });
  }
}
