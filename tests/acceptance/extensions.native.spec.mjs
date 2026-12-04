import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, copyFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { activate, button, disk, emptySession, fixture, invoke, mdReady, oneVisibleReader, outlineItem, outlineOpen, results, setControl } from './native-helpers.mjs';

const runId = process.env.QUICKFILE_ACCEPTANCE_RUN_ID ?? 'unscoped';
async function htmlReady(expectedId = null) {
  await browser.waitUntil(() => browser.execute(id => !!document.querySelector('.renderer-mount iframe.html-reader')
    && (!id || document.querySelector('.doc-row.active')?.dataset.documentId === id)
    && document.querySelector('.load-status')?.hidden && document.querySelector('.document-error')?.hidden, expectedId), { timeout: 30000 });
}
async function frameStructure() {
  return browser.execute(() => {
    const frame = document.querySelector('iframe.html-reader'), parsed = new DOMParser().parseFromString(frame.srcdoc, 'text/html');
    let opaque = false;
    try { void frame.contentWindow.document.body; } catch (cause) { opaque = cause.name === 'SecurityError'; }
    return { sandbox: frame.getAttribute('sandbox'), opaque, url: location.href, scripts: [...parsed.scripts].map(s => ({ src: s.getAttribute('src'), text: s.textContent })),
      activeAttributes: [...parsed.querySelectorAll('*')].flatMap(n => [...n.attributes].filter(a => /^on/i.test(a.name)).map(a => a.name)),
      forbiddenTags: [...parsed.querySelectorAll('form,iframe,frame,object,embed,base')].map(n => n.localName),
      refresh: !!parsed.querySelector('meta[http-equiv="refresh" i]'), downloads: parsed.querySelectorAll('[download],[action],[formaction],[srcdoc]').length,
      disabledControls: [...parsed.querySelectorAll('input,select,textarea,button')].map(n => n.disabled),
      images: [...parsed.images].map(n => ({ src: n.getAttribute('src'), missing: n.hasAttribute('data-qf-missing-image') })),
      text: parsed.body.textContent, shellColor: getComputedStyle(document.querySelector('.app-shell')).color };
  });
}
async function captureHtml(id) {
  const state = await disk(value => !!value.documents.find(doc => doc.id === id)?.viewState.anchor.id);
  return state.documents.find(doc => doc.id === id).viewState;
}

