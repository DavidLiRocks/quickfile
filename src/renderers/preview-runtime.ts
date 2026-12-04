import { invoke, isTauri } from '@tauri-apps/api/core';

type PreviewRuntime = 'diagram' | 'staticHtml';

export function usesWindowsPreviewRuntime(): boolean {
  return isTauri() && location.origin === 'http://tauri.localhost';
}

export function packagedPreviewScript(runtime: PreviewRuntime): () => Promise<string> {
  let loaded: Promise<string> | undefined;
  return () => loaded ??= invoke<ArrayBuffer>('read_preview_runtime', { runtime })
    .then(bytes => {
      const script = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      if (!script || script.startsWith('\uFEFF') || script.includes('\r') || script.includes('\0') || /<\/?script/i.test(script)) {
        throw new Error('PREVIEW_RUNTIME_INVALID');
      }
      return script;
    })
    .catch(error => { loaded = undefined; throw error; });
}
