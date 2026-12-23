import type { ShareAction as NativeAction, ShareErrorCode, ShareFailure, ShareReceipt, ShareTarget as NativeTarget, ShareTargetId, SubmitShareRequest } from '../contracts/v05-share';
import { ShareIpcError, type ShareClient } from '../native/share-client';
import type { ShareAction, SharePlan, SharePort, ShareResult, ShareTarget } from './flow';
import { shareText, type ShareReason } from './messages';

const targetNames = {
  feishu: 'Feishu', wechat: 'WeChat', dingtalk: 'DingTalk', teams: 'Microsoft Teams', slack: 'Slack',
  claude_code: 'Claude Code', codex: 'Codex', workbuddy: 'WorkBuddy', pi: 'Pi',
} satisfies Record<ShareTargetId, string>;
const actionNames = { message_compose: 'compose', agent_draft: 'draft', agent_run: 'run' } as const;
const nativeActions = { compose: 'message_compose', draft: 'agent_draft', run: 'agent_run' } as const;
const reasons: Partial<Record<ShareErrorCode, ShareReason>> = {
  REGISTRATION_EXPIRED: 'error.registration_expired',
  DOCUMENT_NOT_REGISTERED: 'error.registration_expired',
  FILE_REPLACED: 'registrationChanged',
  FILE_MISSING: 'error.file_missing',
  FILE_FORBIDDEN: 'error.file_forbidden',
  FILE_CHANGED: 'error.file_changed',
  FILE_TOO_LARGE: 'attachmentTooLarge',
  ATTACHMENT_UNAVAILABLE: 'attachmentUnavailable',
  TARGET_NOT_INSTALLED: 'targetMissing',
  TARGET_CHANGED: 'targetChanged',
  TARGET_LOGIN_REQUIRED: 'targetLogin',
  TARGET_POLICY_RESTRICTED: 'targetPolicy',
  TARGET_UNSUPPORTED: 'targetUnsupported',
  TARGET_UNVERIFIED: 'targetUnsupported',
  WECHAT_SHARING_UNAVAILABLE: 'wechatSharingUnavailable',
  TARGET_PROBE_FAILED: 'targetCheck',
  TARGET_PROBE_TIMEOUT: 'targetCheck',
  TARGET_REJECTED: 'targetRejected',
  PLAN_EXPIRED: 'planExpired',
  PLAN_USED: 'planExpired',
  SHARE_BUSY: 'shareBusy',
  ACTION_UNAVAILABLE: 'actionUnavailable',
  PREFERENCE_CHANGED: 'preferenceChanged',
  PREFERENCE_UNAVAILABLE: 'preferencesUnavailable',
};

function reject(failure: ShareFailure): Extract<ShareResult, { state: 'rejected' }> {
  if (failure.code === 'PAYLOAD_TOO_LARGE') {
    const reason = failure.field === 'message' ? 'messageTooLarge'
      : failure.field === 'selection' ? 'selectionTooLarge' : 'payloadTooLarge';
    return { state: 'rejected', reason, retryable: failure.field !== 'selection' };
  }
  const { code } = failure;
  const refreshPreferences = code === 'PREFERENCE_CHANGED' || code === 'PREFERENCE_UNAVAILABLE';
  const retryable = !['DOCUMENT_NOT_REGISTERED', 'REGISTRATION_EXPIRED', 'FILE_REPLACED', 'FILE_MISSING',
    'FILE_FORBIDDEN', 'FILE_TOO_LARGE', 'OPERATION_FORBIDDEN', 'OPERATION_REUSED', 'IPC_PAYLOAD_INVALID'].includes(code);
  return { state: 'rejected', reason: reasons[code] ?? 'targetRejected', retryable, refreshPreferences };
}

function receipt(reply: ShareReceipt, action: ShareAction): ShareResult {
  switch (reply.status) {
    case 'awaitingAttachment':
      return { state: action === 'compose' ? 'attachment-pending' : 'unknown' };
    case 'handedOff':
      if (action === 'draft') return { state: 'draft-opened', resultToken: reply.resultToken };
      return { state: action === 'compose' ? 'compose-opened' : 'unknown' };
    case 'sent':
      return { state: action === 'compose' ? 'sent' : 'unknown' };
    case 'accepted':
      return { state: action === 'run' ? reply.status : 'unknown' };
    case 'finished':
      return action === 'run' ? { state: 'finished', reply: reply.reply, resultToken: reply.resultToken, codexThreadId: reply.codexThreadId } : { state: 'unknown' };
    case 'executionFailed':
      return { state: action === 'run' ? 'execution-failed' : 'unknown' };
    case 'rejected': return reject(reply.failure);
    case 'unknown': case 'preparing': case 'dispatching': return { state: 'unknown' };
  }
}

