import { invoke, isTauri } from '@tauri-apps/api/core';

type PreviewRuntime = 'diagram' | 'staticHtml';

export function usesWindowsPreviewRuntime(): boolean {
  return isTauri() && location.origin === 'http://tauri.localhost';
}

export function packagedPreviewScript(runtime: PreviewRuntime): () => Promise<string> {
  let loaded: Promise<string> | undefined;
  return () => loaded ??= invoke<string>('read_preview_runtime', { runtime })
    .then(script => {
      if (typeof script !== 'string' || !script || script.startsWith('\uFEFF') || script.includes('\r') || script.includes('\0') || /<\/?script/i.test(script)) {
        throw new Error('PREVIEW_RUNTIME_INVALID');
      }
      return script;
    })
    .catch(error => { loaded = undefined; throw error; });
}
