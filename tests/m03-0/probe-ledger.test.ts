import { expect, test } from 'vitest';
import { ProbeLedger } from '../../src/contracts/probe-ledger';
import type { AdoptProbeRequest, AdoptProbeResult, ProbeResult, ReleaseProbeRequest, TransferBaselineRequest } from '../../src/contracts/v03';
import fixtures from './fixtures/contracts.json';
function releaseRequest(request: AdoptProbeRequest): ReleaseProbeRequest { return { operationId: '00000000-0000-4000-8000-000000000030', documentId: request.expected.documentId, probeToken: request.probeToken }; }
function setup(now?: () => number) {
  const adopted = structuredClone(fixtures.find(x => x.id === 'adopted')!.value) as AdoptProbeResult;
  const request = structuredClone(fixtures.find(x => x.id === 'adopt-transfer-old-edit-base')!.value) as AdoptProbeRequest;
  const candidate = fixtures.find(x => x.id === 'candidate-empty-text')!.value as Extract<ProbeResult, { status: 'candidate' }>;
  const ledger = new ProbeLedger(adopted.previous, candidate.diskRevision, now);
  ledger.sequence = request.observedSequence; ledger.retainBaseline(request.transferBaseline!.baseVersion, adopted.previous.registrationId);
  ledger.prepare(request.probeToken, candidate.lease); return { ledger, request, next: adopted.binding, base: request.transferBaseline!.baseVersion, lease: candidate.lease };
}
test('adoption transfers old edit baseline and candidate baseline separately; late releases cannot erase either', () => {
  const { ledger, request, next, base, lease } = setup();
  ledger.adopt(request, next); ledger.release(releaseRequest(request)); ledger.release(releaseRequest(request));
  ledger.releaseBaseline(base, request.expected.registrationId);
  expect(ledger.baselineOwner(base)).toBe(next.registrationId); expect(ledger.baselineOwner(lease.baseVersion!)).toBe(next.registrationId);
  ledger.releaseBaseline(lease.baseVersion!, next.registrationId); expect(ledger.baselineOwner(base)).toBe(next.registrationId);
});
test('lost adoption ACK retries return the exact receipt without transferring twice', () => {
  const { ledger, request, next } = setup(); const first = ledger.adopt(request, next); ledger.release(releaseRequest(request));
  expect(ledger.adopt(request, next)).toEqual(first);
  expect(() => ledger.adopt({ ...request, diskRevision: next.watchId }, next)).toThrow('OPERATION_REUSED');
});
test('disk change, missed hint, re-registration, A → B → A and released candidate fail CAS without modifying baseline', () => {
  for (const mutate of [
    (x: ReturnType<typeof setup>) => { x.ledger.diskRevision = x.next.watchId; },
    (x: ReturnType<typeof setup>) => { x.ledger.sequence++; },
    (x: ReturnType<typeof setup>) => { x.ledger.current = x.next; },
    (x: ReturnType<typeof setup>) => { x.ledger.current = { ...x.ledger.current, activationEpoch: x.ledger.current.activationEpoch + 2 }; },
    (x: ReturnType<typeof setup>) => { x.ledger.release(releaseRequest(x.request)); },
  ]) { const x = setup(); mutate(x); expect(() => x.ledger.adopt(x.request, x.next)).toThrow('PROBE_STALE'); expect(x.ledger.baselineOwner(x.base)).toBe(x.request.expected.registrationId); }
});
test('failed old-baseline transfer is atomic with registration adoption', () => {
  const { ledger, request, next, base } = setup(); ledger.releaseBaseline(base, request.expected.registrationId);
  expect(() => ledger.adopt(request, next)).toThrow('BASE_EXPIRED'); expect(ledger.current).toEqual(request.expected);
});

test('adopt/release terminal queries survive a newer binding; release ACK retry is idempotent', () => {
  const { ledger, request, next } = setup(); const result = ledger.adopt(request, next);
  const query = { operationId: request.operationId, documentId: next.documentId };
  expect(ledger.query(query)).toEqual({ ...query, status: 'adopted', result });
  const release = releaseRequest(request), first = ledger.release(release);
  expect(ledger.release(release)).toEqual(first); expect(ledger.query(release)).toEqual(first);
  expect(() => ledger.release({ ...release, probeToken: next.watchId })).toThrow('OPERATION_REUSED');
});
test('candidate expiry frees capacity; receipt expiry reports unknown and never revives consumed capability', () => {
  let clock = 0; const expired = setup(() => clock); clock = 30000;
  expect(() => expired.ledger.adopt(expired.request, expired.next)).toThrow('PROBE_STALE');
  expired.ledger.prepare(expired.request.probeToken, expired.lease);
  clock = 0; const committed = setup(() => clock); committed.ledger.adopt(committed.request, committed.next);
  clock = 300000; expect(committed.ledger.query({ operationId: committed.request.operationId, documentId: committed.next.documentId }).status).toBe('unknown');
  expect(() => committed.ledger.adopt(committed.request, committed.next)).toThrow('PROBE_STALE');
});
test('baseline transfer lost ACK retries and queries recover the actual owner without BASE_EXPIRED', () => {
  const { ledger, request, next, base } = setup(); ledger.current = next;
  const transfer: TransferBaselineRequest = { operationId: request.operationId, documentId: next.documentId, registrationId: next.registrationId, previousRegistrationId: request.expected.registrationId, baseVersion: base };
  const first = ledger.transfer(transfer); expect(ledger.transfer(transfer)).toEqual(first);
  expect(ledger.queryTransfer(transfer)).toEqual(first); expect(ledger.baselineOwner(base)).toBe(next.registrationId);
  expect(() => ledger.transfer({ ...transfer, baseVersion: next.watchId })).toThrow('OPERATION_REUSED');
});

test('RV009: adopting the identical watch handle preserves sequence 7 and a new handle alone resets it', () => {
  const unchanged = setup(); unchanged.ledger.sequence = 7; unchanged.request.observedSequence = 7;
  unchanged.ledger.adopt(unchanged.request, { ...unchanged.request.expected });
  expect(unchanged.ledger.sequence).toBe(7);
  const changed = setup(); changed.ledger.sequence = 7; changed.request.observedSequence = 7;
  changed.ledger.adopt(changed.request, changed.next); expect(changed.ledger.sequence).toBe(0);
});
