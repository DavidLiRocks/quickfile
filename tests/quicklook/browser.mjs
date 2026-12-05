import { chromium, webkit } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const root = path.resolve('dist-quicklook/QuickFileQuickLook.appex/Contents/Resources/Assets');
const server = createServer(async (req, res) => {
  try {
    const file = path.resolve(root, '.' + new URL(req.url, 'http://fixture.invalid').pathname);
    if (!file.startsWith(root + path.sep)) throw new Error('outside');
    const bytes = await readFile(file);
    res.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' })[path.extname(file)] ?? 'application/octet-stream'); res.end(bytes);
  } catch { res.statusCode = 404; res.end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const text = '# Quick Look\n\n| A | B |\n| --- | --- |\n| 文本 | 123 |\n\n' + [
  ['mermaid', 'flowchart TB\nA[开始] --> B[完成]'], ['dot', 'digraph { A -> B }'],
  ['flow', 'st=>start: Start\ne=>end: End\nst->e'], ['sequence', 'Alice->Bob: hello'],
].map(([lang, source]) => '```' + lang + '\n' + source + '\n```').join('\n\n');
const reports = [];
try {
  for (const [name, driver] of [['chromium', chromium], ['webkit', webkit]]) {
    const browser = await driver.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1100, height: 1600 } });
      const errors = [], outbound = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => { if (!request.url().startsWith(origin) && !/^(blob:|data:|about:)/.test(request.url())) outbound.push(request.url()); });
      await page.addInitScript(() => {
        window.qlMessages = [];
        window.webkit = { messageHandlers: { quickLook: { postMessage(message) { window.qlMessages.push(message); return Promise.resolve(true); } } } };
      });
      await page.goto(origin + '/index.html');
      await page.waitForFunction(() => window.quickFileQuickLook && window.qlMessages.some(message => message.type === 'ready'));
      await page.evaluate(({ text, requestId }) => window.quickFileQuickLook.render({ requestId, name: 'demo.md', text,
        systemAppearance: 'light', preferredLanguages: ['zh-Hans', 'en'] }), { text, requestId: randomUUID() });
      assert.equal(await page.locator('h1').textContent(), 'Quick Look'); assert.equal(await page.locator('table').count(), 1);
      await page.waitForFunction(() => document.querySelectorAll('[data-diagram-state="ready"]').length === 4, { timeout: 30_000 });
      await page.locator('[data-diagram-action="expand"]').first().click();
      assert.equal(await page.locator('dialog[open]').count(), 1);
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#open,header').count(), 0);
      assert.equal(await page.evaluate(() => window.qlMessages.filter(message => message.type === 'open').length), 0);
      // Exercise the production outline click path on a long, settled Markdown
      // preview. The first click must move through intermediate scroll positions
      // without rebuilding the full block map before or during the animation.
      await page.setViewportSize({ width: 900, height: 700 });
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      const paragraphs = Array.from({ length: 100 }, (_, i) => `Paragraph ${i} of the section.\n\n`).join('');
      await page.evaluate(({ text, requestId }) => window.quickFileQuickLook.render({ requestId, name: 'navigation.md', text,
        systemAppearance: 'light', preferredLanguages: ['en'] }), {
        text: `# Start\n\n${paragraphs}# Middle\n\n${paragraphs}# Far\n\n${paragraphs}# End\n\nTail`, requestId: randomUUID(),
      });
      await page.evaluate(async () => {
        await document.fonts.ready;
        for (let i = 0; i < 3; i++) await new Promise(resolve => requestAnimationFrame(resolve));
        const preview = document.querySelector('.qf-md-preview'), first = preview.querySelector('h1');
        const rect = first.getBoundingClientRect.bind(first);
        window.qlHeadingMeasurements = 0;
        first.getBoundingClientRect = () => { window.qlHeadingMeasurements++; return rect(); };
        window.qlScrollSamples = [];
        document.querySelector('.ql-tree').addEventListener('click', () => {
          const start = performance.now();
          function sample() {
            window.qlScrollSamples.push(preview.scrollTop);
            if (preview.isConnected && performance.now() - start < 1500) requestAnimationFrame(sample);
          }
          sample();
        }, { capture: true, once: true });
      });
      const outlineItem = label => page.locator('.outline-item').filter({ hasText: new RegExp(`^${label}$`) });
      const preview = page.locator('.qf-md-preview');
      const waitForHeading = async label => {
        await page.waitForFunction(label => {
          const preview = document.querySelector('.qf-md-preview');
          const content = preview.querySelector('.qf-md-preview-content');
          const heading = [...content.querySelectorAll('h1')].find(node => node.textContent === label);
          const top = Math.min(heading.getBoundingClientRect().top - content.getBoundingClientRect().top, preview.scrollHeight - preview.clientHeight);
          return Math.abs(preview.scrollTop - top) <= 1;
        }, label);
        assert.equal(await page.locator('.outline-item.current-heading').textContent(), label);
      };
      await outlineItem('Far').click();
      await waitForHeading('Far');
      const farTop = await preview.evaluate(node => node.scrollTop);
      assert((await page.evaluate(() => window.qlScrollSamples)).some(top => top > 1 && top < farTop - 1), 'outline navigation must animate');
      assert.equal(await page.evaluate(() => window.qlHeadingMeasurements), 0, 'stable navigation must reuse the measured block map');
      // A newer click wins, including a destination clamped at the document end.
      await outlineItem('Start').click();
      await outlineItem('End').click();
      // Delayed content growth both during and after navigation preserves the
      // requested destination.
      await preview.locator('p').first().evaluate(node => { node.style.paddingBottom = '400px'; });
      await waitForHeading('End');
      await preview.locator('p').first().evaluate(node => { node.style.paddingBottom = '600px'; });
      await waitForHeading('End');
      // Manual input interrupts an active scroll before it reaches its target.
      await page.evaluate(() => {
        const preview = document.querySelector('.qf-md-preview');
        window.qlInterruptedTop = undefined;
        document.querySelector('.ql-tree').addEventListener('click', () => {
          const startTop = preview.scrollTop, start = performance.now();
          function interrupt() {
            if (preview.scrollTop > 1 && preview.scrollTop < startTop - 1) {
              preview.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
              window.qlInterruptedTop = preview.scrollTop;
            } else if (performance.now() - start < 1500) requestAnimationFrame(interrupt);
          }
          requestAnimationFrame(interrupt);
        }, { once: true, capture: true });
      });
      await outlineItem('Start').click();
      await page.waitForFunction(() => window.qlInterruptedTop !== undefined);
      const interrupted = await page.evaluate(() => window.qlInterruptedTop);
      await page.waitForTimeout(750);
      assert(Math.abs(await preview.evaluate(node => node.scrollTop) - interrupted) <= 1, 'manual input must cancel the animation');
      // Keyboard navigation respects the system reduced-motion preference.
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.locator('[role=treeitem][aria-label="Middle"]').focus();
      await page.evaluate(() => {
        document.addEventListener('keydown', () => {
          window.qlTopAfterKey = document.querySelector('.qf-md-preview').scrollTop;
        }, { once: true });
      });
      await page.keyboard.press('Enter');
      await waitForHeading('Middle');
      assert(Math.abs(await preview.evaluate(node => node.scrollTop) - await page.evaluate(() => window.qlTopAfterKey)) <= 1, 'reduced motion must locate immediately');
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await outlineItem('Far').click();
      // Compact host views are content-only. Test initial sizing, both dimensions,
      // fractional boundaries, promotion and preserving an explicit full-panel toggle.
      await page.setViewportSize({ width: 320, height: 600 });
      await page.evaluate(requestId => window.quickFileQuickLook.render({ requestId, name: 'compact.md', text: '# Compact\n\n## Child\n\nBody',
        systemAppearance: 'light', preferredLanguages: ['en'] }), randomUUID());
      await page.waitForFunction(() => document.querySelector('.ql-run')?.getAttribute('data-preview') === 'compact');
      assert.equal(await preview.evaluate(node => node.scrollTop), 0);
      assert(!await page.locator('.ql-outline').isVisible()); assert(!await page.locator('.ql-toggle').isVisible());
      await page.locator('.ql-toggle').evaluate(button => button.dispatchEvent(new Event('click')));
      assert(!await page.locator('.ql-outline').isVisible());
      const content = await page.locator('.qf-md-preview-content').elementHandle();
      for (const [width, height, full] of [[900, 300, false], [536, 400, true], [535.99, 700, false], [900, 399.99, false], [900, 700, true]]) {
        await page.setViewportSize({ width: 1000, height: 800 });
        await page.locator('#quicklook').evaluate((host, size) => { host.style.width = size[0] + 'px'; host.style.height = size[1] + 'px'; }, [width, height]);
        await page.waitForFunction(full => document.querySelector('.ql-run')?.getAttribute('data-preview') === (full ? 'full' : 'compact'), full);
        assert.equal(await page.locator('.ql-outline').isVisible(), full);
        assert.equal(await page.locator('.ql-toggle').isVisible(), full);
        assert.equal(await content.evaluate(node => node.isConnected), true);
        if (!full) assert(await page.locator('.ql-content').evaluate(node => Math.abs(node.getBoundingClientRect().height - node.parentElement.getBoundingClientRect().height) < 0.02));
      }
      await page.locator('.ql-toggle').click();
      await page.locator('#quicklook').evaluate(host => { host.style.width = '320px'; });
      await page.waitForFunction(() => document.querySelector('.ql-run')?.getAttribute('data-preview') === 'compact');
      await page.locator('#quicklook').evaluate(host => { host.style.width = '900px'; });
      await page.waitForFunction(() => document.querySelector('.ql-run')?.getAttribute('data-preview') === 'full');
      assert(!await page.locator('.ql-outline').isVisible());
      await page.locator('.ql-toggle').click(); assert(await page.locator('.ql-outline').isVisible());
      await page.locator('#quicklook').evaluate(host => { host.style.width = ''; host.style.height = ''; });
      await page.evaluate(requestId => window.quickFileQuickLook.render({ requestId, name: 'next.markdown',
        systemAppearance: 'light', preferredLanguages: ['zh-Hans', 'en'],
        text: '# 下一篇\n\n<script>window.compromised=true</script>\n![remote](https://example.com/a.png)\n' }), randomUUID());
      assert.equal(await page.locator('h1').textContent(), '下一篇'); assert.equal(await page.locator('.qf-diagram-modal').count(), 0);
      assert.equal(await page.evaluate(() => window.compromised), undefined);
      assert.equal(await page.locator('.qf-md-controls,.qf-md-source,.cm-editor').count(), 0);
      await page.evaluate(() => window.quickFileQuickLook.dispose());
      assert.equal(await page.locator('.ql-run,#preview').count(), 0);
      assert.deepEqual(errors, []); assert.deepEqual(outbound, []);
      reports.push({ browser: name, passed: ['Markdown/table', 'four-real-diagram-engines', 'diagram-modal', 'system-owned-open-control', 'smooth-outline-navigation', 'navigation-map-reuse', 'latest-target-and-reflow', 'manual-takeover', 'keyboard-and-reduced-motion-navigation', 'compact-content-only', 'width-height-boundaries', 'resize-promotion-and-user-toggle', 'replace-and-release', 'passive-markdown', 'no-editor', 'dispose', 'no-pageerror', 'no-outbound-requests'] });
    } finally { await browser.close(); }
  }
} finally { await new Promise(resolve => server.close(resolve)); }
await mkdir('test-results/quicklook', { recursive: true });
await writeFile('test-results/quicklook/browser.json', JSON.stringify({ scope: 'built renderer; browser bridge substitute; not system Quick Look', reports }, null, 2) + '\n');
console.log(JSON.stringify(reports));