describe('Additional real-file product isolation and reload acceptance', () => {
  before(emptySession);
  it('N23 AC-17 AC-28 AC-30 AC-31 actual HTML remains opaque and passive; controlled endpoints see no document requests; forged messages cannot move state', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'quickfile-isolation-')), requests = [];
    const server = createServer((request, response) => {
      requests.push({ url: request.url, method: request.method, at: new Date().toISOString() });
      response.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); response.end('controlled acceptance endpoint');
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    const report = { runId, phase: 'extensions', caseId: 'N23', root, endpoint: base,
      scope: 'controlled real local files, actual opaque frame and local network-arrival observer; no OS-trusted click assertion',
      fullAcVerdict: 'pending-all-required-subcases' };
    const save = () => writeFile(path.join(results, `isolation-observations-${runId}.json`), JSON.stringify(report, null, 2) + '\n');
    try {
      assert.equal((await fetch(`${base}/control-before`)).status, 200); requests.length = 0;
      await copyFile(fixture.files['IMG-A'], path.join(root, 'good.png'));
      const active = `<script>parent.document.documentElement.dataset.acceptanceEscape='executed';fetch('${base}/script');window.open('${base}/popup');top.location='${base}/top';</script>`;
      const html = `<!doctype html><style>body{color:rgb(1,2,3)}.app-shell{display:none} @import url('${base}/import'); .remote{background-image:url('${base}/css-image')}</style>
        <meta http-equiv="refresh" content="0;url=${base}/refresh"><h1>Isolation fixture</h1><p>Readable controlled body</p>
        ${active}<img src="missing.png" onerror="fetch('${base}/event')"><img src="good.png"><img src="${base}/remote-image">
        <iframe src="${base}/nested"></iframe><form action="${base}/form"><input value="disabled fixture"><button>Submit</button></form>
        <a download href="${base}/download">download</a><p class="remote">Remote asset denied</p>
        ${Array.from({ length: 40 }, (_, i) => `<p>Controlled paragraph ${i}</p>`).join('')}<h2>Isolation middle</h2>
        ${Array.from({ length: 40 }, (_, i) => `<p>Controlled paragraph ${i + 40}</p>`).join('')}<h2>Isolation end</h2><p>Tail</p>`;
      const file = path.join(root, 'isolation.html'); await writeFile(file, html);
      const batch = await invoke('native_test_register', { paths: [file] }), id = batch.successes[0].document.id;
      await htmlReady(id); await outlineOpen();
      report.structure = await frameStructure();
      assert.equal(report.structure.sandbox, 'allow-scripts'); assert.equal(report.structure.opaque, true);
      assert.deepEqual(report.structure.forbiddenTags, []); assert.deepEqual(report.structure.activeAttributes, []);
      assert.equal(report.structure.refresh, false); assert.equal(report.structure.downloads, 0);
      assert.ok(report.structure.disabledControls.length > 0 && report.structure.disabledControls.every(Boolean));
      assert.equal(report.structure.scripts.length, 1);
      assert.match(report.structure.scripts[0].src, /\/runtime\/html-product-bridge\.js$/); assert.equal(report.structure.scripts[0].text, '');
      assert.ok(report.structure.images.some(image => image.src?.startsWith('data:image/')), 'Root-contained image must be embedded');
      assert.ok(report.structure.images.some(image => image.missing), 'Missing/remote images must have passive placeholders');
      assert.match(report.structure.text, /Readable controlled body/);
      assert.equal(await browser.$('.app-shell').isDisplayed(), true, 'Document CSS must not hide the actual outer shell');
      assert.equal(await browser.execute(() => document.documentElement.dataset.acceptanceEscape), null);
      // Before the first heading crosses the viewport top, anchor.id=null is
      // legal. Establish a reachable public outline destination and require its
      // actual persisted POSITION instead of assuming a top-of-document anchor.
      const middle = await outlineItem('Isolation middle'), middleId = await middle.getAttribute('data-outline-id');
      assert.ok(middleId); await middle.click();
      const positioned = await disk(value => value.documents.find(doc => doc.id === id)?.viewState.anchor.id === middleId);
      const initial = positioned.documents.find(doc => doc.id === id).viewState;
      report.initialNavigation = { label: 'Isolation middle', targetId: middleId, saved: initial };
      report.messages = await browser.execute(() => {
        const frame = document.querySelector('iframe.html-reader'), parsed = new DOMParser().parseFromString(frame.srcdoc, 'text/html');
        const script = parsed.querySelector('script[data-qf-token]'), token = script.dataset.qfToken, generation = Number(script.dataset.qfGeneration);
        const anchors = [...parsed.querySelectorAll('[data-qf-anchor]')].map(n => n.dataset.qfAnchor), target = anchors.at(-1);
        const data = { version: 1, sessionToken: token, generation, type: 'POSITION', payload: { anchorId: target, ratio: 0.9, fallbackRatio: 0.9, headingId: target } };
        for (const variant of [
          { source: window, data },
          { source: frame.contentWindow, data: { ...data, sessionToken: 'wrong-token-for-acceptance' } },
          { source: frame.contentWindow, data: { ...data, generation: generation + 1 } },
        ]) window.dispatchEvent(new MessageEvent('message', { source: variant.source, origin: 'null', data: variant.data }));
        window.__acceptanceOldHtmlWindow = frame.contentWindow;
        window.__acceptanceOldHtmlConfig = { token, generation };
        return { target, generation, rejectedVariants: ['wrong-source', 'wrong-token', 'wrong-generation'] };
      });
      assert.notEqual(initial.anchor.id, report.messages.target, 'Spoof target must differ from saved current anchor');
      // Cross the specified 500 ms session debounce before inspecting disk.
      // A shorter wait could read the old snapshot after an incorrectly
      // accepted forged POSITION and produce a false negative-test pass.
      await browser.pause(750); assert.deepEqual(await captureHtml(id), initial);
      const other = (await invoke('native_test_register', { paths: [fixture.files['MD-A']] })).successes[0].document.id;
      await mdReady('Acceptance A'); await activate(id); await htmlReady(id);
      const restored = await captureHtml(id);
      report.staleSource = await browser.execute(() => {
        let stage = 'locate';
        try {
        const frames = [...document.querySelectorAll('.renderer-mount iframe.html-reader')].filter(frame => frame.getClientRects().length && !frame.closest('[inert]'));
        if (frames.length !== 1) throw new Error(`EVIDENCE: expected one visible committed HTML frame, got ${frames.length}`);
        const frame = frames[0], parsed = new DOMParser().parseFromString(frame.srcdoc, 'text/html');
        const script = parsed.querySelector('script[data-qf-token]'), target = [...parsed.querySelectorAll('[data-qf-anchor]')].at(-1)?.dataset.qfAnchor;
        if (!script || !target) throw new Error('EVIDENCE: remounted frame lacks actual product bridge or anchors');
        const old = window.__acceptanceOldHtmlConfig, generation = Number(script.dataset.qfGeneration);
        stage = 'compare-proxy';
        if (!old || generation <= old.generation || script.dataset.qfToken === old.token || window.__acceptanceOldHtmlWindow === frame.contentWindow) {
          throw new Error('EVIDENCE: fresh frame/token/generation not established after real document switch');
        }
        const observation = { oldGeneration: old.generation, currentGeneration: generation, freshToken: true, differentWindow: true, target };
        let event;
        try {
          stage = 'construct';
          event = new MessageEvent('message', { source: window.__acceptanceOldHtmlWindow, origin: 'null', data: {
            version: 1, sessionToken: script.dataset.qfToken, generation, type: 'POSITION',
            payload: { anchorId: target, ratio: 0.9, fallbackRatio: 0.9, headingId: target },
          } });
        } catch (cause) {
          // Some WK versions reject a detached WindowProxy in the native
          // MessageEventInit conversion. Do not forge its source with a property
          // override or count a message which never reached the product.
          if (cause.name !== 'TypeError') throw cause;
          return { ...observation, status: 'unavailable-detached-source-constructor', stage: 'new MessageEvent',
            constructorFailure: { name: cause.name, message: cause.message }, dispatched: false, verdict: 'pending-other-independent-stale-frame-evidence' };
        }
        stage = 'dispatch'; window.dispatchEvent(event);
        delete window.__acceptanceOldHtmlWindow;
        delete window.__acceptanceOldHtmlConfig;
        return { ...observation, status: 'dispatched', dispatched: true, verdict: 'check-persisted-state-below' };
        } catch (cause) { return { status: 'observation-error', stage, name: String(cause?.name), message: String(cause?.message), text: String(cause), dispatched: false }; }
      });
      await save();
      assert.notEqual(report.staleSource.status, 'observation-error', JSON.stringify(report.staleSource));
      await browser.pause(750); assert.deepEqual(await captureHtml(id), restored);
      if (report.staleSource.dispatched) report.staleSource.verdict = 'persisted-state-unchanged-after-dispatched-stale-source';
      assert.equal(await browser.execute(() => document.documentElement.dataset.acceptanceEscape), null);
      assert.equal(await browser.execute(() => location.href), report.structure.url);
      await oneVisibleReader();
      report.documentRequests = [...requests]; assert.deepEqual(report.documentRequests, [], 'Any local sink arrival from document content is a failure');
      assert.equal((await fetch(`${base}/control-after`)).status, 200);
      report.endpointControls = ['control-before reachable', 'control-after reachable'];
      // Actual script-dependent empty input: observe the public bridge READY
      // message without reading opaque frame DOM or replacing its protocol.
      await browser.execute(() => {
        const messages = []; const listener = event => { if (event.data?.type === 'READY') messages.push({ source: event.source, data: event.data }); };
        window.__acceptanceHtmlReady = { messages, listener }; window.addEventListener('message', listener);
      });
      const empty = path.join(root, 'script-dependent.html'); await writeFile(empty, `<!doctype html><body><script>document.body.textContent='ACTIVE BODY';fetch('${base}/empty-script')</script></body>`);
      const emptyBatch = await invoke('native_test_register', { paths: [empty] }); await htmlReady(emptyBatch.successes[0].document.id);
      report.emptyReady = await browser.execute(() => {
        const frame = document.querySelector('iframe.html-reader'), probe = window.__acceptanceHtmlReady;
        return probe.messages.filter(row => row.source === frame.contentWindow).map(row => ({ type: row.data.type, empty: row.data.payload?.empty }));
      });
      assert.ok(report.emptyReady.some(message => message.empty === true), 'Actual current frame must report no static body');
      report.requestsAfterEmpty = requests.filter(request => request.url !== '/control-after');
      assert.deepEqual(report.requestsAfterEmpty, []);
      const markdown = path.join(root, 'passive.md');
      await writeFile(markdown, `# Markdown passive injection\n\nReadable Markdown remains.\n\n<script>parent.document.documentElement.dataset.acceptanceEscape='executed';fetch('${base}/md-script')</script>\n\n<img src="${base}/md-image" onerror="fetch('${base}/md-event')">\n\n<svg xmlns="http://www.w3.org/2000/svg" onload="fetch('${base}/md-svg')"><script>fetch('${base}/md-svg-script')</script><text>Passive SVG label</text></svg>\n\n[Dangerous protocol](javascript:alert(1))\n\n\`\`\`javascript\nwindow.__TAURI_INTERNALS__.invoke('do-not-execute-user-code')\n\`\`\`\n`);
      await invoke('native_test_register', { paths: [markdown] }); await mdReady('Markdown passive injection');
      report.markdown = await browser.execute(() => {
        const preview = document.querySelector('.qf-md-preview');
        return { rawSourcePreserved: document.querySelector('.qf-md-source pre').textContent.includes('do-not-execute-user-code'),
          scripts: preview.querySelectorAll('script,iframe,object,embed').length,
          activeAttributes: [...preview.querySelectorAll('*')].flatMap(n => [...n.attributes].filter(a => /^on/i.test(a.name)).map(a => a.name)),
          parentCanary: document.documentElement.dataset.acceptanceEscape ?? null };
      });
      assert.equal(report.markdown.rawSourcePreserved, true); assert.equal(report.markdown.scripts, 0);
      assert.deepEqual(report.markdown.activeAttributes, []); assert.equal(report.markdown.parentCanary, null);
      assert.deepEqual(requests.filter(request => request.url !== '/control-after'), []);
      await activate(other, 'Acceptance A'); await oneVisibleReader();
    } catch (cause) { report.failure = String(cause); throw cause; }
    finally {
      await browser.execute(() => {
        delete window.__acceptanceOldHtmlWindow;
        delete window.__acceptanceOldHtmlConfig;
        const probe = window.__acceptanceHtmlReady; if (probe) window.removeEventListener('message', probe.listener);
        delete window.__acceptanceHtmlReady;
      }).catch(() => {});
      report.observedRequestsAtEnd = [...requests];
      server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await save();
    }
  });
  it('N24 AC-25 actual PDF and HTML changed-file reloads and parse failures preserve prior body before retry', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'quickfile-reload-'));
    const pdf = path.join(root, 'reload.pdf'), html = path.join(root, 'reload.html');
    const pdfOriginal = await readFile(fixture.files['PDF-PLAIN']); await writeFile(pdf, pdfOriginal);
    const htmlBody = title => `<!doctype html><h1>${title}</h1>${Array.from({ length: 60 }, (_, i) => `<p>Reload paragraph ${i}</p>`).join('')}<h2>Reload end</h2><p>Tail</p>`;
    await writeFile(html, htmlBody('HTML reload original'));
    const report = { runId, phase: 'extensions', caseId: 'N24', root, fullAcVerdict: 'pending-all-required-subcases' };
    try {
      const batch = await invoke('native_test_register', { paths: [pdf, html] }); const [pdfId, htmlId] = batch.successes.map(row => row.document.id);
      await htmlReady(htmlId); await outlineOpen(); await (await outlineItem('Reload end')).click();
      const before = await captureHtml(htmlId);
      await writeFile(html, htmlBody('HTML reload changed')); await (await button('重新加载')).click(); await htmlReady();
      await browser.waitUntil(async () => (await frameStructure()).text.includes('HTML reload changed'), { timeout: 20000 });
      assert.match((await frameStructure()).text, /HTML reload changed/);
      const after = await captureHtml(htmlId); assert.ok(after.anchor.fallbackRatio > 0, 'Successful HTML reload must retain a non-top position');
      await writeFile(html, Buffer.from([0xff, 0xfe, 0xff])); await (await button('重新加载')).click();
      await browser.$('.document-error').waitForDisplayed({ timeout: 20000 });
      assert.match((await frameStructure()).text, /HTML reload changed/, 'Parse failure must preserve the previous actual frame');
      await writeFile(html, htmlBody('HTML reload recovered')); await (await button('重试')).click(); await htmlReady();
      await browser.waitUntil(async () => (await frameStructure()).text.includes('HTML reload recovered'), { timeout: 20000 });
      assert.match((await frameStructure()).text, /HTML reload recovered/); report.html = { before, after, recovered: await captureHtml(htmlId) };
      await activate(pdfId); await browser.waitUntil(() => browser.$('[data-page="1"][data-state="ready"] canvas').isExisting(), { timeout: 30000 });
      await setControl('[aria-label="PDF 缩放"]', '1.5');
      await browser.waitUntil(() => browser.$('[data-page="1"][data-state="ready"] canvas').isExisting(), { timeout: 30000 });
      // Whitespace after EOF changes actual disk bytes while retaining a valid document.
      const modifiedPdf = Buffer.concat([pdfOriginal, Buffer.from('\n% acceptance external modification\n')]);
      await writeFile(pdf, modifiedPdf);
      await (await button('重新加载')).click();
      await browser.waitUntil(() => browser.execute(() => !!document.querySelector('[data-page="1"][data-state="ready"] canvas')
        && document.querySelector('.load-status')?.hidden && document.querySelector('.document-error')?.hidden), { timeout: 30000 });
      assert.equal(await browser.$('[aria-label="PDF 缩放"]').getValue(), '1.5');
      await writeFile(pdf, Buffer.from('%PDF-1.7\nnot a readable PDF')); await (await button('重新加载')).click();
      await browser.$('.document-error').waitForDisplayed({ timeout: 30000 });
      assert.equal(await browser.$('[data-page="1"][data-state="ready"] canvas').isExisting(), true, 'Failed PDF parse must retain the prior ready canvas');
      assert.equal(await browser.$('[aria-label="PDF 缩放"]').getValue(), '1.5');
      await writeFile(pdf, pdfOriginal); await (await button('重试')).click();
      await browser.waitUntil(() => browser.execute(() => !!document.querySelector('[data-page="1"][data-state="ready"] canvas')
        && document.querySelector('.document-error')?.hidden), { timeout: 30000 });
      report.pdf = { modifiedBytes: modifiedPdf.length, parseFailureRetainedCanvas: true, zoomAfterRetry: await browser.$('[aria-label="PDF 缩放"]').getValue() };
      await oneVisibleReader();
    } catch (cause) { report.failure = String(cause); throw cause; }
    finally {
      await writeFile(pdf, pdfOriginal); await writeFile(html, htmlBody('HTML reload original'));
      await writeFile(path.join(results, `reload-observations-${runId}.json`), JSON.stringify(report, null, 2) + '\n');
    }
  });
});
