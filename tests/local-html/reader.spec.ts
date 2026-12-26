import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { report } from './report';
const shell = '<!doctype html><html><head><meta charset="UTF-8"><link rel="stylesheet" href="./assets/style.css"><script defer src="./assets/app.js"></script></head><body><div id="root"></div></body></html>';
const sample = process.env.QUICKFILE_HTML_SAMPLE;
test.beforeEach(async ({ page }) => { await page.goto('/tests/local-html/fixture.html'); await page.waitForFunction(() => !!window.localHtml); });
test.afterEach(async ({ page }) => { await page.evaluate(() => window.localHtml?.clear()); });

test.describe('isolated local applications', () => {
  test.skip(!!sample, 'The actual user sample uses its own resource root.');
  test('renders native inline and display MathML with or without report scripts', async ({ page }) => {
    const source = '<p>Read <span class="katex"><math><semantics>' +
      '<msub><mi>k</mi><mn>1</mn></msub><annotation encoding="application/x-tex">k_1</annotation>' +
      '</semantics></math></span></p><math display="block"><mfrac><mn>1</mn><mn>2</mn></mfrac></math>' +
      '<script>document.body.dataset.ready = "yes"</script>';
    for (const live of [false, true]) {
      await page.evaluate(({ source, live }) => window.localHtml.open(source, live), { source, live });
      const frame = page.frameLocator('#preview iframe');
      await expect(frame.locator('math')).toHaveCount(2);
      await expect(frame.locator('.katex math msub')).toBeVisible();
      await expect(frame.locator('.katex')).toHaveText('k1');
      const fraction = frame.locator('math[display="block"] mfrac');
      await expect(fraction).toBeVisible();
      const [top, bottom] = await fraction.locator('mn').evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().top));
      expect(top).toBeLessThan(bottom);
      expect(await frame.locator('body').getAttribute('data-ready')).toBe(live ? 'yes' : null);
    }
  });
  test('prints the live report once per real click and restores collapsed content', async ({ page }) => {
    const source = `<style>@media print { button { display:none } }</style>
      <button id="print">Print</button><details><summary>Steps</summary><math><msqrt><mn>9</mn></msqrt></math></details>
      <script>
        const details = document.querySelector('details');
        addEventListener('beforeprint', () => { details.open = true; });
        addEventListener('afterprint', () => { details.open = false; });
        document.querySelector('#print').onclick = () => { window.print(); window.print(); };
        document.body.insertAdjacentHTML('beforeend', '<output>Live calculation</output>');
      </script>`;
    const frame = page.frameLocator('#preview iframe');
    await page.evaluate(text => window.localHtml.open(text), source);
    await expect(frame.getByText('Print')).toBeDisabled();
    await page.evaluate(text => window.localHtml.open(text, true), source);
    await expect(page.locator('#preview iframe')).toHaveAttribute('sandbox', 'allow-scripts');
    const button = frame.getByText('Print');
    await button.evaluate(element => (element as HTMLButtonElement).click());
    await expect(frame.locator('details')).toHaveJSProperty('open', false);
    expect(await page.evaluate(() => window.localHtml.prints)).toEqual([]);
    await button.click();
    await expect.poll(() => page.evaluate(() => window.localHtml.prints.length)).toBe(1);
    const html = await page.evaluate(() => window.localHtml.prints[0]);
    expect(html).toContain('@media print');
    expect(html).toContain('Live calculation');
    expect(html).toContain('<msqrt>');
    expect(html).toMatch(/<details[^>]* open/);
    expect(html).not.toMatch(/<script|data-qf-token/);
    await expect(frame.locator('details')).toHaveJSProperty('open', false);
    await button.press('Enter');
    await expect.poll(() => page.evaluate(() => window.localHtml.prints.length)).toBe(2);
  });
  test('interactive reports can read inert JSON and update the title before and after refresh', async ({ page }) => {
    const data = JSON.stringify({ rows: ['中文 & <em>text</em> <!-- note -->', 'second', '数'.repeat(100_000)] });
    const source = `<head><script type="application/json" id="dataset" onload="ignored()">${data}</script></head>
      <h1 id="title">Report</h1><h2 data-qf-heading-title>Other</h2><button>Next</button>
      <script>
        const rows = JSON.parse(document.getElementById('dataset').textContent).rows;
        const heading = document.getElementById('title');
        heading.textContent = rows[0];
        document.querySelector('button').onclick = () => {
          heading.textContent = rows[1] + JSON.parse(document.getElementById('extra').textContent).suffix;
        };
      </script>
      <script id="extra" type="application/json">{"suffix":"!"}</script>
      <script id="close" type="application/json">[]</script>`;
    const frame = page.frameLocator('#preview iframe');
    await page.evaluate(text => window.localHtml.open(text, true), source);
    for (const reload of [false, true]) {
      if (reload) await page.evaluate(() => window.localHtml.reload());
      await expect(frame.locator('h1#title')).toHaveText('中文 & <em>text</em> <!-- note -->');
      await expect(frame.locator('head script#dataset[type="application/json"]')).toHaveCount(1);
      expect(await frame.locator('#dataset').evaluate(node => JSON.parse(node.textContent!).rows[2] === '数'.repeat(100_000))).toBe(true);
      await expect(frame.locator('#dataset[onload], #dataset[src], em, #close, h2#title, [data-qf-heading-title], [data-qf-json]')).toHaveCount(0);
      await frame.getByRole('button', { name: 'Next' }).click();
      await expect(frame.locator('h1')).toHaveText('second!');
    }
    await page.evaluate(text => window.localHtml.open(text, false), source);
    await expect(frame.locator('h1')).toHaveText('Report');
    await expect(frame.locator('#dataset, #extra, #title, script[type="application/json"]')).toHaveCount(0);
    await expect(frame.getByRole('button', { name: 'Next' })).toBeDisabled();
  });
  test('reports can initialize progress and bind dialog controls before drawing a calculation', async ({ page }) => {
    const source = '<progress max="10" value="1"></progress><output></output>' +
      '<dialog><button id="cancel" data-qf-dialog-close>Cancel</button><button id="close">Close</button></dialog>' +
      '<script>document.querySelector("progress").value = 5;' +
      'const dialog = document.querySelector("dialog"); document.querySelector("#close").onclick = () => dialog.close();' +
      'document.querySelector("output").textContent = "1 + 1 = 2"; dialog.showModal()</script>';
    const frame = page.frameLocator('#preview iframe');
    await page.evaluate(text => window.localHtml.open(text), source);
    await expect(frame.locator('progress')).toHaveJSProperty('value', 1);
    await expect(frame.locator('dialog')).toHaveCount(0);
    await expect(frame.locator('output')).toBeEmpty();
    await page.evaluate(text => window.localHtml.open(text, true), source);
    await expect(frame.locator('progress')).toHaveJSProperty('value', 5);
    await expect(frame.locator('output')).toHaveText('1 + 1 = 2');
    await expect(frame.locator('[data-qf-dialog-close]')).toHaveCount(0);
    await expect(frame.locator('#cancel')).toHaveText('Cancel');
    await expect(frame.locator('#close')).toHaveText('Close');
    await frame.getByRole('button', { name: 'Close' }).click();
    await expect(frame.locator('dialog')).toBeHidden();
  });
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
    await expect(frame.locator('#result button')).toHaveCount(0);
    await expect(frame.locator('#static-action')).toBeDisabled();
    expect(await frame.locator('#static-action').getAttribute('onclick')).toBeNull();
    expect(await page.locator('iframe').getAttribute('srcdoc')).toBeTruthy();
    expect((await (await request.get('/__html-preview-stats')).json()).active).toBe(0);

    await page.evaluate(text => window.localHtml.open(text, true), report);
    await expect(frame.getByRole('heading')).toHaveText('Static report');
    await expect(frame.locator('#order')).toHaveText('head, body, external, select, deferred, module');
    await expect(frame.locator('#result button')).toHaveText('Count 0');
    await frame.locator('#result button').click();
    await expect(frame.locator('#result button')).toHaveText('Count 1');
    await frame.locator('#static-action').click();
    await expect(frame.locator('#handler-status')).toHaveText('Authored click worked');
    expect(await frame.locator('#forbidden').getAttribute('href')).toBeNull();
    await expect(frame.locator('body')).toHaveAttribute('data-event-ran', 'yes');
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
  test('scripted reports follow sticky navigation within the document only', async ({ page }) => {
    const source = `<style>nav{position:sticky;top:0;background:white}section{height:1500px;padding-top:50px}</style>
      <header style="height:300px">Report</header>
      <nav><a href="#intro">Intro</a> <a href="#details">Details</a>
        <a href="other.html">File</a> <a href="https://example.com/">Web</a></nav>
      <section id="intro">First section</section><section id="details">Last section</section>
      <script>document.body.dataset.ready = 'yes'</script>`;
    await page.evaluate(text => window.localHtml.open(text, true), source);
    const frame = page.frameLocator('#preview iframe');
    await expect(frame.locator('body')).toHaveAttribute('data-ready', 'yes');
    await frame.locator('header').hover();
    await page.mouse.wheel(0, 900);
    const top = (selector: string) => frame.locator(selector).evaluate(node => node.getBoundingClientRect().top);
    await expect.poll(() => top('nav')).toBe(0);
    await frame.getByRole('link', { name: 'Details' }).click();
    await expect.poll(() => top('#details')).toBe(0);
    await frame.getByRole('link', { name: 'File' }).click();
    await frame.getByRole('link', { name: 'Web' }).click();
    await frame.getByRole('link', { name: 'Intro' }).click();
    await expect.poll(() => top('#intro')).toBe(0);
    expect(await page.evaluate(() => window.localHtml.links)).toEqual([]);
    expect(await page.evaluate(() => window.localHtml.events.filter(e =>
      e.type === 'renderer' && e.event.type === 'diagnostic'))).toEqual([]);
  });
  test('a pending remote stylesheet does not block slider outputs or responsive SVG updates', async ({ page }) => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    await page.route('https://assets.example.org/style.css', async route => {
      await pending;
      await route.fulfill({ contentType: 'text/css', body: 'output { color: rgb(14, 50, 100) }' });
    });
    const source = `<link rel="stylesheet" href="https://assets.example.org/style.css">
      <style>.plot svg{display:block;width:420px}</style>
      <label>Budget<input type="range" id="budget" min="500" max="30000" step="500" value="8000"></label>
      <output for="budget" id="orders"></output><div class="plot"><svg id="chart" aria-label="Chart"></svg></div>
      <script>
        const slider = document.getElementById('budget'), svg = document.getElementById('chart');
        function draw() {
          const count = slider.valueAsNumber / 500;
          document.getElementById('orders').textContent = count;
          svg.setAttribute('viewBox', '0 0 60 20');
          svg.innerHTML = '<rect height="20" width="' + count + '"/>';
        }
        slider.addEventListener('input', draw);
        draw();
      </script>`;
    const frame = page.frameLocator('#preview iframe');
    try {
      await page.evaluate(text => window.localHtml.open(text, true), source);
      await expect(frame.locator('output')).toHaveText('16');
      await expect(frame.locator('svg#chart')).toHaveCSS('width', '420px');
      await expect(frame.locator('#chart rect')).toHaveAttribute('width', '16');
      await frame.getByRole('slider').press('ArrowRight');
      await expect(frame.locator('output')).toHaveText('17');
      await expect(frame.locator('#chart rect')).toHaveAttribute('width', '17');
    } finally { release(); }
    await expect(frame.locator('output')).toHaveCSS('color', 'rgb(14, 50, 100)');
    await page.evaluate(text => window.localHtml.open(text), source);
    await expect(frame.getByRole('slider')).toBeDisabled();
    await expect(frame.locator('img[data-qf-inline-svg]')).toHaveCount(1);
    await expect(frame.locator('output')).toBeEmpty();
  });
  test('only the isolated interactive page loads HTTPS scripts, styles, images and fonts', async ({ page }) => {
    const requests: string[] = [], referrers: Array<[string, string]> = [];
    await page.route('https://assets.example.org/**', async route => {
      const request = route.request(), path = new URL(request.url()).pathname;
      requests.push(path);
      if (request.headers().referer) referrers.push([path, request.headers().referer]);
      if (path === '/draw.js') await route.fulfill({ contentType: 'text/javascript', body: 'window.caption = "Remote chart"' });
      else if (path === '/styles.css') await route.fulfill({ contentType: 'text/css', body:
        '@font-face{font-family:TestFont;src:url(/font.woff2)}h1{font-family:TestFont;color:rgb(12,34,56)}' });
      else if (path === '/font.woff2') await route.fulfill({ contentType: 'font/woff2', headers: { 'access-control-allow-origin': '*' },
        path: 'node_modules/katex/dist/fonts/KaTeX_Main-Regular.woff2' });
      else if (path === '/chart.svg') await route.fulfill({ contentType: 'image/svg+xml', body:
        '<svg xmlns="http://www.w3.org/2000/svg" width="90" height="30"><rect width="90" height="30"/></svg>' });
      else await route.abort();
    });
    const assets = '<link rel="stylesheet" href="https://assets.example.org/styles.css"><h1>Orders</h1><img src="//assets.example.org/chart.svg">';
    const source = assets + `<script src="https://assets.example.org/draw.js"></script><script>
      document.querySelector('h1').textContent = window.caption;
      fetch('https://assets.example.org/request').catch(() => document.body.dataset.fetch = 'blocked');
    </script>`;
    const frame = page.frameLocator('#preview iframe');
    await page.evaluate(text => window.localHtml.open(text), source);
    await expect(frame.getByRole('heading')).toHaveText('Orders');
    expect(requests).toEqual([]);
    await page.evaluate(text => window.localHtml.open(text, true), source);
    await expect(frame.getByRole('heading')).toHaveText('Remote chart');
    await expect(frame.getByRole('heading')).toHaveCSS('color', 'rgb(12, 34, 56)');
    await expect(frame.locator('body')).toHaveAttribute('data-fetch', 'blocked');
    await expect(frame.locator('img')).toHaveJSProperty('naturalWidth', 90);
    await expect.poll(() => frame.locator('h1').evaluate(async element =>
      (await element.ownerDocument.fonts.load('16px TestFont')).length)).toBe(1);
    expect([...new Set(requests)].sort()).toEqual(['/chart.svg', '/draw.js', '/font.woff2', '/styles.css']);
    // Chromium can send the stylesheet's own URL for its relative font.
    // No request may expose the document URL or preview ID.
    for (const pair of referrers) expect(pair).toEqual(['/font.woff2', 'https://assets.example.org/styles.css']);
    await page.evaluate(text => window.localHtml.open(text, true), assets);
    await expect(frame.getByRole('heading')).toHaveCSS('color', 'rgb(12, 34, 56)');
    await expect(frame.locator('img')).toHaveJSProperty('naturalWidth', 90);
  });
  test('a report with only event attributes can interact without extracted script elements', async ({ page }) => {
    const source = '<button onclick="this.textContent = &quot;Clicked&quot;">Click</button>';
    await page.evaluate(text => window.localHtml.open(text, true), source);
    const frame = page.frameLocator('iframe');
    await frame.getByRole('button', { name: 'Click' }).click();
    await expect(frame.getByRole('button', { name: 'Clicked' })).toBeVisible();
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
