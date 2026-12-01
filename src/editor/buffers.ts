import { EditorState, type ChangeSet, type EditorSelection, type Extension, type Transaction, type TransactionSpec } from '@codemirror/state';
import { changeMetadata, decodeUtf8, encodeDocument, patchEols, type Eol, type EolPatch } from './eol';
import type { FormatLanguage } from '../formatters/contracts';

export const EDITOR_LIMITS = Object.freeze({ documentBytes: 5 * 1024 * 1024, lines: 50_000, dirtyBytes: 25 * 1024 * 1024, historyBytes: 25 * 1024 * 1024 });
type Limits = typeof EDITOR_LIMITS;
interface Step { forward: ChangeSet; backward: ChangeSet; eols: readonly EolPatch[]; inverseEols: readonly EolPatch[]; bytes: number; cost: number }
interface Group { sequence: number; steps: Step[]; before: EditorSelection; after: EditorSelection; time: number; typingEnd: number | null }
interface Baseline { doc: EditorState['doc']; eols: readonly Eol[]; bom: boolean }
export interface BufferHandle {
  readonly documentId: string;
  readonly kind: 'markdown' | 'html' | 'text' | 'code';
  readonly language: FormatLanguage | null;
  state: EditorState;
  eols: readonly Eol[];
  readonly bom: boolean;
  readonly dominantEol: Eol;
  revision: number;
  byteLength: number;
  readonly writable: boolean;
  baseVersion: string;
  dirty: boolean;
}
interface BufferRecord extends BufferHandle { saved: Baseline; pendingSaves: Set<Baseline>; undo: Group[]; redo: Group[]; composition?: { state: EditorState; eols: readonly Eol[]; bytes: number; steps: Step[] } }
interface SaveCapture { record: BufferRecord; saved: Baseline }
export interface SaveSnapshot { readonly documentId: string; readonly revision: number; readonly baseVersion: string; readonly bytes: Uint8Array }
export interface TextSnapshot { readonly documentId: string; readonly bufferRevision: number; readonly kind: BufferHandle['kind']; readonly language: FormatLanguage | null; readonly text: string }
export type ApplyResult = { accepted: true; transaction?: Transaction } | { accepted: false; reason: string };

