import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { DocumentKind, RegisteredDocument, RegistrationBatch } from '../domain/document';
import { validLanguage } from '../domain/file-types';
import type { ReaderError, ReaderFailure } from '../domain/errors';
import { nativeFailure, type Invoke } from './client';
import { validateBulk, type BulkProgress } from '../contracts/v03-bulk';

export type DesktopListen = (event: string, handler: (event: { payload: unknown }) => void) => Promise<() => void>;
export interface FullscreenState {
  readonly operationId: string; readonly requested: boolean; readonly actual: boolean; readonly confirmed: boolean;
}
export interface OpenEventEnvelope {
  readonly eventId: string; readonly sequence: number; readonly origin: 'system' | 'drop'; readonly batch: RegistrationBatch;
}
export interface PendingOpenEvents { readonly events: readonly OpenEventEnvelope[]; readonly failures: readonly string[]; readonly bulkBatches?: readonly BulkProgress[] }

function invalid(): never { throw 'IPC_PAYLOAD_INVALID'; }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}
function string(value: unknown, empty = false): string {
  if (typeof value !== 'string' || (!empty && !value.length)) invalid();
  return value;
}
function token(value: unknown, empty = false): string {
  const result = string(value, empty);
  if (result.length > 256 || result.includes('\0')) invalid();
  return result;
}
function integer(value: unknown, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > max) invalid();
  return value;
}
function boolean(value: unknown): boolean { if (typeof value !== 'boolean') invalid(); return value; }
function array(value: unknown, max: number): unknown[] { if (!Array.isArray(value) || value.length > max) invalid(); return value; }
function error(value: unknown): ReaderError {
  const e = object(value), scope = e.scope;
  if (!['document', 'resource', 'diagram', 'session'].includes(String(scope))) invalid();
  const detail = e.detail == null ? undefined : object(e.detail);
  if (detail) {
    for (const key of ['limit', 'actual']) if (detail[key] !== undefined) integer(detail[key]);
    for (const key of ['resourceLabel', 'resourceReason', 'resourceBase']) if (detail[key] !== undefined) string(detail[key], true);
  }
  return Object.freeze({ code: string(e.code), scope: scope as ReaderError['scope'], messageKey: string(e.messageKey),
    retryable: boolean(e.retryable), operationId: string(e.operationId), ...(detail ? { detail: Object.freeze({ ...detail }) } : {}) });
}
function document(value: unknown): RegisteredDocument {
  const d = object(value), kind = d.kind as DocumentKind;
  if (!['pdf', 'markdown', 'html', 'text', 'code'].includes(kind) || !validLanguage(kind, d.language ?? null)) invalid();
  const fingerprint = d.fingerprint == null ? undefined : object(d.fingerprint);
  if (fingerprint && (typeof fingerprint.modifiedMs !== 'number' || !Number.isFinite(fingerprint.modifiedMs))) invalid();
  return Object.freeze({ id: token(d.id), registrationId: token(d.registrationId), fileRef: token(d.fileRef),
    displayName: string(d.displayName, true), displayPath: string(d.displayPath, true), kind,
    language: (d.language ?? null) as RegisteredDocument['language'], ...(fingerprint ? {
      fingerprint: Object.freeze({ size: integer(fingerprint.size), modifiedMs: fingerprint.modifiedMs as number }),
    } : {}) });
}
export { document as decodeRegisteredDocument };
function batch(value: unknown): RegistrationBatch {
  const b = object(value), indices = new Set<number>(), ids = new Set<string>();
  const index = (v: unknown) => {
    const i = integer(v, 255);
    if (indices.has(i)) invalid();
    indices.add(i); return i;
  };
  const successes = array(b.successes, 256).map(value => {
    const s = object(value), doc = document(s.document);
    if (ids.has(doc.id)) invalid();
    ids.add(doc.id);
    return Object.freeze({ inputIndex: index(s.inputIndex), document: doc });
  });
  const failures = array(b.failures, 256).map(value => {
    const f = object(value);
    return Object.freeze({ inputIndex: index(f.inputIndex), error: error(f.error),
      ...(f.displayName === undefined ? {} : { displayName: string(f.displayName, true) }) });
  });
  if (indices.size > 256) invalid();
  // Preserve native input order even if a future serializer changes array order.
  successes.sort((a, b) => a.inputIndex - b.inputIndex);
  failures.sort((a, b) => a.inputIndex - b.inputIndex);
  return Object.freeze({ successes: Object.freeze(successes), failures: Object.freeze(failures) });
}
function pending(value: unknown): PendingOpenEvents {
  const p = object(value), ids = new Set<string>();
  let sequence = -1;
  const events = array(p.events, 128).map(value => {
    const e = object(value), eventId = token(e.eventId), next = integer(e.sequence);
    if (next <= sequence || ids.has(eventId) || (e.origin !== 'system' && e.origin !== 'drop')) invalid();
    ids.add(eventId); sequence = next;
    return Object.freeze({ eventId, sequence: next, origin: e.origin, batch: batch(e.batch) });
  });
  const failures = array(p.failures, 256).map(value => {
    const code = string(value);
    if (!/^[A-Z][A-Z_]+$/.test(code)) invalid();
    return code;
  });
  const bulkBatches = p.bulkBatches === undefined ? undefined : array(p.bulkBatches,64).map(value => {
    if (!validateBulk('bulkProgress',value)) invalid(); return structuredClone(value) as BulkProgress;
  });
  return Object.freeze({ events: Object.freeze(events), failures: Object.freeze(failures),
    ...(bulkBatches ? {bulkBatches:Object.freeze(bulkBatches)} : {}) });
}
function fullscreen(value: unknown): FullscreenState {
  const f = object(value);
  return Object.freeze({ operationId: token(f.operationId, true), requested: boolean(f.requested),
    actual: boolean(f.actual), confirmed: boolean(f.confirmed) });
}

