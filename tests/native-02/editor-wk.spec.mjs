import assert from 'node:assert/strict';
import { remote, Key } from 'webdriverio';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';

// Reuses a compiled app and a built static fixture. No Cargo/Vite build or user documents.
const root = path.resolve(import.meta.dirname, '../..');
const output = path.join(root, 'test-results/native-02/editor-wk');
const builtRoot = path.join(root, 'test-results/m02-production');
const driverPort = 4488, previewPort = 1454;
const fixtureUrl = `http://127.0.0.1:${previewPort}/tests/editor/fixture.html`;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
await mkdir(output, { recursive: true });
const result = {
  date: new Date().toISOString(), timezone: 'Asia/Shanghai',
  scope: 'Built isolated editor fixture in actual macOS WKWebView; reused native-02,native-test binary; no Rust/frontend rebuild or document/session operations.',
  platform: { os: process.platform, arch: process.arch, release: os.release() },
  ports: { driver: driverPort, preview: previewPort }, fixtureUrl, cases: [], requests: [],
  limits: {
    ime: 'unverified: no native IME composition/selection was performed',
    physicalKeyboard: 'unverified: WDIO plugin dispatches synthetic keydown and uses document.execCommand(insertText) for contenteditable insertion',
    packagedCsp: 'unverified: fixture navigates to local HTTP, without modifying the installed app CSP/capabilities',
    fullNetworkIsolation: 'unverified: local server and resource timing are observed; no system-wide network interception',
    productIntegration: 'unverified: isolated fixture, not the application editor/preview/save coordinator',
  },
};
let browser, app, server, stderr, stdout;
let stage = 'setup';
async function poll(fn, ms = 20000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    try { const value = await fn(); if (value) return value; } catch { /* Navigation and driver startup may briefly reject requests. */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`POLL_TIMEOUT:${stage}`);
}
async function inventory(folder, prefix = '') {
  const files = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...await inventory(path.join(folder, entry.name), relative));
    else {
      assert.ok(entry.isFile(), `Non-regular built asset: ${relative}`);
      const bytes = await readFile(path.join(folder, entry.name));
      files.push({ path: relative, bytes: bytes.length, sha256: sha256(bytes) });
    }
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}
async function asyncView(fn, ...args) {
  const reply = await browser.executeAsync(fn, ...args);
  if (reply?.failure) throw new Error(reply.failure);
  return reply?.result;
}
async function test(name, task) {
  stage = name; const started = performance.now();
  const row = { name };
  try { row.data = await task(); row.status = 'passed'; }
  catch (error) {
    row.status = 'failed'; row.failure = String(error); row.stage = stage;
    try { row.failureState = await browser.execute(() => ({ state: window.frontendPreflight?.state(), activeElement: document.activeElement?.className, events: window.__wkInputEvents ?? [] })); }
    catch (diagnosticError) { row.diagnosticFailure = String(diagnosticError); }
  }
  row.elapsedMs = performance.now() - started; result.cases.push(row);
  console.log(`${row.status}: ${name}`);
  return row;
}
const state = () => browser.execute(() => {
  const p = window.frontendPreflight, selection = p.host.view.state.selection.main;
  return { ...p.state(), active: p.active, selection: { anchor: selection.anchor, head: selection.head } };
});
const reset = (text, language, id) => asyncView((text, language, id, done) => {
  window.frontendPreflight.reset(text, language, id).then(result => done({ result }), error => done({ failure: String(error) }));
}, text, language, id);
const chord = async keys => { await browser.keys(keys); await browser.releaseActions(); };
try {
  const build = JSON.parse(await readFile(path.join(root, 'test-results/native-02/build.json'), 'utf8'));
  const executable = await realpath(path.join(build.app, 'Contents/MacOS/quickfile'));
  const binary = await readFile(executable);
  assert.equal(sha256(binary), build.binarySha256, 'Compiled .app changed; refuse to rebuild or use another candidate');
  result.app = { path: build.app, executable, sha256: sha256(binary), bytes: binary.length, features: build.features };
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'quickfile-editor-wk-'));
  const snapshot = path.join(temporary, 'preview');
  result.staticSnapshot = { original: builtRoot, path: snapshot, files: await inventory(builtRoot) };
  await cp(builtRoot, snapshot, { recursive: true });
  assert.deepEqual(await inventory(snapshot), result.staticSnapshot.files);
  const allowed = new Set(result.staticSnapshot.files.map(f => f.path));
  assert.ok(allowed.has('tests/editor/fixture.html'));
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json' };
  server = createServer(async (request, response) => {
    const record = { atMs: performance.now(), method: request.method, url: request.url };
    result.requests.push(record);
    try {
      const url = new URL(request.url, `http://127.0.0.1:${previewPort}`);
      const name = decodeURIComponent(url.pathname).replace(/^\//, '');
      if (!allowed.has(name)) { record.status = 404; response.writeHead(404); response.end(); return; }
      const bytes = await readFile(path.join(snapshot, name));
      record.status = 200; record.bytes = bytes.length;
      response.writeHead(200, { 'Content-Type': mime[path.extname(name)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
      response.end(bytes);
    } catch (error) { record.status = 500; record.failure = String(error); response.writeHead(500); response.end(); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(previewPort, '127.0.0.1', resolve); });
  const existing = await fetch(`http://127.0.0.1:${driverPort}/status`, { signal: AbortSignal.timeout(300) }).then(() => true, () => false);
  assert.equal(existing, false, 'Driver port already in use');
  const fs = await import('node:fs');
  stdout = fs.openSync(path.join(output, 'app-stdout.log'), 'w'); stderr = fs.openSync(path.join(output, 'app-stderr.log'), 'w');
  app = spawn(executable, [], { env: { ...process.env, TAURI_WEBDRIVER_PORT: String(driverPort) }, stdio: ['ignore', stdout, stderr] });
  result.app.pid = app.pid;
  await poll(async () => (await fetch(`http://127.0.0.1:${driverPort}/status`)).ok);
  browser = await remote({ hostname: '127.0.0.1', port: driverPort, path: '/', capabilities: { browserName: 'tauri' }, logLevel: 'warn', connectionRetryCount: 0 });
  await browser.setTimeout({ script: 45000, pageLoad: 30000 });
  stage = 'navigation';
  await browser.url(fixtureUrl);
  await browser.waitUntil(() => browser.execute(() => window.frontendReady === true), { timeout: 30000 });
  result.navigation = await browser.execute(() => ({ url: location.href, title: document.title, userAgent: navigator.userAgent, origin: location.origin, hasTauri: !!window.__TAURI__, cspMeta: [...document.querySelectorAll('meta[http-equiv="Content-Security-Policy"]')].map(e => e.content) }));
  assert.equal(result.navigation.url, fixtureUrl);
  result.navigation.status = 'passed';

  await test('keyboard insertion and independent selection/history', async () => {
    await reset('Alpha', 'json', 'wk-alpha');
    await browser.$('#editor .cm-content').click();
    await browser.execute(() => {
      const p = window.frontendPreflight;
      window.__wkInputEvents = [];
      for (const type of ['keydown', 'beforeinput', 'input', 'compositionstart', 'compositionend']) document.addEventListener(type, event => {
        if (window.__wkInputEvents.length < 100) window.__wkInputEvents.push({ type: event.type, trusted: event.isTrusted, key: event.key ?? null, metaKey: event.metaKey ?? null, shiftKey: event.shiftKey ?? null, data: event.data ?? null, inputType: event.inputType ?? null });
      }, true);
      p.host.view.dispatch({ selection: { anchor: p.host.view.state.doc.length } }); p.host.view.focus();
    });
    stage = 'insert English and Chinese through editor DOM';
    await browser.keys('abc中文');
    await poll(async () => (await state()).text === 'Alphaabc中文');
    const inserted = await state(); stage = 'keyboard undo initial insertion';
    await chord([Key.Command, 'z']);
    await poll(async () => (await state()).text === 'Alpha');
    const undone = await state(); assert.equal(undone.dirty, false);
    stage = 'keyboard redo initial insertion';
    await chord([Key.Command, Key.Shift, 'Z']);
    await poll(async () => (await state()).text === inserted.text);
    await browser.execute(() => window.frontendPreflight.host.view.dispatch({ selection: { anchor: 1, head: 3 } }));
    const alpha = await state();
    await reset('Beta', 'json', 'wk-beta');
    await browser.execute(() => { const v = window.frontendPreflight.host.view; v.dispatch({ selection: { anchor: 4 } }); v.focus(); });
    stage = 'keyboard insertion into independent beta buffer';
    await browser.keys('XY');
    await poll(async () => (await state()).text === 'BetaXY');
    await browser.execute(() => window.frontendPreflight.host.view.dispatch({ selection: { anchor: 2, head: 5 } }));
    const beta = await state();
    await reset('ignored existing buffer', 'json', 'wk-alpha');
    const returnedAlpha = await state();
    assert.equal(returnedAlpha.text, alpha.text); assert.deepEqual(returnedAlpha.selection, alpha.selection);
    await browser.execute(() => window.frontendPreflight.host.view.focus());
    stage = 'keyboard undo alpha after switching from beta';
    await chord([Key.Command, 'z']); await poll(async () => (await state()).text === 'Alpha');
    await reset('ignored existing buffer', 'json', 'wk-beta');
    const returnedBeta = await state(); stage = 'keyboard undo and redo beta after alpha undo';
    assert.equal(returnedBeta.text, beta.text); assert.deepEqual(returnedBeta.selection, beta.selection);
    await browser.execute(() => window.frontendPreflight.host.view.focus());
    await chord([Key.Command, 'z']); await poll(async () => (await state()).text === 'Beta');
    await chord([Key.Command, Key.Shift, 'Z']); await poll(async () => (await state()).text === 'BetaXY');
    const events = await browser.execute(() => window.__wkInputEvents);
    assert.ok(events.some(e => e.type === 'input'));
    return { inserted, undone, alpha, returnedAlpha, beta, returnedBeta, events, compositionEvents: events.filter(e => e.type.startsWith('composition')).length, inputMethod: 'WebDriver key commands; plugin uses synthetic keydown + execCommand insertText, not physical input/IME' };
  });
  await test('UTF-8 BOM and mixed EOL snapshot', async () => {
    const text = '\ufeff中文\r\n第二行\n第三行\r末行😀';
    await reset(text, 'json', 'wk-mixed');
    const bytes = await browser.execute(() => window.frontendPreflight.saveBytes());
    assert.deepEqual(Buffer.from(bytes), Buffer.from(text));
    return { state: await state(), byteLength: bytes.length, sha256: sha256(Buffer.from(bytes)), exactRoundTrip: true };
  });

  for (const language of ['json', 'xml', 'javascript', 'jsx', 'typescript', 'tsx', 'css', 'python', 'go', 'html']) {
    await test(`format and highlight ${language}`, async () => {
      const row = await asyncView((language, done) => {
        (async () => {
          const p = window.frontendPreflight; await p.reset(p.samples[language], language);
          const before = p.state(), first = await p.runFormat(false), after = p.state();
          const second = first.ok ? await p.format(first.text, language) : first;
          const spans = [...document.querySelectorAll('#reader .cm-content span')];
          return { before, after, first, second, highlightSpans: spans.length, visibleHighlightSpans: spans.filter(e => e.getBoundingClientRect().width > 0).length, userCodeSentinel: globalThis.__user_code_ran__ ?? null };
        })().then(result => done({ result }), error => done({ failure: String(error) }));
      }, language);
      assert.equal(row.first.ok, true, JSON.stringify(row.first)); assert.equal(row.second.ok, true, JSON.stringify(row.second));
      assert.equal(row.first.text, row.second.text); assert.deepEqual(row.after, row.before);
      assert.ok(row.highlightSpans > 0); assert.ok(row.visibleHighlightSpans > 0); assert.equal(row.userCodeSentinel, null);
      return row;
    });
  }
  for (const language of ['python', 'go']) {
    await test(`explicit source format undo ${language}`, async () => {
      const formatted = await asyncView((language, done) => {
        (async () => { const p = window.frontendPreflight; await p.reset(p.samples[language], language); const before = p.state(), reply = await p.runFormat(true); return { before, reply, after: p.state() }; })().then(result => done({ result }), error => done({ failure: String(error) }));
      }, language);
      assert.equal(formatted.reply.ok, true); assert.notEqual(formatted.before.text, formatted.after.text); assert.equal(formatted.after.dirty, true);
      await browser.execute(() => window.frontendPreflight.host.view.focus());
      await chord([Key.Command, 'z']); await poll(async () => (await state()).text === formatted.before.text);
      assert.equal((await state()).dirty, false);
      return { ...formatted, afterSingleUndo: await state() };
    });
    await test(`invalid source preserved ${language}`, async () => {
      const row = await asyncView((language, done) => {
        (async () => { const p = window.frontendPreflight; const text = language === 'python' ? 'def broken(:\n' : 'package main\nfunc broken( {'; await p.reset(text, language); const reply = await p.runFormat(true); return { text, reply, state: p.state() }; })().then(result => done({ result }), error => done({ failure: String(error) }));
      }, language);
      assert.equal(row.reply.ok, false); assert.equal(row.state.text, row.text); assert.equal(row.state.dirty, false); return row;
    });
    await test(`worker cancellation ${language}`, async () => {
      const cancelled = await asyncView((language, done) => window.frontendPreflight.cancelWasm(language).then(result => done({ result }), error => done({ failure: String(error) })), language);
      assert.equal(cancelled.warm.ok, true, JSON.stringify(cancelled.warm)); assert.equal(cancelled.result.code, 'CANCELLED'); assert.equal(cancelled.terminated, 1);
      return cancelled;
    });
  }
  await test('blocked worker 3s termination deadline', async () => {
    const deadline = await asyncView(done => window.frontendPreflight.blockedDeadline().then(result => done({ result }), error => done({ failure: String(error) })));
    assert.equal(deadline.reply.code, 'TIMEOUT'); assert.equal(deadline.terminated, 1); assert.ok(deadline.elapsed >= 2950 && deadline.elapsed < 6000); return deadline;
  });
  await test('stale source format revision is rejected', async () => {
    const row = await asyncView(done => {
      (async () => { const p = window.frontendPreflight; await p.reset('x=1', 'python'); const revision = p.state().revision, task = p.format(p.state().text, 'python'); p.edit(3, 3, '\nx=2'); const reply = await task; return { reply, result: reply.ok ? p.store.formatSource(p.active, revision, reply.text) : reply, state: p.state() }; })().then(result => done({ result }), error => done({ failure: String(error) }));
    });
    assert.equal(row.result.accepted, false); assert.equal(row.result.reason, 'CONTENT_CHANGED'); assert.equal(row.state.text, 'x=1\nx=2'); return row;
  });
  await reset('package main\nfunc main(){println("WKWebView")}', 'go', 'wk-final-go');
  await asyncView(done => window.frontendPreflight.runFormat(false).then(result => done({ result }), error => done({ failure: String(error) })));
  await browser.saveScreenshot(path.join(output, 'editor-wk.png'));
  result.resourceTimings = await browser.execute(() => performance.getEntriesByType('resource').map(e => ({ name: e.name, initiatorType: e.initiatorType, duration: e.duration })));
  result.wasmRequests = result.requests.filter(r => r.url.endsWith('.wasm'));
  assert.ok(result.wasmRequests.some(r => r.url.includes('ruff') && r.status === 200));
  assert.ok(result.wasmRequests.some(r => r.url.includes('gofmt') && r.status === 200));
  result.status = result.cases.every(row => row.status === 'passed') ? 'passed' : 'failed';
} catch (error) {
  result.status = 'blocked'; result.blockedAt = stage; result.failure = String(error); console.error(error);
} finally {
  if (browser) {
    try { await browser.execute(() => { window.frontendPreflight?.formatter.dispose(); window.frontendPreflight?.host.destroy(); }); await browser.deleteSession(); }
    catch (error) { result.driverCleanup = String(error); }
  }
  if (app && app.exitCode === null) {
    const exited = new Promise(resolve => app.once('exit', resolve));
    app.kill('SIGTERM');
    const timedOut = await Promise.race([exited.then(() => false), new Promise(resolve => setTimeout(() => resolve(true), 2000))]);
    if (timedOut) { app.kill('SIGKILL'); await exited; }
    result.appCleanup = { pid: app.pid, exitCode: app.exitCode, signalCode: app.signalCode };
  }
  if (server?.listening) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  if (stdout !== undefined || stderr !== undefined) { const fs = await import('node:fs'); if (stdout !== undefined) fs.closeSync(stdout); if (stderr !== undefined) fs.closeSync(stderr); }
  result.previewCleanup = { closed: !server?.listening };
  result.scriptSha256 = sha256(await readFile(new URL(import.meta.url)));
  result.head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  await writeFile(path.join(output, 'editor-wk.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify({ status: result.status, cases: result.cases.map(({ name, status, failure }) => ({ name, status, failure })), blockedAt: result.blockedAt, output }, null, 2));
  if (result.status !== 'passed') process.exitCode = 1;
}
