import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { BufferStore, EDITOR_LIMITS } from '../../../../src/editor/buffers.ts';
import { formatXml } from '../../../../src/formatters/xml.ts';
import { createTextNativeClient, type TextInvoke } from '../../../../src/native/text-client.ts';

const paths = ['src/editor/buffers.ts', 'src/editor/eol.ts', 'src/formatters/xml.ts', 'src/native/text-client.ts', 'tests/editor/buffers.test.ts', 'tests/formatters/formatters.test.ts', 'tests/editor/fixture.ts'];
const before = new Map(paths.map(path => [path, readFileSync(new URL(`../../../../${path}`, import.meta.url))]));
for (const [path, bytes] of before) console.log(`${path} sha256=${createHash('sha256').update(bytes).digest('hex')}`);
const encoder = new TextEncoder();
const open = (store: BufferStore, id: string, text: string) => store.open({ documentId: id, bytes: encoder.encode(text), writable: true, baseVersion: 'b1' });

// The original AC35/40 interleaving must reject B before altering its text or
// history. A's successful native ACK must still be accepted, retaining A's undo.
{
  const store = new BufferStore({ ...EDITOR_LIMITS, dirtyBytes: 10 });
  open(store, 'a', '1234'); open(store, 'b', '56789');
  assert.equal(store.apply('a', { changes: { from: 4, insert: 'x' } }).accepted, true);
  const snapshot = store.captureSave('a');
  assert.equal(store.undo('a').accepted, true);
  assert.equal(store.get('a').dirty, false);
  assert.equal(store.dirtyBytes, 0); assert.equal(store.dirtyBudgetBytes, 4);
  const bState = store.get('b').state;
  assert.deepEqual(store.apply('b', { changes: { from: 5, insert: '67890' } }), { accepted: false, reason: 'DIRTY_LIMIT' });
  assert.equal(store.get('b').state, bState);
  assert.equal(store.undo('b').accepted, false);
  assert.equal(store.releaseClean('a'), false);
  store.acknowledgeSaved(snapshot, 'b2');
  assert.equal(store.get('a').state.doc.toString(), '1234');
  assert.equal(store.get('a').baseVersion, 'b2'); assert.equal(store.get('a').dirty, true);
  assert.equal(store.dirtyBytes, 4); assert.equal(store.dirtyBudgetBytes, 4);
  assert.equal(store.releaseSave(snapshot), false);
  assert.equal(store.redo('a').accepted, true); assert.equal(store.get('a').dirty, false);
  console.log('RV02-M0-003 original sample: overflow rejected atomically, ACK accepted, undo/redo preserved.');
}

// Use the full remaining balance: the fix must allow useful concurrent edits.
{
  const store = new BufferStore({ ...EDITOR_LIMITS, dirtyBytes: 10 });
  open(store, 'a', '1234'); open(store, 'b', '56789');
  store.apply('a', { changes: { from: 4, insert: 'x' } }); const snapshot = store.captureSave('a'); store.undo('a');
  assert.equal(store.apply('b', { changes: { from: 5, insert: 'x' } }).accepted, true);
  assert.equal(store.dirtyBudgetBytes, 10);
  store.acknowledgeSaved(snapshot, 'b2');
  assert.equal(store.dirtyBytes, 10); assert.equal(store.dirtyBudgetBytes, 10);
  assert.equal(store.get('a').state.doc.toString(), '1234');
  assert.equal(store.get('b').state.doc.toString(), '56789x');
  console.log('RV02-M0-003 boundary sample: both accepted bodies retained at exactly 10 bytes.');
}

// An observation/confirmed non-commit releases its own reservation only.
{
  const store = new BufferStore({ ...EDITOR_LIMITS, dirtyBytes: 10 });
  open(store, 'a', '\uFEFFa\r\nb');
  const observation = store.captureSave('a');
  assert.deepEqual(observation.bytes, encoder.encode('\uFEFFa\r\nb'));
  assert.equal(store.releaseSave(observation), true); assert.equal(store.releaseSave(observation), false);
  assert.equal(store.dirtyBudgetBytes, 0);
  store.apply('a', { changes: { from: 3, insert: 'x' } });
  const first = store.captureSave('a'), second = store.captureSave('a');
  store.undo('a');
  const reserved = store.dirtyBudgetBytes;
  assert.equal(reserved, 7); assert.equal(store.releaseClean('a'), false);
  store.releaseSave(first); assert.equal(store.dirtyBudgetBytes, reserved);
  store.releaseSave(second); assert.equal(store.dirtyBudgetBytes, 0);
  assert.throws(() => store.acknowledgeSaved(second, 'b2'), /INVALID_SAVE_ACK/);
  assert.equal(store.releaseClean('a'), true);
  console.log('RV02-M0-003 release lifecycle: byte observation, independent captures and clean eviction verified.');
}

