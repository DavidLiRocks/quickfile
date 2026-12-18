import { chromium, webkit } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const root = process.cwd(), sha = b => createHash('sha256').update(b).digest('hex');
const out = path.resolve('docs/0.3/implementation/m03-5-attachments', new Date().toISOString().replaceAll(/[:.]/g, '-') + '-diagnostics-built'); await mkdir(out);
const mainOnly = process.argv.includes('--main-only'), dist = mainOnly ? path.resolve(process.argv[process.argv.indexOf('--main-only') + 1]) : await mkdtemp(path.join(os.tmpdir(), 'quickfile-diagnostics-built-'));
if (!mainOnly) {
  const args = ['build', '--config', 'tests/m03-5/diagnostics-built.vite.config.ts', '--outDir', dist];
  const child = spawn(path.join(root, 'node_modules/.bin/vite'), args, { stdio: ['ignore', 'pipe', 'pipe'] }); let stdout = '', stderr = '';
  child.stdout.on('data', b => { stdout += b; }); child.stderr.on('data', b => { stderr += b; });
  const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  await writeFile(path.join(out, 'build.json'), JSON.stringify({ args, code, stdout, stderr }, null, 2)); assert.equal(code, 0, stderr);
}
const graphBytes = await readFile(path.join(dist, '.vite/manifest.json')), graph = JSON.parse(graphBytes), chunk = graph['src/ui/diagnostics-popup.ts']?.file;
assert.ok(chunk, 'independent optional diagnostic renderer in actual manifest');
const inputFiles = ['src/ui/reading-workspace.ts', 'src/ui/diagnostics-popup.ts', 'src/app/editing-runtime.ts', 'tests/m03-5/diagnostics-web/index.html', 'tests/m03-5/diagnostics-web/entry.ts', 'tests/m03-5/diagnostics-built.vite.config.ts', 'tests/m03-5/run-diagnostics-built.mjs', 'tests/m03-5/deferred-editor-web/entry.ts', 'package-lock.json', 'scripts/minify-shell.ts'];
const inputs = []; for (const file of inputFiles) { const bytes = await readFile(file), destination = path.join(out, 'inputs', file); await mkdir(path.dirname(destination), { recursive: true }); await copyFile(file, destination); inputs.push({ path: file, bytes: bytes.length, sha256: sha(bytes) }); }
await writeFile(path.join(out, 'inputs.json'), JSON.stringify(inputs, null, 2));
const server = createServer(async (req, res) => { try {
  const file = path.resolve(dist, '.' + new URL(req.url, 'http://local.invalid').pathname); if (!file.startsWith(dist + path.sep)) throw Error('OUTSIDE_ROOT');
  res.setHeader('Content-Type', ({ '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm' })[path.extname(file)] ?? 'application/octet-stream'); res.end(await readFile(file));
} catch { res.statusCode = 404; res.end(); } });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const origin = `http://127.0.0.1:${server.address().port}`, results = [];
async function mainDouble(page) {
  await page.addInitScript(() => {
    let serial = 0; const calls = [], unknown = [], callbacks = new Map();
    Object.assign(window, { __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} }, __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      transformCallback(fn) { const id = ++serial; callbacks.set(id, fn); return id; }, unregisterCallback(id) { callbacks.delete(id); },
      async invoke(command, args) {
        calls.push({ command, args });
        if (command === 'performance_observer_state') return { enabled: false };
        if (command === 'read_app_settings') return { value: { schemaVersion: 1, revision: 0, theme: 'auto', locale: 'en', split: { mode: 'minimum' } }, writable: true, diagnostics: [] };
        if (command === 'get_system_languages') return ['en'];
        if (command === 'plugin:event|listen') return ++serial;
        if (['plugin:event|unlisten', 'show_main_window', 'restore_window_size'].includes(command)) return null;
        if (command === 'list_pending_open_events') return { events: [], failures: [], bulkBatches: [] };
        if (command === 'restore_session') return { snapshot: { schemaVersion: 2, revision: 0, activeDocumentId: null, documents: [], order: { pinnedIds: [], readingIds: [] }, layout: { sidebarVisible: true, outlineVisible: true, sidebarWidth: 228, outlineWidth: 216, windowWidth: 1180, windowHeight: 800 } }, references: [] };
        if (command === 'save_session') return { committedRevision: args.revision };
        if (command === 'get_reader_fullscreen_state') return { operationId: '', requested: false, actual: false, confirmed: true };
        if (command === 'get_active_watch_state') return { activationEpoch: 0, snapshot: null };
        if (command === 'set_active_watch') return { operationId: args.request.operationId, status: 'applied', control: { activationEpoch: args.request.activationEpoch, snapshot: null } };
        unknown.push(command); throw Error(`UNEXPECTED_IPC:${command}`);
      },
    }, diagnosticsMain: { calls, unknown } });
  });
  await page.goto(origin + '/index.html'); await page.waitForFunction(() => window.diagnosticsMain.calls.some(row => row.command === 'get_reader_fullscreen_state') && document.querySelector('.sidebar [role=searchbox]')?.disabled === false);
}
try {
  for (const [engine, driver] of [['chromium', chromium], ['webkit', webkit]]) {
    const record = { engine, checks: [], cases: [], errors: [], status: 'running' }; results.push(record); const browser = await driver.launch({ headless: true });
    async function fresh(name) {
      const item = { name, requests: [], startedAt: new Date().toISOString() }; record.cases.push(item);
      const page = await browser.newPage({ viewport: { width: 1180, height: 800 } }); page.setDefaultTimeout(10000); page.setDefaultNavigationTimeout(10000); page.on('request', r => item.requests.push({ url: r.url(), at: new Date().toISOString() })); page.on('pageerror', error => record.errors.push(String(error)));
      if (mainOnly) await mainDouble(page); else { await page.goto(origin + '/tests/m03-5/diagnostics-web/index.html'); await page.waitForFunction(() => !!window.diagnosticsTest); }
      return { page, item };
    }
    const add = page => page.evaluate(() => {
      const h = window.diagnosticsTest;
      h.diagnostics.add({ documentId: 'md0', id: 'stable', category: 'save', code: 'SAVE_FAIL', message: '<img src=x onerror=alert(1)> raw detail', detail: { resourceReason: '<script>unsafe()</script>' }, severity: 'warning',
        messageKey: 'common.failed', actions: [{ label: 'Recovery', run() { h.calls.push('old-action'); } }] });
    });
    const open = page => page.evaluate(() => window.diagnosticsTest.tool('toolbar.diagnostics'));
    async function held(page) {
      let release, seen = 0; const promise = new Promise(resolve => { release = resolve; });
      await page.route('**/' + chunk, async route => { seen++; await promise; await route.continue(); });
      return { release, get seen() { return seen; }, async wait() { const deadline = Date.now() + 10_000; while (!seen && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10)); assert.equal(seen, 1); } };
    }
    try {
      if (mainOnly) {
        const { page, item } = await fresh('exact production main empty cold startup');
        assert.equal(item.requests.filter(r => r.url.endsWith('/' + chunk)).length, 0); assert.deepEqual(await page.evaluate(() => window.diagnosticsMain.unknown), []);
        record.checks.push('Actual production HTML/main initializes an empty session without requesting optional diagnostic chunk'); await page.close();
      } else {
        {
          const { page, item } = await fresh('preview/count does not load; explicit open uses text-only details');
          await add(page); assert.equal(item.requests.filter(r => r.url.endsWith('/' + chunk)).length, 0); assert.equal(await page.evaluate(() => window.diagnosticsTest.workspace.editor.mounted), false);
          await open(page); await page.locator('.rw-diagnostics li').waitFor(); assert.equal(item.requests.filter(r => r.url.endsWith('/' + chunk)).length, 1);
          assert.equal(await page.locator('.rw-popover img,.rw-popover script').count(), 0); assert.match(await page.locator('.rw-diagnostic-details').innerText(), /<img src=x/);
          assert.equal(await page.locator('.rw-diagnostic-details dd').first().getAttribute('dir'), 'auto'); assert.equal(await page.locator('.rw-diagnostic-details dd').first().evaluate(n => n.style.unicodeBidi), 'isolate');
          await page.getByRole('button', { name: 'Recovery', exact: true }).click(); assert.deepEqual(await page.evaluate(() => window.diagnosticsTest.calls), ['old-action']);
          record.checks.push('Preview and count stay synchronous/no import; explicit open loads once; diagnostics/raw detail remain isolated plain text; action only after load'); await page.close();
        }
        {
          const { page } = await fresh('real network failure then same-context explicit retry'); let attempts = 0;
          await page.route('**/' + chunk, async route => { attempts++; if (attempts === 1) await route.abort('failed'); else await route.continue(); });
          await add(page); await open(page); await page.getByRole('button', { name: 'Retry', exact: true }).waitFor();
          assert.equal(await page.locator('.rw-diagnostics').count(), 0); assert.equal(await page.evaluate(() => window.diagnosticsTest.diagnostics.list('md0').length), 1); assert.deepEqual(await page.evaluate(() => window.diagnosticsTest.calls), []);
          await page.getByRole('button', { name: 'Retry', exact: true }).click(); await page.getByRole('button', { name: 'Recovery', exact: true }).waitFor(); assert.equal(attempts, 2);
          record.checks.push('Actual HTTP chunk load failure retains issue/count/context, grants no action and explicit retry succeeds with two requests'); await page.close();
        }
        for (const mode of ['close', 'document', 'dispose', 'tool', 'new-popup', 'empty-issues', 'outside-focus', 'latest-locale']) {
          const { page } = await fresh('pending import: ' + mode); await add(page); const gate = await held(page); await open(page); await gate.wait();
          assert.equal(await page.locator('.rw-popover[aria-busy="true"]').count(), 1); assert.deepEqual(await page.evaluate(() => window.diagnosticsTest.calls), []);
          if (mode === 'close') await page.keyboard.press('Escape');
          if (mode === 'document') await page.evaluate(() => window.diagnosticsTest.show('md1'));
          if (mode === 'dispose') await page.evaluate(() => window.diagnosticsTest.workspace.dispose());
          if (mode === 'tool') await page.evaluate(() => window.diagnosticsTest.workspace.findCurrent('replace'));
          if (mode === 'new-popup') { await page.keyboard.press('Escape'); await open(page); }
          if (mode === 'empty-issues') await page.evaluate(() => window.diagnosticsTest.diagnostics.clear('md0'));
          if (mode === 'outside-focus') {
            await page.evaluate(() => { const input = document.createElement('input'); input.id = 'outside-focus'; input.setAttribute('aria-label', 'Outside input'); input.style.cssText = 'position:fixed;top:0;left:0;z-index:999'; document.body.append(input); });
            await page.keyboard.press('Tab'); assert.equal(await page.evaluate(() => document.activeElement?.id), 'outside-focus');
          }
          if (mode === 'latest-locale') await page.evaluate(async () => { const h = window.diagnosticsTest; h.diagnostics.add({ documentId: 'md0', id: 'latest', category: 'read', code: 'LATEST', severity: 'error', message: 'latest raw', messageKey: 'common.failed', actions: [{ label: 'keyed', labelKey: 'common.retry', run() { h.calls.push('latest-action'); } }] }); await h.appI18n.setPreference('de'); });
          gate.release();
          if (['new-popup', 'outside-focus', 'latest-locale'].includes(mode)) {
            await page.locator('.rw-diagnostics li').first().waitFor(); assert.equal(gate.seen, 1);
            if (mode === 'outside-focus') assert.equal(await page.evaluate(() => document.activeElement?.id), 'outside-focus');
            if (mode === 'latest-locale') { assert.equal(await page.locator('.rw-diagnostics li').count(), 2); const label = await page.evaluate(() => window.diagnosticsTest.appI18n.message('common.retry')); await page.getByRole('button', { name: label, exact: true }).click(); assert.deepEqual(await page.evaluate(() => window.diagnosticsTest.calls), ['latest-action']); }
          } else {
            await page.waitForTimeout(100); assert.equal(await page.locator('.rw-diagnostics').count(), 0);
            if (mode === 'tool') assert.equal(await page.locator('.rw-search:not([hidden])').count(), 1);
            assert.deepEqual(await page.evaluate(() => window.diagnosticsTest.calls), []);
          }
          record.checks.push(`Pending HTTP response + ${mode} preserves context/lifetime/focus; no stale action or late popup`); await page.close();
        }
        {
          const { page } = await fresh('stable row/button, latest callback, locale, removal and stale action'); await add(page); await open(page); const action = page.getByRole('button', { name: 'Recovery', exact: true }); await action.waitFor(); await action.focus();
          await page.evaluate(() => { const h = window.diagnosticsTest; h.diagnostics.add({ documentId: 'md0', category: 'save', id: 'stable', code: 'SAVE_FAIL', message: 'updated raw', severity: 'warning', messageKey: 'common.failed', actions: [{ label: 'Recovery', run() { h.calls.push('new-action'); } }] }); h.diagnostics.add({ documentId: 'md0', category: 'read', id: 'other', code: 'OTHER', message: 'other', severity: 'error', actions: [{ label: 'Other action', run() { h.calls.push('other-action'); } }] }); });
          assert.equal(await action.evaluate(n => n === document.activeElement), true); await action.press('Enter'); assert.deepEqual(await page.evaluate(() => window.diagnosticsTest.calls), ['new-action']);
          await page.evaluate(async () => { await window.diagnosticsTest.appI18n.setPreference('de'); }); assert.equal(await action.evaluate(n => n === document.activeElement), true);
          const old = await action.elementHandle(); await page.evaluate(() => window.diagnosticsTest.diagnostics.remove('md0', 'save', 'stable'));
          assert.equal(await page.getByRole('button', { name: 'Other action', exact: true }).evaluate(n => n === document.activeElement), true); await old.evaluate(n => n.click()); assert.deepEqual(await page.evaluate(() => window.diagnosticsTest.calls), ['new-action']);
          await page.keyboard.press('Escape'); await page.evaluate(() => window.diagnosticsTest.diagnostics.add({ documentId: 'md0', category: 'read', code: 'OTHER', id: 'other', message: 'updated', severity: 'error', actions: [{ label: 'Other action', run() { window.diagnosticsTest.calls.push('closed-action'); } }] }));
          assert.equal(await page.locator('.rw-diagnostics').count(), 0); assert.equal(await page.evaluate(() => window.diagnosticsTest.diagnostics.list('md0').length), 1);
          record.checks.push('Stable issue/button identity keeps focus through reorder/locale, uses newest callback; removing focused issue falls back and detached/closed actions cannot run'); await page.close();
        }
      }
      assert.deepEqual(record.errors, []); record.status = 'passed';
    } catch (cause) { record.status = 'failed'; record.error = String(cause.stack ?? cause); process.exitCode = 1; }
    finally { await browser.close(); await writeFile(path.join(out, 'result.json'), JSON.stringify({ startedAt: results[0]?.cases[0]?.startedAt, finishedAt: new Date().toISOString(), scope: mainOnly ? 'exact production frontend empty startup with native IPC double; not ordinary/native' : 'built real Workspace/CM/DiagnosticStore with actual browser HTTP dynamic imports and matching shell minifiers; separate diagnostic entry; not ordinary/native', dist, graphSha256: sha(graphBytes), chunk, chunkSha256: sha(await readFile(path.join(dist, chunk))), inputs, results }, null, 2) + '\n'); }
  }
} finally { await new Promise(resolve => server.close(resolve)); }
console.log(JSON.stringify({ out, results: results.map(r => ({ engine: r.engine, status: r.status, checks: r.checks.length, error: r.error })) }));
