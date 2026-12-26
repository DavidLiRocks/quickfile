import { expect, test } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

test.use({ locale: 'zh-CN' });
test.beforeEach(async ({ page }) => { await page.goto('/tests/search/fixture.html'); await page.waitForFunction(() => !!window.searchFixture); });
test('Markdown indexes committed body across inline nodes, excludes tools/diagrams and rejects stale results', async ({ page }) => {
  await page.evaluate(() => window.searchFixture.open('markdown', '# Title\n\nHello **Need**le and needle.\n\n```mermaid\ngraph TD\n Needle-->SecretDiagram\n```'));
  expect((await page.evaluate(() => window.searchFixture.search('needle'))).matches).toHaveLength(2);
  expect(await page.evaluate(() => window.searchFixture.navigate(0))).toEqual({ accepted: true });
  expect((await page.evaluate(() => window.searchFixture.stats())).overlays.length).toBeGreaterThan(0);
  expect((await page.evaluate(() => window.searchFixture.search('SecretDiagram'))).matches).toHaveLength(0);
  expect((await page.evaluate(() => window.searchFixture.search('Needle', true))).matches).toHaveLength(1);
  await page.evaluate(() => window.searchFixture.remember());
  expect(await page.evaluate(() => window.searchFixture.update('# Updated\n\nNew body'))).toBe(true);
  expect(await page.evaluate(() => window.searchFixture.staleNavigate())).toMatchObject({ accepted: false, reason: 'STALE_RESULT' });
});
test('plain/code search uses current reading string, offscreen navigation and panel restores focus', async ({ page }) => {
  await page.evaluate(() => window.searchFixture.open('text', Array.from({ length: 400 }, (_, i) => `row ${i} ${i === 360 ? 'literal.*target' : 'normal'}`).join('\n')));
  expect((await page.evaluate(() => window.searchFixture.search('literal.*target'))).matches).toHaveLength(1);
  expect(await page.evaluate(() => window.searchFixture.navigate(0))).toEqual({ accepted: true });
  await expect(page.locator('.qf-reading-match')).toHaveText('literal.*target'); await expect(page.locator('.qf-reading-match')).toBeInViewport();
  await page.evaluate(() => window.searchFixture.panel());
  await expect(page.getByRole('search')).toHaveAccessibleName('预览查找');
  await expect(page.getByRole('searchbox')).toHaveAttribute('placeholder', '查找');
  await page.getByRole('searchbox').fill('normal'); await expect(page.locator('.qf-preview-find output')).toContainText('/ 399');
  await page.getByRole('searchbox').press('Escape'); await expect(page.getByRole('search')).toHaveCount(0); await expect(page.locator('#return-focus')).toBeFocused();
  await expect(page.locator('.qf-reading-match')).toHaveCount(0);
  await page.evaluate(() => window.searchFixture.open('code', '{"needle":1,"second":2}', 'json'));
  const result = await page.evaluate(() => window.searchFixture.search('  "needle": 1')); expect(result.matches).toHaveLength(1);
  expect(await page.evaluate(() => window.searchFixture.navigate(0))).toEqual({ accepted: true });
});
test('preview find toggles match case without exposing replacement or resetting the query', async ({ page }) => {
  await page.evaluate(async () => {
    await window.searchFixture.open('markdown', 'Draft draft');
    window.searchFixture.panel();
  });
  const bar = page.getByRole('search', { name: '预览查找' });
  const input = bar.getByRole('searchbox');
  const sensitive = bar.getByRole('button', { name: '区分大小写' });
  await expect(bar.locator('[aria-expanded], input[type=text]')).toHaveCount(0);
  await expect(sensitive).toHaveText('Aa');
  await input.fill('draft');
  await expect(bar.locator('output')).toHaveText('1 / 2');
  await sensitive.click();
  await expect(sensitive).toHaveAttribute('aria-pressed', 'true');
  await expect(input).toHaveValue('draft');
  await expect(bar.locator('output')).toHaveText('1 / 1');
  await input.fill('DRAFT');
  await expect(bar.locator('output')).toHaveText('无匹配');
  await expect(bar.getByRole('button', { name: '下一处' })).toBeDisabled();
  await sensitive.press('Space');
  await expect(bar.locator('output')).toHaveText('1 / 2');
  await input.press('Shift+Enter');
  await expect(bar.locator('output')).toHaveText('2 / 2');
  await input.press('Escape');
  await page.evaluate(() => window.searchFixture.panel());
  await expect(input).toHaveValue('DRAFT');
  await expect(bar.locator('output')).toHaveText('2 / 2');
  await input.fill('absent');
  await expect(bar.locator('output')).toHaveText('无匹配');
  await bar.getByRole('button', { name: '关闭查找' }).click();
  await page.evaluate(() => window.searchFixture.panel());
  await expect(input).toHaveValue('absent');
  await expect(bar.locator('output')).toHaveText('无匹配');
  await page.evaluate(async () => {
    await window.searchFixture.open('markdown', 'Another document');
    window.searchFixture.panel();
  });
  await expect(input).toHaveValue('');
  await expect(bar.locator('output')).toBeEmpty();
});

