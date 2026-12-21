import { afterEach, expect, test, vi } from 'vitest';
import { PreviewHistoryCoordinator } from '../../src/app/preview-history-coordinator';
import { DocumentStore, documentEntry } from '../../src/app/document-store';
import { SessionCoordinator } from '../../src/session/coordinator';
import { restoreDocumentState, sessionContent } from '../../src/session/snapshot';
import { parseSessionSnapshot, type SessionSnapshot } from '../../src/session/schema';
import type { RegisteredDocument } from '../../src/domain/document';
import type { PreviewEvent, PreviewHistoryClient } from '../../src/native/preview-history-client';
const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;
const doc = (n: number): RegisteredDocument => ({ id: String(n).padStart(64, '0'), registrationId: id(n + 100), fileRef: id(n + 200), kind: 'markdown', language: null, displayName: `${n}.md`, displayPath: `/fake/${n}.md` });
afterEach(() => vi.useRealTimers());
function harness(store = new DocumentStore(), initialRevision = 0) {
  const events: PreviewEvent[] = [], writes: SessionSnapshot[] = [], errors: unknown[] = [];
  let failSave = false, failAck = false, active = true;
  const native: PreviewHistoryClient = {
    next: vi.fn(async () => events[0] ?? null),
    claim: vi.fn(async event => doc(Number(event.slice(-12)))),
    ack: vi.fn(async event => {
      expect(writes.at(-1)?.previewReceipts).toContain(event);
      if (failAck) throw new Error('ack offline');
      const index = events.findIndex(item => item.eventId === event); if (index >= 0) events.splice(index, 1);
    }),
  };
  const session = new SessionCoordinator({ initialRevision, writer: { async save(snapshot) {
    if (failSave) throw new Error('disk full'); writes.push(snapshot); return { committedRevision: snapshot.revision };
  } } });
  const coordinator = new PreviewHistoryCoordinator({ native, store, session, enqueue: operation => operation(), canRun: () => active, onError: e => errors.push(e) });
  return { coordinator, native, store, session, events, writes, errors, failSave: () => { failSave = true; }, recoverSave: () => { failSave = false; }, failAck: () => { failAck = true; }, pause: () => { active = false; } };
}
test('running app polls automatically, adds a new entry without changing current position, owner, group or view', async () => {
  vi.useFakeTimers(); const h = harness();
  h.store.dispatch({ type: 'REGISTER_BATCH', batch: { successes: [{ document: doc(1), inputIndex: 0 }], failures: [] }, at: 1 });
  h.store.dispatch({ type: 'TOGGLE_PIN', documentId: doc(1).id, at: 2 });
  const before = h.store.getSnapshot(), entry = documentEntry(before, doc(1).id);
  h.coordinator.start(); await vi.advanceTimersByTimeAsync(1);
  h.events.push({ eventId: id(2), documentId: doc(2).id });
  await vi.advanceTimersByTimeAsync(2000);
  const after = h.store.getSnapshot();
  expect(after.documents).toHaveLength(2); expect(documentEntry(after, doc(1).id)).toBe(entry);
  expect(after.activeDocumentId).toBe(before.activeDocumentId); expect(after.generation).toBe(before.generation);
  expect(after.pending).toBe(before.pending); expect(after.order.pinnedIds).toEqual(before.order.pinnedIds);
  expect(h.writes.at(-1)?.documents).toHaveLength(2); expect(h.events).toEqual([]); expect(h.errors).toEqual([]);
  h.coordinator.dispose(); await vi.advanceTimersByTimeAsync(10000); expect(vi.getTimerCount()).toBe(0);
});
test('closed app records join restored list at next startup; empty list gets a legal selection', async () => {
  const h = harness(); h.events.push({ eventId: id(1), documentId: doc(1).id });
  await h.coordinator.drain(); h.coordinator.dispose();
  expect(h.writes.at(-1)?.activeDocumentId).toBe(doc(1).id);
  const saved = h.writes.at(-1)!;
  expect(restoreDocumentState(saved, [{ ...doc(1) }]).documents).toHaveLength(1);
});
test('new previews append in receipt order without promoting an existing file', async () => {
  const h = harness();
  h.store.dispatch({ type: 'REGISTER_BATCH', at: 1, batch: { failures: [],
    successes: [doc(1), doc(2)].map((document, inputIndex) => ({ document, inputIndex })) } });
  h.events.push(...[3, 4, 2].map(n => ({ eventId: id(n), documentId: doc(n).id })));
  await h.coordinator.drain();
  expect(h.store.getSnapshot().order.readingIds).toEqual([1, 2, 3, 4].map(n => doc(n).id));
  expect(h.store.getSnapshot().activeDocumentId).toBe(doc(2).id);
  h.coordinator.dispose();
});
test('previewing an existing dirty/history-owning document never invokes native registration or replaces its entry', async () => {
  const h = harness(); h.store.dispatch({ type: 'REGISTER_BATCH', batch: { successes: [{ document: doc(1), inputIndex: 0 }], failures: [] }, at: 1 });
  const before = h.store.getSnapshot(); h.events.push({ eventId: id(1), documentId: doc(1).id });
  await h.coordinator.drain(); h.coordinator.dispose();
  expect(h.native.claim).not.toHaveBeenCalled(); expect(h.store.getSnapshot().documents).toBe(before.documents);
  expect(h.store.getSnapshot().order).toBe(before.order); expect(h.store.getSnapshot().generation).toBe(before.generation);
});
test('failed session persistence never ACKs; retry flushes same receipt', async () => {
  const h = harness(); h.events.push({ eventId: id(1), documentId: doc(1).id }); h.failSave();
  await h.coordinator.drain(); expect(h.native.ack).not.toHaveBeenCalled(); expect(h.events).toHaveLength(1);
  h.recoverSave(); await h.coordinator.drain(); h.coordinator.dispose();
  expect(h.events).toEqual([]); expect(h.native.claim).toHaveBeenCalledTimes(1);
});
test('crash after commit before ACK, then user close, cannot resurrect the entry on replay', async () => {
  const h = harness(); h.failAck(); h.events.push({ eventId: id(1), documentId: doc(1).id });
  await h.coordinator.drain(); h.store.dispatch({ type: 'CLOSE', documentId: doc(1).id, at: 2 });
  h.session.update(sessionContent(h.store.getSnapshot())); await h.session.flush(); h.coordinator.dispose();
  const snapshot = h.writes.at(-1)!, next = harness(new DocumentStore(restoreDocumentState(snapshot, [])), snapshot.revision);
  next.events.push({ eventId: id(1), documentId: doc(1).id }); await next.coordinator.drain(); next.coordinator.dispose();
  expect(next.store.getSnapshot().documents).toHaveLength(0); expect(next.native.claim).not.toHaveBeenCalled(); expect(next.events).toEqual([]);
});
test('missing/replaced document is consumed without registration or creating a stale row', async () => {
  const h = harness(); h.events.push({ eventId: id(1), documentId: null }); await h.coordinator.drain(); h.coordinator.dispose();
  expect(h.native.claim).not.toHaveBeenCalled(); expect(h.store.getSnapshot().documents).toEqual([]); expect(h.events).toEqual([]);
});
test('close/pause before drain leaves the event untouched', async () => {
  const h = harness(); h.events.push({ eventId: id(1), documentId: doc(1).id }); h.pause();
  await h.coordinator.drain(); h.coordinator.dispose(); expect(h.native.next).not.toHaveBeenCalled(); expect(h.events).toHaveLength(1);
});
test('poll coalesces concurrent drains and respects a 16-event work bound', async () => {
  const h = harness(); for (let n = 1; n <= 20; n++) h.events.push({ eventId: id(n), documentId: doc(n).id });
  const running = h.coordinator.drain(); expect(h.coordinator.drain()).toBe(running); await running;
  expect(h.events).toHaveLength(4); h.coordinator.dispose();
});
test('receipt schema remains backward compatible and rejects duplicates, forged tokens and unbounded sets', () => {
  const base = { ...sessionContent(new DocumentStore().getSnapshot()), revision: 0 };
  expect(parseSessionSnapshot(base).previewReceipts).toBeUndefined();
  expect(parseSessionSnapshot({ ...base, previewReceipts: [id(1)] }).previewReceipts).toEqual([id(1)]);
  for (const previewReceipts of [[id(1), id(1)], ['../../session.json'], Array.from({ length: 129 }, (_, n) => id(n))]) expect(() => parseSessionSnapshot({ ...base, previewReceipts })).toThrow();
});
test('close during native claim releases only the unadopted owner and leaves durable input pending', async () => {
  const h = harness(); h.events.push({ eventId: id(1), documentId: doc(1).id });
  const released: RegisteredDocument[] = [];
  let current = true;
  h.native.claim = async () => { current = false; return doc(1); };
  const currentConsumer = new PreviewHistoryCoordinator({ native: h.native, store: h.store, session: h.session,
    enqueue: operation => operation(), canRun: () => current, onError: e => h.errors.push(e), releaseUnadopted: async document => { released.push(document); } });
  await currentConsumer.drain(); currentConsumer.dispose(); h.coordinator.dispose();
  expect(released).toEqual([doc(1)]); expect(h.store.getSnapshot().documents).toEqual([]); expect(h.events).toHaveLength(1); expect(h.native.ack).not.toHaveBeenCalled();
});
test('dispose during an ACK cannot publish a late Store/UI update', async () => {
  const h = harness(); h.events.push({ eventId: id(1), documentId: doc(1).id });
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const ack = h.native.ack; h.native.ack = vi.fn(async event => { await waiting; await ack(event); });
  const actions: string[] = []; h.store.subscribe((_state, action) => actions.push(action.type));
  const running = h.coordinator.drain(); await vi.waitFor(() => expect(h.native.ack).toHaveBeenCalled());
  h.coordinator.dispose(); const count = actions.length; release(); await running;
  expect(actions).toHaveLength(count);
  expect(h.store.getSnapshot().previewReceipts).toEqual([id(1)]);
});
