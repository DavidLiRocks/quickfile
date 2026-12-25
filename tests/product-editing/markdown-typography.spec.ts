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

async function expectTaskStyles(article: Locator) {
  const linkColor = await article.locator('blockquote a').evaluate(link => getComputedStyle(link).color);
  const checked = article.locator('li input:checked');
  await expect(checked).toHaveCSS('background-color', linkColor);
  await expect(checked).toHaveCSS('opacity', '1');
  const boxes = await article.locator('li input[type=checkbox]').evaluateAll(inputs =>
    inputs.map(input => {
      const { width, height } = input.getBoundingClientRect();
      return { width, height, radius: getComputedStyle(input).borderRadius };
    }));
  expect(boxes).toEqual([boxes[0], boxes[0], boxes[0]]);
}

test('long paragraphs keep native spacing at script boundaries and preserve line geometry', async ({ page }) => {
  const prefix = 'Long paragraph with spaces. '.repeat(12);
  const safe = [prefix.trim(), '中文。'.repeat(120), '中文 **QuickFile** 2026 内容。 '.repeat(30).trim()];
  const mixed = ['中文QuickFile', 'QuickFile中文', '中文2026', '2中文', '中文**QuickFile**',
    '[QuickFile](#spacing)中文', '全角Ａ', '日本語の文章', '![image](local.png)', '$x + y$'];
  const article = await openMarkdown(page, ['# Spacing', ...safe, ...mixed.map(s => prefix + s), 'short'].join('\n\n'));
  const paragraphs = article.locator(':scope > p');
  await expect(paragraphs).toHaveCount(safe.length + mixed.length + 1);
  const result = await paragraphs.evaluateAll(nodes => nodes.map(node => {
    const marked = node.hasAttribute('data-qf-spaced');
    const style = () => getComputedStyle(node).getPropertyValue('text-autospace');
    const lines = () => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return [...range.getClientRects()].map(r => [r.x, r.y, r.width, r.height]);
    };
    const before = lines(), spacing = style();
    node.removeAttribute('data-qf-spaced');
    return { marked, spacing, native: style(), before, after: lines(), text: node.textContent };
  }));
  expect(result.map(row => row.marked)).toEqual([...safe.map(() => true), ...mixed.map(() => false), false]);
  expect(result.slice(0, 3).map(row => row.text)).toEqual(safe.map(text => text.replaceAll('**', '')));
  for (const row of result) {
    if (row.native) expect(row.spacing).toBe(row.marked ? 'no-autospace' : row.native);
    expect(row.before).toEqual(row.after);
  }
});

test('headings group with the next block and nested lists keep their own rhythm', async ({ page }) => {
  const article = await openMarkdown(page);
  await expect(article.locator('h2').first()).toHaveCSS('font-size', '23px');
  await expect(article.locator('h3').first()).toHaveCSS('font-size', '19px');
  const titleGap = await article.locator('h1.qf-md-document-title').evaluate(node => parseFloat(getComputedStyle(node).marginBottom));
  expect(titleGap).toBeCloseTo(48.6, 1);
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
  await expect(article.locator('blockquote a')).toHaveCSS('text-decoration-line', 'none');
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
  const blockFill = () => pre.evaluate(node => getComputedStyle(node).backgroundColor);
  const light = await blockFill();
  const first = await article.locator('h2').first().boundingBox();
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    await expectTaskStyles(article);
    await expect(article.locator('p code').first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(header).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await page.screenshot({ path: testInfo.outputPath(`reading-${colorScheme}.png`) });
    expect(await article.locator('h2').first().boundingBox()).toEqual(first);
  }
  expect(await blockFill()).not.toBe(light);
  const diagram = article.locator('.qf-md-diagram');
  await diagram.scrollIntoViewIfNeeded();
  await expect(diagram).toHaveAttribute('data-diagram-state', 'ready', { timeout: 15000 });
  await page.screenshot({ path: testInfo.outputPath('reading-blocks.png') });
});

test('links change color on hover without an underline', async ({ page }) => {
  const article = await openMarkdown(page);
  const link = article.locator('blockquote a');
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    const color = await link.evaluate(node => getComputedStyle(node).color);
    await link.hover();
    await expect(link).not.toHaveCSS('color', color);
    await expect(link).toHaveCSS('text-decoration-line', 'none');
    await page.mouse.move(0, 0);
    await expect(link).toHaveCSS('color', color);
  }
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
  expect(overflow).toEqual({ preview: false, table: false, code: true });
});

test('tables stay left aligned and wrap long content to fit the article', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const markdown = [8, 75, 180].map(n => `| ID | Value |\n| --- | --- |\n| 1 | \`${'a'.repeat(n)}\` |`);
  const article = await openMarkdown(page, ['# Tables', ...markdown].join('\n\n'));
  let smallWidth: number | undefined;
  for (const width of [1440, 850, 480]) {
    await page.setViewportSize({ width, height: 900 });
    const sizes = await article.evaluate(root => {
      const body = root.getBoundingClientRect();
      return [...root.querySelectorAll('table')].map(table => {
        const view = table.parentElement!;
        const rect = table.getBoundingClientRect();
        return {
          left: rect.left - body.left,
          width: rect.width,
          viewportWidth: view.clientWidth,
          articleWidth: root.clientWidth,
          overflow: view.scrollWidth > view.clientWidth,
          rowHeight: table.rows[1]!.clientHeight,
          columns: [...table.rows[1]!.cells].map(cell => cell.clientWidth),
        };
      });
    });
    for (const size of sizes) {
      expect(size.left).toBeCloseTo(0, 0);
      expect(size.viewportWidth).toBe(size.articleWidth);
      expect(size.overflow).toBe(false);
    }
    const [small, medium, large] = sizes;
    smallWidth ??= small!.width;
    expect(small!.width).toBeCloseTo(smallWidth, 0);
    expect(small!.width).toBeLessThan(medium!.width);
    expect(small!.columns[1]).toBeGreaterThan(small!.columns[0]!);
    expect(large!.rowHeight).toBeGreaterThan(small!.rowHeight);
    if (width === 480) expect(medium!.rowHeight).toBeGreaterThan(small!.rowHeight);
    await expect(page.locator('.qf-md-preview')).toHaveCSS('overflow-x', 'hidden');
    expect(await article.evaluate(root => root.parentElement!.scrollWidth <= root.parentElement!.clientWidth)).toBe(true);
  }
});

test('horizontal gestures pan only tables too wide to fit after wrapping', async ({ page }) => {
  const row = '| ' + Array.from({ length: 32 }, (_, i) => 'Column ' + i).join(' | ') + ' |';
  const article = await openMarkdown(page, ['# Wide table', '', row, '|' + ' --- |'.repeat(32), row].join('\n'));
  const viewport = article.locator('.qf-md-table-scroll');
  await expect(viewport).toHaveCSS('scrollbar-width', 'none');
  await expect(viewport.locator('td').last()).not.toBeInViewport();
  await viewport.hover();
  await page.mouse.wheel(4000, 0);
  await expect.poll(() => viewport.evaluate(view =>
    view.scrollWidth - view.clientWidth - view.scrollLeft)).toBeLessThanOrEqual(1);
  await expect(viewport.locator('td').last()).toBeInViewport();
  await viewport.hover();
  await page.mouse.wheel(-4000, 0);
  await expect.poll(() => viewport.evaluate(view => view.scrollLeft)).toBe(0);
  await expect(viewport.locator('td').first()).toBeInViewport();
  expect(await article.evaluate(root => root.parentElement!.scrollLeft)).toBe(0);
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