test('HTML opaque bridge searches visible text, highlights without marks and retains isolation', async ({ page }) => {
  await page.evaluate(() => window.searchFixture.open('html', '<!doctype html><style>.hide{display:none}[data-qf-search-overlay]{pointer-events:auto!important;position:static!important}body{margin:36px}p{margin-top:900px}</style><h1>Needle <b>inline</b></h1><span class="hide">SecretHidden</span><details><summary>Summary</summary><div>ClosedSecret</div></details><span style="font-size:0">ZeroSecret</span><p>needle tail</p><script>window.authorRan=true</script>'));
  expect((await page.evaluate(() => window.searchFixture.search('needle'))).matches).toHaveLength(2);
  expect(await page.evaluate(() => window.searchFixture.navigate(1))).toEqual({ accepted: true });
  expect(await page.evaluate(() => window.searchFixture.navigate(0))).toEqual({ accepted: true });
  expect(await page.evaluate(() => window.searchFixture.navigate(1))).toEqual({ accepted: true });
  const frame = page.frames().find(frame => frame.url() === 'about:srcdoc')!;
  await expect.poll(async () => await frame.evaluate(() => CSS.highlights?.size ?? 0) + await page.locator('[data-qf-html-search-overlay] span').count()).toBeGreaterThan(0);
  await expect(frame.locator('[data-qf-search-overlay], [data-qf-html-search-overlay]')).toHaveCount(0);
  expect(await frame.evaluate(() => ({ marks: document.querySelectorAll('mark').length, script: 'authorRan' in window, tauri: '__TAURI__' in window || '__TAURI_INTERNALS__' in window, opaque: self.origin,
    parentBlocked: (() => { try { void parent.document.body; return false; } catch { return true; } })() }))).toEqual({ marks: 0, script: false, tauri: false, opaque: 'null', parentBlocked: true });
  expect((await page.evaluate(() => window.searchFixture.search('SecretHidden'))).matches).toHaveLength(0);
  expect((await page.evaluate(() => window.searchFixture.search('ClosedSecret'))).matches).toHaveLength(0);
  expect((await page.evaluate(() => window.searchFixture.search('ZeroSecret'))).matches).toHaveLength(0);
  expect((await page.evaluate(() => window.searchFixture.search('Needle inline', true))).matches).toHaveLength(1);
  expect(await page.evaluate(() => window.searchFixture.navigate(0))).toEqual({ accepted: true });
  await page.evaluate(() => window.searchFixture.clear()); await expect.poll(() => frame.evaluate(() => CSS.highlights?.size ?? 0)).toBe(0); await expect(page.locator('[data-qf-html-search-overlay]')).toHaveCount(0);
});
test('PDF search indexes all pages without all canvases, locates rotated text and forwards toolbar commands/status', async ({ page }) => {
  await page.evaluate(() => window.searchFixture.open('pdf'));
  await expect(page.locator('.qf-pdf-controls')).toBeHidden();
  const result = await page.evaluate(() => window.searchFixture.search('Selectable offline text'));
  expect(result.matches).toHaveLength(40); expect(result.searchedUnits).toBe(40);
  expect((await page.evaluate(() => window.searchFixture.stats())).canvases.length).toBeLessThan(10);
  expect(await page.evaluate(() => window.searchFixture.navigate(9))).toEqual({ accepted: true });
  const stats = await page.evaluate(() => window.searchFixture.stats()); expect(stats.canvases).toContain(10); expect(stats.overlays.length).toBeGreaterThan(0);
  expect((await page.evaluate(() => window.searchFixture.status())).current).toMatchObject({ page: 10, pageCount: 40 });
  for (const type of ['next-page', 'previous-page', 'zoom-in', 'zoom-out', 'fit-width'] as const) expect(await page.evaluate(type => window.searchFixture.command({ type }), type)).toEqual({ accepted: true });
  expect(await page.evaluate(() => window.searchFixture.command({ type: 'go-to-page', page: 35 }))).toEqual({ accepted: true });
  expect((await page.evaluate(() => window.searchFixture.status())).current).toMatchObject({ page: 35, pageCount: 40 });
  expect(await page.evaluate(() => window.searchFixture.command({ type: 'go-to-page', page: 0 }))).toMatchObject({ accepted: false, reason: 'INVALID_PAGE' });
  await page.evaluate(() => window.searchFixture.remember()); await page.evaluate(() => window.searchFixture.open('pdf', '', null, true));
  expect(await page.evaluate(() => window.searchFixture.staleNavigate())).toMatchObject({ accepted: false });
  expect(await page.evaluate(() => window.searchFixture.search('text'))).toMatchObject({ status: 'no-text', matches: [] });
  await page.evaluate(() => window.searchFixture.panel()); await page.getByRole('searchbox').fill('text'); await expect(page.locator('.qf-preview-find output')).toContainText('无可检索文本');
});

