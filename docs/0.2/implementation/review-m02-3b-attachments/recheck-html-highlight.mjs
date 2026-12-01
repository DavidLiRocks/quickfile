import { chromium, webkit } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

// Independent check through the actual opaque runner and parent search target.
// This file writes only this review's evidence, never author test output.
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const paths = ['src/search/html-range-highlight.ts', 'src/search/html-parent-highlight.ts', 'src/search/html-target.ts', 'src/search/html-bridge.ts', 'src/search/html-protocol.ts', 'src/renderers/html/product-bridge-runner.ts'];
const fingerprint = async () => Object.fromEntries(await Promise.all(paths.map(async file => [file, sha(await readFile(file))])));
const beforeFiles = await fingerprint();
const samples = [
  { name: 'original-body-last-child', style: 'body{margin:0}body>p:last-child{margin-top:60px}', body: '<p id="target">Review unique target.</p>' },
  { name: 'global-structure-selectors', style: 'body{margin:0}*:last-child{margin-top:60px}p:only-child{padding:7px;color:rgb(24,54,84)}', body: '<main><p id="target">Review unique target.</p></main>' },
  { name: 'grid-transform-zoom', style: 'body{margin:0;display:grid;transform:translate(17px,13px) scale(.9);transform-origin:0 0;zoom:1.1}p{margin-top:60px}', body: '<p id="target">Review unique target.</p>' },
  { name: 'nested-scroll', style: 'body{margin:0}section{margin:40px;width:500px;height:180px;overflow:auto}p{margin:0}', body: '<section><div style="height:700px"></div><p id="target">Review unique target.</p><div style="height:700px"></div></section>' },
];
const results = [];
for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]]) {
  for (const fallback of [false, true]) {
    const browser = await type.launch();
    try {
      const context = await browser.newContext({ viewport: { width: 1180, height: 800 } });
      if (fallback) await context.addInitScript(() => Object.defineProperty(globalThis, 'Highlight', { value: undefined, configurable: true }));
      const page = await context.newPage(), pageErrors = [];
      page.on('pageerror', error => pageErrors.push(String(error)));
      await page.goto('http://127.0.0.1:1491/tests/search/fixture.html');
      await page.waitForFunction(() => !!window.searchFixture);
      for (const sample of samples) {
        await page.evaluate(s => window.searchFixture.openAuthorHtml(s.style, s.body), sample);
        const frame = page.frames().find(f => f.url() === 'about:srcdoc');
        // Existing authored constructable sheet must survive show/clear.
        await frame.evaluate(() => { const sheet = new CSSStyleSheet(); sheet.replaceSync('p { letter-spacing: .2px }'); document.adoptedStyleSheets = [sheet]; });
        const snapshot = () => frame.evaluate(() => {
          const p = document.querySelector('#target'), r = p.getBoundingClientRect();
          return { dom: document.documentElement.outerHTML, text: document.body.textContent, children: document.body.children.length,
            top: r.top + scrollY, left: r.left + scrollX, width: r.width, height: r.height, margin: getComputedStyle(p).marginTop,
            sheets: [...document.adoptedStyleSheets].map(s => [...s.cssRules].map(r => r.cssText).join('')) };
        });
        const initial = await snapshot();
        assert.equal((await page.evaluate(() => window.searchFixture.search('Review unique target.'))).matches.length, 1);
        assert.deepEqual(await page.evaluate(() => window.searchFixture.navigate(0)), { accepted: true });
        await page.waitForTimeout(80);
        const during = await snapshot();
        for (const key of ['dom', 'text', 'children', 'width', 'height', 'margin']) assert.deepEqual(during[key], initial[key], `${engine}/${fallback}/${sample.name}/${key}`);
        assert.equal(during.sheets[0], initial.sheets[0]);
        if (sample.name !== 'nested-scroll') { assert.equal(during.top, initial.top); assert.equal(during.left, initial.left); }
        if (sample.name === 'original-body-last-child') { assert.equal(during.top, 60); assert.equal(during.children, 1); }
        const painted = await page.locator('[data-ff-html-search-overlay] span').count() + await frame.evaluate(() => CSS.highlights?.size ?? 0);
        assert.ok(painted > 0);
        assert.equal(await frame.locator('mark,[data-ff-search-overlay],[data-ff-html-search-overlay]').count(), 0);
        const imageDuring = await frame.locator('#target').screenshot();
        await page.evaluate(() => window.searchFixture.clear());
        await page.waitForTimeout(50);
        const cleared = await snapshot();
        assert.equal(cleared.dom, initial.dom); assert.deepEqual(cleared.sheets, initial.sheets);
        assert.equal(await frame.evaluate(() => CSS.highlights?.size ?? 0), 0);
        assert.equal(await page.locator('[data-ff-html-search-overlay]').count(), 0);
        const imageAfter = await frame.locator('#target').screenshot();
        assert.notEqual(sha(imageDuring), sha(imageAfter), 'navigation must actually paint');
        assert.deepEqual(await frame.evaluate(() => ({ origin: self.origin, blocked: (() => { try { void parent.document; return false; } catch { return true; } })() })), { origin: 'null', blocked: true });
        results.push({ engine, fallback, sample: sample.name, before: initial, during, cleared, painted, paintSha256: sha(imageDuring), clearSha256: sha(imageAfter), passed: true });
      }
      assert.deepEqual(pageErrors, []);
    } finally { await browser.close(); }
  }
}
const afterFiles = await fingerprint(); assert.deepEqual(afterFiles, beforeFiles);
await writeFile(new URL('./recheck-html-highlight.json', import.meta.url), JSON.stringify({ recordedAt: new Date().toISOString(), sourceFiles: beforeFiles, stableSource: true, cases: results.length, results }, null, 2) + '\n');
console.log(JSON.stringify({ passed: results.length, stableSource: true }));
