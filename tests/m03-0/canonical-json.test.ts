import { expect, test } from 'vitest';
import { canonicalJsonFingerprint } from '../../src/contracts/canonical-json';
test('RV011: canonical identity normalizes nested object order inside objects and arrays without mutating input', () => {
  const original = { z: [{ b: 2, a: '1' }, null, true], a: { y: false, x: 1 } };
  const snapshot = structuredClone(original);
  const reordered = { a: { x: 1, y: false }, z: [{ a: '1', b: 2 }, null, true] };
  expect(canonicalJsonFingerprint(original)).toBe(canonicalJsonFingerprint(reordered));
  expect(original).toEqual(snapshot);
});
test.each([
  [1, '1'], [true, 'true'], [null, 'null'], [{}, { a: null }],
  [{ a: 1 }, { a: 2 }], [{ a: 1 }, { a: '1' }], [{ a: 1 }, { b: 1 }],
  [[1,2], [2,1]], [{ a: 1 }, [['a',1]]],
])('RV011: JSON types, field sets, values and array order stay distinct (%j / %j)', (a,b) => {
  expect(canonicalJsonFingerprint(a)).not.toBe(canonicalJsonFingerprint(b));
});
test.each([
  ['undefined', undefined], ['NaN', NaN], ['Infinity', Infinity], ['undefined field', { a: undefined }],
  ['undefined array item', [undefined]], ['sparse array', new Array(1)], ['Date', new Date(0)], ['BigInt', 1n],
])('RV011: non-JSON %s is rejected rather than silently collapsed', (_label, value) => {
  expect(() => canonicalJsonFingerprint(value)).toThrow('IPC_PAYLOAD_INVALID');
});
test('RV011: cyclic input returns a controlled rejection', () => {
  const cyclic: { self?: unknown } = {}; cyclic.self = cyclic;
  expect(() => canonicalJsonFingerprint(cyclic)).toThrow('IPC_PAYLOAD_INVALID');
});
