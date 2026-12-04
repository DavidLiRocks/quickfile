// Actual AppShell/ReadingWorkspace DOM regression after removal of the import bar.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium, webkit } from '@playwright/test';

const root = path.resolve(import.meta.dirname, '../..');
const out = path.resolve(root, process.argv[2] ?? '.cache/maintenance-20261204/import-bar-browser');
await fs.mkdir(out, { recursive: true });
const catalogs = (await fs.readdir(path.join(root, 'src/i18n/messages'))).filter(name => name.endsWith('.json'));
assert.equal(catalogs.length, 14);
for (const file of catalogs) {
  const catalog = JSON.parse(await fs.readFile(path.join(root, 'src/i18n/messages', file), 'utf8'));
  assert.deepEqual(Object.keys(catalog).filter(key => key.startsWith('bulk.')), [], file);
}
for (const file of ['src/ui/bulk-progress.ts', 'src/ui/bulk-progress.css']) {
  await assert.rejects(fs.access(path.join(root, file)), { code: 'ENOENT' });
}
const server = await createServer({ root, configFile: false, publicDir: false,
  cacheDir: path.join(out, 'vite-cache'), optimizeDeps: { entries: ['tests/m03-4/product-ui-fixture.html'] }, server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
const results = [], startedAt = new Date().toISOString();
let browser;
const deadline = setTimeout(() => { void browser?.close(); void server.close(); }, 90000);
try {
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  for (const [engine, driver] of [['chromium', chromium], ['webkit', webkit]]) {
    browser = await driver.launch({ headless: true });
    for (const locale of ['en', 'ar']) {
      const page = await browser.newPage({ viewport: { width: 1180, height: 800 } });
      const errors = []; page.on('pageerror', error => errors.push(String(error)));
      try {
        await page.goto(origin + '/tests/m03-4/product-ui-fixture.html');
        await page.waitForFunction(() => !!window.m034ui);
        await page.evaluate(async locale => { window.m034ui.settings.setLocale(locale); await window.m034ui.i18n.ready(); }, locale);
        for (const width of [1180, 800]) {
          await page.setViewportSize({ width, height: 800 });
          await page.evaluate(() => {
            const { store } = window.m034ui, state = store.getSnapshot();
            store.dispatch({ type: 'LAYOUT_CHANGED', layout: { ...state.layout, outlineVisible: true } });
          });
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          const geometry = await page.evaluate(() => {
            const bounds = selector => { const r = document.querySelector(selector).getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; };
            const shell = document.querySelector('.app-shell');
            return { api: 'setBulkProgress' in window.m034ui.shell, bars: document.querySelectorAll('[class*="bulk-progress"],[data-bulk-action]').length,
              inset: shell.style.getPropertyValue('--bulk-progress-bottom'), classes: shell.className,
              toolbar: bounds('.toolbar'), reader: bounds('.reader-area'), shell: bounds('.app-shell'), outline: bounds('.outline-panel'), separator: bounds('.outline-separator') };
          });
          assert.equal(geometry.api, false); assert.equal(geometry.bars, 0); assert.equal(geometry.inset, '');
          assert.equal(geometry.classes.includes('bulk-progress-visible'), false);
          assert.ok(Math.abs(geometry.reader.top - geometry.toolbar.bottom) < 1, 'reader starts immediately after toolbar');
          assert.ok(Math.abs(geometry.outline.top - geometry.shell.top) < 1, 'outline has no reserved strip');
          assert.ok(Math.abs(geometry.separator.top - geometry.shell.top) < 1, 'separator has no reserved strip');
          await page.evaluate(() => {
            window.m034ui.shell.showNotice({ key: 'app.openFailures', params: { details: '257: FILE_NOT_FOUND' } });
          });
          await page.locator('.rw-feedback:not([hidden])').waitFor();
          assert.match(await page.locator('.rw-feedback').textContent(), /257: FILE_NOT_FOUND/);
          results.push({ engine, locale, width, status: 'passed', geometry, failureNoticeVisible: true });
        }
        // Empty/restoring state uses the same original toolbar/reader layout.
        await page.evaluate(async () => {
          const { createDocumentState } = await import('/src/app/document-store.ts');
          window.m034ui.shell.render(createDocumentState()); window.m034ui.shell.setInitialized(false);
        });
        await page.locator('.empty-state').waitFor(); await page.locator('.load-status').waitFor();
        assert.equal(await page.locator('[class*="bulk-progress"],[data-bulk-action]').count(), 0);
        const gap = await page.evaluate(() => document.querySelector('.reader-area').getBoundingClientRect().top - document.querySelector('.toolbar').getBoundingClientRect().bottom);
        assert.ok(Math.abs(gap) < 1); assert.deepEqual(errors, []);
        results.push({ engine, locale, status: 'passed', emptyAndRestoringNoGap: true });
      } finally { await page.close(); }
    }
    await browser.close(); browser = undefined;
  }
} finally {
  clearTimeout(deadline); await browser?.close(); await server.close();
  await fs.writeFile(path.join(out, 'result.json'), JSON.stringify({ startedAt, stoppedAt: new Date().toISOString(), results,
    cleanup: { browserClosed: !browser || !browser.isConnected(), serverClosed: !server.httpServer?.listening }, nativeApp: false }, null, 2) + '\n');
}
console.log(JSON.stringify({ out, checks: results.length, status: 'passed' }));
