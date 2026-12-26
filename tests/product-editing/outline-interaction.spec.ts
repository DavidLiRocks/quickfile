import { test, expect, type Page } from '@playwright/test';
import type {} from './fixture';

test.use({ hasTouch: true });
const errors = new WeakMap<Page, Error[]>();
test.beforeEach(async ({ page }) => { const list: Error[] = []; errors.set(page, list); page.on('pageerror', error => list.push(error)); });
test.afterEach(async ({ page }) => { expect(errors.get(page)).toEqual([]); });

async function openGuide(page: Page, chapters = 9, documentTitle = false) {
  await page.goto('/tests/product-editing/fixture.html');
  await page.waitForFunction(() => !!window.productTest);
  await page.evaluate(async ({ count, documentTitle }) => {
    const guide = (documentTitle ? '<title>Guide</title>' : '') + '<style>h6{margin-bottom:300px}</style><h1>Guide</h1>' +
      Array.from({ length: count }, (_, i) => `<h3>Chapter ${i + 1}</h3>` +
        Array.from({ length: 4 }, (_, n) => `<h4>Section ${i + 1}.${n + 1}</h4><h6>Example</h6><h6>Details</h6>`).join('')).join('');
    window.productTest.update('html', guide);
    await window.productTest.open(['html']);
  }, { count: chapters, documentTitle });
  await page.locator('.html-outline-toggle').click();
  const panel = page.locator('.floating-outline-panel');
  const levels = page.getByRole('button', { name: '显示层级' });
  const menu = page.getByRole('menu', { name: '显示层级' });
  const selectLevel = async (level: number | 'auto') => {
    await levels.click();
    await menu.getByRole('menuitem', { name: level === 'auto' ? '自动' : `到第 ${level} 级` }).click();
    await expect(menu).toBeHidden();
  };
  const title = (name: string) => panel.getByRole('button', { name, exact: true });
  const rows = panel.locator('.outline-item');
  await expect(title(documentTitle ? 'Chapter 1' : 'Guide')).toHaveAttribute('aria-current', 'location');
  return { panel, levels, menu, selectLevel, title, rows };
}

test('HTML outline keeps the original dashes and fits disclosure between the dash and title', async ({ page }) => {
  const { rows } = await openGuide(page);
  const layout = await rows.evaluateAll(items => items.map(item => {
    const row = item.getBoundingClientRect(), dash = getComputedStyle(item, '::before');
    const fold = item.nextElementSibling!, button = fold.getBoundingClientRect();
    const text = document.createRange();
    text.selectNodeContents(item);
    return {
      top: row.top, height: row.height, dashX: row.left + parseFloat(dash.left),
      width: parseFloat(dash.width), thickness: parseFloat(dash.height), opacity: dash.opacity,
      textX: text.getBoundingClientRect().left,
      arrow: button.width ? { left: button.left, right: button.right, size: fold.querySelector('svg')!.getBoundingClientRect().width } : null,
    };
  }));
  expect(layout[0]).toMatchObject({ width: 14, opacity: '1' });
  expect(layout[1]).toMatchObject({ width: 10, opacity: '0.7' });
  expect(layout[0].arrow).toBeNull();
  expect(layout[1].arrow).not.toBeNull();
  expect(layout[1].textX - layout[0].textX).toBe(13);
  for (const [index, row] of layout.entries()) {
    expect(row).toMatchObject({ top: layout[0].top + index * 24, height: 24, dashX: layout[0].dashX, thickness: 2 });
    if (row.arrow) {
      expect(row.arrow.left).toBeGreaterThanOrEqual(row.dashX + 14);
      expect(row.arrow.right).toBeLessThanOrEqual(row.textX);
      expect(row.arrow.size).toBeLessThan(15);
    }
  }
});

