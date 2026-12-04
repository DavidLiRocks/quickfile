import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  sameActivation, sameWatch, validateContract,
  type AdoptProbeRequest, type AdoptProbeResult, type BaselineOwnerQuery, type BaselineOwnerState,
  type ContractValues, type FileChangeHint, type OperationQuery, type ProbeOperationResult,
  type ProbeRequest, type ProbeResult, type ReleaseProbeRequest, type SetActiveWatchRequest,
  type SetWatchResult, type TransferBaselineRequest, type TransferBaselineResult, type WatchControlState,
} from '../contracts/v03';
import { nativeFailure, type Invoke } from './client';
import type { DesktopListen } from './desktop-client';
import { canonicalJsonFingerprint } from '../contracts/canonical-json';

function invalid(): never { throw nativeFailure('IPC_PAYLOAD_INVALID', 'active_document'); }
function checked<K extends keyof ContractValues>(kind: K, value: unknown): ContractValues[K] {
  if (!validateContract(kind, value)) invalid();
  return structuredClone(value);
}
function control(value: WatchControlState): WatchControlState {
  if (value.snapshot && value.snapshot.binding.activationEpoch !== value.activationEpoch) invalid();
  return value;
}
function operation<T extends OperationQuery>(request: OperationQuery, result: T): T {
  if (request.documentId !== result.documentId || request.operationId !== result.operationId) invalid();
  return result;
}

/** Validated 0.3 boundary. Mutating commands keep the caller's operationId:
 * transport loss is uncertain and must be resolved by query, never an automatic
 * second adopt/transfer. This client owns no buffer, baseline or candidate lease.
 */
export function createActiveDocumentClient(call: Invoke = invoke, subscribe: DesktopListen = listen) {
  async function command<K extends keyof ContractValues>(name: string, response: K, request?: unknown): Promise<ContractValues[K]> {
    try {
      const value = await call<unknown>(name, request === undefined ? undefined : { request });
      return checked(response, value);
    } catch (cause) { throw nativeFailure(cause, name); }
  }
  return {
    async setActiveWatch(value: SetActiveWatchRequest): Promise<SetWatchResult> {
      const request = checked('setWatch', value);
      const result = await command('set_active_watch', 'setWatchResult', request);
      control(result.control);
      if (result.operationId !== request.operationId) invalid();
      if (result.status === 'applied' && (result.control.activationEpoch !== request.activationEpoch
        || (request.binding === null ? result.control.snapshot !== null
          : !result.control.snapshot || !sameActivation(request.binding, result.control.snapshot.binding)))) invalid();
      return result;
    },
    async getActiveWatchState(): Promise<WatchControlState> {
      return control(await command('get_active_watch_state', 'watchControl'));
    },
    async probe(value: ProbeRequest): Promise<ProbeResult> {
      const request = checked('probeRequest', value);
      const result = await command('probe_active_document', 'probe', request);
      if (!sameWatch(result.stamp, request.handle)
        || (result.status === 'candidate' && result.lease.generation !== request.generation)) invalid();
      return result;
    },
    async adopt(value: AdoptProbeRequest): Promise<AdoptProbeResult> {
      const request = checked('adopt', value);
      const result = await command('adopt_document_probe', 'adopted', request);
      if (!sameWatch(request.expected, result.previous) || request.probeToken !== result.probeToken
        || request.diskRevision !== result.diskRevision
        || (request.transferBaseline?.baseVersion ?? null) !== result.transferredBaseline) invalid();
      return result;
    },
    async release(value: ReleaseProbeRequest): Promise<ProbeOperationResult> {
      const request = checked('release', value);
      const result = operation(request, await command('release_document_probe', 'probeOperation', request));
      if (!['released', 'failed', 'pending'].includes(result.status)
        || (result.status === 'released' && result.probeToken !== request.probeToken)) invalid();
      return result;
    },
    async queryProbe(value: OperationQuery): Promise<ProbeOperationResult> {
      const request = checked('operationQuery', value);
      return operation(request, await command('get_document_probe_result', 'probeOperation', request));
    },
    async transferBaseline(value: TransferBaselineRequest): Promise<TransferBaselineResult> {
      const request = checked('transferBaseline', value);
      const result = operation(request, await command('transfer_text_baseline', 'baselineOperation', request));
      if (result.status === 'transferred' && (result.registrationId !== request.registrationId
        || result.previousRegistrationId !== request.previousRegistrationId || result.baseVersion !== request.baseVersion)) invalid();
      return result;
    },
    async queryTransfer(value: OperationQuery): Promise<TransferBaselineResult> {
      const request = checked('operationQuery', value);
      return operation(request, await command('get_text_baseline_transfer_result', 'baselineOperation', request));
    },
    async getBaselineOwner(value: BaselineOwnerQuery): Promise<BaselineOwnerState> {
      const request = checked('baselineOwnerQuery', value);
      const result = await command('get_text_baseline_owner', 'baselineOwner', request);
      if (request.documentId !== result.documentId || request.baseVersion !== result.baseVersion) invalid();
      return result;
    },
    /** A hint contains no authority. Even a large forged sequence never advances
     * local state; observeActiveWatch always queries native control after waking. */
    onWake(handler: (hint: FileChangeHint) => void): Promise<() => void> {
      return subscribe('quickfile:file-change', event => {
        if (validateContract('hint', event.payload)) handler(structuredClone(event.payload));
      });
    },
  };
}
export type ActiveDocumentClient = ReturnType<typeof createActiveDocumentClient>;
export type WatchCheckReason = 'initial' | 'wake' | 'resume';

