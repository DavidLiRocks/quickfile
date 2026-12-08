import { expect, it } from 'vitest';
import type { BulkProgress } from '../../src/contracts/v03-bulk';
import type { Invoke } from '../../src/native/client';
import { createRecentGeneratedClient } from '../../src/native/recent-generated-client';

const first = { id: '00000000-0000-4000-8000-000000000003', path: '/chosen' };
const second = { id: '00000000-0000-4000-8000-000000000004', path: '/downloads' };
const file = { id: '00000000-0000-4000-8000-000000000001', directoryId: first.id, name: 'report.md', relativePath: 'daily/report.md', createdMs: 1796608800000 };
const list = { directories: [first, second], files: [file], incomplete: false };
const batch: BulkProgress = { batchId: '00000000-0000-4000-8000-000000000002', sequence: 0,
  totalInputs: 1, acceptedCount: 0, failedCount: 0, nextSegmentIndex: 0, status: 'active', origin: 'picker',
  timing: { clockId: 'test', startedNs: '0' } };
const transport = (reply: unknown): Invoke => async <T>() => reply as T;

it('lists monitored folders and leaves cancellation distinguishable from an empty folder', async () => {
  expect(await createRecentGeneratedClient(transport(list)).list()).toEqual(list);
  expect(await createRecentGeneratedClient(transport(null)).chooseDirectory()).toBeNull();
  expect(await createRecentGeneratedClient(transport({ ...list, files: [] })).chooseDirectory()).toEqual({ ...list, files: [] });
  await expect(createRecentGeneratedClient(transport({ ...list, files: [file, file] })).list()).rejects
    .toMatchObject({ error: { code: 'IPC_PAYLOAD_INVALID' } });
  await expect(createRecentGeneratedClient(transport({ ...list, directories: [first, first] })).list()).rejects
    .toMatchObject({ error: { code: 'IPC_PAYLOAD_INVALID' } });
  await expect(createRecentGeneratedClient(transport({ ...list, directories: [second] })).list()).rejects
    .toMatchObject({ error: { code: 'IPC_PAYLOAD_INVALID' } });
});

it('accepts at most 90 files across all monitored folders', async () => {
  const files = Array.from({ length: 91 }, (_, index) => {
    const name = `report-${index}.pdf`;
    return {
      id: `00000000-0000-4000-8000-${String(index + 10).padStart(12, '0')}`,
      directoryId: index % 2 === 0 ? first.id : second.id,
      name,
      relativePath: name,
      createdMs: file.createdMs - index,
    };
  });
  const withinLimit = { ...list, files: files.slice(0, 90) };
  await expect(createRecentGeneratedClient(transport(withinLimit)).list()).resolves.toEqual(withinLimit);
  await expect(createRecentGeneratedClient(transport({ ...list, files })).list()).rejects
    .toMatchObject({ error: { code: 'IPC_PAYLOAD_INVALID' } });
});

it('passes only an opaque ID when removing a monitored folder', async () => {
  const calls: unknown[] = [];
  const empty = { directories: [], files: [], incomplete: false };
  const client = createRecentGeneratedClient(async <T>(name: string, args?: Record<string, unknown>) => {
    calls.push({ name, args });
    return empty as T;
  });
  await expect(client.removeDirectory(first.path)).rejects.toMatchObject({ error: { code: 'IPC_PAYLOAD_INVALID' } });
  expect(calls).toEqual([]);
  expect(await client.removeDirectory(first.id)).toEqual(empty);
  expect(calls).toEqual([{ name: 'remove_recent_generated_directory', args: { id: first.id } }]);
});

it('opens with an opaque ID and accepts only a fresh single-file picker batch', async () => {
  const calls: unknown[] = [];
  const call: Invoke = async <T>(name: string, args?: Record<string, unknown>) => {
    calls.push({ name, args });
    return batch as T;
  };
  const client = createRecentGeneratedClient(call);
  await expect(client.open('/chosen/daily/report.md')).rejects.toMatchObject({ error: { code: 'IPC_PAYLOAD_INVALID' } });
  expect(calls).toEqual([]);
  expect(await client.open(file.id)).toEqual(batch);
  expect(calls).toEqual([{ name: 'open_recent_generated', args: { id: file.id } }]);
  await expect(createRecentGeneratedClient(transport({ ...batch, origin: 'finder' })).open(file.id)).rejects
    .toMatchObject({ error: { code: 'IPC_PAYLOAD_INVALID' } });
  await expect(createRecentGeneratedClient(transport({ ...batch, totalInputs: 2 })).open(file.id)).rejects
    .toMatchObject({ error: { code: 'IPC_PAYLOAD_INVALID' } });
});
