import type { ChangeSet, Text } from '@codemirror/state';

export type Eol = '\n' | '\r\n' | '\r';
export interface EolPatch { index: number; remove: number; insert: readonly Eol[] }
export interface DecodedText { text: string; bom: boolean; eols: readonly Eol[]; dominant: Eol }
const encoder = new TextEncoder();
export const utf8Size = (text: string): number => encoder.encode(text).length;

export function validText(text: string): boolean {
  return !text.includes('\0') && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(text);
}

export function decodeUtf8(bytes: Uint8Array): DecodedText {
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bom ? bytes.subarray(3) : bytes);
  // A fatal UTF-8 decoder rejects surrogate encodings. Only editor input
  // needs validText's extra scan for unpaired UTF-16 code units.
  if (raw.includes('\0')) throw new Error('INVALID_TEXT');
  const eols: Eol[] = [];
  const text = raw.replace(/\r\n|\r|\n/g, eol => { eols.push(eol as Eol); return '\n'; });
  const counts = new Map<Eol, number>([['\n', 0], ['\r\n', 0], ['\r', 0]]);
  for (const eol of eols) counts.set(eol, counts.get(eol)! + 1);
  const ranked = [...counts].sort((a, b) => b[1] - a[1]);
  return { text, bom, eols, dominant: ranked[0][1] > ranked[1][1] ? ranked[0][0] : '\n' };
}

export function patchEols(eols: readonly Eol[], patches: readonly EolPatch[]): readonly Eol[] {
  const result = [...eols];
  // Positions are relative to the original map, so apply from the end.
  for (const patch of [...patches].reverse()) {
    result.splice(patch.index, patch.remove, ...patch.insert);
  }
  return result;
}

export function changeMetadata(changes: ChangeSet, oldDoc: Text, newDoc: Text, eols: readonly Eol[], dominant: Eol) {
  const forward: EolPatch[] = [], backward: EolPatch[] = [];
  let byteDelta = 0, textCost = 0;
  changes.iterChanges((fromA, toA, fromB, _toB, inserted) => {
    for (const offset of [fromA, toA]) {
      const around = oldDoc.sliceString(Math.max(0, offset - 1), Math.min(oldDoc.length, offset + 1));
      if (around.length === 2 && /[\uD800-\uDBFF]/.test(around[0]) && /[\uDC00-\uDFFF]/.test(around[1])) throw new Error('INVALID_TEXT');
    }
    const removed = oldDoc.sliceString(fromA, toA);
    const added = inserted.toString();
    if (!validText(added) || added.includes('\r') || !validText(removed)) throw new Error('INVALID_TEXT');
    const index = oldDoc.lineAt(fromA).number - 1;
    const count = (removed.match(/\n/g) ?? []).length;
    const original = eols.slice(index, index + count);
    const replacement = Array<Eol>(inserted.lines - 1).fill(dominant);
    forward.push({ index, remove: count, insert: replacement });
    backward.push({ index: newDoc.lineAt(fromB).number - 1, remove: replacement.length, insert: original });
    const oldBytes = utf8Size(removed), newBytes = utf8Size(added);
    byteDelta += newBytes - oldBytes + replacement.filter(e => e === '\r\n').length - original.filter(e => e === '\r\n').length;
    textCost += oldBytes + newBytes + original.length * 2 + replacement.length * 2 + 128;
  });
  return { forward, backward, byteDelta, textCost };
}

export function encodeDocument(doc: Text, eols: readonly Eol[], bom: boolean): Uint8Array {
  if (doc.lines - 1 !== eols.length) throw new Error('EOL_MAP_MISMATCH');
  const chunks = [bom ? '\uFEFF' : ''];
  let line = 0;
  for (const chunk of doc.iter()) {
    chunks.push(chunk === '\n' ? eols[line++] : chunk);
  }
  return encoder.encode(chunks.join(''));
}
