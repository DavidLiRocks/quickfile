import { describe, expect, test } from 'vitest';
import fixtures from '../m03-0/fixtures/contracts.json';
import { createBulkOpenClient, mergeBulkProgress, orderedBulkRows } from '../../src/native/bulk-open-client';
import type { BulkAck, BulkProgress, BulkSegment, CancelBatch } from '../../src/contracts/v03-bulk';
import type { Invoke } from '../../src/native/client';
const fixture = <T>(id: string) => structuredClone(fixtures.find(row => row.id === id)!.value) as T;
const state = () => fixture<BulkProgress>('bulk-progress');
const ack = () => fixture<BulkAck>('bulk-ack');
const fake = (value: unknown): Invoke => async <T>() => structuredClone(value) as T;

describe('independent bulk DTO client; fake native transport only', () => {
  test('second and final segment preserve local 0..255 and global 256/999 offsets', async () => {
    for (const id of ['bulk-second-segment-local-indices', 'bulk-last-segment']) {
      const segment = fixture<BulkSegment>(id), client = createBulkOpenClient(fake(segment));
      const rows = orderedBulkRows(await client.getSegment(segment.batchId, segment.segmentIndex));
      expect(rows[0].inputIndex).toBe(0); expect(rows[0].globalInputIndex).toBe(segment.globalInputOffset);
      expect(rows.at(-1)!.globalInputIndex).toBe(id === 'bulk-last-segment' ? 999 : 511);
    }
  });
  test('valid 10000 final segment keeps local index 15 and global index 9999', async () => {
    const segment = fixture<BulkSegment>('bulk-second-segment-local-indices');
    Object.assign(segment, { segmentIndex: 39, globalInputOffset: 9984, inputCount: 16, totalInputs: 10000, done: true });
    segment.successes = segment.successes.filter(row => row.inputIndex < 16); segment.failures = segment.failures.filter(row => row.inputIndex < 16);
    const rows = orderedBulkRows(await createBulkOpenClient(fake(segment)).getSegment(segment.batchId, 39));
    expect(rows.at(-1)!.inputIndex).toBe(15); expect(rows.at(-1)!.globalInputIndex).toBe(9999);
  });
  for (const row of fixtures.filter(row => row.kind === 'bulkSegment' && !row.valid)) test(`rejects malformed native segment ${row.id}`, async () => {
    await expect(createBulkOpenClient(fake(row.value)).getSegment(ack().batchId, 1)).rejects.toMatchObject({ error: { code: 'IPC_PAYLOAD_INVALID' } });
  });
  test('cross-batch and wrong segment responses cannot become capabilities', async () => {
    const segment = fixture<BulkSegment>('bulk-second-segment-local-indices');
    await expect(createBulkOpenClient(fake(segment)).getSegment('00000000-0000-4000-8000-000000000099', 1)).rejects.toThrow();
    await expect(createBulkOpenClient(fake(segment)).getSegment(segment.batchId, 0)).rejects.toThrow();
  });
  test('lost ACK is not automatically replayed and explicit retry preserves operationId', async () => {
    const calls: { name: string; args: unknown }[] = [];
    const call: Invoke = async <T>(name: string, args?: Record<string, unknown>) => {
      calls.push({ name, args: structuredClone(args) }); if (calls.length === 1) throw new Error('ACK response lost'); return state() as T;
    };
    const client = createBulkOpenClient(call), request = ack();
    await expect(client.ack(request)).rejects.toThrow(); expect(calls).toHaveLength(1);
    await client.ack(request); expect(calls[1].args).toEqual({ request }); expect(calls[0].args).toEqual(calls[1].args);
  });
  test('ACK losing to cancel returns authoritative cancelled counts without synthesizing an accept', async () => {
    const cancelled = fixture<BulkProgress>('bulk-cancelled-progress');
    expect(await createBulkOpenClient(fake(cancelled)).ack(ack())).toEqual(cancelled);
    expect(await createBulkOpenClient(fake(cancelled)).cancel(fixture<CancelBatch>('bulk-cancel'))).toEqual(cancelled);
  });
  test('query and progress enforce ACK boundaries; incomplete final stage cannot be completed', async () => {
    const value = state(); value.acceptedCount = 500;
    await expect(createBulkOpenClient(fake(value)).getState(value.batchId)).rejects.toThrow();
    const stale = state(); stale.nextSegmentIndex = 1; stale.acceptedCount = 256;
    await expect(createBulkOpenClient(fake(stale)).ack(ack())).rejects.toThrow();
  });
  test('late receipts cannot roll counters or terminal status backward; equal sequence conflicting reply is rejected', () => {
    const current = state(), older = { ...current, sequence: 1, nextSegmentIndex: 1, acceptedCount: 256 };
    expect(mergeBulkProgress(current, older)).toEqual(current);
    expect(() => mergeBulkProgress(current, { ...older, sequence: 2 })).toThrow();
    const terminal = { ...current, sequence: 3, status: 'cancelled' as const };
    expect(mergeBulkProgress(terminal, current)).toEqual(terminal);
    expect(() => mergeBulkProgress(terminal, { ...current, sequence: 4 })).toThrow();
    expect(() => mergeBulkProgress(current, { ...current, sequence: 3, timing: { ...current.timing, startedNs: '999' } })).toThrow();
  });
  test('untrusted request cannot call transport; caller data and native response are cloned', async () => {
    let calls = 0;
    const call: Invoke = async <T>() => { calls++; return state() as T; };
    await expect(createBulkOpenClient(call).getSegment('bad', 0)).rejects.toThrow(); expect(calls).toBe(0);
    const response = state(), result = await createBulkOpenClient(fake(response)).getState(response.batchId);
    result.timing.startedNs = '999'; expect(response.timing.startedNs).not.toBe('999');
  });
});
