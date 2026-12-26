import DOMPurify from 'dompurify';
import type { PreviewStamp } from '../../formatters/contracts';
import type { PreviewSearchTarget } from '../../search/contracts';
import { createHtmlPreviewSearchTarget } from '../../search/html-target';
import { htmlEventMarker, isHtmlEventAttribute } from './event-attributes';
import type { RendererAdapter, AuthorizedDocument, RenderContext, TextPreviewAdapter, TextPreviewInput, ResourceAuthority } from '../contracts';
import { defaultViewState } from '../../domain/document';
import { normalizeError, ReaderFailure, readerError, type ReaderError } from '../../domain/errors';
import { assertDocumentSize, LIMITS } from '../../domain/limits';
import type { OutlineItem, OutlineTarget } from '../../domain/outline';
import { abortHtml, type HtmlDocument, type HtmlParseService } from './model';
import type { HtmlAdapterOptions, HtmlLinkLease, HtmlWebPageLease } from './services';
import { createHtmlWorkerParser } from './worker-client';
import { presentationSlides } from './slide-navigation';
import { acceptHtmlMessage, HtmlMessageRateLimit, normalizeHtmlAnchor, type HtmlFrameEnvelope } from './product-protocol';
import { packagedPreviewScript, usesWindowsPreviewRuntime } from '../preview-runtime';


const packagedStaticBridge = packagedPreviewScript('staticHtml');

function scriptMarkers(doc: Document, name: 'data-qf-script' | 'data-qf-json', count: number) {
  const markers = doc.querySelectorAll(`template[${name}]`);
  if (markers.length !== count) throw new Error('HTML_SCRIPT_FAILED');
  for (const [index, marker] of markers.entries()) {
    if (marker.getAttribute(name) !== String(index)) throw new Error('HTML_SCRIPT_FAILED');
  }
  return markers;
}

