import type { OutlineItem } from '../../domain/outline';
import type { TextSnapshot } from '../../editor/buffers';
import type { DiagramPlaceholder, ParsedMarkdown } from './model';
import type { IdleTrimTask } from '../contracts';
import type { CachedDiagram } from '../diagrams/cache';

export const MARKDOWN_PARSER_EPOCH = 'markdown-parser-v2-math';
export const PARSE_CACHE_LIMITS = Object.freeze({ bytes: 16 * 1024 * 1024, entryBytes: 1024 * 1024, entries: 24 });
export interface ParseResultKey {
  readonly parserEpoch: string;
  readonly documentId: string;
  readonly revision: number;
  readonly baseVersion: string;
}
interface Entry { readonly key: ParseResultKey; readonly exactText: string; readonly parsed: ParsedMarkdown; readonly charge: number; used: number }
function validKey(key: ParseResultKey): boolean {
  return key.parserEpoch === MARKDOWN_PARSER_EPOCH && typeof key.documentId === 'string' && !!key.documentId
    && Number.isSafeInteger(key.revision) && key.revision >= 0 && typeof key.baseVersion === 'string' && !!key.baseVersion;
}
/** Missing legacy/Quick Look versions bypass the cache; never invent a baseline. */
export function parseResultKey(snapshot: TextSnapshot): ParseResultKey | undefined {
  const key = { parserEpoch: MARKDOWN_PARSER_EPOCH, documentId: snapshot.documentId, revision: snapshot.bufferRevision, baseVersion: snapshot.baseVersion! };
  return snapshot.kind === 'markdown' && validKey(key) ? key : undefined;
}
/** Deterministic retained-payload charge, not a measurement of VM heap bytes. */
export function chargedBytes(value: unknown): number {
  const path = new Set<object>();
  const visit = (item: unknown, depth: number): number => {
    if (depth > 64) throw new Error('PARSE_CACHE_DEPTH');
    if (item === null) return 8;
    if (typeof item === 'string') return 2 * item.length;
    if (typeof item === 'number') { if (!Number.isFinite(item)) throw new Error('PARSE_CACHE_NUMBER'); return 8; }
    if (typeof item === 'boolean') return 8;
    if (typeof item !== 'object' || path.has(item)) throw new Error('PARSE_CACHE_NON_PLAIN');
    const array = Array.isArray(item), prototype = Object.getPrototypeOf(item);
    if (!array && prototype !== Object.prototype && prototype !== null) throw new Error('PARSE_CACHE_NON_PLAIN');
    path.add(item); let total = 64;
    if (array) { for (const child of item) total += 8 + visit(child, depth + 1); }
    else { for (const [name, child] of Object.entries(item)) total += 2 * name.length + 8 + visit(child, depth + 1); }
    path.delete(item);
    if (!Number.isSafeInteger(total)) throw new Error('PARSE_CACHE_CHARGE_OVERFLOW');
    return total;
  };
  return visit(value, 0);
}
const canonical = new WeakSet<ParsedMarkdown>();
/** Only the built-in Worker's structured-clone reply transfers exclusive ownership.
 * Custom parsers and callers keep their mutable result; copy that boundary once.
 * Cache hits share the private frozen graph and never clone the full result. */
export function canonicalParsed(parsed: ParsedMarkdown, transferred = false): ParsedMarkdown {
  if (canonical.has(parsed)) return parsed;
  const owned = transferred ? parsed : structuredClone(parsed);
  const seen = new Set<object>(), pending: object[] = [owned];
  while (pending.length) {
    const item = pending.pop()!; if (seen.has(item)) continue; seen.add(item);
    for (const child of Object.values(item)) if (child !== null && typeof child === 'object') pending.push(child);
    Object.freeze(item);
  }
  canonical.add(owned); return owned;
}
export function copyOutline(items: readonly OutlineItem[]): OutlineItem[] {
  return items.map(item => ({ ...item, target: item.target ? { ...item.target } : null, children: copyOutline(item.children) }));
}
export function copyDiagram(placeholder: DiagramPlaceholder): DiagramPlaceholder { return { ...placeholder }; }

export interface DiagramOutputs {
  get(key: string): CachedDiagram | undefined;
  remember(key: string, output: CachedDiagram): boolean;
}

