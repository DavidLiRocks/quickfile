import { describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { packagedPreviewScript } from '../../src/renderers/preview-runtime';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: vi.fn() }));

describe('packaged Windows preview runtimes', () => {
  it('retries a legacy byte-array reply and caches the exact UTF-8 text', async () => {
    const load = packagedPreviewScript('staticHtml');
    const text = 'window.label = "本地预览 😀";\n';
    const ipc = vi.mocked(invoke);
    ipc.mockResolvedValueOnce([...new TextEncoder().encode(text)]).mockResolvedValueOnce(text);

    await expect(load()).rejects.toThrow('PREVIEW_RUNTIME_INVALID');
    await expect(load()).resolves.toBe(text);
    await expect(load()).resolves.toBe(text);
    expect(ipc.mock.calls).toEqual([
      ['read_preview_runtime', { runtime: 'staticHtml' }],
      ['read_preview_runtime', { runtime: 'staticHtml' }],
    ]);
  });
});
