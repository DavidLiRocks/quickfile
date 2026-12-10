import { describe, expect, it, vi } from 'vitest';
import { textResourceSource } from '../../src/app/text-resource-source';
import type { NativeClient } from '../../src/native/client';
import type { TextNativeClient } from '../../src/native/text-client';
import { entry, deferred } from '../domain/helpers';

describe('text resource authority', () => {
  function setup() {
    const openResources = vi.fn(async () => ({ documentId: 'a', generation: 4, resourceScopeToken: 'resources' }));
    const closeResources = vi.fn(async () => {});
    const source = textResourceSource({} as NativeClient, { openResources, closeResources } as unknown as TextNativeClient, vi.fn());
    return { source, openResources, closeResources, document: { ...entry('a'), registrationId: 'owner' } };
  }
  it('disposes child resources once before releasing the independent native token', async () => {
    const h = setup(), abort = new AbortController(), calls: string[] = [];
    h.closeResources.mockImplementation(async () => { calls.push('native'); });
    const lease = await h.source.open(h.document, 4, abort.signal);
    lease.resources.own(() => { calls.push('child'); });
    await Promise.all([lease.dispose(), lease.dispose()]);
    expect(calls).toEqual(['child', 'native']);
    expect(h.openResources).toHaveBeenCalledWith({ documentId: 'a', registrationId: 'owner' }, 4);
    expect(h.closeResources).toHaveBeenCalledOnce();
  });
  it('releases a late native resource scope if activation was cancelled', async () => {
    const h = setup(), gate = deferred<Awaited<ReturnType<typeof h.openResources>>>(), abort = new AbortController();
    h.openResources.mockImplementationOnce(() => gate.promise);
    const task = h.source.open(h.document, 4, abort.signal);
    await vi.waitFor(() => expect(h.openResources).toHaveBeenCalledOnce());
    abort.abort(); gate.resolve({ documentId: 'a', generation: 4, resourceScopeToken: 'late' });
    await expect(task).rejects.toMatchObject({ name: 'AbortError' });
    expect(h.closeResources).toHaveBeenCalledWith('late');
  });
  it('rejects a wrong document or generation and reclaims its returned token', async () => {
    for (const invalid of [{ documentId: 'b' }, { generation: 5 }]) {
      const h = setup(); h.openResources.mockResolvedValueOnce({ documentId: 'a', generation: 4, resourceScopeToken: 'bad', ...invalid });
      await expect(h.source.open(h.document, 4, new AbortController().signal)).rejects.toMatchObject({ error: { code: 'READ_CONTRACT' } });
      expect(h.closeResources).toHaveBeenCalledWith('bad');
    }
  });
  it('does not grant resources to a missing registration', async () => {
    const h = setup();
    await expect(h.source.open({ ...h.document, registrationId: undefined }, 4, new AbortController().signal)).rejects.toThrow('REGISTRATION_REQUIRED');
    expect(h.openResources).not.toHaveBeenCalled();
  });
});
