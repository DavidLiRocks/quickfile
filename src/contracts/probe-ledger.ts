/** Executable ownership reference for the future broker; has no filesystem or invoke authority. */
import { canonicalJsonFingerprint } from './canonical-json';
import { sameWatch, PROBE_TTL_MS, OPERATION_RECEIPT_TTL_MS, type AdoptProbeRequest, type AdoptProbeResult, type OperationQuery, type ProbeLease, type ProbeOperationResult, type ReleaseProbeRequest, type TransferBaselineRequest, type TransferBaselineResult, type WatchHandle } from './v03';
interface Candidate { stamp: WatchHandle; diskRevision: string; lease: ProbeLease; expiresAt: number }
interface Receipt<T> { request: string; result: T; expiresAt: number }
export class ProbeLedger {
  private readonly candidates = new Map<string, Candidate>();
  private readonly baselines = new Map<string, string>();
  private readonly receipts = new Map<string, Receipt<ProbeOperationResult>>();
  private readonly transfers = new Map<string, Receipt<TransferBaselineResult>>();
  sequence = 0;
  constructor(public current: WatchHandle, public diskRevision: string, private readonly now: () => number = () => performance.now()) {}
  retainBaseline(baseVersion: string, owner: string): void { this.baselines.set(baseVersion, owner); }
  baselineOwner(baseVersion: string): string | undefined { return this.baselines.get(baseVersion); }
  cleanup(): void {
    for (const [token, x] of this.candidates) if (x.expiresAt <= this.now()) this.candidates.delete(token);
    for (const map of [this.receipts, this.transfers]) for (const [id, x] of map) if (x.expiresAt <= this.now()) map.delete(id);
  }
  prepare(token: string, lease: ProbeLease): void {
    this.cleanup();
    if (this.candidates.size >= 1) throw new Error('PROBE_LIMIT');
    this.candidates.set(token, { stamp: { ...this.current }, diskRevision: this.diskRevision, lease: { ...lease }, expiresAt: this.now() + PROBE_TTL_MS });
  }
  query(query: OperationQuery): ProbeOperationResult {
    this.cleanup(); const receipt = this.receipts.get(query.operationId);
    if (receipt && receipt.result.documentId !== query.documentId) throw new Error('OPERATION_FORBIDDEN');
    return receipt ? structuredClone(receipt.result) : { ...query, status: 'unknown' };
  }
  queryTransfer(query: OperationQuery): TransferBaselineResult {
    this.cleanup(); const receipt = this.transfers.get(query.operationId);
    if (receipt && receipt.result.documentId !== query.documentId) throw new Error('OPERATION_FORBIDDEN');
    return receipt ? structuredClone(receipt.result) : { ...query, status: 'unknown' };
  }
  /** Native implementation must revalidate disk bytes and apply these mutations under its lifecycle gate. */
  adopt(request: AdoptProbeRequest, next: WatchHandle): AdoptProbeResult {
    this.cleanup(); const key = canonicalJsonFingerprint({ kind: 'adopt', request }), prior = this.receipts.get(request.operationId);
    if (prior) { if (prior.request !== key || prior.result.status !== 'adopted') throw new Error('OPERATION_REUSED'); return structuredClone(prior.result.result); }
    if (this.receipts.size >= 512) throw new Error('OPERATION_LIMIT');
    const candidate = this.candidates.get(request.probeToken);
    if (!candidate || !sameWatch(request.expected, this.current) || !sameWatch(candidate.stamp, this.current)
      || request.diskRevision !== candidate.diskRevision || this.diskRevision !== candidate.diskRevision
      || request.observedSequence !== this.sequence) throw new Error('PROBE_STALE');
    if (next.documentId !== this.current.documentId || next.activationEpoch !== this.current.activationEpoch) throw new Error('BINDING_INVALID');
    const old = request.transferBaseline;
    if (old && (old.previousRegistrationId !== this.current.registrationId || this.baselines.get(old.baseVersion) !== old.previousRegistrationId)) throw new Error('BASE_EXPIRED');
    const previous = { ...this.current };
    if (old) this.baselines.set(old.baseVersion, next.registrationId); // Ownership only; bytes/revision stay old.
    if (candidate.lease.baseVersion) this.baselines.set(candidate.lease.baseVersion, next.registrationId);
    this.candidates.delete(request.probeToken); this.current = { ...next };
    // Sequence belongs to the exact watch handle, so only a changed handle starts at zero.
    if (!sameWatch(previous, next)) this.sequence = 0;
    const result: AdoptProbeResult = { previous, binding: { ...next }, probeToken: request.probeToken, diskRevision: candidate.diskRevision, lease: { ...candidate.lease }, transferredBaseline: old?.baseVersion ?? null };
    this.receipts.set(request.operationId, { request: key, expiresAt: this.now() + OPERATION_RECEIPT_TTL_MS, result: { status: 'adopted', operationId: request.operationId, documentId: next.documentId, result: structuredClone(result) } }); return result;
  }
  release(request: ReleaseProbeRequest): ProbeOperationResult {
    this.cleanup(); const key = canonicalJsonFingerprint({ kind: 'release', request }), prior = this.receipts.get(request.operationId);
    if (prior) { if (prior.request !== key) throw new Error('OPERATION_REUSED'); return structuredClone(prior.result); }
    if (this.receipts.size >= 512) throw new Error('OPERATION_LIMIT');
    const candidate = this.candidates.get(request.probeToken);
    if (candidate && candidate.stamp.documentId !== request.documentId) throw new Error('OPERATION_FORBIDDEN');
    // After adoption the candidate is gone. Its baselines belong to TextSession; late release is inert.
    this.candidates.delete(request.probeToken);
    const result: ProbeOperationResult = { ...request, status: 'released' };
    this.receipts.set(request.operationId, { request: key, result, expiresAt: this.now() + OPERATION_RECEIPT_TTL_MS }); return structuredClone(result);
  }
  transfer(request: TransferBaselineRequest): TransferBaselineResult {
    this.cleanup(); const key = canonicalJsonFingerprint(request), prior = this.transfers.get(request.operationId);
    if (prior) { if (prior.request !== key) throw new Error('OPERATION_REUSED'); return structuredClone(prior.result); }
    if (this.transfers.size >= 512) throw new Error('OPERATION_LIMIT');
    if (request.documentId !== this.current.documentId || request.registrationId !== this.current.registrationId || this.baselines.get(request.baseVersion) !== request.previousRegistrationId) throw new Error('BASE_EXPIRED');
    this.baselines.set(request.baseVersion, request.registrationId);
    const result: TransferBaselineResult = { status: 'transferred', operationId: request.operationId, documentId: request.documentId, registrationId: request.registrationId, previousRegistrationId: request.previousRegistrationId, baseVersion: request.baseVersion };
    this.transfers.set(request.operationId, { request: key, result, expiresAt: this.now() + OPERATION_RECEIPT_TTL_MS }); return structuredClone(result);
  }
  releaseBaseline(baseVersion: string, owner: string): void { if (this.baselines.get(baseVersion) === owner) this.baselines.delete(baseVersion); }
}
