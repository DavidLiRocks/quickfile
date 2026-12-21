import { validateBulk, type BulkContractValues, type BulkSegment, type BulkAck, type CancelBatch, type BulkProgress } from './v03-bulk';
/** Frozen 0.3 wire contracts. No invoke, watcher, settings IO or product wiring here. */
import { LIMITS } from '../domain/limits';
import type { ReaderError } from '../domain/errors';
import type { BufferVersion } from '../editor/buffers';
import type { DocumentBinding } from '../native/text-client';

export const SUPPORTED_LOCALES = ['en', 'zh-Hans', 'zh-Hant', 'ja', 'ko', 'de', 'fr', 'es', 'pt-BR', 'it', 'ru', 'ar', 'hi', 'id'] as const;
export type SupportedLocale = typeof SUPPORTED_LOCALES[number];
export type SplitPreference = { mode: 'minimum' } | { mode: 'ratio'; sourceRatio: number };
export interface AppSettingsV1 {
  schemaVersion: 1; revision: number; theme: 'auto' | 'light' | 'dark';
  locale: 'auto' | SupportedLocale; split: SplitPreference;
}
export interface WriteSettingsRequest { operationId: string; expectedRevision: number; value: Omit<AppSettingsV1, 'revision'> }
export interface SettingsReadResult { value: AppSettingsV1; writable: boolean; diagnostics: ReaderError[] }
export interface ActiveBinding extends DocumentBinding { activationEpoch: number }
export interface WatchHandle extends ActiveBinding { watchId: string }
export interface WatchSnapshot { binding: WatchHandle; sequence: number; state: 'watching' | 'unavailable' | 'stopped'; latestHint: 'changed' | 'missing' | null }
export interface FileChangeHint { binding: WatchHandle; sequence: number }
export interface SetActiveWatchRequest { operationId: string; activationEpoch: number; binding: ActiveBinding | null; expected: WatchHandle | null }
export interface WatchControlState { activationEpoch: number; snapshot: WatchSnapshot | null }
export interface SetWatchResult { operationId: string; status: 'applied' | 'stale'; control: WatchControlState }
/** Immutable candidate reads use existing read_document_bytes/end_document_read; resource authority is separate. */
export interface ProbeLease { kind: 'text' | 'pdf'; readToken: string; baseVersion: string | null; generation: number; byteLength: number; writable?: boolean }
export type ProbeResult =
  | { status: 'unchanged'; stamp: WatchHandle; diskRevision: string; writable?: boolean }
  | { status: 'candidate'; stamp: WatchHandle; probeToken: string; diskRevision: string; identityChanged: boolean; contentSha256: string; expiresInMs: number; lease: ProbeLease }
  | { status: 'unavailable'; stamp: WatchHandle; error: ReaderError };
