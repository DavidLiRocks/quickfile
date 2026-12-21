import { invoke, type InvokeArgs, type InvokeOptions } from '@tauri-apps/api/core';
import type { DocumentKind } from '../domain/document';
import { LIMITS, textReadLimit } from '../domain/limits';
import type { ReaderError } from '../domain/errors';
import { nativeFailure, normalizeNativeRead } from './client';
import { createActiveDocumentClient } from './active-document-client';

export type TextInvoke = <T>(command: string, args?: InvokeArgs, options?: InvokeOptions) => Promise<T>;
export interface DocumentBinding { readonly documentId: string; readonly registrationId: string }
export interface HtmlPage {
  readonly sizeBytes: number;
  readonly pageCount: number;
  readonly revision: string;
  readonly text: string;
}
export interface DocumentHistoryVersion { readonly version: number; readonly savedAtMs: number; readonly byteLength: number }
export interface DiskVersion { readonly size: number; readonly modifiedNs: string; readonly sha256: string }
export interface TextReadLease {
  readonly documentId: string;
  readonly readToken: string;
  readonly generation: number;
  readonly sizeBytes: number;
  readonly writable: boolean;
  readonly baseVersion: string;
  readonly disk: DiskVersion;
  readonly diskRevision?: string;
}
export interface ResourceLease { readonly documentId: string; readonly resourceScopeToken: string; readonly generation: number }
export interface SaveBeginRequest extends DocumentBinding {
  readonly saveOperationId: string;
  readonly bufferRevision: number;
  readonly baseVersion: string;
  readonly byteLength: number;
  readonly sha256: string;
  readonly overwriteConflictToken: string | null;
}
interface SaveIdentity { readonly documentId: string; readonly saveOperationId: string }
export type SaveResult = SaveIdentity & (
  | Readonly<{ status: 'pending'; saveToken: string; receivedBytes: number }>
  | Readonly<{ status: 'committed'; bufferRevision: number; baseVersion: string; sha256: string; diskRevision?: string; durabilityWarning: string | null }>
  | Readonly<{ status: 'conflict'; conflictToken: string; disk: DiskVersion }>
  | Readonly<{ status: 'failed'; error: ReaderError }>
  | Readonly<{ status: 'aborted' | 'unknown' | 'unconfirmed' }>
);

const MAX_CHUNK = LIMITS.readRangeBytes;