/** Subscribe before the first authoritative query. One query plus one pending bit
 * bounds event storms. Resume dispatches even with unchanged sequence, so the
 * coordinator can force a real disk probe after sleep/focus or a missed event.
 * This helper does not select documents or prepare/adopt any content.
 */
export async function observeActiveWatch(
  client: Pick<ActiveDocumentClient, 'onWake' | 'getActiveWatchState'>,
  onState: (state: WatchControlState, reason: WatchCheckReason) => void,
  onError: (cause: unknown) => void,
  signal?: AbortSignal,
): Promise<{ recheck(): Promise<void>; dispose(): void }> {
  signal?.throwIfAborted();
  let disposed = false, ready = false, pending = false;
  let forced: WatchCheckReason | undefined = 'initial';
  let previous: WatchControlState | undefined;
  let running: Promise<void> | undefined;
  let unlisten: (() => void) | undefined;
  function dispose(): void {
    disposed = true; pending = false;
    unlisten?.(); unlisten = undefined;
    signal?.removeEventListener('abort', dispose);
  }
  function refresh(reason: WatchCheckReason): Promise<void> {
    if (disposed) return Promise.resolve();
    pending = true;
    if (reason !== 'wake') forced = reason;
    if (!ready) return Promise.resolve();
    if (!running) running = drain().finally(() => {
      running = undefined;
      if (pending && !disposed) void refresh('wake').catch(onError);
    });
    return running;
  }
  async function drain(): Promise<void> {
    while (pending && !disposed) {
      pending = false;
      const reason = forced ?? 'wake'; forced = undefined;
      const state = control(checked('watchControl', await client.getActiveWatchState()));
      if (disposed) return;
      // Only queried snapshots take part in ordering. An old reply cannot roll
      // back a newer epoch or the sequence for the exact same watch handle.
      if (previous && (state.activationEpoch < previous.activationEpoch
        || (state.activationEpoch === previous.activationEpoch && previous.snapshot && state.snapshot
          && sameWatch(state.snapshot.binding, previous.snapshot.binding)
          && state.snapshot.sequence < previous.snapshot.sequence))) continue;
      const changed = !previous || canonicalJsonFingerprint(previous) !== canonicalJsonFingerprint(state);
      previous = structuredClone(state);
      if (changed || reason !== 'wake') onState(state, reason);
    }
  }
  try {
    signal?.addEventListener('abort', dispose, { once: true });
    unlisten = await client.onWake(() => {
      pending = true;
      if (ready && !running) void refresh('wake').catch(onError);
    });
    if (disposed || signal?.aborted) {
      dispose(); signal?.throwIfAborted();
      throw new DOMException('Watch observer disposed', 'AbortError');
    }
    ready = true;
    await refresh('initial');
    return { recheck: () => refresh('resume'), dispose };
  } catch (cause) { dispose(); throw cause; }
}
