import { invoke } from '@tauri-apps/api/core';
import { validateBulk, type BulkAck, type BulkContractValues, type BulkProgress, type BulkSegment, type CancelBatch } from '../contracts/v03-bulk';
import { canonicalJsonFingerprint } from '../contracts/canonical-json';
import { nativeFailure, type Invoke } from './client';
import {retireOpenBatch,type RetireOpenBatch} from './bulk-retirement';

function invalid(): never { throw nativeFailure('IPC_PAYLOAD_INVALID', 'bulk_open'); }
function checked<K extends keyof BulkContractValues>(kind: K, value: unknown): BulkContractValues[K] {
  if (!validateBulk(kind, value)) invalid();
  return structuredClone(value) as BulkContractValues[K];
}
function batchId(value: string): void {
  if (!validateBulk('cancelBatch', { batchId: value, operationId: '00000000-0000-4000-8000-000000000000' })) invalid();
}
function progress(value: unknown, expectedBatch?: string): BulkProgress {
  const result = checked('bulkProgress', value);
  if ((expectedBatch !== undefined && result.batchId !== expectedBatch) || result.totalInputs < 1) invalid();
  const processed = result.acceptedCount + result.failedCount;
  // Counts and nextSegmentIndex describe ACKed segments, never a pending pull.
  if (processed !== Math.min(result.nextSegmentIndex * 256, result.totalInputs)
    || (result.status === 'active' && processed === result.totalInputs)
    || (result.status === 'completed' && result.nextSegmentIndex !== Math.ceil(result.totalInputs / 256))) invalid();
  return result;
}

export function parsePickerBatch(value: unknown): BulkProgress {
  const batch = progress(value);
  if (batch.origin !== 'picker' || batch.status !== 'active' || batch.sequence !== 0) invalid();
  return batch;
}

/** Frozen M0 DTOs only. A transport error after ACK/cancel is uncertain: callers
 * query state or retry the SAME operationId. This client never manufactures an
 * ACK, registers paths, releases documents, or exposes pending capabilities. */
export function createBulkOpenClient(call: Invoke = invoke) {
  async function command(name: string, args: Record<string, unknown>): Promise<unknown> {
    try { return await call<unknown>(name, args); } catch (cause) { throw nativeFailure(cause, name); }
  }
  return {
    async getSegment(id: string, segmentIndex: number): Promise<BulkSegment> {
      batchId(id);
      if (!Number.isSafeInteger(segmentIndex) || segmentIndex < 0 || segmentIndex >= 40) invalid();
      const result = checked('bulkSegment', await command('get_open_batch_segment', { batchId: id, segmentIndex }));
      if (result.batchId !== id || result.segmentIndex !== segmentIndex) invalid();
      return result;
    },
    async ack(value: BulkAck): Promise<BulkProgress> {
      const request = checked('bulkAck', value);
      const result = progress(await command('ack_open_batch_segment', { request }), request.batchId);
      if (result.status !== 'cancelled' && result.nextSegmentIndex <= request.segmentIndex) invalid();
      return result;
    },
    async cancel(value: CancelBatch, closeRequestId?: string): Promise<BulkProgress> {
      const request = checked('cancelBatch', value);
      const args = closeRequestId === undefined ? { request } : { request, closeRequestId };
      const result = progress(await command('cancel_open_batch', args), request.batchId);
      if (result.status === 'active') invalid();
      return result;
    },
    async getState(id: string): Promise<BulkProgress> {
      batchId(id);
      return progress(await command('get_open_batch_state', { batchId: id }), id);
    },
  };
}
export type BulkOpenClient = ReturnType<typeof createBulkOpenClient>;
export function createBulkOpenEntry(call: Invoke = invoke) {
  return {client:createBulkOpenClient(call),retire:(request:RetireOpenBatch)=>retireOpenBatch(call,request),async link(readToken:string,linkId:string,gestureId:string):Promise<BulkProgress>{
    try{const value=checked('bulkProgress',await call<unknown>('resolve_document_link',{readToken,linkId,gestureId,batch:true}));
      if(value.origin!=='link'||value.totalInputs!==1)invalid();return progress(value,value.batchId);
    }catch(cause){throw nativeFailure(cause,'resolve_document_link');}
  },async pick():Promise<BulkProgress|null>{
    try {const value=await call<unknown>('pick_documents');if(value===null)return null;
      return parsePickerBatch(value);
    }catch(cause){throw nativeFailure(cause,'pick_documents');}
  }};
}

/** Caller-owned high-water mark; no unbounded per-batch cache. Old ACK receipts
 * cannot roll counters backward or overwrite a later terminal state. */
export function mergeBulkProgress(previous: BulkProgress | null, incoming: BulkProgress): BulkProgress {
  const next = progress(incoming, incoming.batchId);
  if (!previous) return next;
  const current = progress(previous, previous.batchId);
  if (next.batchId !== current.batchId || next.totalInputs !== current.totalInputs || next.origin !== current.origin
    || canonicalJsonFingerprint(next.timing) !== canonicalJsonFingerprint(current.timing)) invalid();
  if (next.sequence < current.sequence) return current;
  if (next.sequence === current.sequence) {
    if (canonicalJsonFingerprint(next) !== canonicalJsonFingerprint(current)) invalid();
    return current;
  }
  if (next.acceptedCount < current.acceptedCount || next.failedCount < current.failedCount || next.nextSegmentIndex < current.nextSegmentIndex
    || (current.status !== 'active' && canonicalJsonFingerprint({ ...next, sequence: current.sequence }) !== canonicalJsonFingerprint(current))) invalid();
  return next;
}

/** Metadata order only. Consumer must await ACK/query proof before committing
 * these rows into Store; native owns registrations until that commit point. */
export function orderedBulkRows(value: BulkSegment) {
  const segment = checked('bulkSegment', value);
  return [
    ...segment.successes.map(row => ({ inputIndex: row.inputIndex, globalInputIndex: segment.globalInputOffset + row.inputIndex, status: 'success' as const, document: row.document })),
    ...segment.failures.map(row => ({ inputIndex: row.inputIndex, globalInputIndex: segment.globalInputOffset + row.inputIndex, status: 'failed' as const, error: row.error })),
  ].sort((a, b) => a.inputIndex - b.inputIndex);
}
