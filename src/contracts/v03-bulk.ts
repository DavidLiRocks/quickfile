import { validateContract } from './v03';
import type { ReaderError } from '../domain/errors';
export interface BulkDocument {
  id: string; registrationId: string; fileRef: string; displayName: string; displayPath: string;
  kind: 'markdown' | 'html' | 'pdf' | 'text' | 'code'; language: string | null;
  fingerprint: { size: number; modifiedMs: number };
}
export interface BulkSegment {
  batchId: string; segmentIndex: number; globalInputOffset: number; inputCount: number; totalInputs: number;
  successes: { inputIndex: number; document: BulkDocument }[];
  failures: { inputIndex: number; error: ReaderError }[];
  done: boolean;
}
export interface BulkAck { batchId: string; operationId: string; segmentIndex: number }
export interface CancelBatch { batchId: string; operationId: string }
export interface BulkProgress {
  batchId: string; sequence: number; totalInputs: number; acceptedCount: number; failedCount: number;
  nextSegmentIndex: number; status: 'active' | 'completed' | 'cancelled';
  origin: 'picker' | 'finder' | 'explorer' | 'drop' | 'session' | 'link'; timing: { clockId: string; startedNs: string };
}
export interface BulkContractValues { bulkSegment: BulkSegment; bulkAck: BulkAck; cancelBatch: CancelBatch; bulkProgress: BulkProgress }
const counter = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
function shape(v: unknown, keys: string[]): v is Record<string, unknown> { return !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k)); }
const text = (v: unknown, max: number) => typeof v === 'string' && v.length > 0 && v.length <= max;
function document(v: unknown): boolean {
  if (!shape(v,['id','registrationId','fileRef','displayName','displayPath','kind','language','fingerprint'])) return false;
  if (!validateContract('binding',{ documentId:v.id,registrationId:v.registrationId,activationEpoch:0 }) || !uuid(v.fileRef) || !text(v.displayName,1024) || !text(v.displayPath,8192)) return false;
  if (!['markdown','html','pdf','text','code'].includes(v.kind as string)) return false;
  if (v.kind === 'code' ? !['json','xml','javascript','jsx','typescript','tsx','css','python','go'].includes(v.language as string) : v.language !== null) return false;
  return shape(v.fingerprint,['size','modifiedMs']) && counter(v.fingerprint.size) && typeof v.fingerprint.modifiedMs === 'number' && Number.isFinite(v.fingerprint.modifiedMs) && v.fingerprint.modifiedMs >= 0;
}
export function validateBulk(kind: keyof BulkContractValues, value: unknown): boolean {
  if (kind === 'bulkAck') return shape(value,['batchId','operationId','segmentIndex']) && uuid(value.batchId) && uuid(value.operationId) && counter(value.segmentIndex) && value.segmentIndex < 40;
  if (kind === 'cancelBatch') return shape(value,['batchId','operationId']) && uuid(value.batchId) && uuid(value.operationId);
  if (kind === 'bulkSegment') {
    if (!shape(value,['batchId','segmentIndex','globalInputOffset','inputCount','totalInputs','successes','failures','done']) || !uuid(value.batchId)) return false;
    const v = value as unknown as BulkSegment;
    if (![v.segmentIndex,v.globalInputOffset,v.inputCount,v.totalInputs].every(counter) || v.totalInputs < 1 || v.totalInputs > 10000 || v.globalInputOffset !== v.segmentIndex * 256 || v.globalInputOffset >= v.totalInputs || v.inputCount !== Math.min(256,v.totalInputs-v.globalInputOffset) || v.done !== (v.globalInputOffset+v.inputCount===v.totalInputs) || !Array.isArray(v.successes) || !Array.isArray(v.failures)) return false;
    if (v.successes.length+v.failures.length !== v.inputCount) return false;
    // IPC arrays may contain null, arrays or primitives. Validate every row before field access.
    if (!v.successes.every(x => shape(x,['inputIndex','document']) && document(x.document))
      || !v.failures.every(x => shape(x,['inputIndex','error']) && validateContract('error',x.error))) return false;
    const indices = new Set<number>();
    for (const x of [...v.successes,...v.failures]) { if (!counter(x.inputIndex) || x.inputIndex >= v.inputCount || indices.has(x.inputIndex)) return false; indices.add(x.inputIndex); }
    return true;
  }
  if (kind === 'bulkProgress') {
    if (!shape(value,['batchId','sequence','totalInputs','acceptedCount','failedCount','nextSegmentIndex','status','origin','timing'])) return false;
    const v = value as unknown as BulkProgress;
    return uuid(v.batchId) && [v.sequence,v.totalInputs,v.acceptedCount,v.failedCount,v.nextSegmentIndex].every(counter) && v.totalInputs <= 10000 && v.acceptedCount+v.failedCount <= v.totalInputs && v.nextSegmentIndex <= Math.ceil(v.totalInputs/256)
      && ['active','completed','cancelled'].includes(v.status) && (v.status !== 'completed' || v.acceptedCount+v.failedCount===v.totalInputs)
      && ['picker','finder','explorer','drop','session','link'].includes(v.origin) && shape(v.timing,['clockId','startedNs']) && text(v.timing.clockId,512) && typeof v.timing.startedNs === 'string' && /^\d{1,24}$/.test(v.timing.startedNs);
  }
  return false;
}
