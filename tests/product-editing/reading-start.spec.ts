import { expect, test, type Page } from '@playwright/test';
import type {} from './fixture';

test.use({ hasTouch: true });
const errors = new WeakMap<Page, Error[]>();
test.beforeEach(async ({ page }) => { const list: Error[] = []; errors.set(page, list); page.on('pageerror', error => list.push(error)); });
test.afterEach(async ({ page }) => { expect(errors.get(page)).toEqual([]); });
const markdown = (title: string) => `# ${title}\n\n` + Array.from({ length: 35 }, (_, i) => `## Chapter ${i}\n\n${'Reading paragraph. '.repeat(18)}\n\n`).join('');
const heading = (page: Page, name: string) => page.locator('.floating-outline-list').getByRole('button', { name, exact: true });
async function open(page: Page, id: string) {
  await page.evaluate(id => window.productTest.open([id]), id);
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().pending)).toBeNull();
}
async function settle(page: Page) {
  await page.evaluate(async () => { for (let i = 0; i < 8; i++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
}
async function scrollOldDocument(page: Page) {
  await page.evaluate(() => window.productTest.update('md', '# Previous\n\n' + 'Long reading paragraph.\n\n'.repeat(300)));
  await open(page, 'md'); const preview = page.locator('.qf-md-preview'); await preview.hover(); await page.mouse.wheel(0, 2200);
  await expect.poll(() => preview.evaluate(node => node.scrollTop)).toBeGreaterThan(1500); await settle(page);
}
test.beforeEach(async ({ page }) => { await page.goto('/tests/product-editing/fixture.html'); await page.waitForFunction(() => !!window.productTest); });

for (const id of ['other', 'html', 'plain', 'code', 'pdf']) test(`new ${id} starts at the document top with a corresponding initial outline`, async ({ page }) => {
  await page.evaluate(({ text }) => {
    window.productTest.update('other', text);
    window.productTest.update('html', '<h1>Fresh HTML</h1>' + '<h2>Section</h2><p>HTML paragraph.</p>'.repeat(60));
    window.productTest.update('plain', 'Line\n'.repeat(300));
    window.productTest.update('code', JSON.stringify(Array.from({ length: 200 }, (_, value) => ({ value }))));
  }, { text: markdown('Fresh Markdown') });
  await scrollOldDocument(page); await open(page, id); await settle(page);
  if (id === 'html') expect(await page.frameLocator('.html-reader').locator('body').evaluate(() => scrollY)).toBe(0);
  else {
    const selector = id === 'other' ? '.qf-md-preview' : id === 'pdf' ? '.qf-pdf-scroll' : '.rw-source .cm-scroller';
    expect(await page.locator(selector).evaluate(node => node.scrollTop)).toBeLessThanOrEqual(1);
  }
  if (id === 'html') {
    await page.getByRole('button', { name: '文档大纲', exact: true }).click();
    await expect(heading(page, 'Fresh HTML')).toHaveAttribute('aria-current', 'location');
    await expect(page.locator('.floating-outline-list [aria-current]')).toHaveCount(1);
  } else if (['other', 'pdf'].includes(id)) {
    await expect(page.locator('.floating-outline-rail')).toBeVisible();
    await expect(page.locator('.floating-outline-rail span').first()).toHaveClass(/current/);
    await expect(page.locator('.floating-outline-rail .current')).toHaveCount(1);
  } else {
    await expect(page.locator('.floating-outline')).toHaveCount(0);
    await expect(page.locator('.outline-toggle')).toHaveCount(0);
  }
});

test('first HTML preview responds to wheel scrolling immediately after commit', async ({ page }) => {
  await page.evaluate(() => window.productTest.update('html', '<h1>Fresh HTML</h1>' + Array.from({ length: 40 }, (_, i) => `<h2>Section ${i}</h2>` + '<p>HTML paragraph.</p>'.repeat(10)).join('')));
  await open(page, 'html'); await settle(page);
  const frame = page.locator('.rw-preview-root > div:not([inert]) iframe.html-reader');
  const box = (await frame.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 600);
  await expect.poll(() => page.frameLocator('.rw-preview-root > div:not([inert]) iframe.html-reader').locator('body').evaluate(() => window.scrollY)).toBeGreaterThan(200);
});

for (const input of ['click', 'tap', 'keyboard'] as const) test(`first outline ${input} highlights the requested heading and subsequent preview scrolling tracks the visible chapter`, async ({ page }) => {
  await page.evaluate(text => window.productTest.update('other', text), markdown('Fresh'));
  await open(page, 'other'); await page.evaluate(() => window.productTest.command('view-outline')); const chapter = heading(page, 'Chapter 12');
  if (input === 'keyboard') { await chapter.focus(); await page.keyboard.press('Enter'); }
  else if (input === 'tap') await chapter.tap(); else await chapter.click();
  await settle(page);
  await expect(chapter).toHaveAttribute('aria-current', 'location');
  await expect(page.locator('.floating-outline-list [aria-current]')).toHaveCount(1);
  const preview = page.locator('.qf-md-preview'); await preview.hover(); await page.mouse.wheel(0, -20000);
  await expect.poll(() => preview.evaluate(node => node.scrollTop)).toBe(0);
  await expect(heading(page, 'Chapter 0')).toHaveAttribute('aria-current', 'location');
});

for (const id of ['other', 'html']) test(`first ${id} navigation to the final heading highlights it even when the document bottom clamps scrolling`, async ({ page }) => {
  await page.evaluate(id => window.productTest.update(id, id === 'html'
    ? '<h1>Start</h1>' + '<p>Paragraph.</p>'.repeat(70) + '<h2>Last heading</h2><p>End.</p>'
    : '# Start\n\n' + 'Paragraph.\n\n'.repeat(70) + '## Last heading\n\nEnd.'), id);
  await open(page, id); await page.evaluate(() => window.productTest.command('view-outline'));
  const last = heading(page, 'Last heading'); await last.click(); await settle(page);
  await expect(last).toHaveAttribute('aria-current', 'location');
});

test('revealing source after preview navigation keeps the chapter and both directions of split scrolling work', async ({ page }) => {
  await page.evaluate(text => window.productTest.update('other', text), markdown('Fresh'));
  await open(page, 'other'); await page.evaluate(() => window.productTest.command('view-outline')); const chapter = heading(page, 'Chapter 12');
  await chapter.click(); await page.getByRole('button', { name: '双栏', exact: true }).click(); await settle(page);
  await expect(chapter).toHaveAttribute('aria-current', 'location');
  const source = page.locator('.rw-source .cm-scroller');
  expect(await source.evaluate(node => node.scrollTop)).toBeGreaterThan(100);
  await source.hover(); await page.mouse.wheel(0, -20000);
  await expect.poll(() => source.evaluate(node => node.scrollTop)).toBe(0); await settle(page);
  await expect(heading(page, 'Chapter 0')).toHaveAttribute('aria-current', 'location');
  const preview = page.locator('.qf-md-preview'); expect(await preview.evaluate(node => node.scrollTop)).toBeLessThanOrEqual(1);
  await preview.hover(); await page.mouse.wheel(0, 800); await settle(page);
  await expect.poll(() => source.evaluate(node => node.scrollTop)).toBeGreaterThan(100);
});

test('existing list entries keep their reading positions; removed and newly re-added documents start from the top', async ({ page }) => {
  await page.evaluate(text => window.productTest.update('other', text), markdown('Fresh'));
  await scrollOldDocument(page); const oldTop = await page.locator('.qf-md-preview').evaluate(node => node.scrollTop);
  await open(page, 'other'); await page.evaluate(() => window.productTest.app().activate('md')); await settle(page);
  await expect.poll(() => page.locator('.qf-md-preview').evaluate((node, top) => Math.abs(node.scrollTop - top), oldTop)).toBeLessThan(40);
  await page.evaluate(() => window.productTest.app().close('md')); await open(page, 'md'); await settle(page);
  expect(await page.locator('.qf-md-preview').evaluate(node => node.scrollTop)).toBe(0);
});

test('synchronized single panes follow the same Markdown chapter on first and repeated switches', async ({ page }) => {
  await page.evaluate(text => window.productTest.update('other', text), markdown('Fresh'));
  await open(page, 'other'); await settle(page);
  await expect(page.locator('button[data-label="同步滚动"]')).toHaveCount(0);
  const source = page.getByRole('button', { name: '源文', exact: true });
  const preview = page.getByRole('button', { name: '预览', exact: true });
  // Match the reading inset used by outline navigation and split scrolling.
  const headingOffset = (chapter: number, scroll = false) => page.getByRole('heading', { name: `Chapter ${chapter}`, exact: true }).evaluate((node, scroll) => {
    const pane = node.closest('.qf-md-preview')!;
    const offset = node.getBoundingClientRect().top - pane.getBoundingClientRect().top - parseFloat(getComputedStyle(pane).paddingTop);
    if (scroll) pane.scrollTop += offset;
    return offset;
  }, scroll);
  const line = (chapter: number) => markdown('Fresh').split('\n').indexOf(`## Chapter ${chapter}`);
  const topLine = () => page.evaluate(() => {
    const viewport = window.productTest.app().editing!.workspace.editor.sourceViewport;
    return viewport.yToLine(viewport.geometry().scrollTop);
  });
  await headingOffset(12, true);
  await source.click(); await settle(page);
  expect(await topLine()).toBeCloseTo(line(12), 0);

  await page.evaluate(target => {
    const viewport = window.productTest.app().editing!.workspace.editor.sourceViewport;
    viewport.scrollTo(viewport.lineToY(target));
  }, line(18));
  await preview.click(); await settle(page);
  expect(Math.abs(await headingOffset(18))).toBeLessThan(4);

  await headingOffset(6, true);
  await source.click(); await settle(page);
  expect(await topLine()).toBeCloseTo(line(6), 0);
});

test('hiding source with synchronization disabled preserves its independent logical reading position', async ({ page }) => {
  await page.evaluate(text => window.productTest.update('other', text), markdown('Fresh'));
  await open(page, 'other'); await page.getByRole('button', { name: '双栏', exact: true }).click();
  await page.evaluate(() => window.productTest.command('view-outline'));
  await heading(page, 'Chapter 12').click(); await settle(page);
  await page.evaluate(() => window.productTest.command('view-sync'));
  expect(await page.evaluate(() => window.productTest.app().editing!.workspace.captureView())).toMatchObject({ syncEnabled: false });
  await expect(page.locator('.rw-preview-status')).toBeHidden(); await settle(page);
  const sourceLine = await page.evaluate(() => {
    const viewport = window.productTest.app().editing!.workspace.editor.sourceViewport;
    return viewport.yToLine(viewport.geometry().scrollTop);
  });
  expect(sourceLine).toBeGreaterThan(20);
  await page.getByRole('button', { name: '预览', exact: true }).click();
  const preview = page.locator('.qf-md-preview'); await preview.hover(); await page.mouse.wheel(0, -20000); await settle(page);
  const saved = await page.evaluate(() => window.productTest.app().editing!.capture());
  expect(saved && 'sourceLine' in saved ? saved.sourceLine + saved.sourceLineRatio : null).toBeCloseTo(sourceLine, 0);
});
