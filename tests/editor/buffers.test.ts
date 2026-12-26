import { describe, expect, it } from 'vitest';
import { BufferStore, EDITOR_LIMITS } from '../../src/editor/buffers';
import { decodeUtf8 } from '../../src/editor/eol';
import { EditorSelection } from '@codemirror/state';

const bytes = (value: string) => new TextEncoder().encode(value);
const raw = (store: BufferStore, id = 'a') => {
  const snapshot = store.captureSave(id);
  try { return new TextDecoder('utf-8', { ignoreBOM: true }).decode(snapshot.bytes); }
  finally { store.releaseSave(snapshot); }
};
const open = (store: BufferStore, source = 'a\r\nb\nc\rd', id = 'a', writable = true) => store.open({ documentId: id, bytes: bytes(source), baseVersion: 'base-1', writable });

describe('CM public transactions, EOL and unified history', () => {
  it('rejects malformed UTF-8 and NUL while round-tripping valid supplementary text and line endings', () => {
    for (const invalid of [[0xed, 0xa0, 0x80], [0xed, 0xbf, 0xbf], [0xf0, 0x90, 0x80], [0xc0, 0x80]]) {
      expect(() => decodeUtf8(Uint8Array.from(invalid))).toThrow(TypeError);
    }
    expect(() => decodeUtf8(bytes('start\0end'))).toThrow('INVALID_TEXT');
    const store = new BufferStore(), source = '\uFEFF📄\r\n中文\n\u{10ffff}\r';
    open(store, source);
    expect(raw(store)).toBe(source);
  });
  it('switches previews and the current save baseline without losing draft identity, BOM or mixed EOL', () => {
    const store = new BufferStore(), original = '\uFEFFa\r\nb\nc\rd';
    open(store, original);
    const archived = bytes('a\nb\nc\nd');
    const stamp = store.captureVersion('a');
    expect(store.selectedHistoryVersion('a')).toBeNull();
    expect(store.applyHistoryText(stamp, { ...decodeUtf8(archived), byteLength: archived.length, version: 3 }).accepted).toBe(true);
    expect(store.selectedHistoryVersion('a')).toBe(3);
    expect(store.applyHistoryText(stamp)).toEqual({ accepted: false, reason: 'CONTENT_CHANGED' });
    store.apply('a', { changes: { from: 0, insert: 'draft' } });
    expect(store.selectedHistoryVersion('a')).toBeUndefined();
    store.undo('a');
    expect(store.selectedHistoryVersion('a')).toBe(3);
    expect(store.applyHistoryText(store.captureVersion('a')).accepted).toBe(true);
    expect(raw(store)).toBe(original);
    expect(store.get('a').dirty).toBe(false);
    store.undo('a');
    expect(raw(store)).toBe('a\nb\nc\nd');
    expect(store.selectedHistoryVersion('a')).toBe(3);
    store.redo('a');
    expect(store.selectedHistoryVersion('a')).toBeNull();
    expect(raw(store)).toBe(original);
  });
  it('tracks switches between identical archives without adding undo steps', () => {
    const store = new BufferStore(), archived = bytes('archived');
    open(store, 'current');
    const select = (version: number) => store.applyHistoryText(store.captureVersion('a'), {
      ...decodeUtf8(archived), byteLength: archived.length, version,
    });
    expect(select(1).accepted).toBe(true);
    const revision = store.get('a').revision;
    expect(select(3).accepted).toBe(true);
    expect(store.selectedHistoryVersion('a')).toBe(3);
    expect(store.get('a').revision).toBe(revision);
    store.undo('a');
    expect(raw(store)).toBe('current');
    store.redo('a');
    expect(store.selectedHistoryVersion('a')).toBe(3);
  });
  it.each(['', 'a', 'a\n', 'a\r', 'a\r\n', '\uFEFF一\r\n二\n三\r四\t😀'])('round-trips UTF8/BOM/EOL without implicit final newline: %j', source => {
    const store = new BufferStore(); open(store, source); expect(raw(store)).toBe(source);
  });
  it('maps unchanged newline tokens and uses LF for a three-way tie', () => {
    const store = new BufferStore(); open(store);
    store.apply('a', { changes: { from: 0, insert: '新\n' } });
    expect(raw(store)).toBe('新\na\r\nb\nc\rd');
    store.undo('a'); expect(raw(store)).toBe('a\r\nb\nc\rd'); expect(store.get('a').dirty).toBe(false);
    store.redo('a'); expect(raw(store)).toBe('新\na\r\nb\nc\rd');
  });
  it('preserves mixed EOL through multiple disjoint deletions and inverses', () => {
    const store = new BufferStore(); open(store);
    store.apply('a', { changes: [{ from: 1, to: 2, insert: '-' }, { from: 5, to: 6, insert: '\n\n' }] });
    expect(raw(store)).toBe('a-b\nc\n\nd'); store.undo('a'); expect(raw(store)).toBe('a\r\nb\nc\rd');
  });
  it('normalizes formatting to dominant EOL as one exact undo', () => {
    const store = new BufferStore(); open(store, '\uFEFFa\r\nb\r\nc\nd');
    store.formatSource('a', 0, 'A\nB\nC\nD\n'); expect(raw(store)).toBe('\uFEFFA\r\nB\r\nC\r\nD\r\n');
    store.undo('a'); expect(raw(store)).toBe('\uFEFFa\r\nb\r\nc\nd'); expect(store.get('a').dirty).toBe(false);
  });
  it('retains independent text, history and selection across buffers', () => {
    const store = new BufferStore(); open(store, '甲', 'a'); open(store, '乙', 'b');
    store.apply('a', { changes: { from: 1, insert: '😀' }, selection: EditorSelection.cursor(3) });
    store.apply('b', { changes: { from: 1, insert: '中' } }); store.undo('a');
    expect(raw(store, 'a')).toBe('甲'); expect(raw(store, 'b')).toBe('乙中'); store.redo('a'); expect(store.get('a').state.selection.main.head).toBe(3);
  });
  it('groups contiguous typing within 500ms but keeps paste atomic and separate', () => {
    const store = new BufferStore(); open(store, '');
    store.apply('a', { changes: { from: 0, insert: 'a' }, selection: { anchor: 1 }, userEvent: 'input.type' }, 0);
    store.apply('a', { changes: { from: 1, insert: 'b' }, selection: { anchor: 2 }, userEvent: 'input.type' }, 400);
    store.apply('a', { changes: { from: 2, insert: '粘贴' }, userEvent: 'input.paste' }, 450);
    store.undo('a'); expect(raw(store)).toBe('ab'); store.undo('a'); expect(raw(store)).toBe('');
  });
  it('commits an application composition group once (logic only, not real IME evidence)', () => {
    const store = new BufferStore(); open(store, ''); store.beginComposition('a');
    store.apply('a', { changes: { from: 0, insert: 'zhong' } });
    expect(() => store.capturePreview('a')).toThrow('COMPOSING'); expect(() => store.captureSave('a')).toThrow('COMPOSING');
    store.apply('a', { changes: { from: 0, to: 5, insert: '中文😀' } });
    expect(store.endComposition('a').accepted).toBe(true); expect(store.get('a').revision).toBe(1);
    store.undo('a'); expect(raw(store)).toBe(''); store.redo('a'); expect(raw(store)).toBe('中文😀');
  });
  it('rejects the whole composition when final bytes exceed quota', () => {
    const store = new BufferStore({ ...EDITOR_LIMITS, documentBytes: 6 }); open(store, 'a'); store.beginComposition('a');
    store.apply('a', { changes: { from: 1, insert: '中文😀' } });
    expect(store.endComposition('a')).toEqual({ accepted: false, reason: 'DOCUMENT_LIMIT' });
    expect(raw(store)).toBe('a'); expect(store.get('a').dirty).toBe(false); expect(store.get('a').revision).toBe(0);
  });
  it('acknowledges the captured save, preserving new input and exact undo equivalence', () => {
    const store = new BufferStore(); open(store, 'a'); store.apply('a', { changes: { from: 1, insert: 'b' } }); const save = store.captureSave('a');
    store.apply('a', { changes: { from: 2, insert: 'c' } }); store.acknowledgeSaved(save, 'base-2');
    expect(store.get('a').dirty).toBe(true); store.undo('a'); expect(store.get('a').dirty).toBe(false); expect(store.get('a').revision).toBe(3);
    open(store, 'DISK', 'a'); expect(raw(store)).toBe('ab'); expect(store.get('a').baseVersion).toBe('base-2');
  });
  it('does not apply stale formatting, stale transactions or unrecognized save ACKs', () => {
    const store = new BufferStore(); open(store, 'a'); const stale = store.get('a').state.update({ changes: { from: 0, insert: 'bad' } });
    store.apply('a', { changes: { from: 1, insert: 'x' } });
    expect(store.accept('a', stale).accepted).toBe(false); expect(store.formatSource('a', 0, 'bad').accepted).toBe(false);
    expect(() => store.acknowledgeSaved({ documentId: 'a', revision: 0, baseVersion: 'base-1', bytes: bytes('bad') }, 'x')).toThrow('INVALID_SAVE_ACK'); expect(raw(store)).toBe('ax');
  });
  it('strictly rejects non-UTF8, NUL, lone surrogates and read-only mutations', () => {
    const store = new BufferStore(); expect(() => store.open({ documentId: 'bad', bytes: new Uint8Array([0xff]), writable: true, baseVersion: 'b' })).toThrow();
    expect(() => open(store, '\0')).toThrow('INVALID_TEXT'); open(store, '😀');
    expect(store.apply('a', { changes: { from: 1, to: 2, insert: '' } }).accepted).toBe(false);
    expect(store.apply('a', { changes: { from: 1, insert: 'x' } }).accepted).toBe(false);
    expect(store.apply('a', { changes: { from: 0, insert: '\ud800' } }).accepted).toBe(false);
    open(store, '只读', 'read', false); expect(store.apply('read', { changes: { from: 0, insert: 'x' } }).accepted).toBe(false);
  });
  it('rejects an altered mutable byte payload at save acknowledgement', () => {
    const store = new BufferStore(); open(store, 'a'); const snapshot = store.captureSave('a'); snapshot.bytes[0] = 98;
    expect(() => store.acknowledgeSaved(snapshot, 'base-2')).toThrow('MUTATED_SAVE_SNAPSHOT'); expect(raw(store)).toBe('a');
  });
  it('edits and saves HTML at 50 MiB without using the shared text quota', () => {
    const store = new BufferStore(), length = 50 * 1024 * 1024;
    store.open({ documentId: 'page', baseVersion: 'v1', bytes: new Uint8Array(length).fill(97), writable: true, kind: 'html' });
    expect(store.apply('page', { changes: { from: 0, insert: 'b' } })).toEqual({ accepted: false, reason: 'DOCUMENT_LIMIT' });
    expect(store.apply('page', { changes: { from: 0, to: 1, insert: 'b' } }).accepted).toBe(true);
    expect(store.undo('page').accepted).toBe(true);
    expect(store.redo('page').accepted).toBe(true);
    const snapshot = store.captureSave('page');
    expect(snapshot.bytes.length).toBe(length);
    expect(snapshot.bytes[0]).toBe(98);
    store.acknowledgeSaved(snapshot, 'v2');
    expect(store.get('page').dirty).toBe(false);
    const archive = { text: 'prior', version: 1, byteLength: 5, eols: [], bom: false };
    expect(store.applyHistoryText(store.captureVersion('page'), archive).accepted).toBe(true);
    expect(store.get('page').state.doc.toString()).toBe('prior');
    expect(store.undo('page').accepted).toBe(true);
    expect(store.get('page').byteLength).toBe(length);
    expect(store.get('page').dirty).toBe(false);
  });
  it('keeps large HTML read-only through permission changes and restores editing on a smaller reload', () => {
    const store = new BufferStore();
    const input = { documentId: 'page', baseVersion: 'v1', bytes: new Uint8Array(50 * 1024 * 1024 + 1).fill(120), writable: false, kind: 'html' } as const;
    expect(() => store.open({ ...input, kind: 'markdown' })).toThrow('DOCUMENT_LIMIT');
    expect(() => store.open({ ...input, writable: true })).toThrow('DOCUMENT_LIMIT');
    const page = store.open(input);
    expect(store.capturePreview('page').text.length).toBe(input.bytes.length);
    store.setWritable('page', true);
    expect(page.writable).toBe(false);
    expect(store.apply('page', { changes: { from: 0, to: 1 } })).toEqual({ accepted: false, reason: 'READ_ONLY' });
    expect(() => store.captureSave('page')).toThrow('READ_ONLY');
    const replacement = store.prepareFromDisk({ ...input, baseVersion: 'v2', bytes: bytes('<p>Small</p>'), writable: true });
    expect(store.replaceFromDisk(replacement, { expected: store.captureVersion('page') }).accepted).toBe(true);
    expect(store.get('page').writable).toBe(true);
  });
  it('accepts exactly 5MiB and 50,000 lines, rejects entire overflow transactions', () => {
    const store = new BufferStore(); open(store, 'x'.repeat(5 * 1024 * 1024));
    expect(store.apply('a', { changes: { from: 0, insert: '中' } }).accepted).toBe(false); expect(store.get('a').byteLength).toBe(5 * 1024 * 1024);
    open(store, '\n'.repeat(49_999), 'lines'); expect(store.apply('lines', { changes: { from: 0, insert: '\n' } }).accepted).toBe(false);
  });
  it('refuses total dirty quota overflow without evicting a dirty background document', () => {
    const store = new BufferStore({ ...EDITOR_LIMITS, dirtyBytes: 10 }); open(store, '1234'); open(store, '5678', 'b');
    store.apply('a', { changes: { from: 4, insert: 'x' } }); store.apply('b', { changes: { from: 4, insert: 'x' } });
    expect(store.dirtyBytes).toBe(10); expect(store.apply('b', { changes: { from: 5, insert: 'x' } }).accepted).toBe(false);
    expect(store.releaseClean('a')).toBe(false); store.undo('a'); expect(store.releaseClean('a')).toBe(true);
  });
  it('bounds shared forward/inverse history and evicts complete oldest groups', () => {
    const store = new BufferStore({ ...EDITOR_LIMITS, historyBytes: 300 }); open(store, 'a'); open(store, 'b', 'b');
    store.apply('a', { changes: { from: 1, insert: '1' } }); store.apply('b', { changes: { from: 1, insert: '2' } }); store.apply('b', { changes: { from: 2, insert: '3' } });
    expect(store.historyBytes).toBeLessThanOrEqual(300); expect(store.undo('a').accepted).toBe(false); expect(raw(store)).toBe('a1'); expect(store.undo('b').accepted).toBe(true);
  });
});