test('product reading geometry follows MD/text/code/PDF spacing without changing author HTML', async ({ page }) => {
  await page.evaluate(() => window.searchFixture.open('markdown', '# Reading\n\nFirst paragraph.\n\nSecond paragraph.\n\n```text\n' + 'x'.repeat(400) + '\n```'));
  const markdown = await page.locator('.qf-md-preview-content').evaluate(node => {
    const preview = node.parentElement!, p = node.querySelector('p')!, style = getComputedStyle(node), box = node.getBoundingClientRect(), frame = preview.getBoundingClientRect();
    return { font: style.fontSize, line: style.lineHeight, maxWidth: style.maxWidth, width: box.width, center: Math.abs((box.left + box.right) / 2 - (frame.left + preview.clientWidth / 2)), padding: getComputedStyle(preview).paddingLeft,
      paragraph: getComputedStyle(p).marginBottom, scroll: node.querySelector('pre')!.scrollWidth > node.querySelector('pre')!.clientWidth, appOverflow: document.documentElement.scrollWidth > innerWidth };
  });
  expect(markdown.font).toBe('16px'); expect(parseFloat(markdown.line)).toBeCloseTo(26.4, 1); expect(markdown.maxWidth).toBe('760px'); expect(markdown.width).toBeLessThanOrEqual(760); expect(markdown.center).toBeLessThanOrEqual(1);
  expect(parseFloat(markdown.padding)).toBeGreaterThanOrEqual(24); expect(parseFloat(markdown.padding)).toBeLessThanOrEqual(40); expect(parseFloat(markdown.paragraph)).toBeCloseTo(12, 1); expect(markdown.scroll).toBe(true); expect(markdown.appOverflow).toBe(false);
  await page.setViewportSize({ width: 420, height: 800 }); expect(await page.locator('.qf-md-preview').evaluate(node => getComputedStyle(node).paddingLeft)).toBe('16px');
  for (const kind of ['text', 'code'] as const) {
    await page.setViewportSize({ width: 1180, height: 800 }); await page.evaluate(kind => window.searchFixture.open(kind, 'long '.repeat(600), kind === 'code' ? 'javascript' : null), kind);
    const wide = await page.locator('.cm-editor').evaluate(node => ({ left: parseFloat(getComputedStyle(node).paddingLeft), top: parseFloat(getComputedStyle(node).paddingTop), scroll: node.querySelector('.cm-scroller')!.scrollWidth > node.querySelector('.cm-scroller')!.clientWidth, appOverflow: document.documentElement.scrollWidth > innerWidth }));
    expect(wide.left).toBeGreaterThanOrEqual(kind === 'text' ? 20 : 16); expect(wide.top).toBeGreaterThanOrEqual(kind === 'text' ? 20 : 16); expect(wide.appOverflow).toBe(false); if (kind === 'code') expect(wide.scroll).toBe(true);
    await page.setViewportSize({ width: 420, height: 800 }); expect(parseFloat(await page.locator('.cm-editor').evaluate(node => getComputedStyle(node).paddingLeft))).toBeGreaterThanOrEqual(16);
  }
  await page.setViewportSize({ width: 1180, height: 800 }); await page.evaluate(() => window.searchFixture.open('pdf'));
  const pdf = await page.locator('.qf-pdf-scroll').evaluate(node => { const first = node.querySelector<HTMLElement>('[data-page="1"]')!, second = node.querySelector<HTMLElement>('[data-page="2"]')!; return { top: first.getBoundingClientRect().top - node.getBoundingClientRect().top, left: parseFloat(first.style.left), right: node.clientWidth - parseFloat(first.style.left) - parseFloat(first.style.width), gap: parseFloat(second.style.top) - parseFloat(first.style.top) - parseFloat(first.style.height) }; });
  expect(pdf.top).toBe(24); expect(pdf.left).toBeCloseTo(24, 3); expect(pdf.right).toBeCloseTo(24, 3); expect(pdf.gap).toBeCloseTo(16, 3);
});

