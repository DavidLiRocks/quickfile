import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { DocumentKind, RegisteredDocument, RegistrationBatch } from '../domain/document';
import { readerError, ReaderFailure, type ReaderError } from '../domain/errors';
import { LIMITS } from '../domain/limits';
import type { ResourceDescriptor } from '../resources/contracts';
import type { SessionSnapshot } from '../session/schema';
import type { RestoredReference } from '../session/snapshot';
import type { UpdateCloseProof } from '../app/app-update';
import type { CommandIntent } from '../app/command-router';
export interface ReadLease {
  readToken: string; documentId: string; generation: number;
  kind: DocumentKind; sizeBytes: number; modifiedMs: number; resourceRootLabel: string;
  diskRevision?: string;
}
export interface RestoreResult {
  readonly snapshot: SessionSnapshot;
  readonly references: readonly RestoredReference[];
  readonly warning?: ReaderError;
  readonly bulk?:{readonly progress:import('../contracts/v03-bulk').BulkProgress;readonly documentIds:readonly string[]};
}
export type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

export function nativeFailure(cause: unknown, operationId: string): ReaderFailure {
  if (cause instanceof ReaderFailure) return cause;
  if (typeof cause === 'string' && /^[A-Z][A-Z_]+$/.test(cause)) {
    return new ReaderFailure(readerError(cause, operationId, { retryable: true }));
  }
  if (cause && typeof cause === 'object' && 'code' in cause && 'scope' in cause) {
    const error = cause as ReaderError;
    if (typeof error.code === 'string' && typeof error.operationId === 'string'
      && ['document', 'resource', 'diagram', 'session'].includes(error.scope)) {
      return new ReaderFailure(readerError(error.code, error.operationId, { scope: error.scope, retryable: !!error.retryable }));
    }
  }
  return new ReaderFailure(readerError('NATIVE_FAILED', operationId, { retryable: true }));
}

export function normalizeNativeRead(reply: unknown, length: number, lengthError = 'FILE_CHANGED'): ArrayBuffer {
  // Tauri returns raw bytes on the custom protocol and a JSON array over postMessage.
  const fromJson = Array.isArray(reply);
  if (!fromJson && !(reply instanceof ArrayBuffer)) throw new Error('IPC_BINARY_REQUIRED');
  const actual = fromJson ? reply.length : reply.byteLength;
  if (!Number.isSafeInteger(length) || length < 0 || length > LIMITS.readRangeBytes || actual !== length) {
    throw new Error(lengthError);
  }
  if (!fromJson) return reply;
  const bytes = new Uint8Array(length);
  for (let index = 0; index < length; index++) {
    const byte: unknown = reply[index];
    if (!Object.hasOwn(reply, index) || typeof byte !== 'number' || !Number.isInteger(byte) || byte < 0 || byte > 255) {
      throw new Error('IPC_BINARY_REQUIRED');
    }
    bytes[index] = byte;
  }
  return bytes.buffer;
}

export function createNativeClient(call: Invoke = invoke) {
  async function command<T>(name: string, args?: Record<string, unknown>): Promise<T> {
    try { return await call<T>(name, args); } catch (cause) { throw nativeFailure(cause, name); }
  }
  async function binary(name: string, args: Record<string, unknown> & { length: number }, signal?: AbortSignal): Promise<ArrayBuffer> {
    signal?.throwIfAborted();
    const bytes = await command<unknown>(name, args);
    signal?.throwIfAborted();
    return normalizeNativeRead(bytes, args.length);
  }
  return {
  beginRead: (documentId: string, generation: number, history?: { registrationId: string; version: number }) =>
    command<ReadLease>('begin_document_read', { documentId, generation, ...(history && { history }) }),
  async readRange(readToken: string, offset: number, length: number, signal?: AbortSignal): Promise<ArrayBuffer> {
    return binary('read_document_bytes', { readToken, offset, length }, signal);
  },
  endRead: (readToken: string) => command<void>('end_document_read', { readToken }),
  pickDocuments: () => command<RegistrationBatch>('pick_documents'),
  claimDrop: (batchToken: string) => command<RegistrationBatch>('claim_drop_batch', { batchToken }),
  reselectDocument: (documentId: string) => command<RegisteredDocument | null>('reselect_document', { documentId }),
  /** Missing ownership clears a missing placeholder only; live registrations require their UUID. */
  releaseDocument: (documentId: string, registrationId?: string) => command<void>('release_document', { documentId, registrationId }),
  copyDocumentFile: (documentId: string, registrationId: string) => command<void>('copy_document_file', { documentId, registrationId }),
  revealDocument: (documentId: string, registrationId: string) => command<void>('reveal_document', { documentId, registrationId }),
  restoreSession: () => command<RestoreResult>('restore_session'),
  saveSession: (snapshot: SessionSnapshot) => command<{ committedRevision: number }>('save_session', { revision: snapshot.revision, snapshot }),
  resolveResource: (readToken: string, relativeUrl: string, baseResourceId: string | null = null) =>
    command<ResourceDescriptor>('resolve_resource', { readToken, relativeUrl, baseResourceId }),
  readResource: (resourceToken: string, offset: number, length: number, signal?: AbortSignal) =>
    binary('read_resource_bytes', { resourceToken, offset, length }, signal),
  createHtmlPreview: (resourceScopeToken: string, html: string, inlineScripts?: readonly string[], interactive?: boolean) =>
    command<string>('create_html_preview', { resourceScopeToken, html, ...(inlineScripts ? { inlineScripts } : {}), ...(interactive ? { interactive } : {}) }),
  printHtmlPreview: (previewId: string, html: string) => command<void>('print_html_preview', { previewId, html }),
  closeHtmlPreview: (previewId: string) => command<void>('close_html_preview', { previewId }),
  finishClose: (requestId: string, exit: boolean, updateProof?: UpdateCloseProof, deferUpdate = false) =>
    command<void>('finish_close', { requestId, exit, ...(updateProof ? { updateProof } : {}), ...(deferUpdate ? { deferUpdate } : {}) }),
  setWindowSize: (width: number, height: number, fitScreen = false) => command<void>('restore_window_size', { width, height, fitScreen }),
  registerLink: (readToken: string, reference: string) => command<{ linkId: string; kind: 'local' | 'external'; lineNumber?: number }>('register_link', { readToken, reference }),
  issueLinkGesture: (readToken: string, linkId: string) => command<string>('issue_link_gesture', { readToken, linkId }),
  resolveDocumentLink: (readToken: string, linkId: string, gestureId: string) =>
    command<RegisteredDocument>('resolve_document_link', { readToken, linkId, gestureId }),
  openExternalLink: (readToken: string, linkId: string, gestureId: string) =>
    command<void>('open_external_link', { readToken, linkId, gestureId }),
  onDrop: (handler: (token: string) => void) => listen<string>('quickfile:drop-batch', event => handler(event.payload)),
  onClose: (handler: (requestId: string) => void) => listen<string>('quickfile:close-requested', event => handler(event.payload)),
  onCommand: (handler: (intent: CommandIntent) => void) => listen<CommandIntent>('quickfile:command', event => handler(event.payload)),
  };
}
export type NativeClient = ReturnType<typeof createNativeClient>;
export const nativeClient = createNativeClient();
export function isNative(): boolean { return '__TAURI_INTERNALS__' in window; }