/** One instance per text factory/host, at most one revision per document. */
export class MarkdownParseResultCache {
  private readonly entries = new Map<string, Entry & { diagrams?: Map<string, CachedDiagram> }>();
  private disposed = false;
  private usedBytes = 0;
  private access = 0;
  private idleTask?: IdleTrimTask;
  get size(): number { return this.entries.size; }
  get retainedCharge(): number { return this.usedBytes; }
  private check(signal: AbortSignal): void { if (this.disposed || signal.aborted) throw new DOMException('Markdown operation cancelled', 'AbortError'); }
  lookupPreview(key: ParseResultKey, exactText: string, signal: AbortSignal) {
    const parsed = this.lookup(key, exactText, signal);
    if (parsed) return { parsed, outputs: parsed.diagrams.length ? this.bindOutputs(key.documentId, signal) : undefined };
  }
  admitPreview(key: ParseResultKey, exactText: string, parsed: ParsedMarkdown, signal: AbortSignal): DiagramOutputs | undefined {
    if (this.admit(key, exactText, parsed, signal) && parsed.diagrams.length) return this.bindOutputs(key.documentId, signal);
  }
  /** Bind synchronously after the exact lookup/admission. Each admission owns a
   * fresh key, even when the same revision is evicted and admitted again. */
  private bindOutputs(documentId: string, signal: AbortSignal): DiagramOutputs | undefined {
    const owner = this.entries.get(documentId)?.key;
    if (!owner) return;
    const current = () => {
      const entry = this.entries.get(documentId);
      return !signal.aborted && entry?.key === owner ? entry : undefined;
    };
    return {
      get: key => current()?.diagrams?.get(key),
      remember: (key, output) => {
        const entry = current();
        if (!entry || entry.diagrams?.has(key)) return false;
        const { svg, nodes, width, height, diagramType, warnings } = output;
        const value = Object.freeze({ svg, nodes, width, height, diagramType, warnings: Object.freeze([...warnings]) });
        const charge = 256 + 2 * key.length + chargedBytes(value);
        // Never evict another parse or raise either limit to retain a diagram.
        if (entry.charge + charge > PARSE_CACHE_LIMITS.entryBytes || this.usedBytes + charge > PARSE_CACHE_LIMITS.bytes) return false;
        const diagrams = entry.diagrams ?? new Map<string, CachedDiagram>();
        diagrams.set(key, value);
        this.entries.set(documentId, { ...entry, diagrams, charge: entry.charge + charge });
        this.usedBytes += charge;
        return true;
      },
    };
  }
  private remove(id: string): void {
    const entry = this.entries.get(id); if (!entry) return;
    this.entries.delete(id); this.usedBytes -= entry.charge;
  }
  lookup(key: ParseResultKey, exactText: string, signal: AbortSignal): ParsedMarkdown | undefined {
    this.check(signal); if (!validKey(key)) return;
    const entry = this.entries.get(key.documentId);
    if (entry && entry.key.parserEpoch === key.parserEpoch && entry.key.revision === key.revision && entry.key.baseVersion === key.baseVersion && entry.exactText === exactText) {
      entry.used = ++this.access;
      this.entries.delete(key.documentId); this.entries.set(key.documentId, entry);
      this.check(signal); return entry.parsed;
    }
    if (entry) this.remove(key.documentId);
    return undefined;
  }
  admit(key: ParseResultKey, exactText: string, parsed: ParsedMarkdown, signal: AbortSignal): boolean {
    this.check(signal); if (!validKey(key) || parsed.text !== exactText) return false;
    // Both the exact input and parsed.text are charged as UTF-16 payloads.
    // Skip walking an entire model when these alone already exceed the cap.
    if (4 * exactText.length > PARSE_CACHE_LIMITS.entryBytes) {
      this.remove(key.documentId);
      return false;
    }
    const ownedKey: ParseResultKey = Object.freeze({ parserEpoch: key.parserEpoch, documentId: key.documentId, revision: key.revision, baseVersion: key.baseVersion });
    let charge: number;
    try { charge = 256 + 2 * key.documentId.length + chargedBytes(ownedKey) + chargedBytes(exactText) + chargedBytes(parsed); }
    catch { return false; }
    this.check(signal); this.remove(key.documentId);
    if (charge > PARSE_CACHE_LIMITS.entryBytes || charge > PARSE_CACHE_LIMITS.bytes) return false;
    const owned = canonicalParsed(parsed); this.check(signal);
    while (this.entries.size >= PARSE_CACHE_LIMITS.entries || this.usedBytes + charge > PARSE_CACHE_LIMITS.bytes) this.remove(this.entries.keys().next().value!);
    this.entries.set(ownedKey.documentId, { key: ownedKey, exactText, parsed: owned, charge, used: ++this.access }); this.usedBytes += charge; return true;
  }
  /** Capture a watermark, not model copies. New/replaced/reused entries survive an old idle job. */
  prepareIdleTrim(protectedIds: readonly (string | undefined)[]): () => void {
    const watermark = this.access;
    return () => {
      if (this.disposed) return;
      const keep = new Set(protectedIds.filter((id): id is string => !!id));
      if (keep.size) for (const [id] of [...this.entries].reverse().filter(([id]) => !keep.has(id)).slice(0, 2)) keep.add(id);
      for (const [id, entry] of this.entries) if (!keep.has(id) && entry.used <= watermark) this.remove(id);
    };
  }
  /** This timer stays in the already dynamic Markdown family, never the common text host. */
  scheduleIdleTrim(protectedIds: readonly (string | undefined)[], canTrim: () => boolean, settled: (task: IdleTrimTask) => void): IdleTrimTask | undefined {
    if (this.disposed) return;
    this.idleTask?.();
    let trim: (() => void) | undefined = this.prepareIdleTrim(protectedIds), ready: (() => boolean) | undefined = canTrim;
    let notify: typeof settled | undefined = settled, timer: ReturnType<typeof setTimeout> | undefined;
    const task = () => {
      if (this.idleTask !== task) return;
      this.idleTask = undefined; clearTimeout(timer); timer = undefined;
      trim = undefined; ready = undefined;
      const done = notify; notify = undefined; done?.(task);
    };
    this.idleTask = task;
    timer = setTimeout(() => {
      if (this.idleTask !== task || this.disposed) return;
      try { if (ready?.()) trim?.(); } finally { task(); }
    }, 20_000);
    return task;
  }
  dispose(): void { this.disposed = true; this.idleTask?.(); this.entries.clear(); this.usedBytes = 0; }
}
