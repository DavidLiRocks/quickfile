import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
const shell = '<!doctype html><html><head><meta charset="UTF-8"><link rel="stylesheet" href="./assets/style.css"><script defer src="./assets/app.js"></script></head><body><div id="root"></div></body></html>';
const report = `<!doctype html><html><head>
<script>window.steps = [document.body ? 'misplaced head' : 'head'];</script>
<script defer src="./assets/deferred.js"></script></head>
<body onload="document.body.dataset.eventRan='yes'">
<h1>Static report</h1><div id="result"></div>
<script defer>
  window.steps.push(document.getElementById('result') && !document.getElementById('later') ? 'body' : 'misplaced body');
  const button = document.createElement('button');
  button.textContent = 'Count 0';
  button.addEventListener('click', () => { button.textContent = 'Count 1'; });
  document.getElementById('result').append(button);
</script>
<script src="./assets/sequence.js"></script>
<select><script>window.steps.push(document.currentScript.parentNode.tagName === 'SELECT' ? 'select' : 'misplaced select');</script><option>One</option></select>
<p id="later" onclick="document.body.dataset.eventRan='yes'">Static paragraph</p>
<a id="forbidden" href="javascript:document.body.dataset.eventRan='yes'">Link</a>
<p id="order"></p><script type="application/json">{"data":1}</script>
<script type="module">
  import { label } from './assets/module-value.js';
  window.steps.push(label);
  document.getElementById('order').textContent = window.steps.join(', ');
</script></body></html>`;
const sample = process.env.QUICKFILE_HTML_SAMPLE;
test.beforeEach(async ({ page }) => { await page.goto('/tests/local-html/fixture.html'); await page.waitForFunction(() => !!window.localHtml); });
test.afterEach(async ({ page }) => { await page.evaluate(() => window.localHtml?.clear()); });

