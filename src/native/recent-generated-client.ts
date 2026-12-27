import { invoke } from '@tauri-apps/api/core';
import type { BulkProgress } from '../contracts/v03-bulk';
import { parsePickerBatch } from './bulk-open-client';
import { nativeFailure, type Invoke } from './client';

export interface RecentGeneratedFile {
  readonly id: string;
  readonly directoryId: string;
  readonly name: string;
  readonly relativePath: string;
  readonly createdMs: number;
}

export interface RecentGeneratedDirectory {
  readonly id: string;
  readonly path: string;
  readonly unavailable?: boolean;
}

export interface RecentGeneratedFiles {
  readonly directories: readonly RecentGeneratedDirectory[];
  readonly files: readonly RecentGeneratedFile[];
  readonly incomplete: boolean;
  readonly limitReached?: boolean;
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

function validLabel(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096 && !value.includes('\0');
}

function readDirectories(value: unknown): readonly RecentGeneratedDirectory[] {
  if (!Array.isArray(value)) throw 'IPC_PAYLOAD_INVALID';
  const directoryIds = new Set<string>();
  const directoryPaths = new Set<string>();
  return value.map(directory => {
    if (!directory || !validId(directory.id) || directoryIds.has(directory.id)
      || !validLabel(directory.path) || directoryPaths.has(directory.path)
      || (directory.unavailable !== undefined && typeof directory.unavailable !== 'boolean')) throw 'IPC_PAYLOAD_INVALID';
    directoryIds.add(directory.id);
    directoryPaths.add(directory.path);
    const { id, path, unavailable } = directory;
    return { id, path, unavailable };
  });
}

function readList(value: unknown): RecentGeneratedFiles {
  const list = value as Partial<RecentGeneratedFiles> | null;
  if (!list || typeof list.incomplete !== 'boolean'
    || (list.limitReached !== undefined && typeof list.limitReached !== 'boolean')
    || !Array.isArray(list.files) || list.files.length > 90) throw 'IPC_PAYLOAD_INVALID';
  const directories = readDirectories(list.directories);
  if (!list.incomplete && (list.limitReached || directories.some(directory => directory.unavailable))) throw 'IPC_PAYLOAD_INVALID';
  const directoryIds = new Set(directories.filter(directory => !directory.unavailable).map(directory => directory.id));
  const ids = new Set<string>();
  const files = list.files.map(file => {
    if (!file || !validId(file.id) || ids.has(file.id) || !directoryIds.has(file.directoryId)
      || !validLabel(file.name) || !validLabel(file.relativePath)
      || !Number.isSafeInteger(file.createdMs) || file.createdMs < 0 || file.createdMs > 8_640_000_000_000_000) {
      throw 'IPC_PAYLOAD_INVALID';
    }
    ids.add(file.id);
    const { id, directoryId, name, relativePath, createdMs } = file;
    return { id, directoryId, name, relativePath, createdMs };
  });
  return { directories, files, incomplete: list.incomplete, limitReached: list.limitReached };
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
    listDirectories: () => command('list_recent_generated_directories', readDirectories),
    addDirectory: () => command('add_recent_generated_directory', value => {
      if (value === null) return null;
      const directories = readDirectories(value);
      if (!directories.length) throw 'IPC_PAYLOAD_INVALID';
      return directories;
    }),
    async deleteDirectory(id: string): Promise<readonly RecentGeneratedDirectory[]> {
      if (!validId(id)) throw nativeFailure('IPC_PAYLOAD_INVALID', 'delete_recent_generated_directory');
      return command('delete_recent_generated_directory', readDirectories, { id });
    },
    list: () => command('list_recent_generated', readList),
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