for (const fallback of [false, true]) test(`HTML author layout stays identical with ${fallback ? 'parent rect fallback' : 'CSS Highlight'} painting`, async ({ page }) => {
  if (fallback) await page.addInitScript(() => { Object.defineProperty(globalThis, 'Highlight', { value: undefined, configurable: true }); });
  const samples = [
    { name: 'body-child-review-sample', style: 'body{margin:0}body>p:last-child{margin-top:60px}', body: '<p id="target">Visible search target.</p>' },
    { name: 'global-last-child', style: 'body{margin:0}*:last-child{margin-top:60px}p{color:rgb(23,45,67)}', body: '<section><p id="target">Visible search target.</p></section>' },
    { name: 'body-grid-transform-zoom', style: 'body{margin:0;display:grid;grid-template-columns:1fr;transform:translate(13px,17px) scale(.9);transform-origin:0 0;zoom:1.1}body>p:last-child{margin-top:60px}', body: '<p id="target">Visible search target.</p>' },
  ];
  const observations = [];
  for (const sample of samples) {
    await page.evaluate(sample => window.searchFixture.openAuthorHtml(sample.style, sample.body), sample);
    const frame = page.frames().find(frame => frame.url() === 'about:srcdoc')!, node = frame.locator('#target');
    const snapshot = () => frame.evaluate(() => {
      const target = document.querySelector<HTMLElement>('#target')!, r = target.getBoundingClientRect();
      return { html: document.documentElement.outerHTML, bodyChildren: document.body.children.length, text: document.body.textContent, top: r.top + scrollY, left: r.left + scrollX, width: r.width, height: r.height, margin: getComputedStyle(target).marginTop, display: getComputedStyle(document.body).display };
    });
    const before = await snapshot(), imageBefore = await node.screenshot();
    expect((await page.evaluate(() => window.searchFixture.search('Visible search target.'))).matches).toHaveLength(1);
    expect(await page.evaluate(() => window.searchFixture.navigate(0))).toEqual({ accepted: true });
    const during = await snapshot(); expect(during).toEqual(before);
    expect(await frame.locator('[data-qf-search-overlay], [data-qf-html-search-overlay], mark').count()).toBe(0);
    if (fallback) {
      await expect(page.locator('[data-qf-html-search-overlay] span')).toHaveCount(1);
      expect(await page.locator('[data-qf-html-search-overlay]').evaluate(node => getComputedStyle(node).pointerEvents)).toBe('none');
      expect(await frame.evaluate(() => CSS.highlights?.size ?? 0)).toBe(0);
    } else {
      expect(await frame.evaluate(() => CSS.highlights.size)).toBe(1);
      expect(await page.locator('[data-qf-html-search-overlay]').count()).toBe(0);
    }
    const imageDuring = await node.screenshot(); expect(Buffer.compare(imageBefore, imageDuring)).not.toBe(0);
    await page.evaluate(() => window.searchFixture.clear()); await expect.poll(() => frame.evaluate(() => CSS.highlights?.size ?? 0)).toBe(0); await expect(page.locator('[data-qf-html-search-overlay]')).toHaveCount(0);
    const after = await snapshot(); expect(after).toEqual(before); expect(Buffer.compare(imageBefore, await node.screenshot())).toBe(0);
    if (sample.name === 'body-child-review-sample') { expect(before.top).toBe(60); expect(before.margin).toBe('60px'); expect(before.bodyChildren).toBe(1); }
    observations.push({ sample: sample.name, before, during, after, actualPaintChangedPixels: true, beforeDomSha256: createHash('sha256').update(before.html).digest('hex'), duringDomSha256: createHash('sha256').update(during.html).digest('hex'), afterDomSha256: createHash('sha256').update(after.html).digest('hex') });
    if (sample.name === 'body-child-review-sample') { await test.info().attach('before.png', { body: imageBefore, contentType: 'image/png' }); await test.info().attach('highlight.png', { body: imageDuring, contentType: 'image/png' }); await writeFile(test.info().outputPath(`${test.info().project.name}-${fallback ? 'rects' : 'css'}-before.png`), imageBefore); await writeFile(test.info().outputPath(`${test.info().project.name}-${fallback ? 'rects' : 'css'}-highlight.png`), imageDuring); }
  }
  await test.info().attach('author-layout-preservation.json', { body: JSON.stringify(observations), contentType: 'application/json' });
  await writeFile(test.info().outputPath(`${test.info().project.name}-${fallback ? 'rects' : 'css'}-layout.json`), JSON.stringify(observations, null, 2) + '\n');
});

