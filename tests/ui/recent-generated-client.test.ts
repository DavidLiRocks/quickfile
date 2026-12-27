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

it('validates folders and file rows in the recent file listing', async () => {
  expect(await createRecentGeneratedClient(transport(list)).list()).toEqual(list);
  await expect(createRecentGeneratedClient(transport({ ...list, files: [] })).list()).resolves.toEqual({ ...list, files: [] });
  await expect(createRecentGeneratedClient(transport({ ...list, files: [file, file] })).list()).rejects
    .toMatchObject({ error: { code: 'IPC_PAYLOAD_INVALID' } });
  await expect(createRecentGeneratedClient(transport({ ...list, directories: [first, first] })).list()).rejects
    .toMatchObject({ error: { code: 'IPC_PAYLOAD_INVALID' } });
  await expect(createRecentGeneratedClient(transport({ ...list, directories: [second] })).list()).rejects
    .toMatchObject({ error: { code: 'IPC_PAYLOAD_INVALID' } });
});

it('validates unavailable folders and scan limits without discarding accessible files', async () => {
  const partial = { ...list, incomplete: true, directories: [first, { ...second, unavailable: true }] };
  for (const payload of [partial, { ...list, incomplete: true, limitReached: true }]) {
    await expect(createRecentGeneratedClient(transport(payload)).list()).resolves.toEqual(payload);
  }
  for (const invalid of [
    { ...partial, incomplete: false },
    { ...partial, directories: [{ ...first, unavailable: true }] },
    { ...partial, directories: [first, { ...second, unavailable: 'yes' }] },
    { ...list, limitReached: true },
    { ...partial, limitReached: 1 },
  ]) {
    await expect(createRecentGeneratedClient(transport(invalid)).list()).rejects
      .toMatchObject({ error: { code: 'IPC_PAYLOAD_INVALID' } });
  }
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

it('manages monitored folders without needing a recent file listing', async () => {
  const calls: unknown[] = [];
  const client = createRecentGeneratedClient(async <T>(name: string, args?: Record<string, unknown>) => {
    calls.push({ name, args });
    switch (name) {
      case 'list_recent_generated_directories': return [first] as T;
      case 'add_recent_generated_directory': return [first, second] as T;
      case 'delete_recent_generated_directory': return [second] as T;
      default: throw new Error('Unexpected folder command');
    }
  });
  await expect(client.listDirectories()).resolves.toEqual([first]);
  await expect(client.addDirectory()).resolves.toEqual([first, second]);
  await expect(client.deleteDirectory(first.path)).rejects.toMatchObject({ error: { code: 'IPC_PAYLOAD_INVALID' } });
  await expect(client.deleteDirectory(first.id)).resolves.toEqual([second]);
  expect(calls).toEqual([
    { name: 'list_recent_generated_directories', args: undefined },
    { name: 'add_recent_generated_directory', args: undefined },
    { name: 'delete_recent_generated_directory', args: { id: first.id } },
  ]);
  await expect(createRecentGeneratedClient(transport(null)).addDirectory()).resolves.toBeNull();
  await expect(createRecentGeneratedClient(transport([])).listDirectories()).resolves.toEqual([]);
  await expect(createRecentGeneratedClient(transport([])).deleteDirectory(first.id)).resolves.toEqual([]);
  await expect(createRecentGeneratedClient(transport([first, first])).listDirectories()).rejects
    .toMatchObject({ error: { code: 'IPC_PAYLOAD_INVALID' } });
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
