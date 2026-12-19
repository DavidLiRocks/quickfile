import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type {} from './fixture';

const sample = readFileSync(new URL('../markdown/typography.md', import.meta.url), 'utf8');

async function openMarkdown(page: Page) {
  await page.goto('/tests/product-editing/fixture.html?macos-titlebar');
  await page.waitForFunction(() => !!window.productTest);
  await page.evaluate(text => {
    window.productTest.update('md', text);
    return window.productTest.open(['md']);
  }, sample);
  const article = page.locator('.qf-md-preview-content');
  await expect(article.locator('h1')).toBeVisible();
  return article;
}

async function expectCodeAndTableSizes(article: Locator) {
  await expect(article.locator('p code').first()).toHaveCSS('font-size', '14.5px');
  await expect(article.locator('li code').first()).toHaveCSS('font-size', '14.5px');
  await expect(article.locator('h5 code')).toHaveCSS('font-size', '14px');
  await expect(article.locator('pre > code.language-ts')).toHaveCSS('font-size', '14px');
  for (const cell of ['th', 'td']) {
    await expect(article.locator(cell).first()).toHaveCSS('font-size', '15px');
    await expect(article.locator(`${cell} code`).first()).toHaveCSS('font-size', '14px');
  }
}

test('headings group with the next block and nested lists keep their own rhythm', async ({ page }) => {
  const article = await openMarkdown(page);
  const gaps = await article.evaluate(root => {
    const gapBefore = (selector: string) => {
      const node = root.querySelector(selector)!;
      return node.getBoundingClientRect().top - node.previousElementSibling!.getBoundingClientRect().bottom;
    };
    return {
      first: root.querySelector('h1')!.getBoundingClientRect().top - root.getBoundingClientRect().top,
      section: gapBefore('h2'), paragraph: gapBefore('h2 + p'), subsection: gapBefore('h3 + p'),
      adjacent: gapBefore('h3 + h4'), items: gapBefore('li + li'),
      nested: getComputedStyle(root.querySelector('li > ul')!).marginTop,
    };
  });
  expect(gaps).toEqual({ first: 0, section: 36, paragraph: 10, subsection: 6, adjacent: 16, items: 4, nested: '4px' });
  await expect(article.locator('li input:disabled')).toHaveCount(3);
  await expect(article.locator('blockquote a')).toHaveCSS('text-decoration-line', 'underline');
  await expect(article.locator('.qf-md-math-display .katex')).toBeVisible();
  await expect(article.locator('th').nth(1)).toHaveCSS('text-align', 'center');
  await expect(article.locator('tbody tr:first-child td:last-child')).toHaveCSS('text-align', 'right');
});

test('light and dark previews share readable code, tables and stable geometry', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1180, height: 960 });
  await page.emulateMedia({ colorScheme: 'light' });
  const article = await openMarkdown(page);
  await expectCodeAndTableSizes(article);
  const block = article.locator('pre > code').first();
  await expect(block).toHaveCSS('white-space', 'pre');
  await expect(block).toHaveCSS('padding-left', '0px');
  const fills = () => article.evaluate(root => ['p code', 'pre'].map(s => getComputedStyle(root.querySelector(s)!).backgroundColor));
  const light = await fills();
  const first = await article.locator('h2').first().boundingBox();
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    await expect(article.locator('th').first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await page.screenshot({ path: testInfo.outputPath(`reading-${colorScheme}.png`) });
    expect(await article.locator('h2').first().boundingBox()).toEqual(first);
  }
  (await fills()).forEach((fill, index) => expect(fill).not.toBe(light[index]));
  const diagram = article.locator('.qf-md-diagram');
  await diagram.scrollIntoViewIfNeeded();
  await expect(diagram).toHaveAttribute('data-diagram-state', 'ready', { timeout: 15000 });
  await page.screenshot({ path: testInfo.outputPath('reading-blocks.png') });
});

test('split view scales headings but keeps prose at 16px and overflow local', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 800 });
  const article = await openMarkdown(page);
  await expect(article.locator('h1.qf-md-document-title')).toHaveCSS('font-size', '44px');
  await expect(article.locator('h1.qf-md-document-title')).toHaveCSS('font-weight', '400');
  await page.getByRole('button', { name: '双栏', exact: true }).click();
  await page.locator('.rw-separator').press('End');
  await expect(article.locator('h1.qf-md-document-title')).toHaveCSS('font-size', '36px');
  await expect(article.locator('p').first()).toHaveCSS('font-size', '16px');
  await expectCodeAndTableSizes(article);
  await expect(page.locator('.rw-source .cm-content')).toBeEditable();
  const overflow = await article.evaluate(root => {
    const overflows = (node: Element) => node.scrollWidth > node.clientWidth;
    return { preview: overflows(root.parentElement!), table: overflows(root.querySelector('table')!),
      code: overflows(root.querySelector('pre:has(.language-json)')!) };
  });
  expect(overflow).toEqual({ preview: false, table: true, code: true });
});