test('HTML excludes the document title and shows only the level picker in the outline', async ({ page }) => {
  const { rows, title, levels, panel, menu, selectLevel } = await openGuide(page, 9, true);
  await expect(title('Guide')).toHaveCount(0);
  await expect(rows).toHaveCount(45);
  await expect(panel.locator('.outline-fold:visible')).toHaveCount(36);
  await expect(page.locator('.floating-outline-pin')).toHaveCount(0);
  const box = (await levels.boundingBox())!, column = (await panel.boundingBox())!;
  expect(box.x + box.width).toBeCloseTo(column.x + column.width - 4);
  expect((await rows.first().boundingBox())!.y).toBe(box.y);
  await expect(rows.first()).toHaveCSS('padding-inline-end', '26px');
  await levels.press('ArrowDown');
  await expect(menu.getByRole('menuitem')).toHaveText(['自动', '到第 1 级', '到第 2 级', '到第 3 级']);
  await expect(menu.getByRole('menuitem', { name: '自动' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(levels).toBeFocused();
  await selectLevel(1);
  await expect(rows).toHaveCount(9);
  await expect(panel.locator('.outline-fold:visible')).toHaveCount(9);
  await selectLevel(3);
  await expect(rows).toHaveCount(117);
  await expect(panel.locator('.outline-fold:visible')).toHaveCount(0);
  const toggle = page.locator('.rw-toolbar .html-outline-toggle');
  await toggle.click();
  await expect(panel).toBeHidden();
  await toggle.click();
  await expect(rows).toHaveCount(117);
  await expect(page.locator('.floating-outline-pin')).toHaveCount(0);
});

test('HTML outline separates disclosure, level selection and single-click navigation', async ({ page }) => {
  const { panel, levels, menu, selectLevel, title, rows } = await openGuide(page);
  const frame = page.locator('.html-reader');
  const box = await frame.boundingBox();
  await expect(rows).toHaveCount(10);
  await levels.click();
  await expect(menu.getByRole('menuitem')).toHaveText(['自动', '到第 1 级', '到第 2 级', '到第 3 级', '到第 4 级']);
  await panel.getByRole('button', { name: /展开.*Chapter 2/ }).tap();
  await expect(menu).toBeHidden();
  await expect(rows).toHaveCount(14);
  await title('Section 2.1').press('ArrowRight');
  await expect(rows).toHaveCount(16);
  await title('Section 2.1').press('ArrowRight');
  await expect(title('Example')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(title('Section 2.1')).toBeFocused();
  expect(await frame.boundingBox()).toEqual(box);
  expect(await page.evaluate(() => window.productTest.counts().navigations)).toEqual([]);
  await title('Details').press('Enter');
  await expect(title('Details')).toHaveAttribute('aria-current', 'location');
  const scroll = () => page.frameLocator('.html-reader').locator('body').evaluate(() => scrollY);
  await expect.poll(scroll).toBeGreaterThan(1000);
  const before = await scroll();
  await panel.getByRole('button', { name: /收起.*Chapter 2/ }).click();
  await expect(title('Chapter 2')).toHaveAccessibleDescription('当前阅读位置在此章节内');
  await expect(panel.locator('[aria-current]')).toHaveCount(0);
  await selectLevel(4);
  await expect(rows).toHaveCount(118);
  await selectLevel(1);
  await expect(rows).toHaveCount(1);
  await selectLevel('auto');
  await expect(rows).toHaveCount(16);
  await expect(title('Details')).toHaveAttribute('aria-current', 'location');
  expect(await scroll()).toBe(before);
  await title('Chapter 8').click();
  await expect(title('Chapter 8')).toHaveAttribute('aria-current', 'location');
  await expect(rows).toHaveCount(16);
  expect(await page.evaluate(() => window.productTest.counts().navigations)).toHaveLength(2);
});

test('HTML scrolling keeps branches stable; manual folds survive closing and switching files', async ({ page }) => {
  const { panel, rows, levels, title } = await openGuide(page);
  const body = page.frameLocator('.html-reader').locator('body');
  await body.evaluate(node => node.querySelectorAll('h6')[10].scrollIntoView());
  await expect(title('Chapter 2')).toHaveAccessibleDescription('当前阅读位置在此章节内');
  await expect(rows).toHaveCount(10);
  const trigger = page.locator('.html-outline-toggle');
  await trigger.click();
  await trigger.click();
  await expect(rows).toHaveCount(16);
  await expect(title('Example')).toHaveAttribute('aria-current', 'location');
  const visible = () => rows.evaluateAll(items => items.map(item => [item.textContent, item.getBoundingClientRect().top]));
  const before = await visible();
  await body.evaluate(node => node.querySelectorAll('h6')[50].scrollIntoView());
  await expect(title('Chapter 7')).toHaveAccessibleDescription('当前阅读位置在此章节内');
  expect(await visible()).toEqual(before);
  await body.evaluate(node => node.querySelectorAll('h6')[10].scrollIntoView());
  await expect(title('Example')).toHaveAttribute('aria-current', 'location');
  expect(await visible()).toEqual(before);
  await panel.getByRole('button', { name: /收起.*Chapter 2/ }).click();
  await page.evaluate(() => window.productTest.open(['md']));
  await expect(levels).toHaveCount(0);
  await page.evaluate(() => window.productTest.app().activate('html'));
  await expect(levels).toBeVisible();
  await expect(rows).toHaveCount(10);
  await expect(panel.getByRole('button', { name: /展开.*Chapter 2/ })).toHaveAttribute('aria-expanded', 'false');
});

test('short HTML outlines stay open in narrow Split view and flat lists have no level picker', async ({ page }) => {
  await page.setViewportSize({ width: 620, height: 560 });
  const { levels, rows, panel, selectLevel, title } = await openGuide(page, 1);
  await page.getByRole('button', { name: '双栏', exact: true }).click();
  await expect(rows).toHaveCount(14);
  await expect(page.locator('.rw-outline-slot .html-outline-toggle + .outline-levels')).toBeVisible();
  await expect(page.locator('.floating-outline-pin')).toHaveCount(0);
  await expect(rows.first()).not.toHaveClass(/beside-controls/);
  expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await expect(panel.locator('.outline-fold:visible')).toHaveCount(0);
  await title('Chapter 1').press('ArrowLeft');
  await expect(title('Guide')).toBeFocused();
  await expect(rows).toHaveCount(14);
  await selectLevel(2);
  await expect(rows).toHaveCount(2);
  await expect(panel.locator('.outline-fold:visible')).toHaveCount(1);
  await page.evaluate(() => {
    window.productTest.update('html', '<h3>Repeated heading</h3>'.repeat(50));
    return window.productTest.command('reload');
  });
  await expect(rows).toHaveCount(50);
  await expect(levels).toBeHidden();
  await expect(panel.locator('.outline-fold:visible')).toHaveCount(0);
});

const destination = (page: Page) => page.locator('.floating-outline-list').getByRole('button', { name: 'Destination', exact: true });
async function start(page: Page) {
  await page.goto('/tests/product-editing/fixture.html'); await page.waitForFunction(() => !!window.productTest);
  await page.evaluate(async () => {
    const text = '# Root\n\n' + 'A reading paragraph.\n\n'.repeat(80) + '## Destination\n\nTarget body.\n\n### Detail\n\nEnd.\n';
    window.productTest.update('md', text); await window.productTest.open(['md']);
  });
  await page.locator('.floating-outline-rail').hover();
  await page.locator('.floating-outline-pin').click();
  await expect(destination(page)).toBeVisible(); await expect(page.locator('.qf-md-preview')).toContainText('Target body.');
}

for (const input of ['mouse', 'touch'] as const) test(`outline ${input} activates once when a state refresh occurs during the first interaction`, async ({ page }) => {
  await start(page); const target = destination(page), original = await target.elementHandle();
  await target.evaluate(node => node.addEventListener('pointerdown', () => {
    queueMicrotask(() => { const app = window.productTest.app(); app.shell.render(app.getSnapshot()); });
  }, { once: true }));
  if (input === 'touch') await target.tap(); else await target.click();
  expect(await page.evaluate(() => window.productTest.counts().navigations.length)).toBe(1);
  expect(await target.evaluate((node, original) => node === original, original)).toBe(true);
  await expect.poll(() => page.locator('.qf-md-preview').evaluate(node => node.scrollTop)).toBeGreaterThan(150);
});

test('outline retains the pressed button when equivalent outline data is republished before release', async ({ page }) => {
  await start(page); const target = destination(page), original = await target.elementHandle();
  await target.hover(); await page.mouse.down();
  await page.evaluate(() => window.productTest.app().shell.setOutline(window.productTest.outline()));
  await page.mouse.up();
  expect(await page.evaluate(() => window.productTest.counts().navigations.length)).toBe(1);
  expect(await target.evaluate((node, original) => node === original, original)).toBe(true);
});

test('a stable outline button uses the newest label and target after an update while pressed', async ({ page }) => {
  await start(page); const target = destination(page), original = await target.elementHandle();
  const expected = await page.evaluate(() => window.productTest.outline()[0].target);
  await target.hover(); await page.mouse.down();
  await page.evaluate(() => {
    const items = window.productTest.outline(), root = items[0];
    window.productTest.app().shell.setOutline([{ ...root, children: root.children.map(child => ({ ...child, label: 'Updated destination', target: root.target })) }]);
  });
  await page.mouse.up();
  expect(await page.evaluate(() => window.productTest.counts().navigations)).toEqual([expected]);
  const updated = page.getByRole('button', { name: 'Updated destination', exact: true });
  expect(await updated.evaluate((node, original) => node === original, original)).toBe(true);
});

test('outline pin taps survive refreshes and keyboard Enter activates a heading only once', async ({ page }) => {
  await start(page); const pin = page.locator('.floating-outline-pin');
  await pin.evaluate(node => node.addEventListener('pointerdown', () => {
    queueMicrotask(() => { const app = window.productTest.app(); app.shell.render(app.getSnapshot()); });
  }, { once: true }));
  await pin.tap(); await expect(destination(page)).toHaveCount(0);
  await expect(page.locator('.floating-outline-rail')).toBeVisible();
  expect(await page.evaluate(() => window.productTest.counts().navigations)).toEqual([]);
  await page.locator('.floating-outline-rail').press('Enter');
  await expect(destination(page)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('.floating-outline-list').getByRole('button', { name: 'Detail', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(destination(page)).toBeFocused(); await page.keyboard.press('Enter');
  expect(await page.evaluate(() => window.productTest.counts().navigations.length)).toBe(1);
});

test('an outline button from a previous document cannot navigate the new document', async ({ page }) => {
  await start(page); const removed = await destination(page).elementHandle();
  await page.evaluate(() => { const shell = window.productTest.app().shell, outline = window.productTest.outline(); shell.setOutline([]); shell.setOutline(outline); });
  await removed!.evaluate(node => (node as HTMLButtonElement).click());
  expect(await page.evaluate(() => window.productTest.counts().navigations)).toEqual([]);
  const old = await destination(page).elementHandle();
  await page.evaluate(() => window.productTest.open(['other']));
  await expect(page.locator('.floating-outline-list').getByRole('button', { name: 'Other', exact: true })).toBeVisible();
  await old!.evaluate(node => (node as HTMLButtonElement).click());
  expect(await page.evaluate(() => window.productTest.counts().navigations)).toEqual([]);
});
