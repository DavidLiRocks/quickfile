import { expect, test, type Page } from '@playwright/test';
import type {} from './fixture';

async function openLarge(page: Page, size: number) {
  await page.goto(`/tests/product-editing/fixture.html?locale=en&large-html=${size}`);
  await page.waitForFunction(() => !!window.productTest);
  await page.evaluate(() => window.productTest.open(['html']));
  await expect(page.locator('.html-pages pre')).toContainText('page 1 <script>');
  await expect(page.locator('.html-pages script, .cm-content, iframe.html-reader')).toHaveCount(0);
  await expect(page.locator('.rw-modes')).toBeHidden();
  expect(await page.evaluate(() => window.productTest.counts().resourcesOpened)).toBe(0);
}

test('document zoom affects only paged source and survives page navigation', async ({ page }) => {
  await openLarge(page, 201 * 1024 * 1024);
  const source = page.locator('.html-pages pre'), header = page.locator('.html-pages header');
  await source.focus();
  await page.keyboard.press('Meta+=');
  await expect(source).toHaveCSS('font-size', '16.25px');
  await expect(header).toHaveCSS('font-size', '13px');
  await page.getByRole('button', { name: 'Next Page' }).click();
  await expect(source).toContainText('page 2 ');
  await expect(source).toHaveCSS('font-size', '16.25px');
  await page.locator('.rw-zoom').click();
  await expect(page.locator('.rw-zoom')).toBeHidden();
  await expect(source).toHaveCSS('font-size', '13px');
});

test('200 MiB starts as inert source and only loads a read-only preview on request', async ({ page }) => {
  await openLarge(page, 200 * 1024 * 1024);
  await page.getByRole('button', { name: 'Load full preview' }).click();
  await expect(page.frameLocator('iframe.html-reader').locator('h1')).toHaveText('HTML document');
  await page.getByRole('button', { name: 'Split view' }).click();
  await expect(page.locator('.cm-content')).toHaveAttribute('contenteditable', 'false');
});

test('above 200 MiB only individual pages are reachable, with no preview or edit controls', async ({ page }) => {
  await openLarge(page, 200 * 1024 * 1024 + 1);
  await expect(page.getByRole('button', { name: 'Load full preview' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Next Page' }).click();
  await expect(page.locator('.html-pages pre')).toContainText('page 2 ');
  await page.getByRole('spinbutton').fill('3201');
  await page.getByRole('button', { name: 'Go', exact: true }).click();
  await expect(page.locator('.html-pages pre')).toContainText('page 3201 ');
  await expect(page.getByRole('button', { name: 'Next Page' })).toBeDisabled();
  await page.getByRole('button', { name: 'Previous Page' }).click();
  await expect(page.locator('.html-pages pre')).toContainText('page 3200 ');
  await page.evaluate(() => window.productTest.open(['other']));
  await expect(page.locator('.html-pages')).toHaveCount(0);
  await expect(page.locator('.rw-preview-root')).toContainText('Second document.');
});
