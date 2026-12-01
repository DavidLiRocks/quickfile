import { test, expect, type Page } from '@playwright/test';
import type {} from './fixture';
const split = (page: Page) => page.getByRole('button', { name: '源文与预览对照', exact: true });
const preview = (page: Page) => page.getByRole('button', { name: '预览视图', exact: true });
const ratio = (page: Page) => page.evaluate(() => (window.productTest.app().editing!.workspace.captureView() as { splitRatio: number }).splitRatio);
async function open(page: Page, id: string) {
  await page.evaluate(id => window.productTest.open([id]), id);
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().pending), { timeout: 30000 }).toBeNull();
  await expect(preview(page)).toBeEnabled();
}
test.beforeEach(async ({ page }) => { await page.goto('/tests/product-editing/fixture.html'); await page.waitForFunction(() => !!window.productTest); });

test('all editable file types open in preview and split preferences are global across files and application reloads', async ({ page }) => {
  for (const id of ['md', 'plain', 'code', 'html']) {
    await open(page, id); await expect(preview(page)).toHaveAttribute('aria-pressed', 'true'); await expect(page.locator('.rw-source')).toBeHidden();
  }
  await split(page).click(); expect(await ratio(page)).toBe(.5);
  const separator = page.getByRole('separator', { name: '调整源文与预览宽度' });
  await separator.focus(); await page.keyboard.press('ArrowRight'); const remembered = await ratio(page); expect(remembered).toBeCloseTo(.52);
  await open(page, 'md'); await split(page).click(); expect(await ratio(page)).toBe(remembered);
  await preview(page).click(); await split(page).click(); expect(await ratio(page)).toBe(remembered);
  await page.reload(); await page.waitForFunction(() => !!window.productTest); await open(page, 'plain');
  await split(page).click(); expect(await ratio(page)).toBe(remembered);
});

test('source defaults to unwrapped horizontal scrolling and dims only while the preview owns focus', async ({ page }) => {
  await page.evaluate(() => window.productTest.update('md', '# Long line\n\n' + 'word '.repeat(400)));
  await open(page, 'md'); await split(page).click();
  const source = page.locator('.rw-source'); await expect(source.locator('.cm-content')).not.toHaveClass(/cm-lineWrapping/);
  await expect(source).toHaveCSS('opacity', '0.45');
  expect(await source.locator('.cm-scroller').evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
  await source.locator('.cm-content').click(); await expect(source).toHaveCSS('opacity', '1');
  await preview(page).click(); await split(page).click(); await expect(source).toHaveCSS('opacity', '0.45');
  await page.locator('.ff-md-preview').click({ position: { x: 30, y: 50 } }); await expect(source).toHaveCSS('opacity', '0.45');
  await source.locator('.cm-content').click(); await expect(source).toHaveCSS('opacity', '1');
  await open(page, 'html'); await split(page).click();
  await page.frameLocator('.html-reader').locator('body').click(); await expect(source).toHaveCSS('opacity', '0.45');
  await source.locator('.cm-content').click(); await expect(source).toHaveCSS('opacity', '1');
});

test('restored HTML wrap=true cannot re-enable wrapping after switching or reload, and split starts dimmed', async ({ page }) => {
  await page.goto('/tests/product-editing/fixture.html?restore-html-wrap'); await page.waitForFunction(() => !!window.productTest);
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().pending)).toBeNull();
  const source = page.locator('.rw-source'), content = source.locator('.cm-content'), scroller = source.locator('.cm-scroller');
  const assertUnwrapped = async () => {
    await expect(source).toBeVisible(); await expect(content).not.toHaveClass(/cm-lineWrapping/); await expect(content).toHaveCSS('white-space', 'pre');
    expect(await scroller.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
    expect(await page.evaluate(() => window.productTest.app().editing!.workspace.editor.view.state.doc.lines)).toBe(1);
    expect(await page.evaluate(() => window.productTest.app().editing!.workspace.captureView())).toMatchObject({ kind: 'html', wrap: false });
  };
  await assertUnwrapped(); await expect(source).toHaveCSS('opacity', '0.45');
  await expect(page.locator('button[data-label="软换行"]')).toBeHidden();
  await scroller.evaluate(node => { node.scrollLeft = 500; }); expect(await scroller.evaluate(node => node.scrollLeft)).toBeGreaterThan(0);
  await content.click(); await expect(source).toHaveCSS('opacity', '1');
  await page.evaluate(() => window.productTest.app().editing!.workspace.editor.setWrap(true)); await assertUnwrapped();
  await open(page, 'other'); await page.evaluate(() => window.productTest.app().activate('html')); await assertUnwrapped();
  await expect(source).toHaveCSS('opacity', '0.45');
  await page.evaluate(() => window.productTest.app().reload()); await assertUnwrapped();
  expect(await page.evaluate(() => window.productTest.buffer('html').dirty)).toBe(false);
  await source.screenshot({ path: test.info().outputPath('html-source-unwrapped.png') });
});

