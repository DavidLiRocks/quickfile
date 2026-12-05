import { createHtmlAdapter, createNativeHtmlResourceService } from '../../src/renderers/html';
import type { RendererAdapter, RendererEvent, AuthorizedDocument, RenderContext } from '../../src/renderers/contracts';
import { RendererHost, domRendererSurface } from '../../src/app/renderer-host';
import { defaultViewState, type DocumentEntry } from '../../src/domain/document';
import type { ViewState } from '../../src/domain/document';
import type { HtmlResourceDiagnostic } from '../../src/renderers/html';
import type { ResourceDescriptor } from '../../src/resources/contracts';

const host = document.getElementById('host')!, staging = document.getElementById('staging')!;
const encode = (text: string) => new TextEncoder().encode(text);
const events: RendererEvent[] = [], calls: Array<{ reference: string; base: string | null }> = [], activations: string[] = [];
const resourceDiagnostics: HtmlResourceDiagnostic[] = [];
const reads: Array<[number, number]> = [];
const files = new Map<string, { bytes: Uint8Array<ArrayBuffer>; mime: string; role: ResourceDescriptor['role'] }>();
files.set('styles/main.css', { bytes: encode('@import "sub/child.css"; body{font-family:HTMLFixtureFont;background:rgb(232,242,250)} h2{margin-top:1300px}p{line-height:1.7}'), mime: 'text/css', role: 'style' });
files.set('styles/sub/child.css', { bytes: encode('@font-face{font-family:HTMLFixtureFont;src:url(../../font.ttf)}.picture{background-image:url(../../image.svg);width:80px;height:40px}'), mime: 'text/css', role: 'style' });
files.set('image.svg', { bytes: encode('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="green"/></svg>'), mime: 'image/svg+xml', role: 'image' });
files.set('print.css', { bytes: encode('#subject{display:none}'), mime: 'text/css', role: 'style' });
const resources = createNativeHtmlResourceService({
  async resolveResource(_token, reference, base = null) {
    calls.push({ reference, base });
    const path = new URL(reference, `https://fixture.invalid/${base ?? 'doc.html'}`).pathname.slice(1);
    if (path === 'font.ttf' && !files.has(path)) {
      const response = await fetch('/pdf/standard_fonts/LiberationSans-Regular.ttf');
      files.set(path, { bytes: new Uint8Array(await response.arrayBuffer()), mime: 'font/ttf', role: 'font' });
    }
    const file = files.get(path); if (!file) throw new Error('RESOURCE_MISSING');
    return { resourceId: path, resourceToken: path, sizeBytes: file.bytes.length, mime: file.mime, role: file.role };
  },
  async readResource(token, offset, length) { return files.get(token)!.bytes.slice(offset, offset + length).buffer; },
});
const sample = `<head><link rel="stylesheet" href="styles/main.css"><meta http-equiv="refresh" content="0;url=/canary/refresh"><base href="https://blocked.invalid"></head>
<body onload="document.body.dataset.pwn='event'"><h1 id="same">第一章</h1><p>正文 <a id="fragment" href="#same">首个重复 ID</a> <a id="last-link" href="#last">最后标题</a> <a id="missing" href="#absent">缺失</a></p>
<a id="external" href="https://example.com/read">外链</a><a id="local" href="sub/next.html">本地</a><a href="javascript:alert(1)">危险协议</a>
<img id="local-image" src="image.svg" alt="本地图片"><div class="picture"></div>
<script>document.body.dataset.pwn='script';fetch('/canary/script')</script><img src="https://blocked.invalid/image" onerror="document.body.dataset.pwn='error'"><iframe src="/canary/frame"></iframe>
<form action="/canary/form"><input value="read only"><button>Submit</button></form>
<pre class="mermaid">graph TD; A--&gt;B</pre><h2 id="same">重复标题</h2><p>${'第二章正文 '.repeat(300)}</p><h2 id="last">最后标题</h2><div style="height:900px">末尾正文</div></body>`;
let generation = 0, adapter: RendererAdapter | undefined;
const create = (text: string) => {
  const data = encode(text); const controller = new AbortController();
  const document: AuthorizedDocument = { documentId: 'html-fixture', kind: 'html', readToken: 'private-read-token', sizeBytes: data.length, modifiedMs: 0, resourceRootLabel: 'fixture',
    async readRange(offset, length, signal) { signal.throwIfAborted(); reads.push([offset, length]); return data.slice(offset, offset + length).buffer; } };
  const context: RenderContext = { documentId: document.documentId, generation: ++generation, signal: controller.signal, resources: { own() {}, async dispose() {} }, publish(event) { events.push(event); } };
  const current = createHtmlAdapter({ resources, onResourceDiagnostic: diagnostic => resourceDiagnostics.push(diagnostic), links: {
    async register(_document, reference) { return { commandId: `command:${reference}`, dispose() {} }; },
    activate(commandId) { activations.push(commandId); },
  } });
  return { current, document, context, controller };
};
const api = {
  events, calls, activations, reads, resourceDiagnostics,
  async openMarkup(source: string) {
    await adapter?.dispose(); host.replaceChildren(); staging.replaceChildren();
    const run = create(source); adapter = run.current; await adapter.prepare(run.document, run.context); await adapter.mount(host);
    return { outline: adapter.getOutline(), capture: adapter.capture() };
  },
  async open(kind = 'sample', hidden = false) {
    await adapter?.dispose(); host.replaceChildren(); staging.replaceChildren();
    const source = kind === 'sample' ? sample : kind === 'empty' ? '<script>document.write("generated")</script>'
      : kind === 'hidden' ? '<p style="display:none">Hidden body</p>' : `<article>${Array.from({ length: 100 }, (_, i) => `<p id="p${i}">${i} ${'无标题正文 '.repeat(80)}</p>`).join('')}</article>`;
    const run = create(source); adapter = run.current; await adapter.prepare(run.document, run.context); await adapter.mount(hidden ? staging : host);
    return { outline: adapter.getOutline(), capture: adapter.capture() };
  },
  capture: () => adapter!.capture(), outline: () => adapter!.getOutline(),
  navigate: (anchorId: string) => adapter!.navigate({ kind: 'html', anchorId }), restore: (state: ViewState) => adapter!.restore(state),
  show() { host.append(...staging.childNodes); },
  async dispose() { await adapter?.dispose(); await adapter?.dispose(); },
  async reload(fail = false) {
    const saved = adapter!.capture(), old = adapter!, oldFrame = host.querySelector('iframe');
    const run = create(fail ? 'x' : sample); if (fail) (run.document as { readRange: AuthorizedDocument['readRange'] }).readRange = async () => { throw new Error('FILE_CHANGED'); };
    try { await run.current.prepare(run.document, run.context); await run.current.mount(staging); await run.current.restore(saved); host.replaceChildren(...staging.childNodes); adapter = run.current; await old.dispose(); return { retained: false, capture: adapter.capture() }; }
    catch { await run.current.dispose(); return { retained: host.querySelector('iframe') === oldFrame, capture: old.capture() }; }
  },
  async actualHost() {
    await adapter?.dispose(); host.replaceChildren();
    const root = document.createElement('div'); root.className = 'renderer-mount'; root.style.cssText = 'position:relative;width:900px;height:650px'; host.append(root);
    let fail = false; let headingId: string | undefined;
    const entry: DocumentEntry = { id: 'html-fixture', fileRef: 'authorized-fixture', displayName: 'doc.html', displayPath: 'fixture', kind: 'html',
      language: null, group: 'reading', addedAt: 0, addedSequence: 1, groupJoinedAt: 0, pinnedAt: null, pinOrder: null, lastActivatedAt: 0, lastActivatedOrder: 0, status: 'ready', lastError: null, reloadError: null,
      viewState: defaultViewState('html'), collapsedOutlineIds: new Set() };
    const reader = new RendererHost({
      source: { async open() {
        const run = create(sample);
        if (fail) (run.document as { readRange: AuthorizedDocument['readRange'] }).readRange = async () => { throw new Error('FILE_CHANGED'); };
        return { document: run.document, resources: run.context.resources, async dispose() {} };
      } },
      factory: () => createHtmlAdapter({ resources }), surface: domRendererSurface(root), onEvent(event) { if (event.type === 'ready') headingId = event.outline[0]?.children[0]?.id; },
    });
    await reader.activate(entry, 100);
    // A committed surface can recreate its iframe context; the bridge replays position on READY.
    await new Promise(resolve => setTimeout(resolve, 100));
    const destination = [...root.querySelectorAll('iframe')][0];
    await reader.navigate({ kind: 'html', anchorId: headingId! });
    const saved = reader.capture(); fail = true; await reader.reload(entry, 101);
    const retained = root.querySelector('iframe') === destination && reader.capture()?.kind === 'html';
    fail = false; await reader.reload(entry, 102); await new Promise(resolve => setTimeout(resolve, 100));
    const restored = reader.capture(); await reader.dispose();
    return { retained, saved, restored, frames: root.querySelectorAll('iframe').length };
  },
  async cancel(phase: 'read' | 'parse' | 'mount') {
    const run = create('<p>cancel</p>');
    if (phase === 'read') (run.document as { readRange: AuthorizedDocument['readRange'] }).readRange = () => new Promise(() => {});
    const task = run.current.prepare(run.document, run.context);
    if (phase === 'mount') { await task; const mount = run.current.mount(staging); await run.current.dispose(); await mount.catch(() => {}); }
    else { if (phase === 'parse') await new Promise(resolve => setTimeout(resolve, 0)); run.controller.abort(); await task.catch(() => {}); }
    await run.current.dispose(); return staging.querySelectorAll('iframe').length;
  },
};
Object.assign(window, { htmlTest: api });
