import { test, expect, type Page } from '@playwright/test';
import type {} from './fixture';

test.use({ hasTouch: true });
const errors = new WeakMap<Page, Error[]>();
test.beforeEach(async ({ page }) => { const list: Error[] = []; errors.set(page, list); page.on('pageerror', error => list.push(error)); });
test.afterEach(async ({ page }) => { expect(errors.get(page)).toEqual([]); });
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
  await page.keyboard.press('ArrowDown');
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
