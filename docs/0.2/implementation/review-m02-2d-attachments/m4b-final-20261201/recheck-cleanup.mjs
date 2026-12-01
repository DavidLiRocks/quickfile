import { chromium, webkit } from '@playwright/test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const base = new URL('./', import.meta.url), root = new URL('../../../../../', base);
const outputName = process.argv[2] ?? 'cleanup-recheck-result.json';
if (outputName.includes('/') || !outputName.endsWith('.json')) throw new Error('Supply a local .json evidence basename.');
const sources = ['src/app/controller.ts', 'src/ui/document-dialogs.ts', 'src/app/leave-coordinator.ts', 'src/app/editing-runtime.ts', 'src/app/product-reader.ts', 'src/app/text-session.ts', 'src/editor/buffers.ts', 'src/session/coordinator.ts', 'src-tauri/src/main.rs'];
const fingerprint = async () => Object.fromEntries(await Promise.all(sources.map(async name => [name, createHash('sha256').update(await readFile(new URL(name, root))).digest('hex')])));
const before = await fingerprint(), results = [];
for (const [browserName, type] of Object.entries({ chromium, webkit })) {
  const browser = await type.launch();
  try {
    for (const channel of ['releaseBaseline', 'closeResources']) {
      const page = await browser.newPage({ viewport: { width: 1180, height: 800 } });
      page.setDefaultTimeout(10000); const errors = []; page.on('pageerror', error => errors.push(error.message));
      const result = { browser: browserName, channel, errors };
      try {
        await page.goto('http://127.0.0.1:1496/docs/0.2/implementation/review-m02-2d-attachments/m4b-final-20261201/fixture.html');
        await page.waitForFunction(() => window.productTest);
        await page.evaluate(() => window.productTest.open(['other', 'md']));
        await page.waitForFunction(() => !window.productTest.snapshot().pending);
        await page.evaluate(() => window.productTest.app().flush()); await page.clock.install();
        await page.evaluate(channel => {
          const t = window.productTest, text = t.transport().textClient, client = t.transport().client;
          const original = text[channel].bind(text);
          window.cleanupReview = { held: [], calls: [], pending: 'cleanup-gate', allowed: false, canceled: [] };
          text[channel] = (...args) => new Promise((resolve, reject) => { window.cleanupReview.held.push(() => original(...args).then(resolve, reject)); });
          client.finishClose = async (id, exit) => {
            const r = window.cleanupReview; r.calls.push({ id, exit });
            if (r.canceled.includes(id)) { if (exit) throw 'TOKEN_EXPIRED'; return; }
            if (r.pending !== id) throw 'TOKEN_EXPIRED';
            r.pending = null; if (exit) r.allowed = true; else r.canceled.push(id);
          };
          void t.app().requestClose('cleanup-gate');
        }, channel);
        await page.waitForFunction(() => window.cleanupReview.held.length > 0);
        await page.clock.runFor(6100);
        result.bounded = await page.evaluate(() => ({ buttons: [...document.querySelectorAll('.exit-panel button')].map(button => button.textContent),
          frozen: window.productTest.app().editing.session.buffers.mutationsFrozen, native: { ...window.cleanupReview, held: window.cleanupReview.held.length } }));
        assert.deepEqual(result.bounded.buttons, ['重试关闭', '取消退出']); assert.equal(result.bounded.frozen, true); assert.equal(result.bounded.native.allowed, false);
        await page.getByRole('button', { name: '取消退出', exact: true }).click();
        if (channel === 'closeResources') {
          // A still-running host.clear can mutate the workspace. Native false
          // alone must not claim that this reader teardown has completed.
          await page.clock.runFor(6100);
          result.cancelPendingCleanup = await page.evaluate(() => ({ buttons: [...document.querySelectorAll('.exit-panel button')].map(button => button.textContent),
            text: document.querySelector('.exit-panel').textContent, frozen: window.productTest.app().editing.session.buffers.mutationsFrozen,
            native: { ...window.cleanupReview, held: window.cleanupReview.held.length } }));
          assert.equal(result.cancelPendingCleanup.frozen, true); assert.equal(result.cancelPendingCleanup.native.allowed, false);
          assert.deepEqual(result.cancelPendingCleanup.native.canceled, ['cleanup-gate']); assert.deepEqual(result.cancelPendingCleanup.buttons, ['重试恢复', '取消退出']);
          await page.evaluate(() => window.cleanupReview.held.splice(0).forEach(release => release()));
          await page.getByRole('button', { name: '重试恢复', exact: true }).click();
        }
        await page.waitForFunction(() => document.querySelector('.exit-panel').hidden && window.productTest.app().editing.workspace.editor.documentId === 'md');
        const restored = await page.evaluate(() => {
          const t = window.productTest, editor = t.app().editing.workspace.editor;
          editor.view.dispatch({ changes: { from: 0, insert: 'after cleanup cancel ' } });
          return { buffer: t.buffer('md'), generation: t.snapshot().generation, active: t.snapshot().activeDocumentId,
            owner: t.snapshot().documents.find(document => document.id === 'md').registrationId, frozen: t.app().editing.session.buffers.mutationsFrozen };
        });
        assert.equal(restored.frozen, false);
        await page.evaluate(() => window.cleanupReview.held.splice(0).forEach(release => release()));
        await page.clock.runFor(1000);
        result.restored = restored;
        result.afterLateCleanup = await page.evaluate(() => ({ buffer: window.productTest.buffer('md'), editor: window.productTest.app().editing.workspace.editor.documentId,
          native: { ...window.cleanupReview, held: window.cleanupReview.held.length }, active: window.productTest.snapshot().activeDocumentId,
          frozen: window.productTest.app().editing.session.buffers.mutationsFrozen }));
        assert.deepEqual(result.afterLateCleanup.buffer, restored.buffer); assert.equal(result.afterLateCleanup.editor, 'md'); assert.equal(result.afterLateCleanup.active, restored.active);
        assert.equal(result.afterLateCleanup.native.allowed, false); assert.equal(result.afterLateCleanup.frozen, false);
        assert.equal(result.afterLateCleanup.native.calls.length, channel === 'closeResources' ? 2 : 1);
        assert.ok(result.afterLateCleanup.native.calls.every(call => call.id === 'cleanup-gate' && call.exit === false)); assert.deepEqual(errors, []);
        result.status = 'passed';
      } catch (cause) { result.status = 'failed'; result.error = String(cause.stack ?? cause); }
      finally { results.push(result); console.log(browserName, channel, result.status, result.error ?? ''); await page.close(); }
    }
  } finally { await browser.close(); }
}
const after = await fingerprint(), changed = sources.filter(name => before[name] !== after[name]);
await writeFile(new URL(outputName, base), JSON.stringify({ executedAt: new Date().toISOString(), scope: 'PRODUCT-004 fixed-behavior independent product probe; real modules plus controlled native cleanup transport', before, after, changed, results }, null, 2) + '\n');
if (changed.length || results.some(result => result.status !== 'passed')) process.exitCode = 1;