/** One authority for text, EOL and history; only public CM ChangeSet/selection APIs. */
export class BufferStore {
  private records = new Map<string, BufferRecord>();
  private sequence = 0;
  private captures = new WeakMap<SaveSnapshot, SaveCapture>();
  constructor(readonly limits: Limits = EDITOR_LIMITS) {}
  get(documentId: string): Readonly<BufferHandle> { return this.record(documentId); }
  private record(id: string): BufferRecord { const record = this.records.get(id); if (!record) throw new Error('UNKNOWN_BUFFER'); return record; }
  open(input: { documentId: string; bytes: Uint8Array; writable: boolean; baseVersion: string; kind?: BufferHandle['kind']; language?: FormatLanguage | null; extensions?: Extension[] }): Readonly<BufferHandle> {
    const existing = this.records.get(input.documentId);
    if (existing) return existing; // Repeat open never refreshes an existing baseline.
    const decoded = decodeUtf8(input.bytes);
    const state = EditorState.create({ doc: decoded.text, extensions: [EditorState.lineSeparator.of('\n'), ...(input.extensions ?? [])] });
    if (input.bytes.length > this.limits.documentBytes || state.doc.lines > this.limits.lines) throw new Error('DOCUMENT_LIMIT');
    const record: BufferRecord = { documentId: input.documentId, kind: input.kind ?? 'text', language: input.language ?? null, state, eols: decoded.eols, bom: decoded.bom, dominantEol: decoded.dominant,
      revision: 0, byteLength: input.bytes.length, writable: input.writable, baseVersion: input.baseVersion, dirty: false,
      saved: { doc: state.doc, eols: decoded.eols, bom: decoded.bom }, pendingSaves: new Set(), undo: [], redo: [] };
    this.records.set(input.documentId, record);
    return record;
  }
  /** Committed dirty text; active composition keeps charging its rollback body until completion. */
  get dirtyBytes(): number {
    return [...this.records.values()].reduce((sum, r) => sum + (r.composition
      ? this.equal(r, r.composition.state.doc, r.composition.eols) ? 0 : r.composition.bytes
      : r.dirty ? r.byteLength : 0), 0);
  }
  /** Dirty text plus clean text that a pending save may make dirty; each body is charged once. */
  get dirtyBudgetBytes(): number { return [...this.records.values()].reduce((sum, r) => sum + this.allocatedBytes(r), 0); }
  get historyBytes(): number { return [...this.records.values()].reduce((sum, r) => sum + [...r.undo, ...r.redo].reduce((n, g) => n + g.steps.reduce((n, s) => n + s.cost, 0), 0), 0); }
  private equal(r: BufferRecord, doc: EditorState['doc'], eols: readonly Eol[], saved = r.saved): boolean {
    return saved.bom === r.bom && doc.eq(saved.doc) && eols.length === saved.eols.length && eols.every((e, i) => e === saved.eols[i]);
  }
  private allocatedBytes(r: BufferRecord, doc = r.composition?.state.doc ?? r.state.doc, eols = r.composition?.eols ?? r.eols, bytes = r.composition?.bytes ?? r.byteLength): number {
    // Tentative IME text is checked atomically at endComposition. Until then keep
    // the rollback body's allocation, including any baseline a save may commit.
    return !this.equal(r, doc, eols) || [...r.pendingSaves].some(saved => !this.equal(r, doc, eols, saved)) ? bytes : 0;
  }
  private violation(r: BufferRecord, doc: EditorState['doc'], eols: readonly Eol[], bytes: number): string | null {
    if (bytes > this.limits.documentBytes || doc.lines > this.limits.lines) return 'DOCUMENT_LIMIT';
    const otherAllocated = this.dirtyBudgetBytes - this.allocatedBytes(r);
    if (otherAllocated + this.allocatedBytes(r, doc, eols, bytes) > this.limits.dirtyBytes) return 'DIRTY_LIMIT';
    return null;
  }
  apply(id: string, spec: TransactionSpec, now = performance.now()): ApplyResult { return this.accept(id, this.record(id).state.update(spec), now); }
  accept(id: string, transaction: Transaction, now = performance.now()): ApplyResult {
    const r = this.record(id);
    if (transaction.startState !== r.state) return { accepted: false, reason: 'STALE_TRANSACTION' };
    if (!transaction.docChanged) { r.state = transaction.state; return { accepted: true, transaction }; }
    if (!r.writable) return { accepted: false, reason: 'READ_ONLY' };
    let metadata: ReturnType<typeof changeMetadata>;
    try { metadata = changeMetadata(transaction.changes, r.state.doc, transaction.newDoc, r.eols, r.dominantEol); }
    catch { return { accepted: false, reason: 'INVALID_TEXT' }; }
    const eols = patchEols(r.eols, metadata.forward), bytes = r.byteLength + metadata.byteDelta;
    const violation = r.composition ? null : this.violation(r, transaction.newDoc, eols, bytes);
    if (violation) return { accepted: false, reason: violation };
    const step: Step = { forward: transaction.changes, backward: transaction.changes.invert(r.state.doc), eols: metadata.forward, inverseEols: metadata.backward, bytes: metadata.byteDelta, cost: metadata.textCost };
    if (!r.composition && step.cost > this.limits.historyBytes) return { accepted: false, reason: 'HISTORY_LIMIT' };
    const before = r.state.selection;
    r.state = transaction.state; r.eols = eols; r.byteLength = bytes;
    if (r.composition) { r.composition.steps.push(step); return { accepted: true, transaction }; }
    r.revision++; r.dirty = !this.equal(r, r.state.doc, r.eols);
    let typingEnd: number | null = null;
    if (transaction.isUserEvent('input.type') && !transaction.isUserEvent('input.type.compose')) {
      let count = 0;
      transaction.changes.iterChanges((from, to, _b, toB, inserted) => { count++; if (from === to && inserted.lines === 1) typingEnd = toB; });
      if (count !== 1) typingEnd = null;
    }
    const last = r.undo.at(-1);
    const merge = last && typingEnd !== null && last.typingEnd === before.main.head && now - last.time <= 500 && last.steps.reduce((n, s) => n + s.cost, 0) + step.cost <= this.limits.historyBytes;
    if (merge) { last.steps.push(step); last.after = r.state.selection; last.time = now; last.typingEnd = typingEnd; last.sequence = ++this.sequence; }
    else r.undo.push({ sequence: ++this.sequence, steps: [step], before, after: r.state.selection, time: now, typingEnd });
    r.redo = [];
    this.trimHistory();
    return { accepted: true, transaction };
  }
  beginComposition(id: string): void {
    const r = this.record(id);
    if (!r.composition) r.composition = { state: r.state, eols: r.eols, bytes: r.byteLength, steps: [] };
  }
  endComposition(id: string): ApplyResult {
    const r = this.record(id), composing = r.composition;
    if (!composing) return { accepted: true };
    delete r.composition;
    const cost = composing.steps.reduce((n, s) => n + s.cost, 0);
    const violation = this.violation(r, r.state.doc, r.eols, r.byteLength) ?? (cost > this.limits.historyBytes ? 'HISTORY_LIMIT' : null);
    if (violation) {
      let inverse = r.state.changes();
      for (const step of [...composing.steps].reverse()) inverse = inverse.compose(step.backward);
      const rollback = r.state.update({ changes: inverse, selection: composing.state.selection });
      r.state = rollback.state; r.eols = composing.eols; r.byteLength = composing.bytes;
      r.dirty = !this.equal(r, r.state.doc, r.eols);
      return { accepted: false, reason: violation };
    }
    if (composing.steps.length) {
      r.undo.push({ sequence: ++this.sequence, steps: composing.steps, before: composing.state.selection, after: r.state.selection, time: performance.now(), typingEnd: null });
      r.redo = []; r.revision++; r.dirty = !this.equal(r, r.state.doc, r.eols); this.trimHistory();
    }
    return { accepted: true };
  }
  get composing(): boolean { return [...this.records.values()].some(r => !!r.composition); }
  undo(id: string): ApplyResult { return this.travel(id, false); }
  redo(id: string): ApplyResult { return this.travel(id, true); }
  private travel(id: string, redo: boolean): ApplyResult {
    const r = this.record(id), source = redo ? r.redo : r.undo, target = redo ? r.undo : r.redo, group = source.at(-1);
    if (!group || r.composition || !r.writable) return { accepted: false, reason: 'HISTORY_UNAVAILABLE' };
    let changes = r.state.changes(), eols = r.eols, bytes = r.byteLength;
    for (const step of redo ? group.steps : [...group.steps].reverse()) {
      changes = changes.compose(redo ? step.forward : step.backward);
      eols = patchEols(eols, redo ? step.eols : step.inverseEols); bytes += redo ? step.bytes : -step.bytes;
    }
    const transaction = r.state.update({ changes, selection: redo ? group.after : group.before });
    const violation = this.violation(r, transaction.newDoc, eols, bytes);
    if (violation) return { accepted: false, reason: violation };
    source.pop(); target.push(group); r.state = transaction.state; r.eols = eols; r.byteLength = bytes; r.revision++; r.dirty = !this.equal(r, r.state.doc, r.eols);
    return { accepted: true, transaction };
  }
  private trimHistory(): void {
    while (this.historyBytes > this.limits.historyBytes) {
      const candidates = [...this.records.values()].flatMap(r => [...r.undo, ...r.redo].map(g => ({ r, g }))).sort((a, b) => a.g.sequence - b.g.sequence);
      const oldest = candidates[0];
      if (!oldest) break;
      // Remove an entire old group; retaining a suffix of a group would break atomic undo.
      if (oldest.r.redo.includes(oldest.g)) oldest.r.redo = [];
      else oldest.r.undo = oldest.r.undo.filter(g => g !== oldest.g);
    }
  }
  capturePreview(id: string): TextSnapshot {
    const r = this.record(id); if (r.composition) throw new Error('COMPOSING');
    return Object.freeze({ documentId: id, bufferRevision: r.revision, kind: r.kind, language: r.language, text: r.state.doc.toString() });
  }
  /** Reserve a possible saved baseline until ACK or explicit releaseSave, even before native I/O begins. */
  captureSave(id: string): SaveSnapshot {
    const r = this.record(id); if (r.composition) throw new Error('COMPOSING');
    const snapshot = Object.freeze({ documentId: id, revision: r.revision, baseVersion: r.baseVersion, bytes: encodeDocument(r.state.doc, r.eols, r.bom) });
    const saved = { doc: r.state.doc, eols: r.eols, bom: r.bom };
    this.captures.set(snapshot, { record: r, saved }); r.pendingSaves.add(saved); return snapshot;
  }
  /** Release only an abandoned capture or a save confirmed not committed. Unknown outcomes retain it. */
  releaseSave(snapshot: SaveSnapshot): boolean {
    const capture = this.captures.get(snapshot);
    if (!capture) return false;
    capture.record.pendingSaves.delete(capture.saved); this.captures.delete(snapshot); return true;
  }
  acknowledgeSaved(snapshot: SaveSnapshot, baseVersion: string): void {
    const r = this.record(snapshot.documentId), capture = this.captures.get(snapshot);
    if (!capture || capture.record !== r || snapshot.baseVersion !== r.baseVersion) throw new Error('INVALID_SAVE_ACK');
    const { saved } = capture;
    const expected = encodeDocument(saved.doc, saved.eols, saved.bom);
    if (expected.length !== snapshot.bytes.length || !expected.every((byte, index) => byte === snapshot.bytes[index])) throw new Error('MUTATED_SAVE_SNAPSHOT');
    // This baseline was already in pendingSaves, so a successful ACK cannot increase the allocation.
    r.saved = saved; r.baseVersion = baseVersion; r.dirty = !this.equal(r, r.state.doc, r.eols); this.releaseSave(snapshot);
  }
  formatSource(id: string, revision: number, text: string): ApplyResult {
    const r = this.record(id);
    if (r.composition || r.revision !== revision) return { accepted: false, reason: 'CONTENT_CHANGED' };
    return this.apply(id, { changes: { from: 0, to: r.state.doc.length, insert: text.replace(/\r\n|\r/g, '\n') }, userEvent: 'input.format' });
  }
  releaseClean(id: string): boolean { const r = this.record(id); if (r.dirty || r.composition || r.pendingSaves.size) return false; return this.records.delete(id); }
}
