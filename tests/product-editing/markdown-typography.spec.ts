import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type {} from './fixture';

const sample = readFileSync(new URL('../markdown/typography.md', import.meta.url), 'utf8');

async function openMarkdown(page: Page, markdown = sample) {
  await page.goto('/tests/product-editing/fixture.html?macos-titlebar');
  await page.waitForFunction(() => !!window.productTest);
  await page.evaluate(text => {
    window.productTest.update('md', text);
    return window.productTest.open(['md']);
  }, markdown);
  const article = page.locator('.qf-md-preview-content');
  await expect(article.locator('h1')).toBeVisible();
  return article;
}

async function expectCodeAndTableSizes(article: Locator) {
  await expect(article.locator('p code').first()).toHaveCSS('font-size', '14px');
  await expect(article.locator('li code').first()).toHaveCSS('font-size', '14px');
  await expect(article.locator('h5 code')).toHaveCSS('font-size', '13.6px');
  await expect(article.locator('pre > code.language-ts')).toHaveCSS('font-size', '14px');
  for (const cell of ['th', 'td']) {
    await expect(article.locator(cell).first()).toHaveCSS('font-size', '14px');
    await expect(article.locator(`${cell} code`).first()).toHaveCSS('font-size', '13px');
  }
}

test('headings group with the next block and nested lists keep their own rhythm', async ({ page }) => {
  const article = await openMarkdown(page);
  await expect(article.locator('h2').first()).toHaveCSS('font-size', '23px');
  await expect(article.locator('h3').first()).toHaveCSS('font-size', '19px');
  await expect(article.locator('h1.qf-md-document-title')).toHaveCSS('margin-bottom', '48.6px');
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
  expect(gaps).toEqual({ first: 0, section: 30, paragraph: 10, subsection: 8, adjacent: 16, items: 4, nested: '4px' });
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
  const pre = article.locator('pre').first();
  await expect(pre).toHaveCSS('padding-top', '10px');
  await expect(pre).toHaveCSS('padding-left', '16px');
  await expect(pre).toHaveCSS('border-top-width', '0px');
  const table = article.locator('table').first();
  const viewport = article.locator('.qf-md-table-scroll').first();
  await expect(viewport).toHaveCSS('margin-top', '18px');
  await expect(viewport).toHaveCSS('margin-bottom', '18px');
  const header = table.locator('th').first();
  await expect(header).toHaveCSS('font-weight', '650');
  await expect(header).toHaveCSS('border-top-width', '1px');
  for (const cell of [header, table.locator('td').first()]) {
    await expect(cell).toHaveCSS('border-bottom-width', '1px');
    await expect(cell).toHaveCSS('border-left-width', '0px');
    await expect(cell).toHaveCSS('border-right-width', '0px');
  }
  const block = article.locator('pre > code').first();
  await expect(block).toHaveCSS('white-space', 'pre');
  await expect(block).toHaveCSS('padding-left', '0px');
  const fills = () => article.evaluate(root => ['p code', 'pre'].map(s => getComputedStyle(root.querySelector(s)!).backgroundColor));
  const light = await fills();
  const first = await article.locator('h2').first().boundingBox();
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    await expect(header).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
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
  await expect(article.locator('h1.qf-md-document-title')).toHaveCSS('font-size', '36px');
  await expect(article.locator('h1.qf-md-document-title')).toHaveCSS('font-weight', '400');
  await page.getByRole('button', { name: '双栏', exact: true }).click();
  await page.locator('.rw-separator').press('End');
  await expect(article.locator('h1.qf-md-document-title')).toHaveCSS('font-size', '30px');
  await expect(article.locator('h1.qf-md-document-title')).toHaveCSS('margin-bottom', '40.5px');
  await expect(article.locator('p').first()).toHaveCSS('font-size', '16px');
  await expectCodeAndTableSizes(article);
  await expect(page.locator('.rw-source .cm-content')).toBeEditable();
  const overflow = await article.evaluate(root => {
    const overflows = (node: Element) => node.scrollWidth > node.clientWidth;
    return { preview: overflows(root.parentElement!), table: overflows(root.querySelector('.qf-md-table-scroll')!),
      code: overflows(root.querySelector('pre:has(.language-json)')!) };
  });
  expect(overflow).toEqual({ preview: false, table: true, code: true });
});

test('tables center at 80%, grow with content and scroll locally beyond 125%', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const markdown = [8, 85, 180].map(n => `| ID | Value |\n| --- | --- |\n| 1 | \`${'a'.repeat(n)}\` |`);
  const article = await openMarkdown(page, ['# Tables', ...markdown].join('\n\n'));
  const [small, medium, large] = await article.evaluate(root => {
    const body = root.getBoundingClientRect();
    return [...root.querySelectorAll('table')].map(table => {
      const view = table.parentElement!, rect = table.getBoundingClientRect();
      const visible = view.getBoundingClientRect();
      return {
        width: Math.min(rect.width, visible.width) / body.width,
        center: (rect.width > visible.width ? visible : rect).x + Math.min(rect.width, visible.width) / 2,
        bodyCenter: body.x + body.width / 2,
        overflow: view.scrollWidth > view.clientWidth,
        columns: [...table.rows[1]!.cells].map(cell => cell.clientWidth),
      };
    });
  });
  expect(small!.width).toBeCloseTo(.8, 2);
  expect(small!.columns[1]).toBeGreaterThan(small!.columns[0]!);
  expect(medium!.width).toBeGreaterThan(.8);
  expect(medium!.width).toBeLessThan(1.25);
  expect(large!.width).toBeCloseTo(1.25, 2);
  for (const size of [small!, medium!, large!]) expect(size.center).toBeCloseTo(size.bodyCenter, 0);
  expect([small!.overflow, medium!.overflow, large!.overflow]).toEqual([false, false, true]);
  await page.setViewportSize({ width: 850, height: 900 });
  expect(await article.evaluate(root => root.parentElement!.scrollWidth <= root.parentElement!.clientWidth)).toBe(true);
});

test('wide diagrams scroll inside the narrow column and still fit in the viewer', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 800 });
  const article = await openMarkdown(page);
  await page.getByRole('button', { name: '双栏', exact: true }).click();
  await page.locator('.rw-separator').press('End');
  const diagram = article.locator('.qf-md-diagram');
  await diagram.scrollIntoViewIfNeeded();
  const image = diagram.locator('img');
  await expect(image).toBeVisible({ timeout: 15000 });
  const geometry = await image.evaluate((img: HTMLImageElement) => ({
    scale: img.width / img.naturalWidth,
    scrolls: img.parentElement!.scrollWidth > img.parentElement!.clientWidth,
  }));
  expect(geometry.scale).toBeCloseTo(0.8, 2);
  expect(geometry.scrolls).toBe(true);
  expect(await article.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await diagram.locator('[data-diagram-action="expand"]').click();
  const viewport = page.locator('.qf-diagram-modal-viewport');
  await expect(viewport).toBeVisible();
  expect(await viewport.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(image).toBeVisible();
});
