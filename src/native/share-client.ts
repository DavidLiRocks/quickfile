import { invoke } from '@tauri-apps/api/core';
import {
  shareTextFailure, validateShareContract, type DiscoverShareRequest, type PrepareShareRequest,
  type ShareAgentResultRequest, type ShareDiscovery, type ShareFailure, type SharePlan, type ShareReceipt, type ShareStatusRequest,
  type ShareTargetId, SHARE_TARGETS, type SubmitShareRequest,
} from '../contracts/v05-share';

export class ShareIpcError extends Error {
  constructor(readonly failure: ShareFailure | { code: 'SHARE_TRANSPORT_FAILED' }) {
    super(failure.code);
    this.name = 'ShareIpcError';
  }
}

function invalid(): never {
  throw new ShareIpcError({ code: 'IPC_PAYLOAD_INVALID' });
}

function abortable<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    void pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

type ShareInvoke = (command: string, args: { request: object }) => Promise<unknown>;

export function createShareClient(call: ShareInvoke = invoke) {
  async function command(name: string, request: object): Promise<unknown> {
    try {
      return await call(name, { request });
    } catch (cause) {
      throw new ShareIpcError(
        validateShareContract('failure', cause) ? cause : { code: 'SHARE_TRANSPORT_FAILED' },
      );
    }
  }

  return {
    async discover(request: DiscoverShareRequest, signal?: AbortSignal): Promise<ShareDiscovery> {
      if (!validateShareContract('discover', request)) invalid();
      signal?.throwIfAborted();
      const scanId = request.scanId;
      const result = await abortable(command('discover_share_targets', { scanId }), signal);
      signal?.throwIfAborted();
      if (!validateShareContract('discovery', result) || result.scanId !== scanId) invalid();
      return result;
    },
    async targetIcon(targetId: ShareTargetId): Promise<string | undefined> {
      if (!SHARE_TARGETS.includes(targetId)) invalid();
      const result = await command('share_target_icon', { targetId });
      if (result === null || result === undefined) return undefined;
      if (typeof result !== 'string' || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(result)) invalid();
      return result;
    },
    async prepare(request: PrepareShareRequest): Promise<SharePlan> {
      if (!validateShareContract('prepare', request)) invalid();
      const { targetId } = request;
      const result = await command('prepare_share', { ...request });
      if (!validateShareContract('plan', result) || result.target.targetId !== targetId) invalid();
      return result;
    },
    async submit(request: SubmitShareRequest): Promise<ShareReceipt> {
      if (!validateShareContract('submit', request)) invalid();
      const failure = shareTextFailure(request);
      if (failure) throw new ShareIpcError(failure);
      const { operationId } = request;
      const result = await command('submit_share', { ...request });
      if (!validateShareContract('receipt', result) || result.operationId !== operationId) invalid();
      return result;
    },
    async getStatus(request: ShareStatusRequest): Promise<ShareReceipt> {
      if (!validateShareContract('status', request)) invalid();
      const { operationId } = request;
      const result = await command('get_share_status', { operationId });
      if (!validateShareContract('receipt', result) || result.operationId !== operationId) invalid();
      return result;
    },
    async readAgentResult(request: ShareAgentResultRequest): Promise<string> {
      if (!validateShareContract('agentResultRequest', request)) invalid();
      const result = await command('share_agent_read_result', { resultToken: request.resultToken });
      if (!validateShareContract('agentResult', result)) invalid();
      return result;
    },
    async releaseAgentResult(request: ShareAgentResultRequest): Promise<void> {
      if (!validateShareContract('agentResultRequest', request)) invalid();
      await command('share_agent_release_result', { resultToken: request.resultToken });
    },
    async weChatServiceAvailable(): Promise<boolean> {
      const value = await command('share_wechat_service_available', {});
      if (typeof value !== 'boolean') invalid();
      return value;
    },
    async openWeChatSettings(): Promise<void> {
      await command('share_open_wechat_settings', {});
    },
    async openCodexChat(threadId: string): Promise<void> {
      await command('share_open_codex_chat', { threadId });
    },
  };
}

export type ShareClient = ReturnType<typeof createShareClient>;
