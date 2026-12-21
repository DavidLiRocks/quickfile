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
async function checkFailureStates(browser) {
  const page = await browser.newPage({ locale: 'zh-CN', colorScheme: 'light', viewport: { width: 720, height: 480 } });
  await page.goto(origin + '/index.html');
  const status = page.getByRole('status');
  assert.equal(await status.getByRole('heading').textContent(), '无法显示预览');
  assert.match(await status.locator('p').textContent(), /Finder.*空格键/);
  const box = await status.boundingBox();
  assert(Math.abs(box.x + box.width / 2 - 360) < 1 && Math.abs(box.y + box.height / 2 - 240) < 1);
  const hintColor = () => status.locator('p').evaluate(node => getComputedStyle(node).color);
  const light = await hintColor();
  await page.emulateMedia({ colorScheme: 'dark' });
  assert.notEqual(await hintColor(), light);
  await page.setViewportSize({ width: 256, height: 172 });
  assert(await page.locator('.ql-failure').evaluate(node => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight));

  // Reject the first render acknowledgement, then accept the next preview on the same page.
  const input = { requestId: randomUUID(), name: 'demo.md', text: '# Demo', systemAppearance: 'dark', preferredLanguages: ['en'] };
  const failed = await page.evaluate(async input => {
    let failure;
    window.webkit = { messageHandlers: { quickLook: { async postMessage(message) {
      if (message.type === 'rendered' && message.requestId === input.requestId) throw new Error('RENDER_REJECTED');
      if (message.type === 'failed') failure = message;
    } } } };
    await window.quickFileQuickLook.render(input);
    return failure;
  }, input);
  assert.deepEqual(failed, { type: 'failed', requestId: input.requestId, code: 'RENDER_REJECTED' });
  assert.equal(await status.getByRole('heading').textContent(), 'No preview available');
  assert.match(await status.locator('p').textContent(), /QuickFile/);
  await page.evaluate(input => window.quickFileQuickLook.render(input), { ...input, requestId: randomUUID() });
  assert.equal(await page.locator('.ql-failure').count(), 0);
  assert.equal(await page.locator('#preview h1').textContent(), 'Demo');
  await page.close();
}

