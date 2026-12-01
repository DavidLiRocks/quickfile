import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { SystemOpenCoordinator } from '../../../../src/app/system-open-coordinator';
import type { OpenEventEnvelope } from '../../../../src/native/desktop-client';
const file = 'src/app/system-open-coordinator.ts';
const fingerprint = async () => createHash('sha256').update(await readFile(file)).digest('hex');
const before = await fingerprint();
const event = (n: number): OpenEventEnvelope => ({ eventId: `e-${n}`, sequence: n, origin: 'system', batch: {
  successes: [{ inputIndex: 0, document: { id: `d-${n}`, fileRef: `f-${n}`, registrationId: `r-${n}`,
    displayName: `${n}.txt`, displayPath: `/synthetic/${n}.txt`, kind: 'text', language: null } }], failures: [] } });
let events = [event(1), event(2)], wake = () => {}, listed = 0, acked = 0, settled = false;
const adopted: string[] = [], errors: unknown[] = [];
const coordinator = new SystemOpenCoordinator({
  client: {
    onOpenAvailable: async handler => { wake = handler; return () => {}; },
    listPendingOpenEvents: async () => { listed++; return { events: [...events], failures: [] }; },
    ackOpenEvent: async id => { acked++; events = events.filter(event => event.eventId !== id); return new Promise<void>(() => {}); },
  }, restored: Promise.resolve(), captureNavigationIntent: () => 1, isNavigationCurrent: () => true,
  acceptBatch: async (batch) => { adopted.push(batch.successes[0].document.id); return { status: 'accepted', ownership: 'caller' }; },
  onError: failure => errors.push(failure),
});
void coordinator.start().then(() => { settled = true; });
for (let i = 0; i < 40; i++) await Promise.resolve();
events.push(event(3)); wake();
for (let i = 0; i < 40; i++) await Promise.resolve();
// The controlled acknowledgement never resolves, although the native side applied it.
assert.deepEqual(adopted, ['d-1']); assert.equal(listed, 1); assert.equal(acked, 1); assert.equal(settled, false);
coordinator.pause(); const resuming = coordinator.resume(); let resumed = false; void resuming.then(() => { resumed = true; });
for (let i = 0; i < 40; i++) await Promise.resolve();
assert.equal(resumed, false); assert.equal(errors.length, 0);
coordinator.dispose();
const after = await fingerprint(); assert.equal(after, before);
console.log(JSON.stringify({ before, after, stable: true, observed: { listed, acked, adopted, startSettled: settled,
  resumeSettled: resumed, errors: errors.length, nativePending: events.map(event => event.eventId) },
  boundary: 'Controlled IPC Promise never returns after native ACK applied. New wake and pause/resume remain on the blocked actor; this is not a real Cocoa runtime test.' }, null, 2));
