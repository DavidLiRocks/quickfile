import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { SystemOpenCoordinator } from '../../../../src/app/system-open-coordinator';
import type { OpenEventEnvelope } from '../../../../src/native/desktop-client';
const file = 'src/app/system-open-coordinator.ts';
const fingerprint = async () => createHash('sha256').update(await readFile(file)).digest('hex');
const before = await fingerprint(), cases: string[] = [];
const event = (n: number): OpenEventEnvelope => ({ eventId: `e-${n}`, sequence: n, origin: 'system', batch: {
  successes: [{ inputIndex: 0, document: { id: `d-${n}`, fileRef: `f-${n}`, registrationId: `r-${n}`,
    displayName: `${n}.txt`, displayPath: `/synthetic/${n}.txt`, kind: 'text', language: null } }], failures: [] } });
const ticks = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
async function bounded(task: Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout>;
  try { await Promise.race([task, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('recheck deadline')), 1_000); })]); }
  finally { clearTimeout(timer!); }
}
function setup() {
  let events = [event(1), event(2)], wake = () => {}, lists = 0, accepts = 0;
  const adopted: string[] = [], acks: { id: string; accepted: boolean }[] = [], errors: unknown[] = [];
  let list: () => Promise<{ events: OpenEventEnvelope[]; failures: string[] }> = async () => ({ events: [...events], failures: [] });
  let ack = async (id: string) => { events = events.filter(item => item.eventId !== id); };
  let accept = async (id: string) => { adopted.push(id); };
  const coordinator = new SystemOpenCoordinator({ client: {
    onOpenAvailable: async handler => { wake = handler; return () => {}; },
    listPendingOpenEvents: async () => { lists++; return list(); },
    ackOpenEvent: async (id, accepted) => { acks.push({ id, accepted }); await ack(id); },
  }, restored: Promise.resolve(), captureNavigationIntent: () => 1, isNavigationCurrent: () => true,
    listTimeoutMs: 12, ackTimeoutMs: 12,
    acceptBatch: async batch => { accepts++; await accept(batch.successes[0].document.id); return { status: 'accepted', ownership: 'caller' }; },
    onError: failure => errors.push(failure),
  });
  return { coordinator, adopted, acks, errors, wake: () => wake(),
    pending: () => events.map(item => item.eventId), counts: () => ({ lists, accepts }),
    list: (next: typeof list) => { list = next; }, ack: (next: typeof ack) => { ack = next; }, accept: (next: typeof accept) => { accept = next; },
    remove: (id: string) => { events = events.filter(item => item.eventId !== id); },
  };
}
async function check(name: string, run: () => Promise<void>) { await run(); cases.push(name); }
await check('applied ACK with no reply recovers without another wake and accepts FIFO once', async () => {
  const h = setup(); h.ack(async id => { h.remove(id); if (id === 'e-1') await new Promise<void>(() => {}); });
  await bounded(h.coordinator.start()); assert.deepEqual(h.adopted, ['d-1', 'd-2']); assert.deepEqual(h.pending(), []);
  assert.equal(h.acks.every(item => item.accepted), true); h.coordinator.dispose();
});
await check('unapplied ACK has bounded attempts, preserves receipt, and manual drain retries only ACK', async () => {
  const h = setup(); h.ack(() => new Promise<void>(() => {})); await bounded(h.coordinator.start());
  assert.deepEqual(h.adopted, ['d-1']); assert.deepEqual(h.pending(), ['e-1', 'e-2']); assert.equal(h.acks.length, 2);
  h.ack(async id => h.remove(id)); await bounded(h.coordinator.drain());
  assert.deepEqual(h.adopted, ['d-1', 'd-2']); assert.deepEqual(h.pending(), []); h.coordinator.dispose();
});
await check('a suspended list returns control and can be retried', async () => {
  const h = setup(); h.list(() => new Promise(() => {})); await bounded(h.coordinator.start());
  assert.equal(h.counts().accepts, 0); assert.equal(h.errors.length, 1);
  h.list(async () => ({ events: [event(1), event(2)].filter(item => h.pending().includes(item.eventId)), failures: [] }));
  await bounded(h.coordinator.drain()); assert.deepEqual(h.adopted, ['d-1', 'd-2']); h.coordinator.dispose();
});
await check('pause cancels only the native wait; resume uses the owned receipt without duplicate accept', async () => {
  const h = setup(); h.ack(() => new Promise<void>(() => {})); const started = h.coordinator.start(); await ticks();
  assert.deepEqual(h.adopted, ['d-1']); h.coordinator.pause(); await bounded(started);
  h.ack(async id => h.remove(id)); await bounded(h.coordinator.resume());
  assert.deepEqual(h.adopted, ['d-1', 'd-2']); assert.deepEqual(h.pending(), []); h.coordinator.dispose();
});
await check('dispose terminates native waiting and cannot accept later envelopes', async () => {
  const h = setup(); h.ack(() => new Promise<void>(() => {})); const started = h.coordinator.start(); await ticks();
  h.coordinator.dispose(); await bounded(started); await bounded(h.coordinator.drain());
  assert.deepEqual(h.adopted, ['d-1']); assert.deepEqual(h.pending(), ['e-1', 'e-2']);
});
await check('a late native ACK can release a retry without replaying caller adoption', async () => {
  const h = setup(); let finish!: () => void;
  h.ack(id => id === 'e-1' ? new Promise<void>(resolve => { finish = () => { h.remove(id); resolve(); }; }) : Promise.resolve().then(() => h.remove(id)));
  const task = h.coordinator.start(); await ticks(); finish(); await bounded(task);
  assert.deepEqual(h.adopted, ['d-1', 'd-2']); assert.deepEqual(h.pending(), []); h.coordinator.dispose();
});
await check('caller-controlled adoption is not given an unrelated native timeout', async () => {
  const h = setup(); let finish!: () => void; h.accept(id => new Promise(resolve => { finish = () => { h.adopted.push(id); resolve(); }; }));
  const task = h.coordinator.start(); await ticks(); await new Promise(resolve => setTimeout(resolve, 35));
  assert.equal(h.errors.length, 0); assert.equal(h.acks.length, 0);
  h.accept(async id => { h.adopted.push(id); }); finish(); await bounded(task);
  assert.deepEqual(h.adopted, ['d-1', 'd-2']); h.coordinator.dispose();
});
const after = await fingerprint(); assert.equal(after, before);
console.log(JSON.stringify({ before, after, stable: true, passed: cases.length, cases }, null, 2));
