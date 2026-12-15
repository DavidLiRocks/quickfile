import { expect, it, vi } from 'vitest';
import { createShareClient } from '../../src/native/share-client';
import { nativeSharePort } from '../../src/share/native-port';

it('refreshes WeChat extension availability and submits a file-only handoff', async () => {
  const call = vi.fn();
  const port = nativeSharePort(createShareClient(call));
  const signal = new AbortController().signal;
  const target = (support: object) => ({
    targetId: 'wechat', projectDraft: false, actions: [{ action: 'message_compose', support }],
  });
  const enabled = target({
    availability: 'available', limits: { messageBytes: 0, selectionBytes: 0 }, receipt: 'handoff', queryable: false,
  });
  const disabled = target({ availability: 'unavailable', reason: 'WECHAT_SHARING_UNAVAILABLE' });
  for (const entry of [disabled, enabled]) {
    call.mockImplementationOnce(async (_, { request }) => ({
      schemaVersion: 1, scanId: request.scanId, targets: [entry], failures: [],
    }));
  }
  expect((await port.discover(signal)).targets[0].reason).toBe('wechatSharingUnavailable');
  const [wechat] = (await port.discover(signal)).targets;
  expect(wechat.reason).toBeUndefined();
  const planId = crypto.randomUUID(), operationId = crypto.randomUUID();
  call.mockResolvedValueOnce({ schemaVersion: 1, planId, expiresInMs: 120000, target: enabled })
    .mockResolvedValueOnce({ schemaVersion: 1, operationId, status: 'handedOff' });
  const plan = await port.prepare({
    documentId: 'f'.repeat(64), registrationId: crypto.randomUUID(), name: '微信 测试.md', dirty: true,
  }, wechat, signal);
  if (!('submit' in plan)) throw new Error('Expected a file-sharing plan');
  expect(plan.actions.compose).toEqual({ messageBytes: 0, selectionBytes: 0 });
  await expect(plan.submit({ action: 'compose', operationId, message: '' })).resolves.toEqual({ state: 'compose-opened' });
  expect(call).toHaveBeenLastCalledWith('submit_share', {
    request: { action: 'message_compose', planId, operationId, message: '' },
  });
});

it('requests only the fixed WeChat settings destination with no file or URL', async () => {
  const call = vi.fn().mockResolvedValue(undefined);
  await nativeSharePort(createShareClient(call)).openWeChatSettings?.();
  expect(call).toHaveBeenCalledExactlyOnceWith('share_open_wechat_settings', { request: {} });
});

it('accepts only a boolean when checking for the sharing service', async () => {
  const call = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true).mockResolvedValueOnce('true');
  const port = nativeSharePort(createShareClient(call));
  await expect(port.weChatServiceAvailable?.()).resolves.toBe(false);
  await expect(port.weChatServiceAvailable?.()).resolves.toBe(true);
  await expect(port.weChatServiceAvailable?.()).rejects.toMatchObject({ failure: { code: 'IPC_PAYLOAD_INVALID' } });
  expect(call).toHaveBeenLastCalledWith('share_wechat_service_available', { request: {} });
});
