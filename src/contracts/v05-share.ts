export const SHARE_SCHEMA_VERSION = 1;
export const SHARE_TEXT_LIMIT = 64 * 1024;
export const SHARE_TARGETS = [
  'feishu', 'wechat', 'dingtalk', 'teams', 'slack', 'claude_code', 'codex', 'workbuddy', 'pi',
] as const;
export type ShareTargetId = typeof SHARE_TARGETS[number];

const messageActions = ['message_compose'] as const;
const agentActions = ['agent_draft', 'agent_run'] as const;
export type ShareAction = typeof messageActions[number] | typeof agentActions[number];
export function shareActions(targetId: ShareTargetId): readonly ShareAction[] {
  return SHARE_TARGETS.indexOf(targetId) < 5 ? messageActions : agentActions;
}

const errorCodes = [
  'IPC_PAYLOAD_INVALID', 'OPERATION_FORBIDDEN', 'OPERATION_REUSED', 'OPERATION_NOT_FOUND',
  'PLAN_EXPIRED', 'PLAN_USED', 'SHARE_BUSY', 'TARGET_NOT_INSTALLED', 'TARGET_CHANGED',
  'WECHAT_SHARING_UNAVAILABLE', 'TARGET_UNVERIFIED', 'TARGET_UNSUPPORTED', 'TARGET_LOGIN_REQUIRED', 'TARGET_POLICY_RESTRICTED',
  'TARGET_PROBE_FAILED', 'TARGET_PROBE_TIMEOUT', 'TARGET_REJECTED', 'TARGET_EXECUTION_FAILED',
  'ACTION_UNAVAILABLE', 'PREFERENCE_CHANGED', 'PREFERENCE_UNAVAILABLE', 'PAYLOAD_TOO_LARGE',
  'DOCUMENT_NOT_REGISTERED', 'REGISTRATION_EXPIRED', 'FILE_MISSING', 'FILE_FORBIDDEN', 'FILE_REPLACED',
  'FILE_CHANGED', 'FILE_TOO_LARGE', 'ATTACHMENT_UNAVAILABLE', 'INTERNAL',
] as const;
export type ShareErrorCode = typeof errorCodes[number];
export type SharePayloadField = 'message' | 'selection' | 'encoded';
export type ShareFailure =
  | { code: Exclude<ShareErrorCode, 'PAYLOAD_TOO_LARGE'> }
  | { code: 'PAYLOAD_TOO_LARGE'; field: SharePayloadField; limitBytes: number };

export interface DiscoverShareRequest { scanId: string }
export interface PrepareShareRequest { targetId: ShareTargetId; documentId: string; registrationId: string }
export type SubmitShareRequest = {
  planId: string;
  operationId: string;
  message: string;
  selection?: string;
} & (
  | { action: 'agent_run'; preferenceRevision: number; sourceBaseVersion?: string }
  | { action: 'agent_draft'; preferenceRevision?: never; sourceBaseVersion?: string }
  | { action: 'message_compose'; preferenceRevision?: never; sourceBaseVersion?: never }
);
export interface ShareStatusRequest { operationId: string }
export interface ShareAgentResultRequest { resultToken: string }

export interface ShareLimits {
  messageBytes: number;
  selectionBytes: number;
  encodedBytes?: number;
}
export type ShareReceiptKind = 'handoff' | 'send' | 'task';
export interface ShareActionCapability {
  action: ShareAction;
  support:
    | { availability: 'available'; limits: ShareLimits; receipt: ShareReceiptKind; queryable: boolean }
    | { availability: 'unavailable'; reason: ShareErrorCode };
}
export interface ShareTarget {
  targetId: ShareTargetId;
  actions: readonly ShareActionCapability[];
  projectDraft: boolean;
}
interface Versioned { schemaVersion: typeof SHARE_SCHEMA_VERSION }
export interface ShareDiscovery extends Versioned {
  scanId: string;
  targets: readonly ShareTarget[];
  failures: readonly { targetId: ShareTargetId; reason: ShareErrorCode }[];
}
export interface SharePlan extends Versioned {
  planId: string;
  expiresInMs: number;
  target: ShareTarget;
  agentFileResults?: true;
}
const receiptStatuses = ['preparing', 'dispatching', 'awaitingAttachment', 'accepted', 'sent', 'unknown'] as const;
export type ShareReceipt = Versioned & {
  operationId: string;
} & (
  | { status: typeof receiptStatuses[number] }
  | { status: 'handedOff'; resultToken?: string }
  | { status: 'finished'; resultToken?: string; reply?: string; codexThreadId?: string }
  | { status: 'rejected' | 'executionFailed'; failure: ShareFailure }
);

interface ShareContracts {
  discover: DiscoverShareRequest;
  prepare: PrepareShareRequest;
  submit: SubmitShareRequest;
  status: ShareStatusRequest;
  agentResultRequest: ShareAgentResultRequest;
  agentResult: string;
  discovery: ShareDiscovery;
  plan: SharePlan;
  receipt: ShareReceipt;
  failure: ShareFailure;
}
type Check = (value: unknown) => boolean;
type Checks = Readonly<Record<string, Check>>;
const oneOf = (...values: unknown[]): Check => value => values.includes(value);
const bool: Check = value => typeof value === 'boolean';
const uuid: Check = value => typeof value === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
  && value.length === 36;