/** Typed 0.2 IPC facade. Results stay discriminated: conflict/unknown never mean saved. */
export function createTextNativeClient(call: TextInvoke = invoke) {
  const active = createActiveDocumentClient(call);
  async function command<T>(name: string, args?: InvokeArgs, options?: InvokeOptions): Promise<T> {
    try { return await call<T>(name, args, options); }
    catch (error) { throw nativeFailure(error, name); }
  }
  const client = {
    beginRead: (binding: DocumentBinding, generation: number, allowLargeHtml = false) =>
      command<TextReadLease>('begin_text_read', { ...binding, generation, ...(allowLargeHtml ? { allowLargeHtml } : {}) }),
    async readHtmlPage(binding: DocumentBinding, index: number, expectedRevision?: string): Promise<HtmlPage> {
      if (!Number.isSafeInteger(index) || index < 0 || (index !== 0 && !expectedRevision)) throw new Error('RANGE_INVALID');
      const page = await command<HtmlPage>('read_html_page', { ...binding, index, expectedRevision });
      if (!Number.isSafeInteger(page.sizeBytes) || page.sizeBytes <= LIMITS.htmlEditBytes
        || page.pageCount !== Math.ceil(page.sizeBytes / LIMITS.htmlPageBytes) || index >= page.pageCount
        || typeof page.revision !== 'string' || !page.revision || (expectedRevision && expectedRevision !== page.revision)
        || typeof page.text !== 'string' || page.text.length > LIMITS.htmlPageBytes + 3) throw new Error('TEXT_READ_INVALID');
      return page;
    },
    async readRange(readToken: string, offset: number, length: number): Promise<ArrayBuffer> {
      const reply = await command<unknown>('read_document_bytes', { readToken, offset, length });
      return normalizeNativeRead(reply, length, 'TEXT_READ_TRUNCATED');
    },
    endRead: (readToken: string) => command<void>('end_document_read', { readToken }),
    retainBaseline: (binding: DocumentBinding, baseVersion: string) =>
      command<void>('retain_text_baseline', { ...binding, baseVersion }),
    releaseBaseline: (binding: DocumentBinding, baseVersion: string) =>
      command<void>('release_text_baseline', { ...binding, baseVersion }),
    transferBaseline: async (binding: DocumentBinding, previousRegistrationId: string, baseVersion: string, operationId = crypto.randomUUID()) => {
      const request = { ...binding, previousRegistrationId, baseVersion, operationId };
      let result;
      try { result = await active.transferBaseline(request); }
      catch { result = await active.queryTransfer({ documentId: binding.documentId, operationId }); }
      if (result.status === 'failed') throw nativeFailure(result.error, operationId);
      if (result.status !== 'transferred') throw nativeFailure('BASELINE_UNCERTAIN', operationId);
      return;
    },
    openResources: (binding: DocumentBinding, generation: number) =>
      command<ResourceLease>('open_document_resources', { ...binding, generation }),
    closeResources: (resourceScopeToken: string) => command<void>('close_document_resources', { resourceScopeToken }),
    listHistory: (request: DocumentBinding) =>
      command<{ versions: DocumentHistoryVersion[] }>('list_document_history', { request }),
    readHistory: (request: DocumentBinding & { version: number }) =>
      command<{ text: string }>('read_document_history', { request }),
    beginSave: (request: SaveBeginRequest) => command<SaveResult>('begin_document_save', { request }),
    writeSaveChunk(saveToken: string, offset: number, bytes: Uint8Array) {
      if (!Number.isSafeInteger(offset) || offset < 0 || bytes.byteLength ===  0 || bytes.byteLength > MAX_CHUNK) {
        return Promise.reject(new Error('SAVE_CHUNK_INVALID'));
      }
      return command<SaveResult>('write_document_save_chunk', bytes.slice(), {
        headers: { 'x-save-token': saveToken, 'x-save-offset': String(offset) },
      });
    },
    commitSave: (saveToken: string) => command<SaveResult>('commit_document_save', { saveToken }),
    abortSave: (saveToken: string) => command<SaveResult>('abort_document_save', { saveToken }),
    querySave: (binding: DocumentBinding, saveOperationId: string, endUnconfirmed?: true) =>
      command<SaveResult>('get_document_save_result', { ...binding, saveOperationId, endUnconfirmed }),
  };

  /** The caller owns the retained baseline after success and must release/transfer it explicitly. */
  async function readTextSnapshot(binding: DocumentBinding, generation: number, signal?: AbortSignal, kind: Exclude<DocumentKind, 'pdf'> = 'text', allowLargeHtml = false) {
    signal?.throwIfAborted();
    let lease: TextReadLease | undefined;
    let retained = false;
    let ended = false;
    try {
      lease = await client.beginRead(binding, generation, allowLargeHtml && kind === 'html');
      if (lease.documentId !== binding.documentId || lease.generation !== generation
        || !Number.isSafeInteger(lease.sizeBytes) || lease.sizeBytes < 0 || typeof lease.writable !== 'boolean'
        || lease.sizeBytes > textReadLimit(kind, lease.writable, allowLargeHtml)) throw new Error('TEXT_READ_INVALID');
      signal?.throwIfAborted();
      const bytes = new Uint8Array(lease.sizeBytes);
      for (let offset = 0; offset < bytes.length; offset += MAX_CHUNK) {
        signal?.throwIfAborted();
        const part = await client.readRange(lease.readToken, offset, Math.min(MAX_CHUNK, bytes.length - offset));
        signal?.throwIfAborted();
        bytes.set(new Uint8Array(part), offset);
      }
      // Even if the retain reply is lost, cleanup must attempt to release the baseline.
      retained = true;
      await client.retainBaseline(binding, lease.baseVersion);
      signal?.throwIfAborted();
      await client.endRead(lease.readToken);
      ended = true;
      signal?.throwIfAborted();
      return { lease, bytes };
    } catch (error) {
      const cleanup: Promise<void>[] = [];
      if (lease && retained) cleanup.push(client.releaseBaseline(binding, lease.baseVersion));
      if (lease && !ended) cleanup.push(client.endRead(lease.readToken));
      const replies = await Promise.allSettled(cleanup);
      const failures = replies.filter((reply): reply is PromiseRejectedResult => reply.status === 'rejected');
      if (failures.length) throw new AggregateError([error, ...failures.map(reply => reply.reason)], 'TEXT_READ_CLEANUP_FAILED', { cause: error });
      throw error;
    }
  }
  return { ...client, readTextSnapshot };
}

export type TextNativeClient = ReturnType<typeof createTextNativeClient>;
