import { describe, expect, it, vi } from 'vitest';
import { EditorState, StateEffect, StateField } from '@codemirror/state';
import { BufferStore, EDITOR_LIMITS, type BufferVersion } from '../../src/editor/buffers';
const bytes = (text: string) => new TextEncoder().encode(text);
const input = (id = 'a', text = 'old', writable = true) => ({ documentId: id, bytes: bytes(text), writable, baseVersion: `base-${text}` });
const text = (store: BufferStore, id = 'a') => store.get(id).state.doc.toString();
const edit = (s: BufferStore, id = 'a', value = 'draft') => s.apply(id, { changes: { from: 0, to: s.get(id).state.doc.length, insert: value } });

describe('protected buffer lifecycle', () => {
  it('repeat open keeps body, history, permission and base; explicit readonly update only changes permission', () => {
    const s = new BufferStore(); s.open(input()); edit(s); s.open(input('a', 'disk', false));
    expect(s.get('a')).toMatchObject({ dirty: true, writable: true, baseVersion: 'base-old' });
    s.setWritable('a', false); expect(edit(s).accepted).toBe(false); expect(s.undo('a').accepted).toBe(false);
    s.setWritable('a', true); expect(s.undo('a').accepted).toBe(true); expect(text(s)).toBe('old');
  });
  it('prepares without touching current content; rejects invalid decode/size/lines and retains history', () => {
    const s = new BufferStore({ ...EDITOR_LIMITS, documentBytes: 20, lines: 3 }); s.open(input()); edit(s);
    for (const source of [new Uint8Array([255]), bytes('x'.repeat(21)), bytes('\n\n\n')]) expect(() => s.prepareFromDisk({ ...input(), bytes: source })).toThrow();
    const prepared = s.prepareFromDisk(input('a', 'disk', false));
    expect(text(s)).toBe('draft'); expect(s.replaceFromDisk(prepared, { expected: s.captureVersion('a') })).toEqual({ accepted: false, reason: 'DISCARD_REQUIRED' });
    expect(s.undo('a').accepted).toBe(true); expect(text(s)).toBe('old');
  });
  it('replaces only with matching discard and resets baseline/history after preparation succeeds', () => {
    const s = new BufferStore(); s.open(input()); edit(s); const stamp = s.captureVersion('a');
    const prepared = s.prepareFromDisk({ ...input('a', '\uFEFFdisk\r\nnext', false), kind: 'html', language: 'html' });
    expect(s.replaceFromDisk(prepared, { expected: stamp, discard: stamp }).accepted).toBe(true);
    expect(s.get('a')).toMatchObject({ dirty: false, writable: false, kind: 'html', language: 'html', revision: 2, baseVersion: 'base-\uFEFFdisk\r\nnext' });
    expect(s.undo('a').accepted).toBe(false); const saved = s.captureSave('a'); expect(saved.bytes).toEqual(bytes('\uFEFFdisk\r\nnext')); s.releaseSave(saved);
    expect(s.replaceFromDisk(prepared, { expected: s.captureVersion('a') }).accepted).toBe(false);
  });
  it('rejects stale, forged, wrong-document and previous-incarnation discard credentials', () => {
    const s = new BufferStore(); s.open(input()); s.open(input('b')); edit(s); edit(s, 'b');
    const stale = s.captureVersion('a'); edit(s, 'a', 'new');
    expect(s.close('a', { discard: stale }).accepted).toBe(false);
    expect(s.close('a', { discard: s.captureVersion('b') }).accepted).toBe(false);
    expect(s.close('a', { expected: s.captureVersion('b'), discard: s.captureVersion('b') }).accepted).toBe(false);
    expect(s.has('a')).toBe(true); expect(s.has('b')).toBe(true);
    const current = s.captureVersion('a'); expect(s.close('a', { discard: { ...current } }).accepted).toBe(false);
    expect(s.close('a', { discard: current }).accepted).toBe(true);
    s.open(input()); edit(s); expect(s.close('a', { discard: current }).accepted).toBe(false);
    const forged = { documentId: 'a', revision: 1, baseVersion: 'base-old' } as BufferVersion;
    expect(s.matches(forged)).toBe(false);
  });
  it('never abandons captures through close, replace, clear, dispose or LRU, including a clean undo body', () => {
    const s = new BufferStore(); s.open(input()); edit(s); const save = s.captureSave('a'); s.undo('a');
    const expected = s.captureVersion('a'); const replacement = s.prepareFromDisk(input('a', 'disk'));
    expect(s.close('a', { expected, discard: expected })).toEqual({ accepted: false, reason: 'SAVE_PENDING' });
    expect(s.replaceFromDisk(replacement, { expected, discard: expected }).accepted).toBe(false);
    expect(s.clear().accepted).toBe(false); expect(s.dispose().accepted).toBe(false); expect(s.evictClean(10)).toEqual([]);
    s.acknowledgeSaved(save, 'saved'); expect(s.get('a')).toMatchObject({ dirty: true, baseVersion: 'saved' }); expect(text(s)).toBe('old');
    expect(s.matches(expected)).toBe(false); expect(s.close('a', { discard: expected }).accepted).toBe(false);
    const granted = s.captureVersion('a'); expect(s.close('a', { discard: granted }).accepted).toBe(true);
  });
  it('preflights clear/dispose atomically and does not lose any dirty text on refusal', () => {
    const s = new BufferStore(); s.open(input()); s.open(input('b')); edit(s, 'b');
    expect(s.clear().accepted).toBe(false); expect(s.list()).toEqual(['a', 'b']);
    const save = s.captureSave('a'), grant = s.captureVersion('b');
    expect(s.dispose({ discard: [grant] }).accepted).toBe(false); expect(s.has('a')).toBe(true);
    s.releaseSave(save); expect(s.dispose({ discard: [grant] }).accepted).toBe(true); expect(s.list()).toEqual([]);
    expect(() => s.open(input())).toThrow(); expect(() => s.subscribe(() => {})).toThrow();
  });
  it('publishes accepted operations and insulates state from failing observers; unsubscribe works', () => {
    const s = new BufferStore(), listener = vi.fn(); s.subscribe(() => { throw new Error('UI'); }); const off = s.subscribe(listener);
    s.open(input()); edit(s); expect(s.listDirty().map(r => r.documentId)).toEqual(['a']);
    const snapshot = s.captureSave('a'); s.acknowledgeSaved(snapshot, 'new-base'); expect(s.listDirty()).toEqual([]);
    s.setWritable('a', false); s.close('a'); expect(listener.mock.calls.map(([event]) => event.type)).toEqual(['open', 'change', 'save', 'save', 'writable', 'close']);
    off(); s.open(input('b')); expect(listener).toHaveBeenCalledTimes(6);
  });
  it('blocks lifecycle changes during logical composition and preserves rollback/IME boundaries', () => {
    const s = new BufferStore(); s.open(input()); const stamp = s.captureVersion('a'); s.beginComposition('a'); edit(s);
    expect(s.close('a', { discard: stamp }).accepted).toBe(false); expect(s.clear().accepted).toBe(false);
    expect(s.matches(stamp)).toBe(false); expect(() => s.captureVersion('a')).toThrow('COMPOSING');
    s.endComposition('a'); expect(text(s)).toBe('draft'); expect(s.close('a', { discard: stamp }).accepted).toBe(false);
  });
  it('evicts clean LRU only; retained views, dirty, composition and saves stay resident', () => {
    const s = new BufferStore(); for (const id of ['a', 'b', 'c', 'd', 'e']) s.open(input(id));
    edit(s, 'b'); const release = s.retain('c'), save = s.captureSave('d'); s.beginComposition('e'); s.get('a');
    s.open(input('f')); expect(s.evictClean(1)).toEqual(['a']); expect(s.evictClean(10)).toEqual(['f']);
    const p = s.prepareFromDisk(input('c', 'new')); s.replaceFromDisk(p, { expected: s.captureVersion('c') });
    expect(s.evictClean(1)).toEqual([]); release(); expect(s.evictClean(1)).toEqual(['c']);
    s.releaseSave(save); s.endComposition('e'); expect(s.evictClean(10)).toEqual(['d', 'e']); expect(text(s, 'b')).toBe('draft');
  });
  it('old retain releases cannot unpin a reopened record', () => {
    const s = new BufferStore(); s.open(input()); const oldRelease = s.retain('a'); s.close('a'); s.open(input());
    const release = s.retain('a'); oldRelease(); expect(s.evictClean(1)).toEqual([]); release(); expect(s.evictClean(1)).toEqual(['a']);
  });
  it('final synchronous handoff freezes destructive reentrancy and input, and failures keep originals', () => {
    const s = new BufferStore(); s.open(input()); edit(s); const stamp = s.captureVersion('a');
    expect(() => s.commitLifecycle([{ expected: stamp, discard: stamp }], () => {
      expect(edit(s).accepted).toBe(false); expect(s.clear().accepted).toBe(false); expect(() => s.captureSave('a')).toThrow('LIFECYCLE_BUSY');
      throw new Error('gate rejected');
    }, true)).toThrow('gate rejected');
    expect(text(s)).toBe('draft'); expect(edit(s, 'a', 'after').accepted).toBe(true);
  });
  it('exit close observers cannot open or edit between the atomic batch and handoff completion', () => {
    const s = new BufferStore(); s.open(input()); s.open(input('b')); const observed: string[][] = [];
    s.subscribe(event => {
      if (event.type !== 'close') return;
      observed.push(s.list()); expect(s.apply('a', { changes: { from: 0, insert: 'late' } })).toEqual({ accepted: false, reason: 'LIFECYCLE_BUSY' });
      expect(() => s.open(input('late'))).toThrow('LIFECYCLE_BUSY');
    });
    expect(s.clear().accepted).toBe(true); expect(observed).toEqual([[], []]); expect(s.list()).toEqual([]);
  });
  it('the final callback cannot alter a captured replacement plan by mutating caller operations', () => {
    const s = new BufferStore(); s.open(input()); const expected = s.captureVersion('a');
    const first = s.prepareFromDisk(input('a', 'first')), second = s.prepareFromDisk(input('a', 'second'));
    const operation = { expected, replacement: first };
    expect(s.commitLifecycle([operation], () => { operation.replacement = second; return true; }).accepted).toBe(true);
    expect(text(s)).toBe('first'); expect(s.replaceFromDisk(second, { expected: s.captureVersion('a') }).accepted).toBe(true); expect(text(s)).toBe('second');
  });
  it('keeps original EditorState extensions through lifecycle preparation', () => {
    const effect = StateEffect.define<number>(); const field = StateField.define({ create: () => 42, update: (value, tr) => tr.effects.find(e => e.is(effect))?.value ?? value });
    const s = new BufferStore(); s.open({ ...input(), extensions: [field, EditorState.tabSize.of(8)] }); edit(s);
    expect(s.get('a').state.field(field)).toBe(42); expect(s.get('a').state.tabSize).toBe(8);
  });
});

