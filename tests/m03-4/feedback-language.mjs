import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'vite';
import { chromium, webkit } from '@playwright/test';

const root = path.resolve(import.meta.dirname, '../..');
const out = path.resolve(process.env.M034_EVIDENCE_DIR ?? path.join(root, 'docs/0.3/implementation/m03-4-attachments/rv003-feedback-fix/browser-attempt-01'));
await fs.mkdir(out, { recursive: true });
const snapshot = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'qf-m034-feedback-')), 'source');
await fs.mkdir(snapshot);
for (const dir of ['src', 'tests/m03-4']) await fs.cp(path.join(root, dir), path.join(snapshot, dir), { recursive: true });
for (const file of ['package.json', 'tsconfig.json']) await fs.copyFile(path.join(root, file), path.join(snapshot, file));
await fs.symlink(path.join(root, 'node_modules'), path.join(snapshot, 'node_modules'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function inventory(dir, prefix = '') {
  const inputs = [];
  for (const entry of (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isSymbolicLink()) continue;
    const file = path.join(dir, entry.name), name = path.join(prefix, entry.name);
    if (entry.isDirectory()) inputs.push(...await inventory(file, name));
    else inputs.push({ path: name, sha256: hash(await fs.readFile(file)) });
  }
  return inputs;
}
const inputs = await inventory(snapshot), sourceFingerprint = hash(JSON.stringify(inputs));
await fs.writeFile(path.join(out, 'source.json'), JSON.stringify({ snapshot, sourceFingerprint, inputs }, null, 2) + '\n');
const server = await createServer({ root: snapshot, configFile: false, cacheDir: path.join(out, 'vite-cache'), server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
await server.listen();
const results = [];
try {
  for (const [engine, driver] of [['chromium', chromium], ['webkit', webkit]]) {
    const result = { engine, status: 'failed', cases: [], errors: [] }; results.push(result); let browser;
    try {
      browser = await driver.launch({ headless: true });
      const page = await browser.newPage({ viewport: { width: 1180, height: 800 } });
      page.on('pageerror', error => result.errors.push(String(error)));
      await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/tests/m03-4/product-ui-fixture.html`);
      await page.waitForFunction(() => !!window.m034ui);
      const feedback = page.locator('.rw-feedback'), node = await feedback.elementHandle();
      const locale = value => page.evaluate(async value => { window.m034ui.settings.setLocale(value); await window.m034ui.i18n.ready(); }, value);
      async function capture(name, key, params, raw, beforeSource) {
        await page.waitForFunction(() => !document.querySelector('.rw-feedback').hidden);
        const before = await feedback.textContent();
        const focus = await page.evaluateHandle(() => document.activeElement);
        await locale('de');
        const after = await feedback.textContent(), expected = await page.evaluate(({ key, params }) => window.m034ui.i18n.message(key, params), { key, params });
        assert.equal(after, expected, name); assert.notEqual(after, before, name);
        assert.equal(await feedback.isVisible(), true); assert.equal(await node.evaluate(n => n.isConnected), true);
        if (raw) assert.ok(after.includes(raw), name + ' raw data preserved');
        if (beforeSource) assert.deepEqual(await page.evaluate(() => window.m034ui.state()), beforeSource);
        // Relabel only: the owner of focus is unchanged (including editor content).
        assert.equal(await page.evaluate(previous => document.activeElement === previous, focus), true); await focus.dispose();
        result.cases.push({ name, before, after, expected, rawDetailPreserved: !raw || after.includes(raw), feedbackVisible: true });
      }
      const raw = '<img src=x onerror=alert(1)> /作者/path {language} error.file_changed';
      await locale('en');
      await page.evaluate(() => window.m034ui.formatTest.start());
      const draft = await page.evaluate(() => window.m034ui.state());
      await page.evaluate(() => window.m034ui.formatTest.finish(true));
      await capture('formatter promise rejection', 'editor.formatFailed', { detail: 'test format failure' }, 'test format failure', draft);

      await locale('en');
      await page.evaluate(raw => {
        const w = window.m034ui.workspace; w.formatter.format = async request => ({ stamp: request.stamp, ok: false, code: 'SYNTAX', message: raw });
        window.m034ui.formatTest.start();
      }, raw);
      await capture('formatter structured error reply', 'editor.formatFailed', { detail: raw }, raw, draft);
      assert.equal(await feedback.locator('img').count(), 0, 'raw detail is never HTML');

      await locale('en');
      await page.evaluate(() => { window.m034ui.formatTest.cancel(); void window.m034ui.workspace.formatSource(); });
      await capture('unsupported format message', 'editor.unsupportedFormat', {}, undefined, draft);

      await locale('en');
      await page.evaluate(() => window.m034ui.workspace.editor.undo());
      await capture('editor history rejection', 'editor.noHistory', {}, undefined, draft);

      await locale('en');
      await page.evaluate(() => window.m034ui.workspace.action(() => { throw null; }));
      await capture('non-Error action fallback', 'common.failed', {}, undefined, draft);

      await locale('en');
      await page.evaluate(() => {
        const w = window.m034ui.workspace; w.formatter.format = async () => { throw null; }; window.m034ui.formatTest.start();
      });
      await capture('non-Error formatter fallback', 'common.failed', {}, undefined, draft);

      await locale('en');
      await page.evaluate(() => window.m034ui.workspace.showFeedback('editor.formatFailed'));
      await locale('de'); assert.equal(await feedback.textContent(), 'editor.formatFailed', 'arbitrary strings are never treated as translation keys');
      await page.evaluate(raw => window.m034ui.workspace.showFeedback(raw), raw);
      await locale('ar'); assert.equal(await feedback.textContent(), raw, 'raw author/error data stays byte-for-byte text');
      assert.equal(await feedback.locator('img').count(), 0);
      result.cases.push({ name: 'raw strings and key-shaped data are unchanged', raw });

      await locale('en'); await page.evaluate(() => window.m034ui.formatTest.cancel());
      await page.locator('.cm-content').focus(); await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Alt+f' : 'Control+h');
      await page.locator('.rw-search input[type=search]').fill('Author');
      await page.waitForFunction(() => !!window.m034ui.workspace.search.index?.matches.length);
      await page.evaluate(() => window.m034ui.workspace.editor.view.dispatch({ selection: { anchor: 0, head: 1 } }));
      await page.evaluate(() => window.m034ui.workspace.search.replace(false));
      const selected = await page.evaluate(() => window.m034ui.state());
      await capture('source replace nonmatch feedback', 'search.selectMatch', {}, undefined, selected);

      // A locale update is presentation only; the pending human decision stays pending.
      for (const saveState of ['uncertain', 'pending', 'unknown']) {
        await locale('en');
        await page.evaluate(saveState => {
          window.m034Decision = 'pending';
          void window.m034ui.documents.leave({ intent: { intentId: 'review-pending-save', kind: 'quit', targetDocumentIds: [] }, dirty: [], saveState })
            .then(value => { window.m034Decision = value; });
        }, saveState);
        const dialog = page.locator('.rw-dialog'), originalDialog = await dialog.elementHandle();
        const before = await dialog.locator('p').textContent(), focus = await page.evaluateHandle(() => document.activeElement);
        await locale('de');
        const after = await dialog.locator('p').textContent();
        assert.equal(after, await page.evaluate(() => window.m034ui.i18n.message('dialog.uncertainMessage')));
        assert.notEqual(after, before); assert.equal(await originalDialog.evaluate(n => n.isConnected && n.open), true);
        assert.equal(await page.evaluate(previous => document.activeElement === previous, focus), true); await focus.dispose();
        assert.equal(await page.evaluate(() => window.m034Decision), 'pending');
        assert.equal(await page.evaluate(() => window.m034ui.documents.pending), true);
        await dialog.locator('button').click();
        await page.waitForFunction(() => window.m034Decision === 'cancel');
        result.cases.push({ name: `pending ${saveState} leave dialog relabels without deciding`, before, after, decision: 'cancel' });
      }
      await page.evaluate(raw => {
        window.m034Decision = 'pending';
        void window.m034ui.documents.unresolved({ message: raw }).then(value => { window.m034Decision = value; });
      }, raw);
      await locale('ar'); assert.equal(await page.locator('.rw-dialog p').textContent(), raw);
      assert.equal(await page.locator('.rw-dialog img').count(), 0);
      assert.equal(await page.evaluate(() => window.m034Decision), 'pending');
      await page.locator('.rw-dialog button').click();
      result.cases.push({ name: 'external dialog raw message stays data', raw });

      await page.screenshot({ path: path.join(out, `${engine}-feedback-de.png`) });
      assert.deepEqual(result.errors, []); result.status = 'passed';
    } catch (error) { result.errors.push(error.stack ?? String(error)); process.exitCode = 1; }
    finally { await browser?.close(); await fs.writeFile(path.join(out, 'results.json'), JSON.stringify({ scope: 'RV03-M4-003 exact feedback producers on actual ReadingWorkspace, in-memory formatter and document fixture; no native/QL/full-gate claim', sourceFingerprint, results }, null, 2) + '\n'); }
  }
} finally { await server.close(); }
const after = await inventory(snapshot); assert.deepEqual(after, inputs, 'frozen source was not changed by browser checks');
console.log(JSON.stringify({ snapshot, sourceFingerprint, immutableSource: true, results }, null, 2));