test.describe('isolated local applications', () => {
  test.skip(!!sample, 'The actual user sample uses its own resource root.');
  test('real product factory renders local scripts, exact CSS and script-relative assets in an opaque frame', async ({ page }) => {
    const remote: string[] = []; page.on('request', request => { if (request.url().includes('blocked.invalid')) remote.push(request.url()); });
    await page.evaluate(text => window.localHtml.open(text), shell);
    const frame = page.frameLocator('#preview iframe'); await expect(frame.getByRole('heading')).toHaveText('Local application');
    await expect(frame.locator('body')).toHaveCSS('margin-top', '19px'); await expect(frame.locator('body')).toHaveCSS('background-color', 'rgb(237, 247, 235)');
    await expect(frame.getByRole('img')).toHaveJSProperty('naturalWidth', 80);
    await frame.getByRole('button').click(); await expect(frame.getByRole('button')).toHaveText('Count 1');
    await expect(frame.locator('#root')).toHaveAttribute('data-isolated', 'yes'); await expect(frame.locator('#root')).toHaveAttribute('data-origin', 'null');
    await expect(frame.locator('#root')).toHaveAttribute('data-ipc', 'false'); await expect(frame.locator('#root')).toHaveAttribute('data-network', 'blocked');
    const html = await page.frames()[1].content(); expect(html).not.toContain('private-resource-authority');
    expect(await page.locator('body').getAttribute('data-pwn')).toBeNull(); expect(remote).toEqual([]);
    const result = await page.evaluate(() => window.localHtml.search('Local application')); expect(result.matches.length).toBe(1);
    expect(await page.evaluate(() => window.localHtml.events.filter(e => e.type === 'failed'))).toEqual([]);
  });
  test('edits replace the local application, reloads work, and clear revokes the native-equivalent pages', async ({ page, request }) => {
    await page.evaluate(text => window.localHtml.open(text), shell);
    const old = await page.locator('iframe').getAttribute('src');
    await page.evaluate(text => window.localHtml.update(text), shell.replace('id="root"', 'id="root" class="edited"'));
    await expect(page.frameLocator('iframe').locator('#root')).toHaveClass('edited'); expect(await page.locator('iframe').getAttribute('src')).not.toBe(old);
    await page.evaluate(() => window.localHtml.reload()); await expect(page.frameLocator('iframe').getByRole('heading')).toHaveText('Local application');
    await page.evaluate(() => window.localHtml.clear()); expect(await page.locator('iframe').count()).toBe(0);
    expect((await (await request.get('/__html-preview-stats')).json()).active).toBe(0);
  });
  test('ordinary documents still strip author scripts and do not create scripted pages', async ({ page, request }) => {
    await page.evaluate(text => window.localHtml.open('<h1>Static text</h1>' + text), shell);
    await expect(page.frameLocator('iframe').getByRole('heading')).toHaveText('Static text');
    expect(await page.locator('iframe').getAttribute('srcdoc')).toBeTruthy();
    expect((await (await request.get('/__html-preview-stats')).json()).active).toBe(0);
  });
  test('a report only runs its scripts for an explicitly authorized render, in their original order and type', async ({ page, request }) => {
    await page.evaluate(text => window.localHtml.open(text), report);
    const frame = page.frameLocator('iframe');
    await expect(frame.getByRole('heading')).toHaveText('Static report');
    await expect(frame.locator('#later')).toHaveText('Static paragraph');
    await expect(frame.locator('#order')).toBeEmpty();
    await expect(frame.getByRole('button')).toHaveCount(0);
    expect(await page.locator('iframe').getAttribute('srcdoc')).toBeTruthy();
    expect((await (await request.get('/__html-preview-stats')).json()).active).toBe(0);

    await page.evaluate(text => window.localHtml.open(text, true), report);
    await expect(frame.getByRole('heading')).toHaveText('Static report');
    await expect(frame.locator('#order')).toHaveText('head, body, external, select, deferred, module');
    await expect(frame.getByRole('button')).toHaveText('Count 0');
    await frame.getByRole('button').click();
    await expect(frame.getByRole('button')).toHaveText('Count 1');
    expect(await frame.locator('body').getAttribute('onload')).toBeNull();
    expect(await frame.locator('#later').getAttribute('onclick')).toBeNull();
    expect(await frame.locator('#forbidden').getAttribute('href')).toBeNull();
    expect(await frame.locator('body').getAttribute('data-event-ran')).toBeNull();
    await expect(page.locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts');
    expect(await page.frames()[1].evaluate(() => self.origin)).toBe('null');
    expect(await frame.locator('script').evaluateAll(scripts => scripts.every(script => !!(script as HTMLScriptElement).src && !script.textContent))).toBe(true);
    expect(await page.evaluate(() => window.localHtml.events.filter(e => e.type === 'failed'))).toEqual([]);

    const old = (await page.locator('iframe').getAttribute('src'))!;
    const oldScript = new URL('__qf_inline_0.js', old).href;
    expect((await request.get(oldScript)).ok()).toBe(true);
    await page.evaluate(text => window.localHtml.update(text), report.replace('Static report', 'Updated report'));
    await expect(frame.getByRole('heading')).toHaveText('Updated report');
    await expect(frame.locator('#order')).toHaveText('head, body, external, select, deferred, module');
    expect(await page.locator('iframe').getAttribute('src')).not.toBe(old);
    expect((await request.get(oldScript)).status()).toBe(404);
    expect((await (await request.get('/__html-preview-stats')).json()).active).toBe(1);
    await page.evaluate(text => window.localHtml.open(text), report);
    await expect(frame.locator('#order')).toBeEmpty();
    expect((await (await request.get('/__html-preview-stats')).json()).active).toBe(0);
  });
  test('cancelling an authorized report releases a late page lease', async ({ page, request }) => {
    await page.evaluate(text => { window.localHtml.holdCreate(); void window.localHtml.open(text, true); }, report);
    await expect.poll(async () => (await (await request.get('/__html-preview-stats')).json()).active).toBe(1);
    await page.evaluate(() => { void window.localHtml.clear(); window.localHtml.releaseCreate(); });
    await expect.poll(async () => (await (await request.get('/__html-preview-stats')).json()).active).toBe(0);
    await expect(page.locator('iframe')).toHaveCount(0);
  });
  test('late native creates are awaited and revoked when a staged application is cancelled', async ({ page, request }) => {
    await page.evaluate(text => { window.localHtml.holdCreate(); void window.localHtml.open(text); }, shell);
    await expect.poll(async () => (await (await request.get('/__html-preview-stats')).json()).active).toBe(1);
    await page.evaluate(() => { void window.localHtml.clear(); window.localHtml.releaseCreate(); });
    await expect.poll(async () => (await (await request.get('/__html-preview-stats')).json()).active).toBe(0);
    await expect(page.locator('iframe')).toHaveCount(0);
  });
  test('a failed new page retains the previous rendered body and revokes its failed stage', async ({ page, request }) => {
    await page.evaluate(text => window.localHtml.open(text), shell);
    const old = await page.locator('iframe').getAttribute('src');
    await page.evaluate(text => window.localHtml.update(text), shell.replace('assets/app.js', 'assets/missing.js'));
    expect(await page.locator('iframe').getAttribute('src')).toBe(old); await expect(page.frameLocator('iframe').getByRole('heading')).toHaveText('Local application');
    expect((await (await request.get('/__html-preview-stats')).json()).active).toBe(1);
    expect(await page.evaluate(() => window.localHtml.events.some(e => e.type === 'failed' && e.retainedBody))).toBe(true);
  });
});

test('the original Keeway index.html renders its actual React page and relative JPG assets', async ({ page }, info) => {
  test.skip(!sample, 'Set QUICKFILE_HTML_SAMPLE to explicitly verify the local user file.');
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const source = await readFile(sample!, 'utf8'); await page.evaluate(text => window.localHtml.open(text), source);
  const frame = page.frameLocator('iframe'); await expect(frame.locator('#root')).not.toBeEmpty();
  await expect(frame.locator('#root')).toContainText('Keeway');
  await expect(frame.locator('#root')).toContainText('面向海外市场的多品牌两轮车公司');
  expect(await page.frames()[1].evaluate(() => document.querySelectorAll('#root *').length)).toBeGreaterThan(100);
  const images = await frame.locator('img').evaluateAll(nodes => nodes.map(node => ({ src: (node as HTMLImageElement).src, width: (node as HTMLImageElement).naturalWidth })));
  expect(images.length).toBeGreaterThan(0); expect(images.some(image => image.width > 0)).toBe(true);
  expect(errors).toEqual([]); await info.attach('keeway-preview', { body: await page.screenshot({ path: `test-results/bug-preview/keeway-${info.project.name}.png` }), contentType: 'image/png' });
  const overview = await frame.locator('#root').innerText();
  await frame.getByText('股权概览', { exact: true }).click();
  await expect.poll(() => frame.locator('#root').innerText()).not.toBe(overview);
});
