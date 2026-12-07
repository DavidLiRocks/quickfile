import { invoke } from '@tauri-apps/api/core';
import type { BulkProgress } from '../contracts/v03-bulk';
import { parsePickerBatch } from './bulk-open-client';
import { nativeFailure, type Invoke } from './client';

export interface RecentGeneratedFile {
  readonly id: string;
  readonly name: string;
  readonly relativePath: string;
  readonly createdMs: number;
}

export interface RecentGeneratedFiles {
  readonly directory: string | null;
  readonly files: readonly RecentGeneratedFile[];
  readonly incomplete: boolean;
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

function validLabel(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096 && !value.includes('\0');
}

function readList(value: unknown): RecentGeneratedFiles {
  const list = value as Partial<RecentGeneratedFiles> | null;
  if (!list || (list.directory !== null && !validLabel(list.directory))
    || typeof list.incomplete !== 'boolean' || !Array.isArray(list.files) || list.files.length > 50
    || (list.directory === null && list.files.length > 0)) throw 'IPC_PAYLOAD_INVALID';
  const ids = new Set<string>();
  const files = list.files.map(file => {
    if (!file || !validId(file.id) || ids.has(file.id) || !validLabel(file.name) || !validLabel(file.relativePath)
      || !Number.isSafeInteger(file.createdMs) || file.createdMs < 0 || file.createdMs > 8_640_000_000_000_000) {
      throw 'IPC_PAYLOAD_INVALID';
    }
    ids.add(file.id);
    const { id, name, relativePath, createdMs } = file;
    return { id, name, relativePath, createdMs };
  });
  return { directory: list.directory, files, incomplete: list.incomplete };
}

function readSingleFileBatch(value: unknown): BulkProgress {
  const batch = parsePickerBatch(value);
  if (batch.totalInputs !== 1) throw 'IPC_PAYLOAD_INVALID';
  return batch;
}

export function createRecentGeneratedClient(call: Invoke = invoke) {
  async function command<T>(name: string, parse: (value: unknown) => T, args?: Record<string, unknown>): Promise<T> {
    try { return parse(await call<unknown>(name, args)); }
    catch (cause) { throw nativeFailure(cause, name); }
  }
  return {
    list: () => command('list_recent_generated', readList),
    chooseDirectory: () => command('choose_recent_generated_directory', value => {
      if (value === null) return null;
      const list = readList(value);
      if (list.directory === null) throw 'IPC_PAYLOAD_INVALID';
      return list;
    }),
    async open(id: string): Promise<BulkProgress> {
      if (!validId(id)) throw nativeFailure('IPC_PAYLOAD_INVALID', 'open_recent_generated');
      return command('open_recent_generated', readSingleFileBatch, { id });
    },
    openPath(path: string): Promise<BulkProgress> {
      return command('open_document_path', readSingleFileBatch, { path });
    },
  };
}

export type RecentGeneratedClient = ReturnType<typeof createRecentGeneratedClient>;
