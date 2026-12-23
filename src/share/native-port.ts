import type { ShareErrorCode, ShareFailure, ShareReceipt, ShareTarget as NativeTarget, ShareTargetId } from '../contracts/v05-share';
import { ShareIpcError, type ShareClient } from '../native/share-client';
import type { SharePort, ShareResult, ShareTarget } from './flow';
import { shareText, type ShareReason } from './messages';

const targetNames = {
  feishu: 'Feishu', wechat: 'WeChat', dingtalk: 'DingTalk', teams: 'Microsoft Teams', slack: 'Slack',
} satisfies Record<ShareTargetId, string>;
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
    const reason = failure.field === 'message' ? 'messageTooLarge' : 'payloadTooLarge';
    return { state: 'rejected', reason, retryable: true };
  }
  const { code } = failure;
  const refreshPreferences = code === 'PREFERENCE_CHANGED' || code === 'PREFERENCE_UNAVAILABLE';
  const retryable = !['DOCUMENT_NOT_REGISTERED', 'REGISTRATION_EXPIRED', 'FILE_REPLACED', 'FILE_MISSING',
    'FILE_FORBIDDEN', 'FILE_TOO_LARGE', 'OPERATION_FORBIDDEN', 'OPERATION_REUSED', 'IPC_PAYLOAD_INVALID'].includes(code);
  return { state: 'rejected', reason: reasons[code] ?? 'targetRejected', retryable, refreshPreferences };
}

function receipt(reply: ShareReceipt): ShareResult {
  switch (reply.status) {
    case 'handedOff': return { state: 'compose-opened' };
    case 'sent': return { state: 'sent' };
    case 'rejected': return reject(reply.failure);
    case 'unknown': case 'preparing': case 'dispatching': return { state: 'unknown' };
  }
}

function targetRow(target: NativeTarget): ShareTarget {
  const { targetId, actions } = target;
  const support = actions[0].support;
  const reason = support.availability === 'unavailable' ? reasons[support.reason] ?? 'actionUnavailable' : undefined;
  return {
    id: targetId, reason,
    get name() {
      return targetId === 'feishu' || targetId === 'wechat' || targetId === 'dingtalk'
        ? shareText(targetId) : targetNames[targetId];
    },
  };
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
      return { targets: result.targets.map(targetRow), failedIds: result.failures.map(failure => failure.targetId) };
    },
    targetIcon: targetId => client.targetIcon(targetId as ShareTargetId),
    async prepare(file, target, signal) {
      try {
        const { planId, target: validated } = await client.prepare({
          documentId: file.documentId, registrationId: file.registrationId, targetId: target.id as ShareTargetId,
        });
        signal.throwIfAborted();
        const support = validated.actions[0].support;
        if (support.availability === 'unavailable') return { reason: reasons[support.reason] ?? 'actionUnavailable', retryable: true };
        return {
          actions: { compose: support.limits },
          async submit({ operationId, message }) {
            try { return receipt(await client.submit({ planId, operationId, message, action: 'message_compose' })); }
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
    async status(operationId) {
      return receipt(await client.getStatus({ operationId }));
    },
    openWeChatSettings: () => client.openWeChatSettings(),
    weChatServiceAvailable: () => client.weChatServiceAvailable(),
  };
}
