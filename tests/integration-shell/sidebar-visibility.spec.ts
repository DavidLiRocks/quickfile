import { expect, test, type Page } from '@playwright/test';
import type {} from './fixture';

async function open(page: Page, ...ids: string[]) {
  await page.evaluate(ids => window.shellTest.open(ids), ids);
  await expect(page.locator('.load-status')).toBeHidden();
  await expect(page.locator('.document-error')).toBeHidden();
}

async function restart(page: Page) {
  await page.evaluate(() => window.shellTest.restart());
  await expect(page.locator('.load-status')).toBeHidden();
}

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/integration-shell/fixture.html');
  await page.waitForFunction(() => !!window.shellTest);
  await page.evaluate(() => window.shellTest.update('other', 'No headings here.'));
});

test('the first distinct pair reveals the list once and each sidebar keeps its own preference', async ({ page }) => {
  const list = page.locator('.sidebar'), outline = page.locator('.outline-panel');
  const toggle = page.getByRole('button', { name: 'Document outline', exact: true });
  await expect(list).toBeHidden();
  await expect(outline).toBeHidden();
  await open(page, 'other', 'other');
  await expect(list).toBeHidden();
  await expect(outline).toBeHidden();
  await restart(page);
  await open(page, 'md');
  await expect(list).toBeVisible();
  await expect(outline).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await page.locator('.sidebar-toggle').click();
  await page.evaluate(() => window.shellTest.app().activate('other'));
  await expect(outline).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await restart(page);
  await open(page, 'html');
  await expect(list).toBeHidden();
  await expect(outline).toBeVisible();
  await toggle.click();
  await restart(page);
  await open(page, 'md');
  await expect(outline).toBeHidden();
  await toggle.click();
  await open(page, 'other');
  await expect(outline.locator('.outline-empty')).toBeVisible();
  await restart(page);
  await expect(outline.locator('.outline-empty')).toBeVisible();
  await expect(list).toBeHidden();
});

test('an early manual collapse survives a batch while the outline follows committed content', async ({ page }) => {
  const list = page.locator('.sidebar'), outline = page.locator('.outline-panel');
  await page.locator('.sidebar-toggle').click();
  await expect(list).toBeVisible();
  await page.locator('.sidebar-toggle').click();
  await restart(page);
  await open(page, 'md', 'other');
  await expect(list).toBeHidden();
  await expect(outline).toBeHidden();
  await page.evaluate(() => {
    window.shellTest.update('other', '# New heading');
    return window.shellTest.app().reload();
  });
  await expect(outline).toBeVisible();
  await page.locator('.outline-separator').press('ArrowLeft');
  await page.evaluate(() => {
    window.shellTest.update('other', 'No headings left.');
    return window.shellTest.app().reload();
  });
  await expect(outline).toBeHidden();
});

test('dismissing a narrow overlay leaves automatic outline selection enabled for the next file', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 560 });
  await open(page, 'other', 'md');
  await expect(page.locator('.app-shell')).toHaveClass(/outline-overlay/);
  await page.locator('.document-title').click();
  await expect(page.locator('.outline-panel')).toBeHidden();
  await open(page, 'html');
  await expect(page.locator('.outline-panel')).toBeVisible();
});
