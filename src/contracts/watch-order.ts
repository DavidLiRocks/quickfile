/** Native watch-order reference: every intent is checked before side effects. */
import { canonicalJsonFingerprint } from './canonical-json';
import { validateContract, sameWatch, type SetActiveWatchRequest, type SetWatchResult, type WatchControlState, type WatchHandle } from './v03';
export class WatchOrder {
  private readonly receipts = new Map<string, { request: string; result: SetWatchResult }>();
  state: WatchControlState = { activationEpoch: 0, snapshot: null };
  apply(request: SetActiveWatchRequest, watchId: string): SetWatchResult {
    const key = canonicalJsonFingerprint(request);
    if (!request || typeof request.operationId !== 'string') throw new Error('IPC_PAYLOAD_INVALID');
    const prior = this.receipts.get(request.operationId);
    if (prior) { if (prior.request !== key) throw new Error('OPERATION_REUSED'); return structuredClone(prior.result); }
    if (!validateContract('setWatch',request)) throw new Error('IPC_PAYLOAD_INVALID');
    const current = this.state.snapshot?.binding ?? null;
    const stopMatches = request.binding !== null || (request.expected === null ? current === null : current !== null && sameWatch(request.expected, current));
    const epochMatches = request.binding === null || request.binding.activationEpoch === request.activationEpoch;
    const status = request.activationEpoch > this.state.activationEpoch && stopMatches && epochMatches ? 'applied' : 'stale';
    if (status === 'applied') {
      const binding: WatchHandle | null = request.binding ? { ...request.binding, watchId } : null;
      this.state = { activationEpoch: request.activationEpoch, snapshot: binding ? { binding, sequence: 0, state: 'watching', latestHint: null } : null };
    }
    const result: SetWatchResult = { operationId: request.operationId, status, control: structuredClone(this.state) };
    this.receipts.set(request.operationId, { request: key, result: structuredClone(result) }); return result;
  }
}
export function probeNeedsCandidate(displayedDiskRevision: string | null, actualDiskRevision: string, forceCandidate: boolean): boolean {
  return forceCandidate || displayedDiskRevision !== actualDiskRevision;
}