function targetRow(target: NativeTarget): ShareTarget {
  const { targetId, actions } = target;
  const group = actions[0]?.action === 'message_compose' ? 'message' : 'agents';
  const localized = targetId === 'feishu' || targetId === 'wechat' || targetId === 'dingtalk' ? shareText(targetId) : undefined;
  const unavailable = actions.every(item => item.support.availability === 'unavailable');
  const failure = unavailable && actions[0]?.support;
  const reason = failure && failure.availability === 'unavailable' ? reasons[failure.reason] ?? 'actionUnavailable' : undefined;
  return { id: targetId, name: localized ?? targetNames[targetId], group, reason };
}

const definitelyRejected = new Set<ShareErrorCode>([
  'PLAN_EXPIRED', 'SHARE_BUSY', 'OPERATION_FORBIDDEN',
  'ACTION_UNAVAILABLE', 'PAYLOAD_TOO_LARGE', 'WECHAT_SHARING_UNAVAILABLE',
]);

/** Adapts the validated native client to the workspace. File paths stay in the broker. */
export function nativeSharePort(client: ShareClient): SharePort {
  return {
    async discover(signal) {
      const result = await client.discover({ scanId: crypto.randomUUID() }, signal);
      return { targets: result.targets.map(targetRow), partial: result.failures.length > 0 };
    },
    targetIcon: targetId => client.targetIcon(targetId as ShareTargetId),
    async prepare(file, target, signal) {
      try {
        const { planId, target: validated, agentFileResults } = await client.prepare({
          documentId: file.documentId, registrationId: file.registrationId, targetId: target.id as ShareTargetId,
        });
        signal.throwIfAborted();
        if (target.group === 'agents' && !agentFileResults) return { reason: 'agentIntegrationUnavailable', retryable: false };
        const actions: SharePlan['actions'] = Object.fromEntries(validated.actions.map(({ action, support }) => [
          actionNames[action], support.availability === 'available' ? support.limits : reasons[support.reason] ?? 'actionUnavailable',
        ]));
        return {
          actions,
          async submit(input) {
            const base = { planId, operationId: input.operationId, message: input.message,
              ...(input.selection === undefined ? {} : { selection: input.selection }) };
            const action: NativeAction = nativeActions[input.action];
            let request: SubmitShareRequest;
            if (action === 'message_compose') request = { ...base, action };
            else if (!input.sourceBaseVersion && file.kind !== 'pdf') return { state: 'rejected', reason: 'prepareFailed', retryable: true };
            else if (action === 'agent_run') {
              if (input.preferenceRevision === undefined) return { state: 'rejected', reason: 'preferencesUnavailable', retryable: true, refreshPreferences: true };
              request = { ...base, action, preferenceRevision: input.preferenceRevision, sourceBaseVersion: input.sourceBaseVersion };
            } else request = { ...base, action, sourceBaseVersion: input.sourceBaseVersion };
            try { return receipt(await client.submit(request), input.action); }
            catch (cause) {
              if (cause instanceof ShareIpcError && cause.failure.code !== 'SHARE_TRANSPORT_FAILED' && definitelyRejected.has(cause.failure.code)) {
                return reject(cause.failure);
              }
              // A malformed or missing receipt can follow a completed native handoff.
              return { state: 'unknown' };
            }
          },
        };
      } catch (cause) {
        if (cause instanceof ShareIpcError && cause.failure.code !== 'SHARE_TRANSPORT_FAILED') return reject(cause.failure);
        return { reason: 'prepareFailed', retryable: true };
      }
    },
    async status(operationId, action) {
      return receipt(await client.getStatus({ operationId }), action);
    },
    async readAgentResult(resultToken) {
      try { return new TextEncoder().encode(await client.readAgentResult({ resultToken })); }
      catch (cause) {
        if (cause instanceof ShareIpcError && cause.failure.code === 'FILE_MISSING') return undefined;
        throw cause;
      }
    },
    releaseAgentResult: resultToken => client.releaseAgentResult({ resultToken }),
    openWeChatSettings: () => client.openWeChatSettings(),
    weChatServiceAvailable: () => client.weChatServiceAvailable(),
    openCodexChat: threadId => client.openCodexChat(threadId),
  };
}
