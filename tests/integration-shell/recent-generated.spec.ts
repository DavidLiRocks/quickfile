import { expect, test } from '@playwright/test';
import type {} from './fixture';
import { generatedDocument } from './recent-generated-native';

test('Open files and Cmd+O use the native picker with a configured recent folder', async ({ page }) => {
  await page.goto('/tests/integration-shell/fixture.html?recent-generated=unconfigured');
  await page.waitForFunction(() => !!window.shellTest);

  await page.evaluate(() => window.shellTest.command('recent-generated'));
  const recent = page.getByRole('dialog', { name: 'Recently generated' });
  await recent.getByRole('button', { name: 'Choose folder…' }).click();
  await expect(recent.getByText('/fixtures/ai-output', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(recent).toBeHidden();
  for (const [index, container] of ['.empty-state', '.open-slot'].entries()) {
    const opener = page.locator(container).getByRole('button', { name: 'Open files', exact: true });
    await opener.click();
    await expect.poll(() => page.evaluate(() => window.shellTest.counts().pickerCalls)).toBe(index + 1);
    await expect(opener).toBeEnabled();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }

  await page.keyboard.press('Meta+o');
  await expect.poll(() => page.evaluate(() => window.shellTest.counts().pickerCalls)).toBe(3);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('the Recently generated command lists the selected folder and opens a report', async ({ page }) => {
  await page.goto('/tests/integration-shell/fixture.html?recent-generated=unconfigured');
  await page.waitForFunction(() => !!window.shellTest);
  const dialog = page.getByRole('dialog', { name: 'Recently generated' });

  await page.evaluate(() => window.shellTest.command('recent-generated'));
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
  await page.evaluate(() => window.shellTest.command('recent-generated'));
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Could not list recent files. Refresh or choose another folder.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(activeRow).toBeFocused();
  expect(await page.evaluate(() => window.shellTest.snapshot().activeDocumentId)).toBe('other');

  await page.evaluate(() => window.shellTest.command('recent-generated'));
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Meta+w');
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => window.shellTest.snapshot().activeDocumentId)).toBe('other');

  await page.evaluate(() => window.shellTest.command('recent-generated'));
  await dialog.getByRole('button', { name: 'Browse files…' }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.shellTest.counts().pickerCalls)).toBe(1);
  expect(await page.evaluate(() => window.shellTest.snapshot().activeDocumentId)).toBe('other');
});

test('sidebar Open by path reports a missing file and opens Markdown on retry', async ({ page }) => {
  await page.goto('/tests/integration-shell/fixture.html?recent-generated=unconfigured');
  const fileActions = page.locator('.open-slot');
  const openByPath = fileActions.getByRole('button', { name: 'Open by path…' });
  await openByPath.click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  const input = fileActions.getByRole('textbox', { name: 'File path or file URL' });
  const missing = '/fixtures/ai-output/missing.md';
  await expect(input).toBeFocused();
  await input.press('Escape');
  await expect(input).toBeHidden();
  await expect(openByPath).toBeFocused();
  await openByPath.click();
  await input.fill(missing);
  await fileActions.getByRole('button', { name: 'Open file', exact: true }).click();
  await expect(fileActions.getByRole('alert')).toHaveText('The file was moved or is missing. Choose it again.');
  await expect(input).toHaveValue(missing);
  await expect(page.locator('.doc-row')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await input.fill(`file://${generatedDocument.displayPath}`);
  await input.press('Enter');
  await expect(input).toBeHidden();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.doc-row')).toContainText('report.md');
  await expect(page.getByRole('heading', { name: 'Generated report', exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.shellTest.saved().activeDocumentId)).toBe(generatedDocument.id);
  expect(await page.evaluate(() => window.shellTest.counts().pickerCalls)).toBe(0);
});