const nestedImage = 'assets/brand/logo.png';
const secondImage = 'assets/brand/mark.png';
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQDVgAAAGDAQYNb2tdAAAAAElFTkSuQmCC';
async function checkImageAuthorization(page) {
  const imageText = [
    '# Images',
    `<img src="${nestedImage}" alt="Logo" width="220">`,
    `<img src="${secondImage}" alt="Mark" width="100">`,
    '![Available](available.png) ![Missing](missing.png) ![Unsafe](../outside.png) ![Remote](https://example.com/no.png) ![Budget](budget.png) ![Stale](stale.png)',
    '## Reading position',
    ...Array(65).fill('More text below the image.'),
  ].join('\n\n');
  const renderImages = async (text = imageText) => {
    const requestId = randomUUID();
    await page.evaluate(input => window.quickFileQuickLook.render(input), {
      requestId, name: 'images.md', text, systemAppearance: 'light', preferredLanguages: ['zh-Hans', 'en'],
    });
    return requestId;
  };
  const messages = requestId => page.evaluate(id => window.qlMessages.filter(message => message.requestId === id), requestId);
  const reply = (requestId, status, grant = false) => page.evaluate(({ requestId, status, grant }) => {
    if (grant) window.qlImageGrant = requestId;
    window.qlAuthorizationReplies.shift()({ requestId, status });
  }, { requestId, status, grant });
  const action = page.locator('.ql-image-access');
  const logo = page.getByAltText('Logo', { exact: true });
  const unavailable = async () => assert.equal(await logo.getAttribute('src'), null);
  const activate = async () => {
    await action.click();
    await page.waitForFunction(() => window.qlAuthorizationReplies.length === 1 && document.querySelector('.ql-image-access').disabled);
  };
  const waitForAction = () => action.waitFor({ state: 'visible' });
  const waitForReply = () => page.waitForFunction(() => !document.querySelector('.ql-image-access').disabled);

  const failedId = await renderImages('![Missing](missing.png) ![Unsafe](../outside.png) ![Remote](https://example.com/no.png)');
  await page.waitForFunction(() => document.querySelectorAll('#issues li').length === 3);
  assert(!await action.isVisible());
  assert.deepEqual((await messages(failedId)).filter(message => message.type === 'imageResult').map(message => message.reference).sort(),
    ['../outside.png', 'missing.png']);

  const requestId = await renderImages();
  await waitForAction();
  await page.waitForFunction(() => document.querySelectorAll('#issues li').length === 5);
  const rendered = await page.locator('.qf-md-preview-content').elementHandle();
  assert.equal(await action.textContent(), '选择文件夹以加载本地图片…');
  assert(await page.evaluate(requestId => window.quickFileQuickLook.updateEnvironment({
    requestId, systemAppearance: 'dark', preferredLanguages: ['en'],
  }), requestId));
  await page.evaluate(() => window.quickFileQuickLook.ready());
  assert.equal(await action.textContent(), 'Choose a Folder to Load Local Images…');
  await unavailable();
  await action.evaluate(button => button.click());
  const original = await messages(requestId);
  assert.equal(original.filter(message => message.type === 'authorizeImages').length, 0);
  assert.equal(original.filter(message => message.type === 'rendered').length, 1);

  await activate();
  await reply(requestId, 'cancelled');
  await waitForReply();
  await unavailable();
  assert(await action.isVisible());
  assert.deepEqual((await messages(requestId)).filter(message => message.type !== 'authorizeImages'), original);

  await activate();
  await reply(randomUUID(), 'granted');
  await waitForReply();
  await unavailable();
  assert(await action.isVisible());
  assert.deepEqual((await messages(requestId)).filter(message => message.type !== 'authorizeImages'), original);

  const headingOffset = () => page.getByRole('heading', { name: 'Reading position' }).evaluate(heading =>
    heading.getBoundingClientRect().top - heading.closest('.qf-md-preview').getBoundingClientRect().top);
  await page.getByRole('heading', { name: 'Reading position' }).evaluate(heading => heading.scrollIntoView());
  await page.waitForFunction(() => document.querySelector('.qf-md-preview').scrollTop > 0);
  await activate();
  const offset = await headingOffset();
  await reply(requestId, 'granted', true);
  await action.waitFor({ state: 'hidden' });
  for (const alt of ['Logo', 'Mark', 'Available']) {
    assert.equal(await page.getByAltText(alt, { exact: true }).evaluate(async image => {
      await image.decode();
      return image.naturalWidth;
    }), 1);
  }
  await page.waitForFunction(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
  assert(Math.abs((await headingOffset()) - offset) < 2);
  assert.equal(await rendered.evaluate(node => node.isConnected), true);
  const after = (await messages(requestId)).filter(message => message.type !== 'authorizeImages');
  assert.deepEqual(after.slice(0, original.length), original);
  assert.deepEqual(after.slice(original.length), [nestedImage, secondImage].map(reference => ({ type: 'imageResult', requestId, reference })));
  for (const alt of ['Missing', 'Unsafe', 'Remote', 'Budget', 'Stale']) {
    assert.equal(await page.getByAltText(alt, { exact: true }).getAttribute('src'), null);
  }

  await page.setViewportSize({ width: 320, height: 600 });
  const oldRequest = await renderImages();
  await waitForAction();
  assert(!await page.locator('.ql-toolbar').isVisible());
  await unavailable();
  assert.equal((await messages(oldRequest)).filter(message => message.type === 'authorizeImages').length, 0);
  await activate();
  const newRequest = await renderImages();
  await waitForAction();
  const newMessages = await messages(newRequest);
  await reply(oldRequest, 'granted', true);
  await unavailable();
  assert(await action.isVisible());
  assert.deepEqual(await messages(newRequest), newMessages);
  assert.equal((await messages(oldRequest)).filter(message => message.type === 'imageResult' && message.reference === nestedImage).length, 1);
}
try {
  for (const [name, driver] of [['chromium', chromium], ['webkit', webkit]]) {
    const browser = await driver.launch();
    try {
      await checkFailureStates(browser);
      const page = await browser.newPage({ viewport: { width: 1100, height: 1600 } });
      const errors = [], outbound = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => { if (!request.url().startsWith(origin) && !/^(blob:|data:|about:)/.test(request.url())) outbound.push(request.url()); });
      await page.addInitScript(({ nestedImage, secondImage, png }) => {
        window.qlMessages = [];
        window.qlAuthorizationReplies = [];
        window.webkit = { messageHandlers: { quickLook: { async postMessage(message) {
          window.qlMessages.push(message);
          const { type, requestId, reference } = message;
          if (type === 'authorizeImages') return new Promise(resolve => window.qlAuthorizationReplies.push(resolve));
          if (type !== 'imageResult') return true;
          if (reference === 'available.png' || (window.qlImageGrant === requestId && [nestedImage, secondImage].includes(reference))) {
            return { requestId, status: 'loaded', dataURL: png };
          }
          if ([nestedImage, secondImage].includes(reference)) return { requestId, status: 'accessDenied' };
          if (reference === '../outside.png') return { requestId, status: 'outsideScope' };
          if (reference === 'budget.png') return { requestId, status: 'budgetExceeded' };
          if (reference === 'stale.png') return { requestId: 'old request', status: 'loaded', dataURL: png };
          return { requestId, status: 'unavailable' };
        } } } };
      }, { nestedImage, secondImage, png });
      await page.goto(origin + '/index.html');
      await page.waitForFunction(() => window.quickFileQuickLook && window.qlMessages.some(message => message.type === 'ready'));
      await page.evaluate(({ text, requestId }) => window.quickFileQuickLook.render({ requestId, name: 'demo.md', text,
        systemAppearance: 'light', preferredLanguages: ['zh-Hans', 'en'] }), { text, requestId: randomUUID() });
      assert.equal(await page.locator('h1').textContent(), 'Quick Look'); assert.equal(await page.locator('table').count(), 1);
      assert.equal(await page.locator('h1.qf-md-document-title').evaluate(node => getComputedStyle(node).fontSize), '36px');
      assert.equal(await page.locator('.ql-toolbar').count(), 0);
      const toggle = page.locator('.floating-outline-rail'), outline = page.locator('.floating-outline-panel');
      const list = outline.locator('.floating-outline-list');
      assert(!await toggle.isVisible(), 'a title alone does not need navigation');
      assert.equal(await page.locator('table').evaluate(node => getComputedStyle(node).fontVariantNumeric), 'tabular-nums');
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
        document.querySelector('.floating-outline-list').addEventListener('click', () => {
          const start = performance.now();
          function sample() {
            window.qlScrollSamples.push(preview.scrollTop);
            if (preview.isConnected && performance.now() - start < 1500) requestAnimationFrame(sample);
          }
          sample();
        }, { capture: true, once: true });
      });
      const preview = page.locator('.qf-md-preview');
      const jump = async label => {
        await toggle.click();
        await list.getByRole('button', { name: label, exact: true }).click();
        assert(!await outline.isVisible());
        assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
        assert(await preview.evaluate(node => document.activeElement === node));
      };
      assert(!await outline.isVisible());
      assert.equal(await preview.locator('h1').nth(1).evaluate(node => getComputedStyle(node).fontSize), '28px');
      const geometry = () => preview.evaluate(node => {
        const rect = node.querySelector('.qf-md-preview-content').getBoundingClientRect();
        return { left: rect.left, width: rect.width, height: node.clientHeight, scroll: node.scrollTop };
      });
      const start = await geometry();
      assert.equal(start.height, 700);
      assert(start.width >= 740 && start.width <= 760);
      const buttonBox = await toggle.boundingBox();
      assert(buttonBox.x + buttonBox.width <= start.left);
      assert.equal(await page.locator('.floating-outline-pin').count(), 0);
      assert.equal(await toggle.locator('span').count(), 4);
      await toggle.hover();
      await outline.waitFor({ state: 'visible' });
      assert.equal(await list.locator('button').count(), 4);
      await list.locator('button').last().hover();
      await page.mouse.move(500, 200);
      await outline.waitFor({ state: 'hidden' });
      assert.equal(await list.locator('button').count(), 0);
      assert.deepEqual(await geometry(), start);
      const waitForHeading = async label => {
        await page.waitForFunction(label => {
          const preview = document.querySelector('.qf-md-preview');
          const content = preview.querySelector('.qf-md-preview-content');
          const heading = [...content.querySelectorAll('h1')].find(node => node.textContent === label);
          const top = Math.min(heading.getBoundingClientRect().top - content.getBoundingClientRect().top, preview.scrollHeight - preview.clientHeight);
          return Math.abs(preview.scrollTop - top) <= 1;
        }, label);
        const index = ['Start', 'Middle', 'Far', 'End'].indexOf(label);
        await toggle.locator(`.current:nth-child(${index + 1})`).waitFor();
      };
      await jump('Far');
      await waitForHeading('Far');
      const farTop = await preview.evaluate(node => node.scrollTop);
      assert((await page.evaluate(() => window.qlScrollSamples)).some(top => top > 1 && top < farTop - 1), 'outline navigation must animate');
      assert.equal(await page.evaluate(() => window.qlHeadingMeasurements), 0, 'stable navigation must reuse the measured block map');
      // waitForHeading allows a 1px rounding error; let the last smooth-scroll
      // frame finish before checking that the popover moves nothing at all.
      await page.waitForFunction(async () => {
        const node = document.querySelector('.qf-md-preview'), top = node.scrollTop;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return node.scrollTop === top;
      });
      const scrolled = await geometry();
      await toggle.press('Enter');
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
      assert.equal((await outline.boundingBox()).width, 320);
      assert.equal((await outline.boundingBox()).x, buttonBox.x);
      assert.deepEqual(await geometry(), scrolled);
      assert.equal(await list.locator('button[aria-current]:focus').textContent(), 'Far');
      await page.keyboard.press('Escape');
      assert(!await outline.isVisible());
      assert(await toggle.evaluate(node => document.activeElement === node));
      await toggle.click();
      await preview.click({ position: { x: 500, y: 200 } });
      assert(!await outline.isVisible());
      assert.deepEqual(await geometry(), scrolled);
      // A newer click wins, including a destination clamped at the document end.
      await jump('Start');
      await jump('End');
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
        document.querySelector('.floating-outline-list').addEventListener('click', () => {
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
      await jump('Start');
      await page.waitForFunction(() => window.qlInterruptedTop !== undefined);
      const interrupted = await page.evaluate(() => window.qlInterruptedTop);
      await page.waitForTimeout(750);
      assert(Math.abs(await preview.evaluate(node => node.scrollTop) - interrupted) <= 1, 'manual input must cancel the animation');
      // Keyboard navigation respects the system reduced-motion preference.
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await toggle.press('Enter');
      await page.keyboard.press('Home');
      await page.keyboard.press('ArrowDown');
      assert.equal(await list.locator('button:focus').textContent(), 'Middle');
      await page.evaluate(() => {
        // A native button dispatches click after the Enter keydown default action.
        document.addEventListener('click', () => {
          window.qlTopAfterKey = document.querySelector('.qf-md-preview').scrollTop;
        }, { once: true });
      });
      await page.keyboard.press('Enter');
      await waitForHeading('Middle');
      assert(!await outline.isVisible());
      assert(Math.abs(await preview.evaluate(node => node.scrollTop) - await page.evaluate(() => window.qlTopAfterKey)) <= 1, 'reduced motion must locate immediately');
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await jump('Far');
      // In the smallest full panel, keyboard traversal scrolls only the popup.
      await page.setViewportSize({ width: 536, height: 400 });
      await page.evaluate(requestId => window.quickFileQuickLook.render({
        requestId, name: 'chapters.md', systemAppearance: 'dark', preferredLanguages: ['en'],
        text: Array.from({ length: 50 }, (_, i) => `# Chapter ${i + 1}\n\nBody`).join('\n\n') + '\n\nTail'.repeat(14),
      }), randomUUID());
      assert(!await outline.isVisible());
      const initial = await geometry();
      assert.equal(await toggle.locator('span').count(), 40);
      await toggle.press('ArrowDown');
      assert.equal(await list.locator('button').count(), 50);
      await page.keyboard.press('End');
      const menu = await outline.boundingBox();
      assert(menu.y + menu.height <= 400);
      assert(await list.evaluate(tree => {
        const last = tree.querySelector('button:focus');
        return tree.scrollTop > 0 && last?.textContent === 'Chapter 50'
          && last.getBoundingClientRect().bottom <= tree.getBoundingClientRect().bottom + 1;
      }));
      await page.keyboard.press('Escape');
      assert(!await outline.isVisible());
      assert.deepEqual(await geometry(), initial);
      // Scrolling the document updates the sampled rail without opening the list.
      await preview.evaluate(node => { node.dispatchEvent(new Event('wheel')); node.scrollTop = node.scrollHeight; });
      await toggle.locator('.current:last-child').waitFor();
      assert(!await outline.isVisible());
      await toggle.hover();
      await outline.waitFor({ state: 'visible' });
      assert.equal(await list.locator('[aria-current]').textContent(), 'Chapter 50');
      assert(await list.evaluate(node => node.querySelector('[aria-current]').getBoundingClientRect().bottom <= node.getBoundingClientRect().bottom + 1));
      await page.keyboard.press('Escape');
      assert(!await outline.isVisible());
      // Compact host views are content-only. Test initial sizing, both dimensions,
      // fractional boundaries, promotion and dismissing overlays on demotion.
      await page.setViewportSize({ width: 320, height: 600 });
      await page.evaluate(requestId => window.quickFileQuickLook.render({ requestId, name: 'compact.md', text: '# Compact\n\n## Child\n\nBody',
        systemAppearance: 'light', preferredLanguages: ['en'] }), randomUUID());
      await page.waitForFunction(() => document.querySelector('.ql-run')?.getAttribute('data-preview') === 'compact');
      assert.equal(await preview.locator('h1.qf-md-document-title').evaluate(node => getComputedStyle(node).fontSize), '30px');
      assert.equal(await preview.locator('p').evaluate(node => getComputedStyle(node).fontSize), '16px');
      assert.equal(await preview.evaluate(node => node.scrollTop), 0);
      assert(!await outline.isVisible() && !await toggle.isVisible());
      await toggle.evaluate(button => button.click());
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      const content = await page.locator('.qf-md-preview-content').elementHandle();
      for (const [width, height, full] of [[900, 300, false], [536, 400, true], [535.99, 700, false], [900, 399.99, false], [900, 700, true]]) {
        await page.setViewportSize({ width: 1000, height: 800 });
        await page.locator('#quicklook').evaluate((host, size) => { host.style.width = size[0] + 'px'; host.style.height = size[1] + 'px'; }, [width, height]);
        await page.waitForFunction(full => document.querySelector('.ql-run')?.getAttribute('data-preview') === (full ? 'full' : 'compact'), full);
        assert(!await outline.isVisible());
        assert.equal(await toggle.isVisible(), full);
        assert.equal(await content.evaluate(node => node.isConnected), true);
        assert(await page.locator('.ql-content').evaluate(node => Math.abs(node.getBoundingClientRect().height - node.parentElement.getBoundingClientRect().height) < 0.02));
        if (full) {
          await toggle.click();
          assert(await outline.isVisible());
          assert.equal(await toggle.locator('.top-level').count(), 1);
          assert.deepEqual(await list.locator('button').allTextContents(), ['Compact', 'Child']);
          assert.deepEqual(await list.locator('button').evaluateAll(rows => rows.map(row => getComputedStyle(row).paddingInlineStart)), ['28px', '40px']);
        }
      }
      await page.locator('#quicklook').evaluate(host => { host.style.width = '320px'; });
      await page.waitForFunction(() => document.querySelector('.ql-run')?.getAttribute('data-preview') === 'compact');
      await page.locator('#quicklook').evaluate(host => { host.style.width = '900px'; });
      await page.waitForFunction(() => document.querySelector('.ql-run')?.getAttribute('data-preview') === 'full');
      assert(!await outline.isVisible());
      await toggle.click(); assert(await outline.isVisible());
      await page.locator('#quicklook').evaluate(host => { host.style.width = ''; host.style.height = ''; });
      await page.evaluate(requestId => window.quickFileQuickLook.render({ requestId, name: 'next.markdown',
        systemAppearance: 'light', preferredLanguages: ['zh-Hans', 'en'],
        text: '# 下一篇\n\n<script>window.compromised=true</script>\n![remote](https://example.com/a.png)\n' }), randomUUID());
      assert.equal(await page.locator('h1').textContent(), '下一篇'); assert.equal(await page.locator('.qf-diagram-modal').count(), 0);
      assert(!await toggle.isVisible() && !await outline.isVisible());
      assert.equal(await page.evaluate(() => window.compromised), undefined);
      assert.equal(await page.locator('.qf-md-controls,.qf-md-source,.cm-editor').count(), 0);
      await checkImageAuthorization(page);
      await page.evaluate(() => window.quickFileQuickLook.dispose());
      assert.equal(await page.locator('.ql-run,#preview').count(), 0);
      assert.deepEqual(errors, []); assert.deepEqual(outbound, []);
      reports.push({ browser: name, passed: ['missing-host', 'render-failure-and-recovery', 'Markdown/table', 'four-real-diagram-engines', 'diagram-modal', 'system-owned-open-control', 'floating-outline-hover-no-pin-no-reflow', 'sampled-rail-and-current-row', 'smooth-outline-navigation', 'navigation-map-reuse', 'latest-target-and-reflow', 'manual-takeover', 'keyboard-and-reduced-motion-navigation', 'compact-content-only', 'width-height-boundaries', 'resize-dismissal-and-promotion', 'replace-and-release', 'passive-markdown', 'no-editor', 'local-image-permission-cancel-grant-and-stale', 'dispose', 'no-pageerror', 'no-outbound-requests'] });
    } finally { await browser.close(); }
  }
} finally { await new Promise(resolve => server.close(resolve)); }
await mkdir('test-results/quicklook', { recursive: true });
await writeFile('test-results/quicklook/browser.json', JSON.stringify({ scope: 'built renderer; browser bridge substitute; not system Quick Look', reports }, null, 2) + '\n');
console.log(JSON.stringify(reports));