function abortable<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { task.catch(() => {}); reject(abortHtml()); return; }
    const abort = () => reject(abortHtml()); signal.addEventListener('abort', abort, { once: true });
    task.then(value => { signal.removeEventListener('abort', abort); signal.aborted ? reject(abortHtml()) : resolve(value); },
      cause => { signal.removeEventListener('abort', abort); reject(cause); });
  });
}
export function createHtmlAdapter(options: HtmlAdapterOptions = {}): RendererAdapter & TextPreviewAdapter {
  const controller = new AbortController(); const signal = controller.signal;
  let disposed = false, context: RenderContext | undefined, parsed: HtmlDocument | undefined, parser: HtmlParseService | undefined;
  let frame: HTMLIFrameElement | undefined, onMessage: ((event: MessageEvent) => void) | undefined;
  let detachAbort: (() => void) | undefined, prepared = false, mounted = false, replaying = false;
  let state = defaultViewState('html'), currentHeading: string | null = null;
  let disposal: Promise<void> | undefined, cancelMount: ((cause: unknown) => void) | undefined;
  const token = crypto.randomUUID(), nonce = crypto.randomUUID(), rate = new HtmlMessageRateLimit();
  const commands = new Map<string, HtmlLinkLease>(); const linkTasks = new Set<Promise<unknown>>();
  const pending = new Map<string, { resolve(): void; reject(cause: unknown): void; timer: ReturnType<typeof setTimeout> }>();
  let requestId = 0, interactive = true;
  let presentation = false, printing = false;
  let previewStamp: PreviewStamp | undefined, searchTarget: PreviewSearchTarget | undefined;
  let authority: ResourceAuthority | undefined, webPage: HtmlWebPageLease | undefined, pageTask: Promise<HtmlWebPageLease> | undefined;
  function check(): void { if (disposed) throw abortHtml(); signal.throwIfAborted(); }
  function diagnose(code: string, reference: string | null = null, resource = false, detail?: ReaderError['detail']): void {
    if (disposed || signal.aborted || !context) return;
    context.publish({ type: 'diagnostic', error: readerError(code, 'html-reader', { scope: resource || code.startsWith('RESOURCE') || code.startsWith('CSS') ? 'resource' : 'document', retryable: code.includes('TIMEOUT'), detail: { ...detail, ...(reference ? { resourceLabel: /^data:/i.test(reference) ? '嵌入资源' : reference.slice(0, 1024) } : {}) } }) });
  }
  function release(lease: HtmlLinkLease): Promise<void> { return Promise.resolve().then(() => lease.dispose()).catch(() => {}); }
  function send(type: 'NAVIGATE' | 'MEASURE', payload: Record<string, unknown>): Promise<void> {
    check();
    if (!mounted || !frame?.contentWindow || !context) return Promise.reject(new Error('HTML_NOT_MOUNTED'));
    const id = `qf-r-${++requestId}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new ReaderFailure(readerError('HTML_BRIDGE_TIMEOUT', 'html-position', { retryable: true }))); }, options.bridgeTimeoutMs ?? 8000);
      pending.set(id, { resolve, reject, timer });
      frame!.contentWindow!.postMessage({ version: 1, sessionToken: token, generation: context!.generation, requestId: id, type, payload }, '*');
    });
  }
  function acceptPosition(data: HtmlFrameEnvelope): void {
    const p = data.payload;
    if (p.anchorId !== null && !parsed!.anchors.includes(p.anchorId as string)) return;
    if (p.headingId !== null && !parsed!.anchors.includes(p.headingId as string)) return;
    if (data.requestId && !pending.has(data.requestId)) return;
    state = Object.freeze({ ...state, kind: 'html', anchor: normalizeHtmlAnchor({ id: p.anchorId as string | null, ratio: p.ratio as number, fallbackRatio: p.fallbackRatio as number }) });
    if (p.headingId !== currentHeading) { currentHeading = p.headingId as string | null; options.onCurrentHeading?.(currentHeading); }
    context!.publish({ type: 'view', viewState: state });
    if (data.requestId) { const job = pending.get(data.requestId)!; pending.delete(data.requestId); clearTimeout(job.timer); job.resolve(); }
  }
  async function activate(id: string): Promise<void> {
    const link = parsed!.links.find(candidate => candidate.id === id); if (!link) return;
    if (link.anchorId) { await send('NAVIGATE', { anchorId: link.anchorId, ratio: 0, fallbackRatio: 0 }); return; }
    if (link.missing) { diagnose('ANCHOR_MISSING'); return; }
    // Scripted frames may navigate parsed anchors, but cannot request native link actions.
    if (usesScriptedPage()) return;
    const command = commands.get(id);
    if (command && options.links) await options.links.activate(command.commandId, signal);
    else diagnose('LINK_UNAVAILABLE');
  }
  const allowScripts = !!options.webPages && options.allowScripts === true;
  const usesScriptedPage = () => !!(parsed?.localScripts || parsed?.hasEventHandlers || parsed?.hasRemoteResources);
  async function buildDocument(): Promise<string> {
    // The original HTML has already been parsed, stripped and URL-rewritten in a worker.
    // This second independent pass sees only inert structure and validated passive data.
    let safe: string;
    try {
      safe = DOMPurify.sanitize(parsed!.html, {
        WHOLE_DOCUMENT: true, ADD_TAGS: usesScriptedPage() ? ['style', 'link'] : ['style'],
        ADD_ATTR: ['disabled', 'tabindex', 'integrity', 'crossorigin'],
        FORBID_TAGS: ['script', 'base', 'meta', 'iframe', 'frame', 'object', 'embed', 'form',
          ...(allowScripts ? [] : ['svg'])],
        FORBID_ATTR: ['srcset', 'action', 'formaction', 'target', 'download', 'ping', 'nonce', 'srcdoc'],
        ALLOW_DATA_ATTR: true,
      });
    } finally {
      // The shared sanitizer's diagnostics otherwise retain removed DOM nodes.
      DOMPurify.removed.length = 0;
    }
    if (usesScriptedPage()) {
      const doc = new DOMParser().parseFromString(safe, 'text/html');
      presentation = !!presentationSlides(doc);
      if (allowScripts && parsed!.jsonBlocks) {
        const blocks = parsed!.jsonBlocks;
        const placeholders = scriptMarkers(doc, 'data-qf-json', blocks.length);
        for (const [index, { id, text }] of blocks.entries()) {
          const marker = placeholders[index];
          // "dataset" is a common JSON block ID but also a property of form elements.
          if (id !== 'dataset' && !DOMPurify.isValidAttribute('script', 'id', id)) { marker.remove(); continue; }
          const block = doc.createElement('script');
          block.type = 'application/json';
          block.id = id;
          block.textContent = text;
          marker.replaceWith(block);
        }
      }
      const scripts = parsed!.localScripts ?? [];
      const markers = scriptMarkers(doc, 'data-qf-script', scripts.length);
      for (const [index, source] of scripts.entries()) {
        const marker = markers[index];
        const script = doc.createElement('script'); script.src = source.reference;
        if (source.integrity) script.integrity = source.integrity;
        if (source.anonymous) script.crossOrigin = 'anonymous';
        if (source.module) script.type = 'module';
        if (source.defer) script.defer = true;
        if (source.async) script.async = true;
        if (source.noModule) script.noModule = true;
        marker.replaceWith(script);
      }
      // These attributes are inert through both sanitizers. Restore them only in
      // the detached document that will be served inside the opaque preview.
      if (allowScripts) for (const heading of doc.querySelectorAll(':is(h1,h2,h3,h4,h5,h6)[data-qf-heading-title]')) {
        heading.id = 'title';
        heading.removeAttribute('data-qf-heading-title');
      }
      if (allowScripts) for (const button of doc.querySelectorAll('dialog > button[data-qf-dialog-close]')) {
        button.id = 'close';
        button.removeAttribute('data-qf-dialog-close');
      }
      if (parsed!.hasRemoteResources) for (const image of doc.querySelectorAll<HTMLImageElement>('img[data-qf-src]')) {
        image.src = image.dataset.qfSrc!;
        delete image.dataset.qfSrc;
      }
      if (parsed!.hasEventHandlers) for (const element of doc.querySelectorAll(`[${htmlEventMarker}]`)) {
        const handlers: [string, string][] = JSON.parse(element.getAttribute(htmlEventMarker)!);
        element.removeAttribute(htmlEventMarker);
        for (const [name, source] of handlers) if (isHtmlEventAttribute(name)) element.setAttribute(name, source);
      }
      const bridge = doc.createElement('script'); bridge.src = '__qf_bridge.js'; bridge.defer = true;
      bridge.dataset.qfToken = token; bridge.dataset.qfGeneration = String(context!.generation); bridge.dataset.qfScripted = 'true';
      if (allowScripts && !usesWindowsPreviewRuntime()) bridge.dataset.qfPrint = 'true';
      doc.body.append(bridge);
      // Served from a distinct native origin with a response CSP; no inherited app CSP.
      return '<!doctype html>' + doc.documentElement.outerHTML;
    }
    const csp = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'`;
    const policy = `<meta http-equiv="Content-Security-Policy" content="${csp}"><meta charset="utf-8">`;
    const attributes = `nonce="${nonce}" data-qf-token="${token}" data-qf-generation="${context!.generation}"`;
    const script = usesWindowsPreviewRuntime()
      ? `<script ${attributes}>${await packagedStaticBridge()}</script>`
      : `<script ${attributes} src="${new URL('/runtime/html-product-bridge.js', location.href).href}"></script>`;
    return '<!doctype html>' + safe.replace(/<head[^>]*>/i, match => match + policy).replace(/<\/body>/i, () => script + '</body>');
  }
  async function prepareBytes(bytes: ArrayBuffer, input: ResourceAuthority, run: RenderContext): Promise<void> {
    authority = input;
    parser = (options.createParser ?? createHtmlWorkerParser)(async (reference, base, readSignal) => {
      check(); if (!options.resources) throw new Error('RESOURCE_UNAVAILABLE');
      const result = await options.resources.read(input, reference, base, readSignal); check(); return result;
    }, { allowLocalScripts: !!options.webPages, allowScripts, allowRemoteResources: allowScripts });
    parsed = await abortable(parser.parse(bytes, signal), signal); check(); parser.dispose(); parser = undefined;
    if (options.links && !usesScriptedPage()) for (const link of parsed.links) if (link.reference) {
      const task = options.links.register(input, link.reference, signal).then(async lease => {
        if (disposed || signal.aborted) await release(lease); else commands.set(link.id, lease);
      }).catch(cause => { if (!signal.aborted) diagnose(normalizeError(cause, 'html-link').code, link.reference); });
      linkTasks.add(task); void task.finally(() => linkTasks.delete(task));
      await abortable(task, signal); check();
    }
    const details = parsed.resourceDiagnostics ?? [];
    for (const diagnostic of details) { options.onResourceDiagnostic?.(diagnostic); diagnose(diagnostic.code, diagnostic.reference, true, { resourceReason: diagnostic.reason, ...(diagnostic.baseResourceId ? { resourceBase: diagnostic.baseResourceId } : {}) }); }
    for (const code of parsed.diagnostics) if (!details.some(diagnostic => diagnostic.code === code)) diagnose(code);
    prepared = true; run.publish({ type: 'outline', outline: parsed.outline });
  }
  function begin(run: RenderContext): void {
    check(); if (context) throw new Error('HTML_ALREADY_PREPARED'); context = run;
    const onAbort = () => { void adapter.dispose(); }; run.signal.addEventListener('abort', onAbort, { once: true });
    detachAbort = () => run.signal.removeEventListener('abort', onAbort);
    if (run.signal.aborted) { void adapter.dispose(); throw abortHtml(); }
  }
  const adapter: RendererAdapter & TextPreviewAdapter = {
    async prepareText(input: TextPreviewInput, run: RenderContext) {
      begin(run); previewStamp = input.stamp; interactive = false;
      if (input.snapshot.kind !== 'html' || input.snapshot.documentId !== run.documentId) throw new ReaderFailure(readerError('FORMAT_INVALID', 'html-prepare'));
      const bytes = new TextEncoder().encode(input.snapshot.text);
      assertDocumentSize('html', bytes.length, 'html-prepare');
      try { await prepareBytes(bytes.buffer, { documentId: run.documentId, resourceScopeToken: input.resourceScopeToken }, run); }
      catch (cause) { await adapter.dispose(); throw cause; }
    },
    async prepare(input: AuthorizedDocument, run: RenderContext) {
      begin(run);
      if (input.kind !== 'html' || input.documentId !== run.documentId) throw new ReaderFailure(readerError('FORMAT_INVALID', 'html-prepare'));
      assertDocumentSize('html', input.sizeBytes, 'html-prepare');
      try {
        const bytes = new Uint8Array(input.sizeBytes);
        for (let offset = 0; offset < bytes.length; offset += LIMITS.readRangeBytes) {
          check(); const length = Math.min(LIMITS.readRangeBytes, bytes.length - offset);
          const part = await abortable(input.readRange(offset, length, signal), signal); check();
          if (part.byteLength !== length) throw new ReaderFailure(readerError('FILE_CHANGED', 'html-read'));
          bytes.set(new Uint8Array(part), offset);
        }
        await prepareBytes(bytes.buffer, input, run);
      } catch (cause) { await adapter.dispose(); throw cause; }
    },
    async mount(container) {
      check(); if (!prepared || frame) throw new Error('HTML_NOT_PREPARED');
      try {
        const srcdoc = await abortable(buildDocument(), signal); check();
        const current = document.createElement('iframe'); frame = current;
        const scripted = usesScriptedPage();
        current.title = scripted ? 'HTML 本地网页' : 'HTML 静态文档'; current.className = 'html-reader'; current.sandbox.add('allow-scripts');
        // Scale the existing browsing context, keeping its painted bounds in the pane.
        current.referrerPolicy = 'no-referrer';
        current.style.cssText = `display:block;border:0;background:white;transform-origin:top left;
          width:calc(100% / var(--rw-scale,1));height:calc(100% / var(--rw-scale,1));
          min-height:calc(120px / var(--rw-scale,1));transform:scale(var(--rw-scale,1))`;
        if (scripted) {
          pageTask = options.webPages!.create(authority!, srcdoc, parsed!.inlineScripts, allowScripts).then(async lease => {
            if (disposed || signal.aborted) { await lease.dispose(); throw abortHtml(); }
            webPage = lease; return lease;
          });
          current.src = (await abortable(pageTask, signal)).url; check();
        } else current.srcdoc = srcdoc;
        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const finish = (cause?: unknown) => { if (settled) return; settled = true; clearTimeout(timer); cancelMount = undefined; cause ? reject(cause) : resolve(); };
          cancelMount = cause => finish(cause);
          const timer = setTimeout(() => finish(new ReaderFailure(readerError('HTML_BRIDGE_TIMEOUT', 'html-mount', { retryable: true }))), options.bridgeTimeoutMs ?? 8000);
          onMessage = event => {
            if (disposed || signal.aborted || !acceptHtmlMessage(event, current.contentWindow, token, context!.generation) || !rate.accept(event.data.type)) return;
            const data = event.data;
            if (data.type === 'READY' && !mounted) {
              if (data.payload.empty && scripted) { finish(new ReaderFailure(readerError('HTML_SCRIPT_FAILED', 'html-mount', { retryable: true }))); return; }
              mounted = true; if (data.payload.empty) { diagnose('HTML_EMPTY'); context!.publish({ type: 'empty' }); } finish();
            }
            else if (data.type === 'READY' && mounted && !replaying) {
              // Reparenting a staged surface can recreate its browsing context. Replay the cached position.
              const anchor = state.anchor; replaying = true;
              void send('NAVIGATE', { anchorId: anchor.id, ratio: anchor.ratio, fallbackRatio: anchor.fallbackRatio })
                .catch(cause => { if (!signal.aborted) diagnose(normalizeError(cause, 'html-replay').code); }).finally(() => { replaying = false; });
            }
            else if (data.type === 'POSITION' && mounted && (!replaying || data.requestId)) acceptPosition(data);
            else if (data.type === 'DIAGNOSTIC') diagnose(data.payload.code as string);
            else if (data.type === 'PRINT' && allowScripts && mounted && interactive && webPage?.print && !printing
              && document.activeElement === current && navigator.userActivation?.isActive) {
              // A scripted page knows its bridge token. Check browser activation in the trusted host too.
              printing = true;
              void webPage.print(data.payload.html as string)
                .catch(cause => diagnose(normalizeError(cause, 'html-print').code))
                .finally(() => { printing = false; });
            }
            else if (data.type === 'LINK' && mounted && interactive) void activate(data.payload.linkId as string).catch(cause => { if (!signal.aborted) diagnose(normalizeError(cause, 'html-link').code); });
          };
          addEventListener('message', onMessage); container.append(current);
        });
        check();
      } catch (cause) { await adapter.dispose(); throw cause; }
    },
    async restore(saved) {
      check(); if (saved.kind !== 'html') throw new Error('HTML_VIEW_KIND');
      state = { ...saved, anchor: normalizeHtmlAnchor(saved.anchor) };
      const anchor = state.anchor;
      await send('NAVIGATE', { anchorId: anchor.id, ratio: anchor.ratio, fallbackRatio: anchor.fallbackRatio });
    },
    capture() { return Object.freeze({ ...state, kind: 'html', anchor: Object.freeze({ ...state.anchor }) }); },
    getOutline(): readonly OutlineItem[] { return parsed?.outline ?? []; },
    async navigate(target: OutlineTarget) {
      check(); if (target.kind !== 'html' || !parsed?.anchors.includes(target.anchorId)) { diagnose('ANCHOR_MISSING'); return; }
      await send('NAVIGATE', { anchorId: target.anchorId, ratio: 0, fallbackRatio: state.anchor.fallbackRatio });
      if (presentation && interactive && document.activeElement?.matches(':is([role="treeitem"], .floating-outline button):not(:focus-visible)')) frame?.focus({ preventScroll: true });
    },
    async readRenderedText(request) {
      check(); request.throwIfAborted();
      const target = frame?.contentWindow;
      if (!interactive || !mounted || !target) throw abortHtml();
      const { port1, port2 } = new MessageChannel();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let cancel: () => void;
      try {
        return await new Promise<string>((resolve, reject) => {
          cancel = () => reject(abortHtml());
          request.addEventListener('abort', cancel, { once: true });
          signal.addEventListener('abort', cancel, { once: true });
          timer = setTimeout(() => reject(new Error('HTML_BRIDGE_TIMEOUT')), options.bridgeTimeoutMs ?? 8000);
          port1.onmessage = ({ data }) => {
            if (typeof data === 'string' && data.length <= LIMITS.clipboardCharacters) resolve(data);
            else reject(new RangeError('COPY_LIMIT'));
          };
          target.postMessage({ version: 1, sessionToken: token, generation: context!.generation,
            requestId: `qf-r-${++requestId}`, type: 'READ_TEXT', payload: {} }, '*', [port2]);
        });
      } finally {
        request.removeEventListener('abort', cancel!);
        signal.removeEventListener('abort', cancel!);
        clearTimeout(timer);
        port1.close();
      }
    },
    getSearchTarget() {
      if (!interactive || disposed || !mounted || !frame) return null;
      return searchTarget ??= createHtmlPreviewSearchTarget({ frame, token,
        stamp: previewStamp ?? { documentId: context!.documentId, rendererGeneration: context!.generation, bufferRevision: 0, requestId: `html-${context!.generation}` },
        signal, isCurrent: () => interactive && !disposed && mounted, timeoutMs: options.bridgeTimeoutMs });
    },
    setInteractive(enabled) {
      interactive = enabled;
      if (!enabled) searchTarget?.clear();
      // On open the shell can leave focus on the current file's sidebar row.
      // Don't take it from the editor, a dialog, or another control.
      else if (presentation && document.activeElement?.matches('body, [aria-current="page"]')) frame?.focus({ preventScroll: true });
    },
    dispose() {
      if (disposal) return disposal;
      searchTarget?.clear(); searchTarget = undefined;
      disposed = true; controller.abort(); detachAbort?.(); parser?.dispose(); parser = undefined;
      cancelMount?.(abortHtml()); if (onMessage) removeEventListener('message', onMessage); onMessage = undefined;
      for (const job of pending.values()) { clearTimeout(job.timer); job.reject(abortHtml()); } pending.clear();
      frame?.remove(); frame = undefined; mounted = false; parsed = undefined;
      const leases = [...commands.values()]; commands.clear();
      disposal = Promise.all([...leases.map(release), (async () => {
        // A late native create must be revoked before the caller closes its parent scope.
        await pageTask?.catch(() => {}); await webPage?.dispose(); webPage = undefined;
      })()]).then(() => {}); return disposal;
    },
  };
  return adapter;
}
