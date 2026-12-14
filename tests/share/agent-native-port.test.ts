import { expect, it, vi } from 'vitest';
import fixture from '../fixtures/v05/share-handoff.json';
import { createShareClient } from '../../src/native/share-client';
import { nativeSharePort } from '../../src/share/native-port';

const operationId = crypto.randomUUID(), sourceBaseVersion = crypto.randomUUID(), resultToken = crypto.randomUUID();
const codexThreadId = '01910000-1234-7abc-9def-0123456789ab';
const target = { id: 'codex', name: 'Codex', group: 'agents' } as const;
const file = { documentId: 'a'.repeat(64), registrationId: crypto.randomUUID(), name: 'test.md', dirty: false } as const;
const available = { ...fixture.plan, target: { targetId: 'codex', projectDraft: false, actions: [
  { action: 'agent_draft', support: { availability: 'unavailable', reason: 'TARGET_UNSUPPORTED' } },
  { action: 'agent_run', support: { availability: 'available', limits: { messageBytes: 500, selectionBytes: 500 }, receipt: 'task', queryable: true } },
] } };

it('requires an isolated Agent plan and binds submission and output reads to native tokens', async () => {
  const invoke = vi.fn()
    .mockResolvedValueOnce(available)
    .mockResolvedValueOnce({ ...available, agentFileResults: true })
    .mockResolvedValueOnce({ schemaVersion: 1, status: 'finished', operationId, resultToken, reply: 'ready', codexThreadId })
    .mockRejectedValueOnce({ code: 'FILE_MISSING' })
    .mockResolvedValueOnce('\uFEFFoutput\r\n');
  const port = nativeSharePort(createShareClient(invoke));
  const signal = new AbortController().signal;
  await expect(port.prepare(file, target, signal)).resolves.toMatchObject({ reason: 'agentIntegrationUnavailable' });
  const plan = await port.prepare(file, target, signal);
  if (!('submit' in plan)) throw new Error('Expected isolated plan');
  await expect(plan.submit({ operationId, action: 'run', message: '', preferenceRevision: 1 })).resolves.toMatchObject({ state: 'rejected' });
  expect(invoke).toHaveBeenCalledTimes(2);
  await expect(plan.submit({ operationId, action: 'run', sourceBaseVersion, message: 'task', preferenceRevision: 1 }))
    .resolves.toEqual({ state: 'finished', resultToken, reply: 'ready', codexThreadId });
  expect(invoke).toHaveBeenLastCalledWith('submit_share', { request: {
    planId: available.planId, operationId, action: 'agent_run', sourceBaseVersion, message: 'task', preferenceRevision: 1,
  } });
  await expect(port.readAgentResult?.(resultToken)).resolves.toBeUndefined();
  await expect(port.readAgentResult?.(resultToken)).resolves.toEqual(new TextEncoder().encode('\uFEFFoutput\r\n'));
  expect(invoke).toHaveBeenLastCalledWith('share_agent_read_result', { request: { resultToken } });
  await expect(port.openCodexChat?.(codexThreadId)).resolves.toBeUndefined();
  expect(invoke).toHaveBeenLastCalledWith('share_open_codex_chat', { request: { threadId: codexThreadId } });
});
