import { EditorState, type ChangeSet, type EditorSelection, type Extension, type Transaction, type TransactionSpec } from '@codemirror/state';
import { changeMetadata, decodeUtf8, encodeDocument, patchEols, type Eol, type EolPatch } from './eol';
import { LIMITS, MiB, textReadLimit } from '../domain/limits';
import type { FormatLanguage } from '../formatters/contracts';

export const EDITOR_LIMITS = Object.freeze({ documentBytes: LIMITS.textBytes, lines: LIMITS.textLines, dirtyBytes: 25 * 1024 * 1024, historyBytes: 25 * 1024 * 1024 });
type Limits = { [Key in keyof typeof EDITOR_LIMITS]: number };
// Reserve room for one undoable full HTML replacement, including both EOL maps.
const HTML_HISTORY_BYTES = 2 * LIMITS.htmlEditBytes + MiB;
interface Step { forward: ChangeSet; backward: ChangeSet; eols: readonly EolPatch[]; inverseEols: readonly EolPatch[]; bytes: number; cost: number; bom?: { before: boolean; after: boolean } }
interface Group { sequence: number; steps: Step[]; before: EditorSelection; after: EditorSelection; time: number; typingEnd: number | null; historyVersion?: number }
interface TextMetadata { eols: readonly Eol[]; bom: boolean; byteLength: number }
interface HistoryText extends TextMetadata { text: string; version: number }
interface Baseline extends TextMetadata { doc: EditorState['doc'] }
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
interface BufferRecord extends BufferHandle { writable: boolean; bom: boolean; identity: object; used: number; retained: number; saved: Baseline; pendingSaves: Set<Baseline>; undo: Group[]; redo: Group[]; replacing?: true; composition?: { state: EditorState; eols: readonly Eol[]; bytes: number; steps: Step[] } }
interface SaveCapture { record: BufferRecord; saved: Baseline; replacement?: BufferRecord }
export interface SaveSnapshot { readonly documentId: string; readonly revision: number; readonly baseVersion: string; readonly bytes: Uint8Array }
export interface TextSnapshot { readonly documentId: string; readonly bufferRevision: number; readonly baseVersion?: string; readonly kind: BufferHandle['kind']; readonly language: FormatLanguage | null; readonly text: string }
export interface DiskBufferInput { documentId: string; bytes: Uint8Array; writable: boolean; baseVersion: string; kind?: BufferHandle['kind']; language?: FormatLanguage | null; extensions?: Extension[] }
/** Opaque, process-local credentials; only objects issued by this store are accepted. */
export interface BufferVersion { readonly documentId: string; readonly revision: number; readonly baseVersion: string }
export interface PreparedBuffer { readonly documentId: string }
export interface LifecycleOperation { readonly expected: BufferVersion; readonly discard?: BufferVersion; readonly replacement?: PreparedBuffer }
export interface BufferEvent { readonly type: 'open' | 'change' | 'history' | 'composition' | 'save' | 'writable' | 'replace' | 'close'; readonly documentId: string }
export type ApplyResult = { accepted: true; transaction?: Transaction } | { accepted: false; reason: string };

