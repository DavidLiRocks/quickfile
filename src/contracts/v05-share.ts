export const SHARE_SCHEMA_VERSION = 1;
export const SHARE_TEXT_LIMIT = 64 * 1024;
export const SHARE_TARGETS = [
  'feishu', 'wechat', 'dingtalk', 'teams', 'slack',
] as const;
export type ShareTargetId = typeof SHARE_TARGETS[number];

export type ShareAction = 'message_compose';

const errorCodes = [
  'IPC_PAYLOAD_INVALID', 'OPERATION_FORBIDDEN', 'OPERATION_REUSED', 'OPERATION_NOT_FOUND',
  'PLAN_EXPIRED', 'PLAN_USED', 'SHARE_BUSY', 'TARGET_NOT_INSTALLED', 'TARGET_CHANGED',
  'WECHAT_SHARING_UNAVAILABLE', 'TARGET_UNVERIFIED', 'TARGET_UNSUPPORTED', 'TARGET_LOGIN_REQUIRED', 'TARGET_POLICY_RESTRICTED',
  'TARGET_PROBE_FAILED', 'TARGET_PROBE_TIMEOUT', 'TARGET_REJECTED',
  'ACTION_UNAVAILABLE', 'PREFERENCE_CHANGED', 'PREFERENCE_UNAVAILABLE', 'PAYLOAD_TOO_LARGE',
  'DOCUMENT_NOT_REGISTERED', 'REGISTRATION_EXPIRED', 'FILE_MISSING', 'FILE_FORBIDDEN', 'FILE_REPLACED',
  'FILE_CHANGED', 'FILE_TOO_LARGE', 'ATTACHMENT_UNAVAILABLE', 'INTERNAL',
] as const;
export type ShareErrorCode = typeof errorCodes[number];
export type SharePayloadField = 'message' | 'encoded';
export type ShareFailure =
  | { code: Exclude<ShareErrorCode, 'PAYLOAD_TOO_LARGE'> }
  | { code: 'PAYLOAD_TOO_LARGE'; field: SharePayloadField; limitBytes: number };

export interface DiscoverShareRequest { scanId: string }
export interface PrepareShareRequest { targetId: ShareTargetId; documentId: string; registrationId: string }
export type SubmitShareRequest = {
  planId: string;
  operationId: string;
  message: string;
  action: ShareAction;
};
export interface ShareStatusRequest { operationId: string }

export interface ShareLimits {
  messageBytes: number;
  encodedBytes?: number;
}
export type ShareReceiptKind = 'handoff' | 'send';
export interface ShareActionCapability {
  action: ShareAction;
  support:
    | { availability: 'available'; limits: ShareLimits; receipt: ShareReceiptKind; queryable: boolean }
    | { availability: 'unavailable'; reason: ShareErrorCode };
}
export interface ShareTarget {
  targetId: ShareTargetId;
  actions: readonly ShareActionCapability[];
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
}
const receiptStatuses = ['preparing', 'dispatching', 'handedOff', 'sent', 'unknown'] as const;
export type ShareReceipt = Versioned & {
  operationId: string;
} & (
  | { status: typeof receiptStatuses[number] }
  | { status: 'rejected'; failure: ShareFailure }
);

interface ShareContracts {
  discover: DiscoverShareRequest;
  prepare: PrepareShareRequest;
  submit: SubmitShareRequest;
  status: ShareStatusRequest;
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
const hash: Check = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) && value.length === 64;
const uint = (max: number, min = 0): Check => value =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
const targetId = oneOf(...SHARE_TARGETS);
const errorCode = oneOf(...errorCodes);
const version = { schemaVersion: oneOf(SHARE_SCHEMA_VERSION) };
const validText: Check = value => typeof value === 'string'
  && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value);
const encoder = new TextEncoder();
function object(value: unknown, required: Checks, optional: Checks = {}): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  return Object.keys(entry).every(key => Object.hasOwn(required, key) || Object.hasOwn(optional, key))
    && Object.entries(required).every(([key, check]) => Object.hasOwn(entry, key) && check(entry[key]))
    && Object.entries(optional).every(([key, check]) => !Object.hasOwn(entry, key) || check(entry[key]));
}

const limits: Check = value => object(value,
  { messageBytes: uint(SHARE_TEXT_LIMIT) },
  { encodedBytes: uint(0xffffffff, 1) },
);
const failure: Check = value => object(value, {
  code: oneOf(...errorCodes.filter(code => code !== 'PAYLOAD_TOO_LARGE')),
}) || object(value, {
  code: oneOf('PAYLOAD_TOO_LARGE'),
  field: oneOf('message', 'encoded'),
  limitBytes: uint(0xffffffff),
});

function capability(value: unknown): boolean {
  return object(value, {
    action: oneOf('message_compose'),
    support: support => object(support, { availability: oneOf('unavailable'), reason: errorCode })
      || object(support, { availability: oneOf('available'), limits, receipt: oneOf('handoff', 'send'), queryable: bool }),
  });
}

function target(value: unknown): boolean {
  return object(value, { targetId, actions: items => Array.isArray(items) && items.length === 1 && capability(items[0]) });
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
const receiptFields = { ...version, operationId: uuid };

const checks: Record<keyof ShareContracts, Check> = {
  discover: value => object(value, { scanId: uuid }),
  prepare: value => object(value, { targetId, documentId: hash, registrationId: uuid }),
  submit: value => object(value, { ...submitFields, action: oneOf('message_compose') }),
  status: value => object(value, { operationId: uuid }),
  discovery,
  plan: value => object(value, { ...version, planId: uuid, expiresInMs: uint(0xffffffff, 1), target }),
  receipt: value => object(value, { ...receiptFields, status: oneOf(...receiptStatuses) })
    || object(value, { ...receiptFields, status: oneOf('rejected'), failure }),
  failure,
};

export function validateShareContract<K extends keyof ShareContracts>(kind: K, value: unknown): value is ShareContracts[K] {
  return checks[kind](value);
}

export function shareTextFailure(
  value: Pick<SubmitShareRequest, 'message'>,
  budget: ShareLimits = { messageBytes: SHARE_TEXT_LIMIT },
): ShareFailure | undefined {
  const limitBytes = budget.messageBytes;
  if (value.message.length > limitBytes || encoder.encode(value.message).length > limitBytes) {
    return { code: 'PAYLOAD_TOO_LARGE', field: 'message', limitBytes };
  }
}
