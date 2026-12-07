import { expect, test } from '@playwright/test';
import type {} from './fixture';

test('Open files lists the selected output folder and opens a generated report', async ({ page }) => {
  await page.goto('/tests/integration-shell/fixture.html?recent-generated=unconfigured');
  const opener = page.locator('.empty-state').getByRole('button', { name: 'Open files' });
  const dialog = page.getByRole('dialog', { name: 'Recently generated' });

  await opener.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Choose folder…' }).click();
  await expect(dialog.getByText('/fixtures/ai-output', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: /report\.md/ }).click();

  await expect(dialog).toBeHidden();
  await expect(page.locator('.doc-row')).toHaveCount(1);
  await expect(page.locator('.doc-row')).toContainText('report.md');
  await expect(page.getByRole('heading', { name: 'Generated report', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.shellTest.recentOpens())).toEqual(['00000000-0000-4000-8000-000000000006']);
  expect(await page.evaluate(() => window.shellTest.counts().pickerCalls)).toBe(0);
});

test('an unavailable recent list preserves the current reader and still offers Browse files', async ({ page }) => {
  await page.goto('/tests/integration-shell/fixture.html?recent-generated=unavailable');
  await page.waitForFunction(() => !!window.shellTest);
  await page.evaluate(() => window.shellTest.open(['other']));
  const activeRow = page.locator('.doc-activate');
  const dialog = page.getByRole('dialog', { name: 'Recently generated' });

  await activeRow.focus();
  await page.keyboard.press('Meta+o');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Could not list recent files. Refresh or choose another folder.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(activeRow).toBeFocused();
  expect(await page.evaluate(() => window.shellTest.snapshot().activeDocumentId)).toBe('other');

  await page.keyboard.press('Meta+o');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Meta+w');
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => window.shellTest.snapshot().activeDocumentId)).toBe('other');

  await page.keyboard.press('Meta+o');
  await dialog.getByRole('button', { name: 'Browse files…' }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.shellTest.counts().pickerCalls)).toBe(1);
  expect(await page.evaluate(() => window.shellTest.snapshot().activeDocumentId)).toBe('other');
});