/** One authority for text, EOL and history; only public CM ChangeSet/selection APIs. */
export class BufferStore {
  private records = new Map<string, BufferRecord>();
  private sequence = 0;
  private captures = new WeakMap<SaveSnapshot, SaveCapture>();
  private access = 0;
  private versions = new WeakMap<BufferVersion, BufferRecord>();
  private prepared = new WeakMap<PreparedBuffer, BufferRecord>();
  private listeners = new Set<(event: BufferEvent) => void>();
  private blocked = new Set<string>();
  private blockAll = false;
  private disposed = false;
  private mutationFreezes = 0;
  constructor(readonly limits: Limits = EDITOR_LIMITS) {}
  get mutationsFrozen(): boolean { return this.mutationFreezes > 0; }
  /** Hold across asynchronous native close. Existing ACKs and final lifecycle remain legal. */
  freezeMutations(): () => void {
    if (this.disposed) throw new Error('BUFFER_STORE_DISPOSED');
    this.mutationFreezes++; let released = false;
    return () => { if (!released) { released = true; this.mutationFreezes--; } };
  }
  has(id: string): boolean { return this.records.has(id); }
  list(): string[] { return [...this.records.keys()]; }
  listDirty(): Readonly<BufferHandle>[] { return [...this.records.values()].filter(r => r.dirty); }
  isComposing(id: string): boolean { return !!this.record(id).composition; }
  isReplacing(id: string): boolean { return !!this.record(id).replacing; }
  hasPendingSave(id: string): boolean { return this.record(id).pendingSaves.size > 0; }
  subscribe(listener: (event: BufferEvent) => void): () => void {
    if (this.disposed) throw new Error('BUFFER_STORE_DISPOSED');
    this.listeners.add(listener); return () => { this.listeners.delete(listener); };
  }
  private emit(type: BufferEvent['type'], documentId: string): void {
    for (const listener of [...this.listeners]) { try { listener(Object.freeze({ type, documentId })); } catch { /* Observers cannot undo accepted state. */ } }
  }
  private busy(id: string): boolean { return this.disposed || this.blockAll || this.blocked.has(id); }
  get(documentId: string): Readonly<BufferHandle> { const r = this.record(documentId); r.used = ++this.access; return r; }
  private record(id: string): BufferRecord { const record = this.records.get(id); if (!record) throw new Error('UNKNOWN_BUFFER'); return record; }
  open(input: DiskBufferInput): Readonly<BufferHandle> {
    const existing = this.records.get(input.documentId);
    if (existing) { existing.used = ++this.access; return existing; } // Repeat open never refreshes an existing baseline.
    if (this.busy(input.documentId)) throw new Error('LIFECYCLE_BUSY');
    if (this.mutationsFrozen) throw new Error('MUTATIONS_FROZEN');
    const record = this.createRecord(input);
    this.records.set(input.documentId, record); this.emit('open', input.documentId); return record;
  }
  private createRecord(input: DiskBufferInput): BufferRecord {
    const limit = input.kind === 'html' ? textReadLimit('html', input.writable, true) : this.limits.documentBytes;
    if (input.bytes.length > limit) throw new Error('DOCUMENT_LIMIT');
    const decoded = decodeUtf8(input.bytes);
    const state = EditorState.create({ doc: decoded.text, extensions: [EditorState.lineSeparator.of('\n'), ...(input.extensions ?? [])] });
    if (state.doc.lines > this.limits.lines) throw new Error('DOCUMENT_LIMIT');
    const record: BufferRecord = { documentId: input.documentId, kind: input.kind ?? 'text', language: input.language ?? null, state, eols: decoded.eols, bom: decoded.bom, dominantEol: decoded.dominant,
      revision: 0, identity: {}, used: ++this.access, retained: 0, byteLength: input.bytes.length, writable: input.writable, baseVersion: input.baseVersion, dirty: false,
      saved: { doc: state.doc, eols: decoded.eols, bom: decoded.bom, byteLength: input.bytes.length }, pendingSaves: new Set(), undo: [], redo: [] };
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
  get historyBytes(): number { return this.historySize([...this.records.values()]); }
  private historySize(records: BufferRecord[]): number {
    return records.reduce((sum, r) => sum + [...r.undo, ...r.redo].reduce((n, g) => n + g.steps.reduce((n, s) => n + s.cost, 0), 0), 0);
  }
  private historyLimit(record: BufferRecord): number {
    return record.kind === 'html' ? HTML_HISTORY_BYTES : this.limits.historyBytes;
  }
  private equal(r: BufferRecord, doc: EditorState['doc'], eols: readonly Eol[], bom = r.bom, saved = r.saved): boolean {
    return saved.bom === bom && doc.eq(saved.doc) && eols.length === saved.eols.length && eols.every((e, i) => e === saved.eols[i]);
  }
  private allocatedBytes(r: BufferRecord, doc = r.composition?.state.doc ?? r.state.doc, eols = r.composition?.eols ?? r.eols, bytes = r.composition?.bytes ?? r.byteLength, bom = r.bom): number {
    // Tentative IME text is checked atomically at endComposition. Until then keep
    // the rollback body's allocation, including any baseline a save may commit.
    return !this.equal(r, doc, eols, bom) || [...r.pendingSaves].some(saved => !this.equal(r, doc, eols, bom, saved)) ? bytes : 0;
  }
  editLimit(id: string): number {
    return this.record(id).kind === 'html' ? LIMITS.htmlEditBytes : this.limits.documentBytes;
  }
  private violation(r: BufferRecord, doc: EditorState['doc'], eols: readonly Eol[], bytes: number, bom = r.bom): string | null {
    if (bytes > this.editLimit(r.documentId) || doc.lines > this.limits.lines) return 'DOCUMENT_LIMIT';
    // Keep the existing shared text budget independent of the larger HTML pool.
    const html = r.kind === 'html';
    const budget = html ? LIMITS.htmlEditBytes : this.limits.dirtyBytes;
    let allocated = this.allocatedBytes(r, doc, eols, bytes, bom);
    for (const other of this.records.values()) {
      if (other !== r && (other.kind === 'html') === html) allocated += this.allocatedBytes(other);
    }
    if (allocated > budget) return 'DIRTY_LIMIT';
    return null;
  }
  apply(id: string, spec: TransactionSpec, now = performance.now()): ApplyResult {
    if (this.busy(id)) return { accepted: false, reason: 'LIFECYCLE_BUSY' };
    return this.accept(id, this.record(id).state.update(spec), now);
  }
  accept(id: string, transaction: Transaction, now = performance.now()): ApplyResult {
    return this.acceptEdit(id, transaction, now);
  }
  private acceptEdit(id: string, transaction: Transaction, now: number, archive?: TextMetadata & { version?: number }): ApplyResult {
    const r = this.record(id);
    if (this.busy(id)) return { accepted: false, reason: 'LIFECYCLE_BUSY' };
    if (transaction.startState !== r.state) return { accepted: false, reason: 'STALE_TRANSACTION' };
    if (!transaction.docChanged && !archive) { r.state = transaction.state; this.emit('change', id); return { accepted: true, transaction }; }
    if (r.replacing) return { accepted: false, reason: 'SAVE_PENDING' };
    if (this.mutationsFrozen) return { accepted: false, reason: 'MUTATIONS_FROZEN' };
    if (!r.writable) return { accepted: false, reason: 'READ_ONLY' };
    let metadata: ReturnType<typeof changeMetadata>;
    try {
      metadata = archive ? {
        forward: [{ index: 0, remove: r.eols.length, insert: archive.eols }],
        backward: [{ index: 0, remove: archive.eols.length, insert: r.eols }],
        byteDelta: archive.byteLength - r.byteLength,
        textCost: r.byteLength + archive.byteLength + (r.eols.length + archive.eols.length) * 2 + 128,
      } : changeMetadata(transaction.changes, r.state.doc, transaction.newDoc, r.eols, r.dominantEol);
    }
    catch { return { accepted: false, reason: 'INVALID_TEXT' }; }
    const eols = archive?.eols ?? patchEols(r.eols, metadata.forward), bytes = r.byteLength + metadata.byteDelta;
    const bom = archive?.bom ?? r.bom;
    const violation = r.composition ? null : this.violation(r, transaction.newDoc, eols, bytes, bom);
    if (violation) return { accepted: false, reason: violation };
    const step: Step = { forward: transaction.changes, backward: transaction.changes.invert(r.state.doc), eols: metadata.forward, inverseEols: metadata.backward, bytes: metadata.byteDelta, cost: metadata.textCost,
      ...(r.bom !== bom ? { bom: { before: r.bom, after: bom } } : {}) };
    if (!r.composition && step.cost > this.historyLimit(r)) return { accepted: false, reason: 'HISTORY_LIMIT' };
    const before = r.state.selection;
    r.state = transaction.state; r.eols = eols; r.byteLength = bytes; r.bom = bom;
    if (r.composition) { r.composition.steps.push(step); this.emit('composition', id); return { accepted: true, transaction }; }
    r.revision++; r.dirty = !this.equal(r, r.state.doc, r.eols);
    let typingEnd: number | null = null;
    if (transaction.isUserEvent('input.type') && !transaction.isUserEvent('input.type.compose')) {
      let count = 0;
      transaction.changes.iterChanges((from, to, _b, toB, inserted) => { count++; if (from === to && inserted.lines === 1) typingEnd = toB; });
      if (count !== 1) typingEnd = null;
    }
    const last = r.undo.at(-1);
    const merge = last && typingEnd !== null && last.typingEnd === before.main.head && now - last.time <= 500 && last.steps.reduce((n, s) => n + s.cost, 0) + step.cost <= this.historyLimit(r);
    if (merge) { last.steps.push(step); last.after = r.state.selection; last.time = now; last.typingEnd = typingEnd; last.sequence = ++this.sequence; }
    else r.undo.push({ sequence: ++this.sequence, steps: [step], before, after: r.state.selection, time: now, typingEnd, historyVersion: archive?.version });
    r.redo = [];
    this.trimHistory(r); this.emit(archive ? 'history' : 'change', id);
    return { accepted: true, transaction };
  }
  beginComposition(id: string): void {
    const r = this.record(id);
    if (r.replacing) throw new Error('SAVE_PENDING');
    if (this.busy(id)) throw new Error('LIFECYCLE_BUSY');
    if (this.mutationsFrozen) throw new Error('MUTATIONS_FROZEN');
    if (!r.composition) { r.composition = { state: r.state, eols: r.eols, bytes: r.byteLength, steps: [] }; this.emit('composition', id); }
  }
  endComposition(id: string): ApplyResult {
    const r = this.record(id), composing = r.composition;
    if (!composing) return { accepted: true };
    delete r.composition;
    const cost = composing.steps.reduce((n, s) => n + s.cost, 0);
    const violation = this.violation(r, r.state.doc, r.eols, r.byteLength) ?? (cost > this.historyLimit(r) ? 'HISTORY_LIMIT' : null);
    if (violation) {
      let inverse = r.state.changes();
      for (const step of [...composing.steps].reverse()) inverse = inverse.compose(step.backward);
      const rollback = r.state.update({ changes: inverse, selection: composing.state.selection });
      r.state = rollback.state; r.eols = composing.eols; r.byteLength = composing.bytes;
      r.dirty = !this.equal(r, r.state.doc, r.eols);
      this.emit('composition', id); return { accepted: false, reason: violation };
    }
    if (composing.steps.length) {
      r.undo.push({ sequence: ++this.sequence, steps: composing.steps, before: composing.state.selection, after: r.state.selection, time: performance.now(), typingEnd: null });
      r.redo = []; r.revision++; r.dirty = !this.equal(r, r.state.doc, r.eols); this.trimHistory(r);
    }
    this.emit('composition', id); return { accepted: true };
  }
  get composing(): boolean { return [...this.records.values()].some(r => !!r.composition); }
  undo(id: string): ApplyResult { return this.travel(id, false); }
  redo(id: string): ApplyResult { return this.travel(id, true); }
  private travel(id: string, redo: boolean): ApplyResult {
    const r = this.record(id), source = redo ? r.redo : r.undo, target = redo ? r.undo : r.redo, group = source.at(-1);
    if (r.replacing) return { accepted: false, reason: 'SAVE_PENDING' };
    if (this.busy(id)) return { accepted: false, reason: 'LIFECYCLE_BUSY' };
    if (this.mutationsFrozen) return { accepted: false, reason: 'MUTATIONS_FROZEN' };
    if (!group || r.composition || !r.writable) return { accepted: false, reason: 'HISTORY_UNAVAILABLE' };
    let changes = r.state.changes(), eols = r.eols, bytes = r.byteLength, bom = r.bom;
    for (const step of redo ? group.steps : [...group.steps].reverse()) {
      changes = changes.compose(redo ? step.forward : step.backward);
      eols = patchEols(eols, redo ? step.eols : step.inverseEols); bytes += redo ? step.bytes : -step.bytes;
      if (step.bom) bom = redo ? step.bom.after : step.bom.before;
    }
    const transaction = r.state.update({ changes, selection: redo ? group.after : group.before });
    const violation = this.violation(r, transaction.newDoc, eols, bytes, bom);
    if (violation) return { accepted: false, reason: violation };
    source.pop(); target.push(group); r.state = transaction.state; r.eols = eols; r.byteLength = bytes; r.bom = bom; r.revision++; r.dirty = !this.equal(r, r.state.doc, r.eols); this.emit('change', id);
    return { accepted: true, transaction };
  }
  private trimHistory(record: BufferRecord): void {
    const records = [...this.records.values()].filter(r => (r.kind === 'html') === (record.kind === 'html'));
    while (this.historySize(records) > this.historyLimit(record)) {
      const candidates = records.flatMap(r => [...r.undo, ...r.redo].map(g => ({ r, g }))).sort((a, b) => a.g.sequence - b.g.sequence);
      const oldest = candidates[0];
      if (!oldest) break;
      // Remove an entire old group; retaining a suffix of a group would break atomic undo.
      if (oldest.r.redo.includes(oldest.g)) oldest.r.redo = [];
      else oldest.r.undo = oldest.r.undo.filter(g => g !== oldest.g);
    }
  }
  capturePreview(id: string): TextSnapshot {
    const r = this.record(id); if (r.composition) throw new Error('COMPOSING');
    return Object.freeze({ documentId: id, bufferRevision: r.revision, baseVersion: r.baseVersion, kind: r.kind, language: r.language, text: r.state.doc.toString() });
  }
  /** Reserve a possible saved baseline until ACK or explicit releaseSave, even before native I/O begins. */
  captureSave(id: string): SaveSnapshot {
    const r = this.record(id); if (r.composition) throw new Error('COMPOSING');
    if (r.replacing) throw new Error('SAVE_PENDING');
    if (this.busy(id)) throw new Error('LIFECYCLE_BUSY');
    if (this.mutationsFrozen) throw new Error('MUTATIONS_FROZEN');
    if (r.byteLength > this.editLimit(id)) throw new Error('READ_ONLY');
    const snapshot = Object.freeze({ documentId: id, revision: r.revision, baseVersion: r.baseVersion, bytes: encodeDocument(r.state.doc, r.eols, r.bom) });
    const saved = { doc: r.state.doc, eols: r.eols, bom: r.bom, byteLength: r.byteLength };
    this.captures.set(snapshot, { record: r, saved }); r.pendingSaves.add(saved); this.emit('save', id); return snapshot;
  }
  /** Validate and reserve a clean-buffer replacement without publishing it before the save ACK. */
  captureReplacementSave(input: DiskBufferInput): SaveSnapshot {
    const id = input.documentId, record = this.record(id);
    if (this.busy(id) || this.mutationsFrozen || record.dirty || record.composition || record.pendingSaves.size) {
      throw new Error('REPLACEMENT_BLOCKED');
    }
    if (record.byteLength > this.editLimit(id) || input.bytes.length > this.editLimit(id)) throw new Error('READ_ONLY');
    const replacement = this.createRecord(input);
    const snapshot = Object.freeze({ documentId: id, revision: record.revision, baseVersion: input.baseVersion, bytes: input.bytes.slice() });
    record.replacing = true;
    record.pendingSaves.add(record.saved);
    this.captures.set(snapshot, { record, saved: record.saved, replacement });
    this.emit('save', id);
    return snapshot;
  }
  /** Release only an abandoned capture or a save confirmed not committed. Unknown outcomes retain it. */
  releaseSave(snapshot: SaveSnapshot): boolean {
    const capture = this.captures.get(snapshot);
    if (!capture) return false;
    if (capture.replacement) delete capture.record.replacing;
    capture.record.pendingSaves.delete(capture.saved); this.captures.delete(snapshot); this.emit('save', snapshot.documentId); return true;
  }
  acknowledgeSaved(snapshot: SaveSnapshot, baseVersion: string): void {
    const r = this.record(snapshot.documentId), capture = this.captures.get(snapshot);
    if (!capture || capture.record !== r || (!capture.replacement && snapshot.baseVersion !== r.baseVersion)) throw new Error('INVALID_SAVE_ACK');
    const { replacement } = capture;
    const saved = replacement?.saved ?? capture.saved;
    const expected = encodeDocument(saved.doc, saved.eols, saved.bom);
    if (expected.length !== snapshot.bytes.length || !expected.every((byte, index) => byte === snapshot.bytes[index])) throw new Error('MUTATED_SAVE_SNAPSHOT');
    if (replacement) {
      replacement.baseVersion = baseVersion;
      this.carrySelection(r, replacement);
      this.installReplacement(r, replacement);
      this.captures.delete(snapshot);
      this.emit('replace', r.documentId);
      return;
    }
    // This baseline was already in pendingSaves, so a successful ACK cannot increase the allocation.
    r.saved = saved; r.baseVersion = baseVersion; r.dirty = !this.equal(r, r.state.doc, r.eols); this.releaseSave(snapshot);
  }
  formatSource(id: string, revision: number, text: string): ApplyResult {
    const r = this.record(id);
    if (r.composition || r.revision !== revision) return { accepted: false, reason: 'CONTENT_CHANGED' };
    return this.apply(id, { changes: { from: 0, to: r.state.doc.length, insert: text.replace(/\r\n|\r/g, '\n') }, userEvent: 'input.format' });
  }
  /** null is the saved baseline, undefined is a user draft. Undo/Redo follow the edit group. */
  selectedHistoryVersion(id: string): number | null | undefined {
    const r = this.record(id);
    return r.dirty ? r.undo.at(-1)?.historyVersion : null;
  }
  /** Apply an archive or return to the exact saved bytes in one undoable edit. */
  applyHistoryText(expected: BufferVersion, archive?: HistoryText): ApplyResult {
    if (!this.matches(expected)) return { accepted: false, reason: 'CONTENT_CHANGED' };
    const r = this.record(expected.documentId);
    const target = archive ?? r.saved;
    const transaction = r.state.update({ changes: { from: 0, to: r.state.doc.length, insert: archive?.text ?? r.saved.doc }, userEvent: 'input.history' });
    const previous = { doc: r.state.doc, eols: r.eols, bom: r.bom, byteLength: r.byteLength };
    if (this.equal(r, transaction.newDoc, target.eols, target.bom, previous)) {
      // Identical archives share one undo step. Keep the selected version in sync when switching back.
      const group = r.undo.at(-1);
      if (archive && r.dirty && group?.historyVersion !== undefined) group.historyVersion = archive.version;
      this.emit('history', r.documentId);
      return { accepted: true };
    }
    return this.acceptEdit(r.documentId, transaction, performance.now(), target);
  }
  captureVersion(id: string): BufferVersion {
    const r = this.record(id); if (r.composition) throw new Error('COMPOSING');
    const stamp = Object.freeze({ documentId: id, revision: r.revision, baseVersion: r.baseVersion });
    this.versions.set(stamp, r); return stamp;
  }
  matches(version: BufferVersion): boolean {
    const r = this.records.get(version.documentId);
    return !!r && this.versions.get(version) === r && r.revision === version.revision && r.baseVersion === version.baseVersion && !r.composition;
  }
  prepareFromDisk(input: DiskBufferInput): PreparedBuffer {
    if (this.disposed) throw new Error('BUFFER_STORE_DISPOSED');
    const candidate = this.createRecord(input), prepared = Object.freeze({ documentId: input.documentId });
    const previous = this.records.get(input.documentId);
    if (previous) this.carrySelection(previous, candidate);
    this.prepared.set(prepared, candidate); return prepared;
  }
  private carrySelection(previous: BufferRecord, next: BufferRecord): void {
    const { anchor, head } = previous.state.selection.main;
    next.state = next.state.update({ selection: { anchor: Math.min(anchor, next.state.doc.length), head: Math.min(head, next.state.doc.length) } }).state;
  }
  private installReplacement(previous: BufferRecord, next: BufferRecord): void {
    next.revision = previous.revision + 1;
    next.retained = previous.retained;
    next.identity = previous.identity;
    this.records.set(previous.documentId, next);
  }
  replaceFromDisk(prepared: PreparedBuffer, options: { expected: BufferVersion; discard?: BufferVersion }): ApplyResult {
    return this.commitLifecycle([{ ...options, replacement: prepared }]);
  }
  close(id: string, options: { expected?: BufferVersion; discard?: BufferVersion } = {}): ApplyResult {
    if (!this.has(id)) return { accepted: false, reason: 'UNKNOWN_BUFFER' };
    if (options.expected && options.expected.documentId !== id) return { accepted: false, reason: 'CONTENT_CHANGED' };
    if (this.isComposing(id)) return { accepted: false, reason: 'COMPOSING' };
    return this.commitLifecycle([{ expected: options.expected ?? this.captureVersion(id), discard: options.discard }]);
  }
  /** Validate every operation before the application handoff. Exit can postpone publication until native commit. */
  commitLifecycle(operations: readonly LifecycleOperation[], commit: () => true = () => true, all = false, publish = true): ApplyResult {
    if (this.blockAll || this.blocked.size || this.disposed) return { accepted: false, reason: 'LIFECYCLE_BUSY' };
    const ids = new Set<string>();
    const plan: { replacement?: PreparedBuffer; old: BufferRecord; next?: BufferRecord }[] = [];
    for (const op of operations) {
      const id = op.expected.documentId, old = this.records.get(id);
      if (ids.has(id) || this.busy(id)) return { accepted: false, reason: 'LIFECYCLE_BUSY' };
      ids.add(id);
      if (!old || !this.matches(op.expected)) return { accepted: false, reason: 'CONTENT_CHANGED' };
      if (old.pendingSaves.size) return { accepted: false, reason: 'SAVE_PENDING' };
      if (old.dirty && (!op.discard || op.discard.documentId !== id || !this.matches(op.discard))) return { accepted: false, reason: 'DISCARD_REQUIRED' };
      const next = op.replacement ? this.prepared.get(op.replacement) : undefined;
      if (op.replacement && (!next || next.documentId !== id)) return { accepted: false, reason: 'INVALID_REPLACEMENT' };
      plan.push({ replacement: op.replacement, old, next });
    }
    if (all && (ids.size !== this.records.size || this.blockAll || this.disposed)) return { accepted: false, reason: 'CONTENT_CHANGED' };
    this.blocked = ids; this.blockAll = all;
    try {
      if (commit() !== true) throw new Error('INVALID_LIFECYCLE_COMMIT');
      if (!publish) return { accepted: true };
      // Use only the captured plan. Synchronous domain subscribers may unmount
      // old hosts or attempt nested cleanup, but cannot change these records.
      for (const { replacement, old, next } of plan) {
        if (next) { this.installReplacement(old, next); this.prepared.delete(replacement!); }
        else this.records.delete(old.documentId);
      }
      // Replacement observers configure the adopted state. Application exit
      // keeps all mutation blocked through close observers as well.
      if (!all) { this.blocked = new Set(); this.blockAll = false; }
      for (const { old, next } of plan) this.emit(next ? 'replace' : 'close', old.documentId);
      return { accepted: true };
    } finally { this.blocked = new Set(); this.blockAll = false; }
  }
  clear(options: { discard?: readonly BufferVersion[] } = {}): ApplyResult {
    if (this.composing) return { accepted: false, reason: 'COMPOSING' };
    return this.commitLifecycle(this.list().map(id => ({ expected: this.captureVersion(id), discard: options.discard?.find(v => v.documentId === id) })), () => true, true);
  }
  dispose(options: { discard?: readonly BufferVersion[] } = {}): ApplyResult {
    if (this.composing) return { accepted: false, reason: 'COMPOSING' };
    const result = this.commitLifecycle(this.list().map(id => ({ expected: this.captureVersion(id), discard: options.discard?.find(v => v.documentId === id) })), () => { this.disposed = true; return true; }, true);
    if (result.accepted) this.listeners.clear(); return result;
  }
  setWritable(id: string, writable: boolean): ApplyResult {
    const r = this.record(id); if (r.composition || this.busy(id)) return { accepted: false, reason: 'LIFECYCLE_BUSY' };
    if (writable && r.byteLength > this.editLimit(id)) return { accepted: false, reason: 'READ_ONLY' };
    if (r.writable !== writable) { r.writable = writable; this.emit('writable', id); } return { accepted: true };
  }
  /** Retain the ID, including a replacement record; callers release on view unmount. */
  retain(id: string): () => void {
    const retained = this.record(id); retained.retained++; let released = false;
    return () => { if (!released) { released = true; const r = this.records.get(id); if (r?.identity === retained.identity) r.retained--; } };
  }
  evictClean(count: number, excludeIds: readonly string[] = []): string[] {
    const evicted: string[] = [];
    if (this.mutationsFrozen || !Number.isFinite(count) || count <= 0) return evicted;
    const candidates = [...this.records.values()].filter(r => !r.retained && !excludeIds.includes(r.documentId)).sort((a, b) => a.used - b.used);
    for (const r of candidates) { if (evicted.length >= Math.max(0, Math.floor(count))) break; if (this.releaseClean(r.documentId)) evicted.push(r.documentId); } return evicted;
  }
  releaseClean(id: string): boolean { return this.close(id).accepted; }
}