it('keeps the specified exact 25 MiB dirty boundary and frees quota only after confirmed saves', () => {
  expect(EDITOR_LIMITS).toEqual({ documentBytes: 5 * 1024 * 1024, lines: 50_000, dirtyBytes: 25 * 1024 * 1024, historyBytes: 25 * 1024 * 1024 });
  const s = new BufferStore(), body = 'x'.repeat(EDITOR_LIMITS.documentBytes - 1);
  for (let n = 0; n < 5; n++) { const id = String(n); s.open(input(id, body)); expect(s.apply(id, { changes: { from: body.length, insert: 'y' } }).accepted).toBe(true); }
  s.open(input('extra', '')); expect(s.dirtyBytes).toBe(EDITOR_LIMITS.dirtyBytes);
  expect(edit(s, 'extra', 'z')).toEqual({ accepted: false, reason: 'DIRTY_LIMIT' });
  const capture = s.captureSave('0'); s.acknowledgeSaved(capture, 'saved'); expect(edit(s, 'extra', 'z').accepted).toBe(true);
});


it('bounds the default shared 25 MiB history by evicting complete oldest groups without losing dirty bodies', () => {
  const s = new BufferStore(), old = 'x'.repeat(EDITOR_LIMITS.documentBytes), replacement = 'y'.repeat(EDITOR_LIMITS.documentBytes);
  for (const id of ['a', 'b', 'c']) { s.open(input(id, old)); expect(edit(s, id, replacement).accepted).toBe(true); }
  expect(s.historyBytes).toBeLessThanOrEqual(EDITOR_LIMITS.historyBytes); expect(s.undo('a').accepted).toBe(false);
  expect(text(s, 'a')).toBe(replacement); expect(s.get('a').dirty).toBe(true);
  expect(s.undo('b').accepted).toBe(true); expect(text(s, 'b')).toBe(old); expect(s.get('b').dirty).toBe(false);
  expect(s.undo('c').accepted).toBe(true); expect(text(s, 'c')).toBe(old);
});