/** Listing does not transfer ownership. ACK true requires prior adoption by the caller. */
export function createDesktopClient(call: Invoke = invoke, subscribe: DesktopListen = listen) {
  async function command<T>(name: string, args: Record<string, unknown>, decode: (value: unknown) => T): Promise<T> {
    try { return decode(await call<unknown>(name, args)); }
    catch (cause) { throw nativeFailure(cause, name); }
  }
  async function on<T>(name: string, decode: (value: unknown) => T, handler: (value: T) => void,
    onError?: (failure: ReaderFailure) => void): Promise<() => void> {
    try {
      return await subscribe(name, event => {
        let value: T;
        try { value = decode(event.payload); }
        catch (cause) { onError?.(nativeFailure(cause, name)); return; }
        handler(value);
      });
    } catch (cause) { throw nativeFailure(cause, name); }
  }
  return {
    listPendingOpenEvents: () => command('list_pending_open_events', {}, pending),
    ackOpenEvent: (eventId: string, accepted: boolean): Promise<void> => command('ack_open_event', { eventId, accepted }, value => {
      if (value != null) invalid();
    }),
    getReaderFullscreenState: () => command('get_reader_fullscreen_state', {}, fullscreen),
    setReaderFullscreen: (operationId: string, requested: boolean) => command('set_reader_fullscreen', { operationId, fullscreen: requested }, value => {
      const state = fullscreen(value);
      if (state.operationId !== operationId || state.requested !== requested) invalid();
      return state;
    }),
    onOpenAvailable: (handler: () => void, onError?: (failure: ReaderFailure) => void) =>
      on('quickfile:open-events-available', value => { if (value != null) invalid(); }, handler, onError),
    onFullscreen: (handler: (state: FullscreenState) => void, onError?: (failure: ReaderFailure) => void) =>
      on('quickfile:reader-fullscreen-state', fullscreen, handler, onError),
  };
}
export type DesktopClient = ReturnType<typeof createDesktopClient>;
export const desktopClient = createDesktopClient();