const codexThreadId: Check = value => typeof value === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[47][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const hash: Check = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) && value.length === 64;
const uint = (max: number, min = 0): Check => value =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
const targetId = oneOf(...SHARE_TARGETS);
const errorCode = oneOf(...errorCodes);
const version = { schemaVersion: oneOf(SHARE_SCHEMA_VERSION) };
const validText: Check = value => typeof value === 'string'
  && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value);
const encoder = new TextEncoder();
const agentReply: Check = value => typeof value === 'string' && value.length > 0
  && value.length <= 8192 && validText(value) && encoder.encode(value).length <= 8192;

function object(value: unknown, required: Checks, optional: Checks = {}): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  return Object.keys(entry).every(key => Object.hasOwn(required, key) || Object.hasOwn(optional, key))
    && Object.entries(required).every(([key, check]) => Object.hasOwn(entry, key) && check(entry[key]))
    && Object.entries(optional).every(([key, check]) => !Object.hasOwn(entry, key) || check(entry[key]));
}

const limits: Check = value => object(value,
  { messageBytes: uint(SHARE_TEXT_LIMIT), selectionBytes: uint(SHARE_TEXT_LIMIT) },
  { encodedBytes: uint(0xffffffff, 1) },
);
const failure: Check = value => object(value, {
  code: oneOf(...errorCodes.filter(code => code !== 'PAYLOAD_TOO_LARGE')),
}) || object(value, {
  code: oneOf('PAYLOAD_TOO_LARGE'),
  field: oneOf('message', 'selection', 'encoded'),
  limitBytes: uint(0xffffffff),
});

function capability(value: unknown, action: ShareAction): boolean {
  const kinds: ShareReceiptKind[] = action === 'agent_run' ? ['task']
    : action === 'agent_draft' ? ['handoff'] : ['handoff', 'send'];
  return object(value, {
    action: oneOf(action),
    support: support => object(support, { availability: oneOf('unavailable'), reason: errorCode })
      || object(support, { availability: oneOf('available'), limits, receipt: oneOf(...kinds), queryable: bool }),
  });
}

function target(value: unknown): boolean {
  if (!object(value, { targetId, actions: Array.isArray, projectDraft: bool })) return false;
  const candidate = value as ShareTarget;
  const actions = shareActions(candidate.targetId);
  return (!candidate.projectDraft || actions.includes('agent_draft'))
    && candidate.actions.length === actions.length
    && actions.every((action, index) => capability(candidate.actions[index], action));
}

const discoveryFailure: Check = value => object(value, { targetId, reason: errorCode });
const list = (check: Check): Check => value => Array.isArray(value)
  && value.length <= SHARE_TARGETS.length
  && Array.from(value).every(check);

function discovery(value: unknown): boolean {
  if (!object(value, { ...version, scanId: uuid, targets: list(target), failures: list(discoveryFailure) })) return false;
  const result = value as ShareDiscovery;
  const ids = [...result.targets, ...result.failures].map(entry => entry.targetId);
  return new Set(ids).size === ids.length;
}

const submitFields = { planId: uuid, operationId: uuid, message: validText };
const optionalSelection = { selection: validText };
const receiptFields = { ...version, operationId: uuid };

const checks: Record<keyof ShareContracts, Check> = {
  discover: value => object(value, { scanId: uuid }),
  prepare: value => object(value, { targetId, documentId: hash, registrationId: uuid }),
  submit: value => object(value, {
    ...submitFields, action: oneOf('agent_run'), preferenceRevision: uint(Number.MAX_SAFE_INTEGER),
  }, { ...optionalSelection, sourceBaseVersion: uuid }) || object(value, {
    ...submitFields, action: oneOf('agent_draft'),
  }, { ...optionalSelection, sourceBaseVersion: uuid }) || object(value, {
    ...submitFields, action: oneOf('message_compose'),
  }, optionalSelection),
  status: value => object(value, { operationId: uuid }),
  agentResultRequest: value => object(value, { resultToken: uuid }),
  agentResult: value => typeof value === 'string' && value.length <= 5 * 1024 * 1024
    && validText(value) && encoder.encode(value).length <= 5 * 1024 * 1024,
  discovery,
  plan: value => object(value, { ...version, planId: uuid, expiresInMs: uint(0xffffffff, 1), target }, { agentFileResults: oneOf(true) }),
  receipt: value => object(value, { ...receiptFields, status: oneOf(...receiptStatuses) })
    || object(value, { ...receiptFields, status: oneOf('handedOff') }, { resultToken: uuid })
    || object(value, { ...receiptFields, status: oneOf('finished') }, { resultToken: uuid, reply: agentReply, codexThreadId })
    || object(value, { ...receiptFields, status: oneOf('rejected', 'executionFailed'), failure }),
  failure,
};

export function validateShareContract<K extends keyof ShareContracts>(kind: K, value: unknown): value is ShareContracts[K] {
  return checks[kind](value);
}

export function shareTextFailure(
  value: Pick<SubmitShareRequest, 'message' | 'selection'>,
  budget: ShareLimits = { messageBytes: SHARE_TEXT_LIMIT, selectionBytes: SHARE_TEXT_LIMIT },
): ShareFailure | undefined {
  for (const [field, limitBytes] of [['message', budget.messageBytes], ['selection', budget.selectionBytes]] as const) {
    const text = value[field] ?? '';
    if (text.length > limitBytes || encoder.encode(text).length > limitBytes) {
      return { code: 'PAYLOAD_TOO_LARGE', field, limitBytes };
    }
  }
}
