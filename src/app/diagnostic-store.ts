import type { ReaderError } from '../domain/errors';
export type DiagnosticCategory = 'read' | 'edit' | 'parse' | 'format' | 'resource' | 'save' | 'system';
export type DiagnosticSeverity = 'info' | 'warning' | 'error';
export interface DiagnosticLocation { readonly line?: number; readonly column?: number; readonly resourceLabel?: string }
export interface DiagnosticAction { readonly label: string; readonly labelKey?: string; readonly labelParams?: Record<string, string | number>; readonly run: () => void | Promise<unknown> }
export interface DiagnosticIdentity {
  readonly documentId: string | null;
  readonly category: DiagnosticCategory;
  readonly bufferRevision?: number;
  readonly generation?: number;
  readonly requestId?: string;
}
export interface Diagnostic extends DiagnosticIdentity {
  readonly id?: string;
  readonly code: string;
  readonly message: string;
  readonly messageKey?: string;
  readonly messageParams?: Record<string, string | number>;
  readonly severity: DiagnosticSeverity;
  readonly operationId?: string;
  readonly detail?: ReaderError['detail'];
  readonly location?: DiagnosticLocation;
  readonly actions?: readonly DiagnosticAction[];
  readonly occurrences?: number;
}
export interface DiagnosticBatch extends DiagnosticIdentity { readonly diagnostics: readonly Diagnostic[] }
interface Channel { identity: DiagnosticIdentity; items: Map<string, Diagnostic> }
const channelKey = (documentId: string | null, category: DiagnosticCategory) => JSON.stringify([documentId, category]);
const issueKey = (item: Diagnostic) => JSON.stringify([item.code, item.location?.line, item.location?.column,
  item.location?.resourceLabel, item.bufferRevision, item.generation, item.requestId]);
const rank: Record<DiagnosticSeverity, number> = { error: 0, warning: 1, info: 2 };

/** Runtime presentation data only. Save and read channels are independent of preview revisions. */
export class DiagnosticStore {
  private readonly channels = new Map<string, Channel>();
  private readonly listeners = new Set<(documentId: string | null) => void>();
  begin(identity: DiagnosticIdentity): boolean {
    if (!this.valid(identity)) return false;
    const key = channelKey(identity.documentId, identity.category), previous = this.channels.get(key);
    if (previous && this.older(identity, previous.identity)) return false;
    this.channels.set(key, { identity: Object.freeze(this.identity(identity)), items: new Map() });
    this.emit(identity.documentId); return true;
  }
  replace(batch: DiagnosticBatch): boolean {
    if (batch.diagnostics.some(item => item.documentId !== batch.documentId || item.category !== batch.category)) return false;
    const channel = this.accept(batch);
    if (!channel) return false;
    const items = new Map<string, Diagnostic>();
    for (const item of batch.diagnostics) this.merge(items, { ...item, ...this.identity(batch) });
    channel.items = items; this.emit(batch.documentId); return true;
  }
  add(item: Diagnostic): boolean {
    const channel = this.accept(item); if (!channel) return false;
    this.merge(channel.items, item); this.emit(item.documentId); return true;
  }
  list(documentId: string | null): readonly Diagnostic[] {
    return Object.freeze([...this.channels.values()].filter(channel => channel.identity.documentId === documentId)
      .flatMap(channel => [...channel.items.values()]).sort((a, b) => rank[a.severity] - rank[b.severity]));
  }
  currentIdentity(documentId: string | null, category: DiagnosticCategory): DiagnosticIdentity | null {
    return this.channels.get(channelKey(documentId, category))?.identity ?? null;
  }
  remove(documentId: string | null, category: DiagnosticCategory, id: string): void {
    const channel = this.channels.get(channelKey(documentId, category)); let changed = false;
    if (channel) for (const [key, item] of channel.items) if (item.id === id) { channel.items.delete(key); changed = true; }
    if (changed) this.emit(documentId);
  }
  clear(documentId: string | null, category?: DiagnosticCategory): void {
    let changed = false;
    for (const channel of this.channels.values()) if (channel.identity.documentId === documentId && (!category || channel.identity.category === category)) {
      changed ||= channel.items.size > 0; channel.items.clear();
    }
    if (changed) this.emit(documentId);
  }
  subscribe(listener: (documentId: string | null) => void): () => void {
    this.listeners.add(listener); return () => { this.listeners.delete(listener); };
  }
  private identity(value: DiagnosticIdentity): DiagnosticIdentity {
    return { documentId: value.documentId, category: value.category, bufferRevision: value.bufferRevision, generation: value.generation, requestId: value.requestId };
  }
  private valid(value: DiagnosticIdentity): boolean {
    return (value.bufferRevision === undefined || Number.isSafeInteger(value.bufferRevision) && value.bufferRevision >= 0)
      && (value.generation === undefined || Number.isSafeInteger(value.generation) && value.generation >= 0);
  }
  private older(next: DiagnosticIdentity, previous: DiagnosticIdentity): boolean {
    return previous.generation !== undefined && (next.generation === undefined || next.generation < previous.generation)
      || previous.bufferRevision !== undefined && (next.bufferRevision === undefined || next.bufferRevision < previous.bufferRevision);
  }
  private accept(identity: DiagnosticIdentity): Channel | null {
    if (!this.valid(identity)) return null;
    const key = channelKey(identity.documentId, identity.category), previous = this.channels.get(key);
    if (previous) {
      if (this.older(identity, previous.identity)) return null;
      const sameVersion = identity.generation === previous.identity.generation && identity.bufferRevision === previous.identity.bufferRevision;
      // Same-version retries must first announce their request with begin().
      if (sameVersion) return identity.requestId === previous.identity.requestId ? previous : null;
    }
    const channel = { identity: Object.freeze(this.identity(identity)), items: new Map<string, Diagnostic>() };
    this.channels.set(key, channel); return channel;
  }
  private merge(items: Map<string, Diagnostic>, item: Diagnostic): void {
    const key = issueKey(item), previous = items.get(key);
    const occurrences = (previous?.occurrences ?? 0) + Math.max(1, Math.floor(item.occurrences ?? 1));
    items.set(key, Object.freeze({ ...item, id: item.id ?? key, occurrences,
      ...(item.location ? { location: Object.freeze({ ...item.location }) } : {}), actions: Object.freeze([...(item.actions ?? [])]) }));
  }
  private emit(documentId: string | null): void {
    for (const listener of [...this.listeners]) { try { listener(documentId); } catch { /* Presentation observers cannot alter accepted diagnostics. */ } }
  }
}