describe('asynchronous close mutation freeze', () => {
  it('reference counts and idempotently releases freezes while refusing every new text/save entry', async () => {
    const s = new BufferStore(); s.open(input()); edit(s); const pendingTransaction = s.get('a').state.update({ changes: { from: 0, insert: 'late' } });
    const releaseA = s.freezeMutations(), releaseB = s.freezeMutations(); await Promise.resolve();
    expect(s.mutationsFrozen).toBe(true); expect(s.open(input('a', 'different')).state.doc.toString()).toBe('draft');
    expect(() => s.open(input('new'))).toThrow('MUTATIONS_FROZEN');
    expect(edit(s)).toEqual({ accepted: false, reason: 'MUTATIONS_FROZEN' }); expect(s.accept('a', pendingTransaction)).toEqual({ accepted: false, reason: 'MUTATIONS_FROZEN' });
    expect(s.undo('a')).toEqual({ accepted: false, reason: 'MUTATIONS_FROZEN' }); expect(s.redo('a')).toEqual({ accepted: false, reason: 'MUTATIONS_FROZEN' });
    expect(() => s.beginComposition('a')).toThrow('MUTATIONS_FROZEN'); expect(() => s.captureSave('a')).toThrow('MUTATIONS_FROZEN');
    expect(s.formatSource('a', 1, 'formatted')).toEqual({ accepted: false, reason: 'MUTATIONS_FROZEN' });
    expect(s.apply('a', { selection: { anchor: 2 } }).accepted).toBe(true); expect(s.get('a').state.selection.main.head).toBe(2);
    expect(s.capturePreview('a').text).toBe('draft'); expect(s.matches(s.captureVersion('a'))).toBe(true); expect(s.setWritable('a', false).accepted).toBe(true); s.setWritable('a', true);
    releaseA(); releaseA(); expect(s.mutationsFrozen).toBe(true); expect(edit(s).accepted).toBe(false);
    releaseB(); releaseB(); expect(s.mutationsFrozen).toBe(false); expect(edit(s, 'a', 'after cancel').accepted).toBe(true); expect(s.undo('a').accepted).toBe(true); expect(text(s)).toBe('draft');
  });
  it('allows existing ACKs, reservation cleanup and final replacement/close/clear/dispose while frozen', () => {
    const s = new BufferStore(); s.open(input()); s.open(input('b')); edit(s); const snapshot = s.captureSave('a'), abandoned = s.captureSave('b');
    const release = s.freezeMutations(); s.acknowledgeSaved(snapshot, 'saved'); expect(s.get('a').dirty).toBe(false); expect(s.releaseSave(abandoned)).toBe(true);
    const expected = s.captureVersion('a'), replacement = s.prepareFromDisk(input('a', 'reloaded'));
    expect(s.replaceFromDisk(replacement, { expected }).accepted).toBe(true); expect(text(s)).toBe('reloaded'); expect(s.close('b').accepted).toBe(true);
    expect(s.clear().accepted).toBe(true); expect(s.dispose().accepted).toBe(true); release(); expect(s.mutationsFrozen).toBe(false);
  });
});