test('selected sidebar rows reveal actions only on hover and recover the full filename width afterward', async ({ page }) => {
  await open(page, 'md'); const row = page.locator('.doc-row[data-document-id="md"]');
  await row.locator('.doc-activate').click(); await page.mouse.move(1100, 750);
  await expect(row.locator('.doc-actions')).toBeHidden(); const width = await row.locator('.filename-label').evaluate(node => node.clientWidth);
  await row.hover(); await expect(row.locator('.doc-actions')).toBeVisible();
  expect(await row.locator('.filename-label').evaluate(node => node.clientWidth)).toBeLessThan(width);
  await page.mouse.move(1100, 750); await expect(row.locator('.doc-actions')).toBeHidden();
  expect(await row.locator('.filename-label').evaluate(node => node.clientWidth)).toBe(width);
});

test('real Markdown link navigation returns through a chain of source files and preserves the source draft', async ({ page }) => {
  await page.evaluate(() => { window.productTest.update('md', '# Source\n\n[Next](other.md)'); window.productTest.update('other', '# Middle\n\n[Next](plain.txt)'); });
  await open(page, 'md'); await split(page).click(); await page.locator('.rw-source .cm-content').click(); await page.keyboard.press('Meta+End'); await page.keyboard.insertText('\n\nDraft retained');
  await expect(page.locator('.ff-md-preview')).toContainText('Draft retained');
  await page.locator('.ff-md-preview a').click(); await expect.poll(() => page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('other');
  await expect(page.getByRole('button', { name: '返回来源：md.md（Alt+←）', exact: true })).toBeVisible();
  await page.locator('.ff-md-preview a').click(); await expect.poll(() => page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('plain');
  await page.getByRole('button', { name: '返回来源：other.md（Alt+←）', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('other');
  await page.keyboard.press('Alt+ArrowLeft'); await expect.poll(() => page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('md');
  expect(await page.evaluate(() => window.productTest.buffer('md').text)).toContain('Draft retained');
  await expect(page.locator('.link-back')).toBeHidden();
});

test('document issues retain concrete reason, resource, code and operation details', async ({ page }) => {
  await page.evaluate(() => window.productTest.update('html', '<h1>Body</h1><img src="https://example.invalid/image.png">'));
  await open(page, 'html'); await page.getByRole('button', { name: /^文档异常/ }).click();
  const panel = page.getByRole('dialog', { name: '文档异常', exact: true });
  await expect(panel).toContainText('https://example.invalid/image.png'); await expect(panel).toContainText('RESOURCE_REMOTE');
  await expect(panel).toContainText('远程资源不会自动联网加载'); await expect(panel).toContainText('html-reader');
});

test('fullscreen has a floating exit button and restores the same editor and split layout', async ({ page }) => {
  await open(page, 'md'); await split(page).click();
  await page.evaluate(() => { (window as unknown as { experienceEditor: unknown }).experienceEditor = window.productTest.app().editing!.workspace.editor.view; });
  await page.getByRole('button', { name: '全屏预览', exact: true }).click();
  const exit = page.getByRole('button', { name: '退出全屏预览（Esc）', exact: true }); await expect(exit).toBeVisible();
  const box = await exit.boundingBox(); expect(box!.x).toBeGreaterThan(1100); expect(box!.y).toBeLessThan(30);
  await exit.click(); await expect.poll(() => page.evaluate(() => window.productTest.fullscreen().actual)).toBe(false);
  await expect(split(page)).toHaveAttribute('aria-pressed', 'true'); await expect(exit).toBeHidden();
  expect(await page.evaluate(() => (window as unknown as { experienceEditor: unknown }).experienceEditor === window.productTest.app().editing!.workspace.editor.view)).toBe(true);
});

test('HTML reference links offer return and closing the source removes the stale return action', async ({ page }) => {
  await page.evaluate(() => window.productTest.update('html', '<h1>HTML source</h1><a href="other.md">Open reference</a>'));
  await open(page, 'html'); await page.frameLocator('.html-reader').getByRole('link', { name: 'Open reference' }).click();
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('other');
  await page.getByRole('button', { name: '返回来源：html.html（Alt+←）', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('html');
  await page.frameLocator('.html-reader').getByRole('link', { name: 'Open reference' }).click();
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('other');
  await page.evaluate(() => window.productTest.app().close('html')); await expect(page.locator('.link-back')).toBeHidden();
});

test('a failed Markdown diagram exposes its rendering reason in document issue details', async ({ page }) => {
  await page.evaluate(() => window.productTest.update('md', '# Broken diagram\n\n```mermaid\nflowchart LR\nA-->B\nclick A "https://example.invalid"\n```'));
  await open(page, 'md'); await expect(page.locator('.ff-diagram')).toHaveAttribute('data-diagram-state', 'error');
  await page.getByRole('button', { name: /^文档异常/ }).click(); const panel = page.getByRole('dialog', { name: '文档异常', exact: true });
  await expect(panel).toContainText('DIAGRAM_ACTIVE_CONTENT'); await expect(panel).toContainText('不允许的链接');
  await expect(panel).toContainText('源文第'); await panel.screenshot({ path: test.info().outputPath('diagnostic-details.png') });
});
