import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { BufferStore, EDITOR_LIMITS } from '../../../../src/editor/buffers.ts';
import { formatXml } from '../../../../src/formatters/xml.ts';

for (const relative of ['src/editor/buffers.ts', 'src/editor/eol.ts', 'src/formatters/xml.ts']) {
  const path = new URL(`../../../../${relative}`, import.meta.url);
  console.log(`${relative} sha256=${createHash('sha256').update(readFileSync(path)).digest('hex')}`);
}

// Legitimate save/undo/edit/ACK interleaving, with a small limit for readability.
const store = new BufferStore({ ...EDITOR_LIMITS, dirtyBytes: 10 });
const open = (id: string, source: string) => store.open({ documentId: id, bytes: new TextEncoder().encode(source), baseVersion: 'b1', writable: true });
open('a', '1234'); open('b', '56789');
assert.equal(store.apply('a', { changes: { from: 4, insert: 'x' } }).accepted, true);
const saved = store.captureSave('a');
assert.equal(store.undo('a').accepted, true); // A is clean against its old disk baseline.
assert.equal(store.apply('b', { changes: { from: 5, insert: '67890' } }).accepted, true);
assert.equal(store.dirtyBytes, 10);
store.acknowledgeSaved(saved, 'b2'); // Actual disk now contains 1234x; A's 1234 is dirty.
console.log(`save ACK: dirtyBytes=${store.dirtyBytes}, limit=${store.limits.dirtyBytes}, a.dirty=${store.get('a').dirty}, b.dirty=${store.get('b').dirty}`);
assert.equal(store.dirtyBytes, 14); // Reproduces the observed quota breach.

// A quoted ordinary attribute contains text resembling xml:space; the actual
// xml:space=preserve must still protect the subtree.
const xml = `<r note="xml:space='default'" xml:space="preserve"><a/><b/></r>`;
const formatted = formatXml(xml);
console.log(`XML input=${JSON.stringify(xml)}`);
console.log(`XML output=${JSON.stringify(formatted)}`);
assert.ok(formatted.includes('\n  <a/>\n  <b/>\n'));
console.log('Observed defects reproduced; no production files modified.');
