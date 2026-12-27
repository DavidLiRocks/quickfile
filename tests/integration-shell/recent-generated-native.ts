import type { AppControllerOptions } from '../../src/app/controller';
import type { BulkDocument, BulkProgress, BulkSegment } from '../../src/contracts/v03-bulk';
import { createBulkOpenEntry } from '../../src/native/bulk-open-client';
import type { Invoke } from '../../src/native/client';
import { createRecentGeneratedClient } from '../../src/native/recent-generated-client';

const reportId = '00000000-0000-4000-8000-000000000006';
const output = { id: '00000000-0000-4000-8000-000000000007', path: '/fixtures/ai-output' };
const downloads = { id: '00000000-0000-4000-8000-000000000008', path: '/fixtures/downloads' };
const directories = [output, downloads];
export const generatedBody = '# Generated report\n\nReady to read.';
export const generatedDocument = {
  id: 'a'.repeat(64),
  registrationId: '00000000-0000-4000-8000-000000000001',
  fileRef: '00000000-0000-4000-8000-000000000002',
  displayName: 'report.md',
  displayPath: `${output.path}/runs/report.md`,
  kind: 'markdown',
  language: null,
  fingerprint: { size: generatedBody.length, modifiedMs: 1700000000000 },
} satisfies BulkDocument;

export function recentGeneratedFixture(mode: 'unconfigured' | 'configured' | 'unavailable' | 'stale' | 'limited', browse: () => Promise<unknown>) {
  const opened: string[] = [];
  const calls: string[] = [];
  const files = [
    { id: '00000000-0000-4000-8000-000000000009', directoryId: downloads.id, name: 'notes.md', relativePath: 'notes.md', createdMs: 1700000001000 },
    { id: reportId, directoryId: output.id, name: generatedDocument.displayName, relativePath: 'runs/report.md', createdMs: 1700000000000 },
  ];
  const chosen = new Set(mode === 'unconfigured' ? [] : directories.map(({ id }) => id));
  let progress: BulkProgress = {
    batchId: '00000000-0000-4000-8000-000000000003',
    sequence: 0, totalInputs: 1, acceptedCount: 0, failedCount: 0, nextSegmentIndex: 0,
    status: 'active', origin: 'picker', timing: { clockId: 'browser-fixture', startedNs: '1' },
  };
  const segment: BulkSegment = {
    batchId: progress.batchId, segmentIndex: 0, globalInputOffset: 0, inputCount: 1,
    totalInputs: 1, successes: [{ inputIndex: 0, document: generatedDocument }], failures: [], done: true,
  };
  const chosenDirectories = () => directories.filter(({ id }) => chosen.has(id));
  const list = () => mode === 'stale' ? {
    directories: chosenDirectories().map(folder => ({ ...folder, unavailable: true })),
    files: [],
    incomplete: true,
  } : {
    directories: chosenDirectories(),
    files: files.filter(({ directoryId }) => chosen.has(directoryId)),
    incomplete: mode === 'limited',
    limitReached: mode === 'limited',
  };
  const call: Invoke = async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
    calls.push(command);
    switch (command) {
      case 'list_recent_generated':
        if (mode === 'unavailable') throw 'FILE_NOT_FOUND';
        return list() as T;
      case 'list_recent_generated_directories':
        return chosenDirectories() as T;
      case 'add_recent_generated_directory': {
        const folder = directories.find(({ id }) => !chosen.has(id));
        if (!folder) return null as T;
        chosen.add(folder.id);
        return chosenDirectories() as T;
      }
      case 'delete_recent_generated_directory':
        if (typeof args?.id !== 'string' || !chosen.delete(args.id)) throw 'FILE_NOT_FOUND';
        return chosenDirectories() as T;
      case 'open_recent_generated':
        if (!chosen.has(output.id) || args?.id !== reportId) throw 'FILE_NOT_FOUND';
        opened.push(reportId);
        return progress as T;
      case 'open_document_path':
        if (args?.path !== generatedDocument.displayPath && args?.path !== `file://${generatedDocument.displayPath}`) {
          throw 'FILE_NOT_FOUND';
        }
        return progress as T;
      case 'get_open_batch_state':
        return progress as T;
      case 'get_open_batch_segment':
        return segment as T;
      case 'ack_open_batch_segment':
        progress = { ...progress, sequence: 1, acceptedCount: 1, nextSegmentIndex: 1, status: 'completed' };
        return progress as T;
      case 'retire_open_batch':
        return { ...(args?.request as object), retired: true } as T;
      case 'pick_documents':
        await browse();
        return null as T;
      default:
        throw new Error(`Unexpected fixture command ${command}`);
    }
  };
  const options: AppControllerOptions = {
    bulk: createBulkOpenEntry(call),
    recentGenerated: async () => createRecentGeneratedClient(call),
  };
  return { options, opened, calls };
}