for (const ackDuringComposition of [true, false]) {
  const store = new BufferStore({ ...EDITOR_LIMITS, dirtyBytes: 6 });
  open(store, 'a', 'a');
  store.apply('a', { changes: { from: 1, insert: 'b' } });
  const snapshot = store.captureSave('a');
  store.beginComposition('a');
  assert.equal(store.apply('a', { changes: { from: 2, insert: '中' } }).accepted, true);
  if (ackDuringComposition) store.acknowledgeSaved(snapshot, 'b2');
  assert.equal(store.endComposition('a').accepted, true);
  if (!ackDuringComposition) store.acknowledgeSaved(snapshot, 'b2');
  assert.equal(store.get('a').state.doc.toString(), 'ab中');
  assert.equal(store.dirtyBytes, 5); assert.equal(store.dirtyBudgetBytes, 5);
  assert.equal(store.undo('a').accepted, true); assert.equal(store.get('a').state.doc.toString(), 'ab');
  assert.equal(store.get('a').dirty, false);
  console.log(`RV02-M0-003 in-quota composition retained, ACK during composition=${ackDuringComposition}.`);
}

{
  const store = new BufferStore({ ...EDITOR_LIMITS, dirtyBytes: 10 });
  open(store, 'a', '1234');
  store.apply('a', { changes: { from: 4, insert: 'x' } }); const snapshot = store.captureSave('a');
  assert.equal(store.apply('a', { changes: { from: 5, insert: 'y' } }).accepted, true);
  store.acknowledgeSaved(snapshot, 'b2');
  assert.equal(store.get('a').state.doc.toString(), '1234xy'); assert.equal(store.get('a').dirty, true);
  assert.equal(store.dirtyBytes, 6); assert.equal(store.dirtyBudgetBytes, 6);
  console.log('RV02-M0-003 typing during save preserved and remains dirty after captured ACK.');
}

{
  const store = new BufferStore({ ...EDITOR_LIMITS, dirtyBytes: 10 });
  open(store, 'a', '1234'); open(store, 'b', '56789');
  store.apply('a', { changes: { from: 4, insert: 'x' } }); const snapshot = store.captureSave('a'); store.undo('a');
  const client = createTextNativeClient((async () => ({ status: 'unknown', documentId: 'a', saveOperationId: 'op' })) as TextInvoke);
  const result = await client.querySave({ documentId: 'a', registrationId: 'owner' }, 'op');
  assert.equal(result.status, 'unknown'); // No confirmed non-commit: intentionally retain the capture.
  assert.equal(store.dirtyBytes, 0); assert.equal(store.dirtyBudgetBytes, 4); assert.equal(store.releaseClean('a'), false);
  assert.deepEqual(store.apply('b', { changes: { from: 5, insert: '67890' } }), { accepted: false, reason: 'DIRTY_LIMIT' });
  store.acknowledgeSaved(snapshot, 'b2'); // A later confirmed result still advances this retained capture.
  assert.equal(store.get('a').state.doc.toString(), '1234'); assert.equal(store.get('a').dirty, true);
  console.log('RV02-M0-003 unknown result retains reservation and accepts later confirmed ACK (caller contract).');
}

for (const xml of [
  `<r note="xml:space='default'" xml:space="preserve"><a/><b/></r>`,
  `<r note='xml:space="default" >' xml:space='preserve'><a/><b/></r>`,
  `<r note="xml:space='default'" xml:space="pre&#x73;erve"><a/><b/></r>`,
  `<r xml:space="preserve">\r\n<child note="xml:space='default'"><a/><b/></child>\t</r>`,
]) {
  const output = formatXml(xml);
  assert.equal(output, xml + '\n');
  assert.equal(formatXml(output), output);
  console.log(`RV02-M0-002 protected XML preserved: ${JSON.stringify(output)}`);
}

// A real xml:space attribute may reset preservation; similarly named attributes
// in another namespace may not prevent ordinary element formatting.
const otherNamespace = `<r xmlns:p="urn:review" p:space="preserve"><a/><b/></r>`;
assert.ok(formatXml(otherNamespace).includes('\n  <a/>\n  <b/>\n'));
const reset = `<r xml:space="preserve"><child xml:space="default"><a/><b/></child></r>`;
const resetOutput = formatXml(reset);
assert.ok(resetOutput.includes('<child xml:space="default">\n'));
assert.equal(formatXml(resetOutput), resetOutput);

for (const [path, bytes] of before) assert.deepEqual(readFileSync(new URL(`../../../../${path}`, import.meta.url)), bytes, `Source changed: ${path}`);
console.log('Independent frontend recheck passed; all source fingerprints unchanged.');
