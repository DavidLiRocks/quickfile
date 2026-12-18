import { DisposableScope } from '../../shared/scope';
import { cleanSvg } from './svg-policy';
import type { DiagramColors, DiagramInput, DiagramOutput } from './contracts';
import { packagedPreviewScript, usesWindowsPreviewRuntime } from '../preview-runtime';
import '../../settings/theme.css';

const packagedDiagramRunner = packagedPreviewScript('diagram');

// Workers and sandboxed frames cannot inherit CSS. Graphviz needs full hex values.
function diagramColors(theme: DiagramInput['theme'] = 'light'): DiagramColors {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const read = (token: string) => style.getPropertyValue(token).trim().replace(/^#(.)(.)(.)$/, '#$1$1$2$2$3$3');
  const current = (root.dataset.theme ?? 'light') === theme;
  return {
    background: read(current ? '--reader-bg' : `--surface-${theme}`),
    foreground: read(current ? '--reader-fg' : `--reader-fg-${theme}`),
  };
}

export class FrameEngine {
  private scope = new DisposableScope();
  private frame = document.createElement('iframe');
  private token = crypto.randomUUID();
  private pending: { requestId: number; resolve: (value: DiagramOutput) => void; reject: (e: Error) => void; timer: number } | undefined;
  private nextRequestId = 0;
  private disposed = false;
  private rejectReady?: (error: Error) => void;
  private ready: Promise<void>;
  constructor(container: HTMLElement, options: { scriptUrl?: string; title?: string } = {}) {
    this.frame.title = options.title ?? 'Diagram'; this.frame.name = this.token;
    this.frame.sandbox.add('allow-scripts');
    this.frame.className = 'measurement-frame';
    this.ready = new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('RUNNER_LOAD_TIMEOUT')), 15000);
      this.rejectReady = error => { clearTimeout(timer); reject(error); };
      this.scope.own(() => clearTimeout(timer));
      const listener = (event: MessageEvent) => {
        if(event.source !== this.frame.contentWindow || event.data?.token !== this.token) return;
        if(event.data.type === 'READY') { clearTimeout(timer); resolve(); }
        else if(this.pending && event.data.requestId === this.pending.requestId && ['RESULT','ERROR'].includes(event.data.type)) {
          const pending = this.pending; this.pending = undefined; clearTimeout(pending.timer);
          if(event.data.type === 'ERROR') pending.reject(new Error(String(event.data.payload)));
          else pending.resolve(event.data.payload);
        }
      };
      addEventListener('message', listener); this.scope.own(() => removeEventListener('message', listener));
    });
    void this.ready.catch(() => undefined);
    const nonce = crypto.randomUUID();
    const mount = (scriptTag: string) => {
      if (this.disposed) return;
      this.frame.srcdoc = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data: blob:; font-src 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'"></head><body><div id="measurement"></div>${scriptTag}</body></html>`;
      container.append(this.frame); this.scope.own(() => this.frame.remove());
    };
    if (!options.scriptUrl && usesWindowsPreviewRuntime()) {
      void packagedDiagramRunner()
        .then(script => mount(`<script nonce="${nonce}">${script}</script>`))
        .catch(cause => this.rejectReady?.(new Error('RUNNER_LOAD_FAILED', { cause })));
    } else {
      const url = options.scriptUrl ?? new URL('/runtime/diagram-runner.js', location.href).href;
      mount(`<script nonce="${nonce}" src="${url}"></script>`);
    }
  }
  async render(input: DiagramInput): Promise<DiagramOutput> {
    await this.ready;
    if(this.disposed) throw new Error('CANCELLED');
    if(this.pending) throw new Error('ENGINE_BUSY');
    const requestId = ++this.nextRequestId;
    return new Promise((resolve, reject) => {
      // DOM layouts share the WebView thread. This is an error watchdog, NOT a hard timeout.
      const timer = window.setTimeout(() => { this.pending = undefined; reject(new Error('DOM_LAYOUT_WATCHDOG')); }, 15000);
      this.pending = { requestId, resolve, reject, timer };
      const payload = { ...input, colors: diagramColors(input.theme) };
      this.frame.contentWindow!.postMessage({ token: this.token, requestId, type: 'RENDER', payload }, '*');
    });
  }
  dispose(): void {
    if(this.disposed) return;
    this.disposed = true; this.rejectReady?.(new Error('CANCELLED'));
    if(this.pending) { clearTimeout(this.pending.timer); this.pending.reject(new Error('CANCELLED')); this.pending = undefined; }
    this.scope.dispose();
  }
}
export async function renderDot(source: string, signal?: AbortSignal, timeoutMs = 3000, theme: 'light' | 'dark' = 'light'): Promise<DiagramOutput> {
  signal?.throwIfAborted();
  const worker = new Worker(new URL('./dot.worker.ts', import.meta.url), { type: 'module' });
  return renderDotWithWorker(worker,source,signal,timeoutMs,theme);
}
export function renderDotWithWorker(worker: Worker, source: string, signal?: AbortSignal, timeoutMs = 3000, theme: 'light' | 'dark' = 'light'): Promise<DiagramOutput> {
  return new Promise((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); worker.terminate(); signal?.removeEventListener('abort', abort); };
    const abort = () => { cleanup(); reject(new Error('CANCELLED')); };
    // Loading and WASM initialization are measured separately from the 3 s compute slot.
    let timer = window.setTimeout(() => { cleanup(); reject(new Error('DOT_WORKER_LOAD_TIMEOUT')); }, 15000);
    signal?.addEventListener('abort', abort, { once: true });
    worker.onerror = (event) => { cleanup(); reject(new Error(event.message)); };
    worker.onmessage = event => {
      if(event.data.type === 'READY') {
        clearTimeout(timer); timer=window.setTimeout(()=>{cleanup();reject(new Error('DOT_HARD_TIMEOUT'));},timeoutMs);
        worker.postMessage({ source, colors: diagramColors(theme) }); return;
      }
      cleanup();
      if(event.data.error) { reject(new Error(event.data.error)); return; }
      try { const {svg, nodes} = cleanSvg(event.data.svg); resolve({ ...event.data, svg, svgNodes: nodes }); }
      catch(error) { reject(error); }
    };
    if(signal?.aborted) abort();
  });
}
