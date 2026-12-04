import { expect, test } from 'vitest';
import { WatchOrder, probeNeedsCandidate } from '../../src/contracts/watch-order';
import type { SetActiveWatchRequest } from '../../src/contracts/v03';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const a = { documentId: 'a'.repeat(64), registrationId: id(1), activationEpoch: 1 };
const b = { documentId: 'b'.repeat(64), registrationId: id(2), activationEpoch: 2 };
const setA: SetActiveWatchRequest = { operationId: id(3), activationEpoch: 1, binding: a, expected: null };
const setB: SetActiveWatchRequest = { operationId: id(4), activationEpoch: 2, binding: b, expected: null };
const stopA: SetActiveWatchRequest = { operationId: id(5), activationEpoch: 1, binding: null, expected: { ...a, watchId: id(11) } };
test('all arrival permutations of set A / set B / stale stop A leave B as the sole effective watch', () => {
  const requests = [setA,setB,stopA];
  for (const order of [[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]]) {
    const actor = new WatchOrder(); for (const i of order) actor.apply(requests[i], id(11+i));
    expect(actor.state.snapshot?.binding.documentId).toBe(b.documentId); expect(actor.state.activationEpoch).toBe(2);
  }
});
test('A → B → A uses epoch 3; exact stop and lost-ACK retries cannot stop a newer watch', () => {
  const actor = new WatchOrder(); actor.apply(setA,id(11)); const ack = actor.apply(setB,id(12));
  expect(actor.apply(setB,id(999))).toEqual(ack);
  actor.apply({ ...setA, operationId: id(6), activationEpoch: 3, binding: { ...a, activationEpoch: 3 } },id(13));
  expect(actor.apply({ ...stopA, operationId: id(7), activationEpoch: 4 },id(14)).status).toBe('stale');
  expect(actor.state.snapshot?.binding.activationEpoch).toBe(3);
});
test('dirty observation followed by release compares against displayed baseline, never last probe; explicit load can force a new candidate', () => {
  const displayed = id(1), observed = id(2);
  expect(probeNeedsCandidate(displayed,observed,false)).toBe(true);
  // Observing and releasing a dirty candidate does not change displayedDiskRevision.
  expect(probeNeedsCandidate(displayed,observed,true)).toBe(true);
  expect(probeNeedsCandidate(observed,observed,false)).toBe(false);
  expect(probeNeedsCandidate(observed,observed,true)).toBe(true);
});

test('RV011: reordered binding and request keys retry the original set receipt without replacing the watch', () => {
  const actor = new WatchOrder(); const first = actor.apply(setA,id(11));
  const reordered: SetActiveWatchRequest = {
    expected: null,
    binding: { activationEpoch: a.activationEpoch, registrationId: a.registrationId, documentId: a.documentId },
    activationEpoch: setA.activationEpoch,
    operationId: setA.operationId,
  };
  expect(actor.apply(reordered,id(999))).toEqual(first);
  expect(actor.state).toEqual(first.control);
});
test('RV011: reordered stop expected keys return the old receipt after a newer watch is active', () => {
  const actor = new WatchOrder(); actor.apply(setA,id(11));
  const stop: SetActiveWatchRequest = { ...stopA, activationEpoch: 2 };
  const first = actor.apply(stop,id(12));
  actor.apply({ ...setB, operationId: id(20), activationEpoch: 3, binding: { ...b, activationEpoch: 3 } },id(13));
  const current = structuredClone(actor.state);
  const reordered: SetActiveWatchRequest = {
    expected: { watchId: id(11), activationEpoch: a.activationEpoch, registrationId: a.registrationId, documentId: a.documentId },
    binding: null, activationEpoch: 2, operationId: stop.operationId,
  };
  expect(actor.apply(reordered,id(999))).toEqual(first);
  expect(actor.state).toEqual(current);
});
test.each([
  { documentId: 'c'.repeat(64) },
  { registrationId: id(99) },
  { activationEpoch: 2 },
])('RV011: a real binding change %j rejects operationId reuse without changing state', change => {
  const actor = new WatchOrder(); const first = actor.apply(setA,id(11));
  expect(() => actor.apply({ ...setA, binding: { ...a, ...change } },id(999))).toThrow('OPERATION_REUSED');
  expect(actor.state).toEqual(first.control);
  expect(actor.apply(setA,id(999))).toEqual(first);
});
test.each([
  { watchId: id(99) },
  { registrationId: id(99) },
  { activationEpoch: 2 },
])('RV011: a real expected-handle change %j rejects operationId reuse', change => {
  const actor = new WatchOrder(); actor.apply(setA,id(11));
  const stop: SetActiveWatchRequest = { ...stopA, activationEpoch: 2 };
  const first = actor.apply(stop,id(12));
  expect(() => actor.apply({ ...stop, expected: { ...stop.expected!, ...change } },id(999))).toThrow('OPERATION_REUSED');
  expect(actor.state).toEqual(first.control);
});
test.each([
  { activationEpoch: '1' },
  { activationEpoch: 2 },
  { binding: null },
  { expected: { ...a, watchId: id(11) } },
  { extra: true },
])('RV011: changed JSON types, fields or root values %j are distinct requests', change => {
  const actor = new WatchOrder(); const first = actor.apply(setA,id(11));
  const changed = { ...setA, ...change } as unknown as SetActiveWatchRequest;
  expect(() => actor.apply(changed,id(999))).toThrow('OPERATION_REUSED');
  expect(actor.state).toEqual(first.control);
});