export interface ProbeRequest { handle: WatchHandle; requestId: string; generation: number; displayedDiskRevision: string | null; forceCandidate: boolean }
export interface BaselineTransfer { baseVersion: string; previousRegistrationId: string }
export interface AdoptProbeRequest {
  operationId: string; expected: WatchHandle; probeToken: string; diskRevision: string;
  observedSequence: number; transferBaseline: BaselineTransfer | null;
}
export interface AdoptProbeResult {
  previous: WatchHandle; binding: WatchHandle; probeToken: string; diskRevision: string;
  lease: ProbeLease; transferredBaseline: string | null;
}
export interface ReleaseProbeRequest { operationId: string; documentId: string; probeToken: string }
export interface BaselineOwnerQuery { documentId: string; baseVersion: string }
export interface BaselineOwnerState extends BaselineOwnerQuery { ownerRegistrationId: string | null }
export interface OperationQuery { operationId: string; documentId: string }
export type ProbeOperationResult = OperationQuery & (
  | { status: 'unknown' | 'pending' }
  | { status: 'adopted'; result: AdoptProbeResult }
  | { status: 'released'; probeToken: string }
  | { status: 'failed'; error: ReaderError }
);
export interface TransferBaselineRequest extends DocumentBinding { operationId: string; previousRegistrationId: string; baseVersion: string }
export type TransferBaselineResult = OperationQuery & (
  | { status: 'unknown' | 'pending' }
  | { status: 'transferred'; registrationId: string; previousRegistrationId: string; baseVersion: string }
  | { status: 'failed'; error: ReaderError }
);
export const PROBE_TTL_MS = 30_000;
export const OPERATION_RECEIPT_TTL_MS = 300_000;
export interface ReloadGuard { binding: WatchHandle; requestId: string; observedSequence: number; expectedBuffer: BufferVersion | null; capturedDiskRevision: string }
/** Returned only by the save conflict/explicit-confirmation flow, never by a watcher. */
export interface ReplacementGrant extends DocumentBinding { conflictToken: string; baseVersion: string; diskRevision: string; singleUse: true }
export interface MigrationBoundary { schemaVersion: 1; transactionId: string; sessionSchemaVersion: 2; phase: 'validated' | 'staged' | 'publishing' | 'committed' | 'needs-choice'; sourceDigest: string; initialization: 'absent' | 'existing' | 'migration'; settings: AppSettingsV1 }
export interface ContractValues extends BulkContractValues {
  settings: AppSettingsV1; writeSettings: WriteSettingsRequest; settingsRead: SettingsReadResult;
  binding: ActiveBinding; watchControl: WatchControlState; setWatchResult: SetWatchResult; watch: WatchSnapshot; hint: FileChangeHint; setWatch: SetActiveWatchRequest;
  probeRequest: ProbeRequest; probe: ProbeResult; adopt: AdoptProbeRequest; adopted: AdoptProbeResult;
  release: ReleaseProbeRequest; reloadGuard: ReloadGuard; replacementGrant: ReplacementGrant;
  migration: MigrationBoundary; error: ReaderError; operationQuery: OperationQuery; probeOperation: ProbeOperationResult; transferBaseline: TransferBaselineRequest; baselineOperation: TransferBaselineResult; baselineOwnerQuery: BaselineOwnerQuery; baselineOwner: BaselineOwnerState;
}
export interface ContractCommands {
  get_text_baseline_owner: { request: BaselineOwnerQuery; response: BaselineOwnerState };
  get_open_batch_segment: { request: { batchId: string; segmentIndex: number }; response: BulkSegment };
  ack_open_batch_segment: { request: BulkAck; response: BulkProgress };
  cancel_open_batch: { request: CancelBatch; response: BulkProgress };
  get_open_batch_state: { request: { batchId: string }; response: BulkProgress };
  read_app_settings: { request: null; response: SettingsReadResult };
  write_app_settings: { request: WriteSettingsRequest; response: AppSettingsV1 };
  set_active_watch: { request: SetActiveWatchRequest; response: SetWatchResult };
  get_active_watch_state: { request: null; response: WatchControlState };
  probe_active_document: { request: ProbeRequest; response: ProbeResult };
  adopt_document_probe: { request: AdoptProbeRequest; response: AdoptProbeResult };
  release_document_probe: { request: ReleaseProbeRequest; response: ProbeOperationResult };
  get_document_probe_result: { request: OperationQuery; response: ProbeOperationResult };
  transfer_text_baseline: { request: TransferBaselineRequest; response: TransferBaselineResult };
  get_text_baseline_transfer_result: { request: OperationQuery; response: TransferBaselineResult };
}
export const CONTRACT_COMMANDS = ['read_app_settings', 'write_app_settings', 'set_active_watch', 'get_active_watch_state', 'probe_active_document', 'adopt_document_probe', 'release_document_probe', 'get_document_probe_result', 'transfer_text_baseline', 'get_text_baseline_transfer_result', 'get_open_batch_segment', 'ack_open_batch_segment', 'cancel_open_batch', 'get_open_batch_state', 'get_text_baseline_owner'] as const satisfies readonly (keyof ContractCommands)[];
export const DEFAULT_SETTINGS: AppSettingsV1 = { schemaVersion: 1, revision: 0, theme: 'auto', locale: 'auto', split: { mode: 'minimum' } };
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hashPattern = /^[0-9a-f]{64}$/;
type Check = (v: unknown) => boolean;
const uuid: Check = v => typeof v === 'string' && uuidPattern.test(v);
const hash: Check = v => typeof v === 'string' && hashPattern.test(v);
const counter: Check = v => Number.isSafeInteger(v) && (v as number) >= 0;
const bool: Check = v => typeof v === 'boolean';
const nullable = (check: Check): Check => v => v === null || check(v);
const choices = (...values: unknown[]): Check => v => values.includes(v);
function object(value: unknown, fields: Record<string, Check>, optional: Record<string, Check> = {}): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return Object.keys(row).every(k => Object.hasOwn(fields, k) || Object.hasOwn(optional, k))
    && Object.entries(fields).every(([k, check]) => Object.hasOwn(row, k) && check(row[k]))
    && Object.entries(optional).every(([k, check]) => !Object.hasOwn(row, k) || check(row[k]));
}
const split: Check = v => object(v, { mode: choices('minimum') }) || object(v, { mode: choices('ratio'), sourceRatio: x => typeof x === 'number' && Number.isFinite(x) && x > 0 && x < 1 });
const settingsFields = { schemaVersion: choices(1), theme: choices('auto', 'light', 'dark'), locale: choices('auto', ...SUPPORTED_LOCALES), split };
const settings: Check = v => object(v, { ...settingsFields, revision: counter });
const bindingFields = { documentId: hash, registrationId: uuid, activationEpoch: counter };
const handle: Check = v => object(v, { ...bindingFields, watchId: uuid });
const boundedText: Check = v => typeof v === 'string' && v.length > 0 && v.length <= 512;
const error: Check = v => object(v, { code: boundedText, scope: choices('document', 'resource', 'diagram', 'session'), messageKey: boundedText, retryable: bool, operationId: boundedText }, {
  detail: x => object(x, {}, { limit: counter, actual: counter, resourceLabel: boundedText, resourceReason: boundedText, resourceBase: boundedText }),
});
const lease: Check = v => {
  if (!object(v, { kind: choices('text', 'pdf'), readToken: uuid, baseVersion: nullable(uuid), generation: counter, byteLength: counter }, { writable: bool })) return false;
  const { kind, baseVersion, byteLength, writable } = v as ProbeLease;
  // The wire lease distinguishes text from PDF. TextSession checks the registered document kind.
  return kind === 'text' ? uuid(baseVersion) && byteLength <= (writable === false ? LIMITS.htmlBytes : writable ? LIMITS.htmlEditBytes : LIMITS.textBytes)
    : baseVersion === null && writable === undefined && byteLength <= LIMITS.pdfBytes;
};
const transfer: Check = v => object(v, { baseVersion: uuid, previousRegistrationId: uuid });
const buffer: Check = v => object(v, { documentId: hash, revision: counter, baseVersion: uuid });
const validators: Record<keyof ContractValues, Check> = {
  settings,
  bulkSegment: v => validateBulk('bulkSegment',v), bulkAck: v => validateBulk('bulkAck',v), cancelBatch: v => validateBulk('cancelBatch',v), bulkProgress: v => validateBulk('bulkProgress',v),
  writeSettings: v => object(v, { operationId: uuid, expectedRevision: counter, value: x => object(x, settingsFields) }),
  settingsRead: v => object(v, { value: settings, writable: bool, diagnostics: x => Array.isArray(x) && x.length <= 32 && x.every(error) }),
  binding: v => object(v, bindingFields),
  watch: v => object(v, { binding: handle, sequence: counter, state: choices('watching', 'unavailable', 'stopped'), latestHint: choices('changed', 'missing', null) }),
  hint: v => object(v, { binding: handle, sequence: counter }),
  setWatch: v => object(v, { operationId: uuid, activationEpoch: counter, binding: nullable(x => object(x, bindingFields)), expected: nullable(handle) })
    && ((v as SetActiveWatchRequest).binding === null || ((v as SetActiveWatchRequest).binding!.activationEpoch === (v as SetActiveWatchRequest).activationEpoch && (v as SetActiveWatchRequest).expected === null)),
  watchControl: v => object(v, { activationEpoch: counter, snapshot: nullable(x => validators.watch(x)) }),
  setWatchResult: v => object(v, { operationId: uuid, status: choices('applied', 'stale'), control: x => validators.watchControl(x) }),
  probeRequest: v => object(v, { handle, requestId: uuid, generation: counter, displayedDiskRevision: nullable(uuid), forceCandidate: bool }),
  probe: v => object(v, { status: choices('unchanged'), stamp: handle, diskRevision: uuid }, { writable: bool })
    || object(v, { status: choices('candidate'), stamp: handle, probeToken: uuid, diskRevision: uuid, identityChanged: bool, contentSha256: hash, expiresInMs: x => counter(x) && (x as number) <= PROBE_TTL_MS, lease })
    || object(v, { status: choices('unavailable'), stamp: handle, error }),
  adopt: v => object(v, { operationId: uuid, expected: handle, probeToken: uuid, diskRevision: uuid, observedSequence: counter, transferBaseline: nullable(transfer) })
    && ((v as AdoptProbeRequest).transferBaseline === null || (v as AdoptProbeRequest).transferBaseline!.previousRegistrationId === (v as AdoptProbeRequest).expected.registrationId),
  adopted: v => object(v, { previous: handle, binding: handle, probeToken: uuid, diskRevision: uuid, lease, transferredBaseline: nullable(uuid) })
    && (v as AdoptProbeResult).previous.documentId === (v as AdoptProbeResult).binding.documentId
    && (v as AdoptProbeResult).previous.activationEpoch === (v as AdoptProbeResult).binding.activationEpoch,
  release: v => object(v, { operationId: uuid, documentId: hash, probeToken: uuid }),
  reloadGuard: v => object(v, { binding: handle, requestId: uuid, observedSequence: counter, expectedBuffer: nullable(buffer), capturedDiskRevision: uuid })
    && ((v as ReloadGuard).expectedBuffer === null || (v as ReloadGuard).expectedBuffer!.documentId === (v as ReloadGuard).binding.documentId),
  replacementGrant: v => object(v, { documentId: hash, registrationId: uuid, conflictToken: uuid, baseVersion: uuid, diskRevision: uuid, singleUse: choices(true) }),
  migration: v => object(v, { schemaVersion: choices(1), transactionId: uuid, sessionSchemaVersion: choices(2), phase: choices('validated', 'staged', 'publishing', 'committed', 'needs-choice'), sourceDigest: hash, initialization: choices('absent', 'existing', 'migration'), settings }),
  error,
  baselineOwnerQuery: v => object(v, { documentId: hash, baseVersion: uuid }),
  baselineOwner: v => object(v, { documentId: hash, baseVersion: uuid, ownerRegistrationId: nullable(uuid) }),
  operationQuery: v => object(v, { operationId: uuid, documentId: hash }),
  probeOperation: v => object(v, { operationId: uuid, documentId: hash, status: choices('unknown', 'pending') })
    || (object(v, { operationId: uuid, documentId: hash, status: choices('adopted'), result: x => validators.adopted(x) })
      && (v as Extract<ProbeOperationResult, { status: 'adopted' }>).documentId === (v as Extract<ProbeOperationResult, { status: 'adopted' }>).result.binding.documentId)
    || object(v, { operationId: uuid, documentId: hash, status: choices('released'), probeToken: uuid })
    || object(v, { operationId: uuid, documentId: hash, status: choices('failed'), error }),
  transferBaseline: v => object(v, { operationId: uuid, documentId: hash, registrationId: uuid, previousRegistrationId: uuid, baseVersion: uuid }),
  baselineOperation: v => object(v, { operationId: uuid, documentId: hash, status: choices('unknown', 'pending') })
    || object(v, { operationId: uuid, documentId: hash, status: choices('transferred'), registrationId: uuid, previousRegistrationId: uuid, baseVersion: uuid })
    || object(v, { operationId: uuid, documentId: hash, status: choices('failed'), error }),
};
export function validateContract<K extends keyof ContractValues>(kind: K, value: unknown): value is ContractValues[K] { return Object.hasOwn(validators, kind) && validators[kind](value); }
export function sameActivation(a: ActiveBinding, b: ActiveBinding): boolean { return a.documentId === b.documentId && a.registrationId === b.registrationId && a.activationEpoch === b.activationEpoch; }
export function sameWatch(a: WatchHandle, b: WatchHandle): boolean { return sameActivation(a, b) && a.watchId === b.watchId; }
