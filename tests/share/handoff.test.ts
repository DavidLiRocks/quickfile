import { describe, expect, it, vi } from 'vitest';
import fixture from '../fixtures/v05/share-handoff.json';
import { SHARE_TEXT_LIMIT, shareTextFailure, validateShareContract } from '../../src/contracts/v05-share';
import { createShareClient } from '../../src/native/share-client';

describe('share handoff wire contract', () => {
  it.each(fixture.requests)('checks $kind request ($valid) against native fixtures', ({ kind, value, valid }) => {
    if (kind === 'discover' || kind === 'prepare' || kind === 'submit' || kind === 'status') {
      expect(validateShareContract(kind, value)).toBe(valid);
    } else {
      throw new Error('Unexpected fixture type');
    }
  });

  it.each(fixture.text)('limits $field by UTF-8 bytes ($repeat × $unit)', ({ unit, repeat, field, valid }) => {
    const text = unit.repeat(repeat);
    const request = { message: '', [field]: text };
    expect(shareTextFailure(request)).toEqual(valid
      ? undefined
      : { code: 'PAYLOAD_TOO_LARGE', field, limitBytes: SHARE_TEXT_LIMIT });
  });

  it('accepts native capabilities and receipts and checks their schema version', () => {
    expect(validateShareContract('discovery', fixture.discovery)).toBe(true);
    expect(validateShareContract('plan', fixture.plan)).toBe(true);
    expect(validateShareContract('plan', { ...fixture.plan, schemaVersion: 2 })).toBe(false);
    for (const receipt of fixture.receipts) {
      expect(validateShareContract('receipt', receipt)).toBe(true);
      expect(validateShareContract('receipt', { ...receipt, targetPath: '/private' })).toBe(false);
    }
  });

  it('rejects unpaired UTF-16 surrogates and extra fields before invoking', async () => {
    const invoke = vi.fn();
    const client = createShareClient(invoke);
    const request = fixture.requests[4].value;
    if (!validateShareContract('submit', request)) throw new Error('Invalid fixture');
    await expect(client.submit({ ...request, message: '\ud800' })).rejects.toMatchObject({ failure: { code: 'IPC_PAYLOAD_INVALID' } });
    const withPath = { ...request, path: '/private' };
    await expect(client.submit(withPath)).rejects.toMatchObject({ failure: { code: 'IPC_PAYLOAD_INVALID' } });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('discards discovery results after a menu close', async () => {
    const controller = new AbortController();
    const invoke = vi.fn(async () => {
      controller.abort();
      return fixture.discovery;
    });
    const client = createShareClient(invoke);
    const request = { scanId: fixture.discovery.scanId };
    await expect(client.discover(request, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(invoke).toHaveBeenCalledExactlyOnceWith('discover_share_targets', { request });
  });

  it('reads result text with only a task token and validates the response', async () => {
    const call = vi.fn().mockResolvedValueOnce('完成\n').mockResolvedValueOnce({ path: '/private' });
    const client = createShareClient(call);
    const request = { resultToken: fixture.discovery.scanId };
    await expect(client.readAgentResult({ resultToken: '/private' })).rejects.toMatchObject({
      failure: { code: 'IPC_PAYLOAD_INVALID' },
    });
    expect(call).not.toHaveBeenCalled();
    await expect(client.readAgentResult(request)).resolves.toBe('完成\n');
    expect(call).toHaveBeenCalledExactlyOnceWith('share_agent_read_result', { request });
    await expect(client.readAgentResult(request)).rejects.toMatchObject({
      failure: { code: 'IPC_PAYLOAD_INVALID' },
    });
  });

  it('checks operation identity and leaves recovery from transport loss to status query', async () => {
    const invoke = vi.fn()
      .mockRejectedValueOnce(new Error('reply lost'))
      .mockResolvedValueOnce({ ...fixture.receipts[1], operationId: fixture.plan.planId })
      .mockResolvedValueOnce(fixture.receipts[1]);
    const client = createShareClient(invoke);
    const request = fixture.requests[4].value;
    if (!validateShareContract('submit', request)) throw new Error('Invalid fixture');
    await expect(client.submit(request)).rejects.toMatchObject({ failure: { code: 'SHARE_TRANSPORT_FAILED' } });
    expect(invoke).toHaveBeenCalledExactlyOnceWith('submit_share', { request });
    const status = { operationId: request.operationId };
    await expect(client.getStatus(status)).rejects.toMatchObject({ failure: { code: 'IPC_PAYLOAD_INVALID' } });
    await expect(client.getStatus(status)).resolves.toEqual(fixture.receipts[1]);
    expect(invoke).toHaveBeenNthCalledWith(2, 'get_share_status', { request: status });
    expect(invoke).toHaveBeenNthCalledWith(3, 'get_share_status', { request: status });
  });
});