test('HTML fallback rects follow nested scroll, frame scaling and reflow, and reject replayed geometry', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(globalThis, 'Highlight', { value: undefined, configurable: true }); });
  await page.evaluate(() => window.searchFixture.openAuthorHtml('body{margin:0;height:1800px;transform:translate(11px,9px);transform-origin:0 0}#box{height:150px;width:650px;overflow:auto;margin:40px}#spacer{height:1000px}#target{margin:0}', '<div id="box"><div id="spacer"></div><p id="target">Visible search target.</p><div style="height:1000px"></div></div>'));
  const frame = page.frames().find(frame => frame.url() === 'about:srcdoc')!;
  await page.evaluate(() => {
    addEventListener('message', event => { if (event.data?.channel === 'qf-preview-search' && event.data.payload?.operation === 'geometry') (window as unknown as { lastGeometry?: unknown }).lastGeometry = structuredClone(event.data); });
  });
  expect((await page.evaluate(() => window.searchFixture.search('Visible search target.'))).matches).toHaveLength(1); expect(await page.evaluate(() => window.searchFixture.navigate(0))).toEqual({ accepted: true });
  const assertAligned = async () => {
    await expect.poll(async () => {
      const actual = await page.locator('[data-qf-html-search-overlay] span').first().boundingBox(); if (!actual) return 10000;
      const local = await frame.evaluate(() => { const range = document.createRange(); range.selectNodeContents(document.querySelector('#target')!); const r = range.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, vw: innerWidth, vh: innerHeight }; });
      const area = await page.locator('#reader iframe').evaluate(node => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; });
      return Math.max(Math.abs(actual.x - area.x - local.x * area.width / local.vw), Math.abs(actual.y - area.y - local.y * area.height / local.vh), Math.abs(actual.width - local.width * area.width / local.vw), Math.abs(actual.height - local.height * area.height / local.vh));
    }).toBeLessThan(2);
  };
  await assertAligned(); await frame.evaluate(() => { document.querySelector('#box')!.scrollTop += 20; }); await assertAligned();
  await page.locator('#reader iframe').evaluate(node => { (node as HTMLElement).style.transformOrigin = '0 0'; (node as HTMLElement).style.transform = 'scale(.85)'; }); await page.setViewportSize({ width: 1020, height: 760 }); await assertAligned();
  await expect.poll(() => page.evaluate(() => !!(window as unknown as { lastGeometry?: unknown }).lastGeometry)).toBe(true);
  const beforeReplay = await page.locator('[data-qf-html-search-overlay] span').first().boundingBox();
  const original = await page.evaluate(() => (window as unknown as { lastGeometry: any }).lastGeometry);
  await frame.evaluate(original => {
    for (const change of [{ requestId: 'obsolete-navigation' }, { stamp: { ...original.stamp, bufferRevision: 999 } }, { sessionToken: 'wrong-token-123456' }, { generation: original.generation + 1 }, { payload: { ...original.payload, index: 4999 } }, { payload: { ...original.payload, geometry: { ...original.payload.geometry, sequence: 1, rects: [{ x: 0, y: 0, width: 500, height: 500 }] } } }]) parent.postMessage({ ...original, ...change }, '*');
  }, original);
  await page.waitForTimeout(90); expect(await page.locator('[data-qf-html-search-overlay] span').first().boundingBox()).toEqual(beforeReplay);
  await page.evaluate(() => window.searchFixture.clear()); await expect(page.locator('[data-qf-html-search-overlay]')).toHaveCount(0);
  await frame.evaluate(original => parent.postMessage(original, '*'), original); await page.waitForTimeout(90); await expect(page.locator('[data-qf-html-search-overlay]')).toHaveCount(0);
});