describe('save reservations and the shared dirty budget (RV02-M0-003)', () => {
  it('reserves old-clean text after undo, rejects another buffer overflow, then accepts the successful ACK', () => {
    const store = new BufferStore({ ...EDITOR_LIMITS, dirtyBytes: 10 }); open(store, '1234'); open(store, '56789', 'b');
    expect(store.apply('a', { changes: { from: 4, insert: 'x' } }).accepted).toBe(true);
    const save = store.captureSave('a');
    expect(store.undo('a').accepted).toBe(true);
    expect(store.get('a').dirty).toBe(false); expect(store.dirtyBytes).toBe(0); expect(store.dirtyBudgetBytes).toBe(4);
    expect(store.apply('b', { changes: { from: 5, insert: '67890' } })).toEqual({ accepted: false, reason: 'DIRTY_LIMIT' });
    expect(raw(store, 'b')).toBe('56789'); expect(store.get('b').revision).toBe(0);
    expect(store.apply('b', { changes: { from: 5, insert: '6' } }).accepted).toBe(true);
    expect(store.dirtyBytes).toBe(6); expect(store.dirtyBudgetBytes).toBe(10);
    expect(() => store.acknowledgeSaved(save, 'base-2')).not.toThrow();
    expect(store.get('a')).toMatchObject({ dirty: true, baseVersion: 'base-2', revision: 2 });
    expect(raw(store)).toBe('1234'); expect(raw(store, 'b')).toBe('567896');
    expect(store.dirtyBytes).toBe(10); expect(store.dirtyBudgetBytes).toBe(10); expect(store.releaseSave(save)).toBe(false);
  });
  it('allows input while saving, charges the current body once, and keeps subsequent undo/redo editable', () => {
    const store = new BufferStore({ ...EDITOR_LIMITS, dirtyBytes: 10 }); open(store, '1234'); open(store, 'b', 'b');
    store.apply('a', { changes: { from: 4, insert: 'x' } }); const save = store.captureSave('a');
    expect(store.apply('a', { changes: { from: 5, insert: 'y' } }).accepted).toBe(true);
    expect(store.apply('b', { changes: { from: 1, insert: '123' } }).accepted).toBe(true);
    expect(store.dirtyBytes).toBe(10); expect(store.dirtyBudgetBytes).toBe(10);
    expect(store.formatSource('a', store.get('a').revision, '1234xyz')).toEqual({ accepted: false, reason: 'DIRTY_LIMIT' });
    store.acknowledgeSaved(save, 'base-2');
    expect(raw(store)).toBe('1234xy'); expect(store.get('a').revision).toBe(2); expect(store.get('a').dirty).toBe(true);
    expect(store.undo('a').accepted).toBe(true); expect(store.get('a').dirty).toBe(false); expect(store.dirtyBudgetBytes).toBe(4);
    expect(store.redo('a').accepted).toBe(true); expect(raw(store)).toBe('1234xy'); expect(store.dirtyBudgetBytes).toBe(10);
  });
  it('releases an abandoned or confirmed-uncommitted save without changing text, history or baseline', () => {
    const store = new BufferStore({ ...EDITOR_LIMITS, dirtyBytes: 10 }); open(store, '1234'); open(store, '56789', 'b');
    store.apply('a', { changes: { from: 4, insert: 'x' } }); const save = store.captureSave('a'); store.undo('a');
    expect(store.releaseClean('a')).toBe(false);
    expect(store.releaseSave(save)).toBe(true); expect(store.releaseSave(save)).toBe(false); expect(store.dirtyBudgetBytes).toBe(0);
    expect(raw(store)).toBe('1234'); expect(store.get('a')).toMatchObject({ dirty: false, revision: 2, baseVersion: 'base-1' });
    expect(store.apply('b', { changes: { from: 5, insert: '67890' } }).accepted).toBe(true);
    expect(() => store.acknowledgeSaved(save, 'base-2')).toThrow('INVALID_SAVE_ACK');
    expect(store.releaseClean('a')).toBe(true); open(store, 'reopened');
    expect(() => store.acknowledgeSaved(save, 'base-2')).toThrow('INVALID_SAVE_ACK'); expect(raw(store)).toBe('reopened');
  });
  it('automatically releases the reservation after a clean ACK so other documents can use the budget', () => {
    const store = new BufferStore({ ...EDITOR_LIMITS, dirtyBytes: 10 }); open(store, '1234'); open(store, 'b', 'b');
    store.apply('a', { changes: { from: 4, insert: 'x' } }); const save = store.captureSave('a');
    store.acknowledgeSaved(save, 'base-2');
    expect(store.dirtyBytes).toBe(0); expect(store.dirtyBudgetBytes).toBe(0); expect(store.releaseSave(save)).toBe(false);
    expect(store.apply('b', { changes: { from: 1, insert: '123456789' } }).accepted).toBe(true); expect(store.releaseClean('a')).toBe(true);
  });
  it('keeps genuinely dirty text charged after a confirmed unsuccessful save is released', () => {
    const store = new BufferStore({ ...EDITOR_LIMITS, dirtyBytes: 10 }); open(store, '1234'); open(store, 'b', 'b');
    store.apply('a', { changes: { from: 4, insert: 'x' } }); const save = store.captureSave('a'); store.releaseSave(save);
    expect(store.get('a')).toMatchObject({ dirty: true, baseVersion: 'base-1' }); expect(raw(store)).toBe('1234x');
    expect(store.dirtyBytes).toBe(5); expect(store.dirtyBudgetBytes).toBe(5);
    expect(store.apply('b', { changes: { from: 1, insert: '12345' } })).toEqual({ accepted: false, reason: 'DIRTY_LIMIT' });
    expect(store.apply('b', { changes: { from: 1, insert: '1234' } }).accepted).toBe(true);
  });
  it('retains each outstanding capture until its own release, without charging duplicate bodies', () => {
    const store = new BufferStore({ ...EDITOR_LIMITS, dirtyBytes: 10 }); open(store, '1234');
    const clean = store.captureSave('a'); expect(store.dirtyBudgetBytes).toBe(0);
    store.apply('a', { changes: { from: 4, insert: 'x' } });
    const first = store.captureSave('a'), second = store.captureSave('a'); expect(store.dirtyBudgetBytes).toBe(5);
    store.undo('a'); expect(store.dirtyBudgetBytes).toBe(4);
    store.releaseSave(first); expect(store.dirtyBudgetBytes).toBe(4);
    store.releaseSave(second); expect(store.dirtyBudgetBytes).toBe(0); expect(store.releaseClean('a')).toBe(false);
    store.releaseSave(clean); expect(store.releaseClean('a')).toBe(true);
  });
  it('charges the exact UTF8/BOM/EOL bytes that can become dirty after ACK', () => {
    const store = new BufferStore({ ...EDITOR_LIMITS, dirtyBytes: 10 }); const source = '\uFEFFé\r\n'; open(store, source); open(store, 'b', 'b');
    store.apply('a', { changes: { from: 2, insert: 'x' } }); const save = store.captureSave('a'); store.undo('a');
    expect(store.dirtyBudgetBytes).toBe(7);
    expect(store.apply('b', { changes: { from: 0, to: 1, insert: 'cccc' } })).toEqual({ accepted: false, reason: 'DIRTY_LIMIT' });
    expect(store.apply('b', { changes: { from: 0, to: 1, insert: 'ccc' } }).accepted).toBe(true);
    store.acknowledgeSaved(save, 'base-2'); expect(raw(store)).toBe(source); expect(store.dirtyBytes).toBe(10);
  });
  it('reserves EOL-only differences even when the normalized CM text equals the captured text', () => {
    const store = new BufferStore({ ...EDITOR_LIMITS, dirtyBytes: 10 }); open(store, 'a\r\nb\nc'); open(store, 'b', 'b');
    expect(store.formatSource('a', 0, 'a\nb\nc').accepted).toBe(true); const save = store.captureSave('a'); store.undo('a');
    expect(store.get('a').state.doc.toString()).toBe('a\nb\nc'); expect(store.get('a').dirty).toBe(false); expect(store.dirtyBudgetBytes).toBe(6);
    expect(store.apply('b', { changes: { from: 1, insert: '1234' } })).toEqual({ accepted: false, reason: 'DIRTY_LIMIT' });
    expect(store.apply('b', { changes: { from: 1, insert: '123' } }).accepted).toBe(true);
    store.acknowledgeSaved(save, 'base-2'); expect(raw(store)).toBe('a\r\nb\nc'); expect(store.dirtyBytes).toBe(10);
  });
  it('checks a larger undo against reservations before making any history or text change', () => {
    const store = new BufferStore({ ...EDITOR_LIMITS, dirtyBytes: 10 }); open(store, '1234'); open(store, 'b', 'b');
    store.apply('a', { changes: { from: 1, to: 4, insert: '' } }); const save = store.captureSave('a');
    store.apply('b', { changes: { from: 1, insert: '1234567' } });
    expect(store.undo('a')).toEqual({ accepted: false, reason: 'DIRTY_LIMIT' }); expect(raw(store)).toBe('1'); expect(store.get('a').revision).toBe(1);
    store.undo('b'); expect(store.undo('a').accepted).toBe(true); store.acknowledgeSaved(save, 'base-2');
    expect(raw(store)).toBe('1234'); expect(store.get('a').dirty).toBe(true); expect(store.dirtyBytes).toBe(4);
  });
  it('holds the composition rollback body across ACK and checks tentative input atomically on completion', () => {
    const store = new BufferStore({ ...EDITOR_LIMITS, dirtyBytes: 10 }); open(store, '1234'); open(store, 'b', 'b');
    store.apply('a', { changes: { from: 4, insert: 'x' } }); const save = store.captureSave('a'); store.undo('a');
    store.beginComposition('a'); expect(store.apply('a', { changes: { from: 4, insert: '中文' } }).accepted).toBe(true);
    expect(store.apply('b', { changes: { from: 1, insert: '12345' } }).accepted).toBe(true);
    expect(store.dirtyBudgetBytes).toBe(10); store.acknowledgeSaved(save, 'base-2'); expect(store.dirtyBytes).toBe(10);
    expect(store.endComposition('a')).toEqual({ accepted: false, reason: 'DIRTY_LIMIT' });
    expect(raw(store)).toBe('1234'); expect(store.get('a')).toMatchObject({ baseVersion: 'base-2', revision: 2, dirty: true });
    expect(store.dirtyBytes).toBe(10); expect(store.dirtyBudgetBytes).toBe(10);
  });
  it.each([true, false])('accepts composition input within quota with ACK during composition: %s', during => {
    const store = new BufferStore({ ...EDITOR_LIMITS, dirtyBytes: 10 }); open(store, 'a');
    store.apply('a', { changes: { from: 1, insert: 'b' } }); const save = store.captureSave('a');
    store.beginComposition('a'); expect(store.apply('a', { changes: { from: 2, insert: '中文' } }).accepted).toBe(true);
    if (during) store.acknowledgeSaved(save, 'base-2');
    expect(store.endComposition('a').accepted).toBe(true);
    if (!during) store.acknowledgeSaved(save, 'base-2');
    expect(raw(store)).toBe('ab中文'); expect(store.get('a')).toMatchObject({ baseVersion: 'base-2', dirty: true, revision: 2 });
    expect(store.dirtyBytes).toBe(8); expect(store.dirtyBudgetBytes).toBe(8);
    expect(store.undo('a').accepted).toBe(true); expect(raw(store)).toBe('ab'); expect(store.get('a').dirty).toBe(false);
  });
});
