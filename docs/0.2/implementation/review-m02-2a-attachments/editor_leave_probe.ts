import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { BufferStore } from '../../../../src/editor/buffers';
import { LeaveCoordinator } from '../../../../src/app/leave-coordinator';

const tracked = ['src/editor/buffers.ts', 'src/editor/host.ts', 'src/editor/source-viewport.ts', 'src/editor/commands.ts', 'src/app/leave-coordinator.ts'];
const fingerprints = async () => Object.fromEntries(await Promise.all(tracked.map(async file => [file, createHash('sha256').update(await readFile(file)).digest('hex')])));
const before = await fingerprints();
const encode = (text: string) => new TextEncoder().encode(text);
function setup() {
  const buffers = new BufferStore();
  const add = (id: string, text = 'original') => buffers.open({ documentId: id, bytes: encode(text), baseVersion: `base-${id}`, writable: true });
  const edit = (id: string, text: string) => buffers.apply(id, { changes: { from: 0, to: buffers.get(id).state.doc.length, insert: text } });
  add('a'); return { buffers, add, edit };
}
const cases: string[] = [];
async function check(name: string, run: () => void | Promise<void>) { await run(); cases.push(name); }
await check('nested and idempotent async freezes protect text/open/history/capture but allow final close', async () => {
  const h = setup(); h.edit('a', 'draft'); const a = h.buffers.freezeMutations(), b = h.buffers.freezeMutations();
  await Promise.resolve(); a(); a();
  assert.equal(h.buffers.mutationsFrozen, true);
  assert.equal(h.edit('a', 'lost').accepted, false); assert.equal(h.buffers.undo('a').accepted, false);
  assert.throws(() => h.add('b')); assert.throws(() => h.buffers.captureSave('a'));
  const version = h.buffers.captureVersion('a');
  assert.equal(h.buffers.close('a', { expected: version, discard: version }).accepted, true);
  b(); assert.equal(h.buffers.mutationsFrozen, false); h.add('b');
});
await check('version grants do not survive close and reopen with the same id', () => {
  const h = setup(); h.edit('a', 'draft'); const old = h.buffers.captureVersion('a');
  assert.equal(h.buffers.close('a', { discard: old }).accepted, true); h.add('a'); h.edit('a', 'new draft');
  assert.equal(h.buffers.close('a', { discard: old }).accepted, false); assert.equal(h.buffers.get('a').dirty, true);
});
await check('a commit exception leaves every staged replacement and original dirty body unadopted', () => {
  const h = setup(); h.add('b'); h.edit('a', 'A'); h.edit('b', 'B');
  const operations = ['a', 'b'].map(id => { const expected = h.buffers.captureVersion(id); return { expected, discard: expected,
    replacement: h.buffers.prepareFromDisk({ documentId: id, bytes: encode('disk'), baseVersion: 'new', writable: true }) }; });
  assert.throws(() => h.buffers.commitLifecycle(operations, () => { throw new Error('domain handoff failed'); }));
  assert.equal(h.buffers.get('a').state.doc.toString(), 'A'); assert.equal(h.buffers.get('b').state.doc.toString(), 'B');
  assert.equal(h.edit('a', 'still editable').accepted, true);
});
await check('unknown reservations block discard even after undo makes visible text clean', async () => {
  const h = setup(); h.edit('a', 'in flight'); const save = h.buffers.captureSave('a'); h.buffers.undo('a');
  let asked = 0, committed = 0;
  const leave = new LeaveCoordinator({ buffers: h.buffers, saves: { reconcile: async () => null, save: async () => ({ status: 'clean', documentId: 'a' }) },
    decide: async () => { asked++; return 'discard'; }, commit: () => { committed++; return true; } });
  assert.equal((await leave.run({ intentId: 'remove', kind: 'remove', targetDocumentIds: ['a'] })).status, 'blocked');
  assert.equal(asked, 0); assert.equal(committed, 0); assert.equal(h.buffers.hasPendingSave('a'), true); h.buffers.releaseSave(save);
});
await check('discard authorization is re-requested when a dialog waits through new input', async () => {
  const h = setup(); h.edit('a', 'shown'); let asks = 0, committed = 0;
  const leave = new LeaveCoordinator({ buffers: h.buffers, saves: { reconcile: async () => null, save: async () => ({ status: 'clean', documentId: 'a' }) },
    decide: async () => { asks++; if (asks === 1) h.edit('a', 'changed while deciding'); return asks === 1 ? 'discard' : 'cancel'; },
    commit: () => { committed++; return true; } });
  assert.equal((await leave.run({ intentId: 'remove', kind: 'remove', targetDocumentIds: ['a'] })).status, 'cancelled');
  assert.equal(asks, 2); assert.equal(committed, 0); assert.equal(h.buffers.get('a').state.doc.toString(), 'changed while deciding');
});
await check('quit re-enumerates dirty documents opened while the first dialog is pending', async () => {
  const h = setup(); h.edit('a', 'A'); const seen: string[][] = [];
  const leave = new LeaveCoordinator({ buffers: h.buffers, saves: { reconcile: async () => null, save: async () => ({ status: 'clean', documentId: 'a' }) },
    decide: async request => { seen.push(request.dirty.map(d => d.documentId)); if (seen.length === 1) { h.add('b'); h.edit('b', 'B'); return 'discard'; } return 'cancel'; },
    commit: () => { throw new Error('must not commit'); } });
  assert.equal((await leave.run({ intentId: 'quit', kind: 'quit', targetDocumentIds: [] })).status, 'cancelled');
  assert.deepEqual(seen, [['a'], ['b']]); assert.equal(h.buffers.has('a'), true); assert.equal(h.buffers.has('b'), true);
});
await check('failed reload preparation preserves dirty text and releases the rejected candidate once', async () => {
  const h = setup(); h.edit('a', 'precious'); let released = 0, committed = 0;
  const leave = new LeaveCoordinator({ buffers: h.buffers, saves: { reconcile: async () => null, save: async () => ({ status: 'clean', documentId: 'a' }) },
    decide: async () => 'discard', prepareReload: async id => ({ documentId: id, bytes: new Uint8Array([255]), baseVersion: 'bad', writable: true }),
    releasePrepared: () => { released++; }, commit: () => { committed++; return true; } });
  assert.equal((await leave.run({ intentId: 'reload', kind: 'reload', targetDocumentIds: ['a'] })).status, 'blocked');
  assert.equal(released, 1); assert.equal(committed, 0); assert.equal(h.buffers.get('a').state.doc.toString(), 'precious');
});
await check('save acknowledgement invalidates an old discard version even with unchanged current revision', () => {
  const h = setup(); h.edit('a', 'A'); const old = h.buffers.captureVersion('a'), save = h.buffers.captureSave('a');
  h.buffers.acknowledgeSaved(save, 'new-base'); assert.equal(h.buffers.matches(old), false);
  h.edit('a', 'B'); assert.equal(h.buffers.close('a', { discard: old }).accepted, false);
});
await check('application-close observers cannot reopen a dirty buffer before the all-doc lifecycle finishes', () => {
  const h = setup(); let blocked = 0;
  h.buffers.subscribe(event => { if (event.type === 'close') { try { h.add('new'); } catch { blocked++; } } });
  assert.equal(h.buffers.clear().accepted, true); assert.equal(blocked, 1); assert.deepEqual(h.buffers.list(), []);
});
await check('beforeCommit failure releases the caller freeze and preserves the granted dirty document', async () => {
  const h = setup(); h.edit('a', 'draft'); let release: (() => void) | undefined;
  const leave = new LeaveCoordinator({ buffers: h.buffers, saves: { reconcile: async () => null, save: async () => ({ status: 'clean', documentId: 'a' }) },
    decide: async () => 'discard', beforeCommit: async () => { release = h.buffers.freezeMutations(); throw new Error('session flush'); },
    onStopped: () => release?.(), commit: () => { throw new Error('must not commit'); } });
  assert.equal((await leave.run({ intentId: 'quit', kind: 'quit', targetDocumentIds: [] })).status, 'blocked');
  assert.equal(h.buffers.get('a').state.doc.toString(), 'draft'); assert.equal(h.edit('a', 'still here').accepted, true);
});
const after = await fingerprints(); assert.deepEqual(after, before, 'reviewed sources changed during probe');
console.log(JSON.stringify({ before, after, stable: true, passed: cases.length, cases }, null, 2));
