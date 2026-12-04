import { invoke } from '@tauri-apps/api/core';
import { decodeRegisteredDocument } from './desktop-client';
import { nativeFailure, type Invoke } from './client';
import type { RegisteredDocument } from '../domain/document';
export interface PreviewEvent { readonly eventId: string; readonly documentId: string | null }
export interface PreviewHistoryClient {
  next(): Promise<PreviewEvent | null>;
  claim(eventId: string): Promise<RegisteredDocument>;
  ack(eventId: string): Promise<void>;
}
export function createPreviewHistoryClient(call: Invoke = invoke): PreviewHistoryClient {
  async function command<T>(name: string, eventId?: string): Promise<T> {
    try { return await call<T>(name, eventId === undefined ? {} : { eventId }); }
    catch (cause) { throw nativeFailure(cause, name); }
  }
  return {
    async next() {
      const value = await command<PreviewEvent | null>('next_preview_history');
      if (value === null) return null;
      if (!value || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.eventId)
        || (value.documentId !== null && !/^[a-f0-9]{64}$/.test(value.documentId))) throw nativeFailure('IPC_PAYLOAD_INVALID', 'preview-history');
      return Object.freeze({ eventId: value.eventId, documentId: value.documentId });
    },
    claim: async eventId => decodeRegisteredDocument(await command('claim_preview_history', eventId)),
    ack: async eventId => { await command('ack_preview_history', eventId); },
  };
}
