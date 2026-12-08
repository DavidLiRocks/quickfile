import { expect, test } from '@playwright/test';
import type {} from './fixture';
import { generatedDocument } from './recent-generated-native';

test('the sidebar opens the recent panel separately from Open files and Cmd+O', async ({ page }) => {
  await page.goto('/tests/integration-shell/fixture.html?recent-generated=unconfigured');
  await page.waitForFunction(() => !!window.shellTest);

  const fileActions = page.locator('.open-slot');
  const open = fileActions.getByRole('button', { name: 'Open files', exact: true });
  const openRecent = fileActions.getByRole('button', { name: 'Open Recently Generated Files', exact: true });
  await expect(open).toBeVisible();
  await expect(openRecent).toHaveText('Open Recently Generated Files');
  await expect(openRecent).toBeVisible();
  await expect(fileActions.getByRole('button', { name: 'Open by path…', exact: true })).toHaveCount(0);
  const [openBounds, recentBounds] = await Promise.all([open.boundingBox(), openRecent.boundingBox()]);
  expect(recentBounds!.y).toBeGreaterThanOrEqual(openBounds!.y + openBounds!.height);

  await openRecent.click();
  const recent = page.getByRole('dialog', { name: 'Recently generated' });
  await expect(recent).toBeVisible();
  expect(await page.evaluate(() => window.shellTest.counts().pickerCalls)).toBe(0);
  await recent.getByRole('button', { name: 'Add folder…' }).click();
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

test('Shift+Cmd+O and the native command manage monitored folders and open a report', async ({ page }) => {
  await page.goto('/tests/integration-shell/fixture.html?recent-generated=unconfigured');
  await page.waitForFunction(() => !!window.shellTest);
  const dialog = page.getByRole('dialog', { name: 'Recently generated' });

  await page.keyboard.press('Meta+Shift+o');
  await expect(dialog).toBeVisible();
  expect(await page.evaluate(() => window.shellTest.counts().pickerCalls)).toBe(0);
  const addFolder = dialog.getByRole('button', { name: 'Add folder…' });
  const outputFolder = dialog.getByText('/fixtures/ai-output', { exact: true });
  const downloadsFolder = dialog.getByText('/fixtures/downloads', { exact: true });
  const report = dialog.getByRole('button', { name: /report\.md/ });
  const notes = dialog.getByRole('button', { name: /notes\.md/ });
  await addFolder.click();
  await expect(outputFolder).toBeVisible();
  await addFolder.click();
  await expect(outputFolder).toBeVisible();
  await expect(downloadsFolder).toBeVisible();
  await expect(report).toBeVisible();
  await expect(notes).toBeVisible();

  await page.keyboard.press('Meta+w');
  await expect(dialog).toBeHidden();
  await page.evaluate(() => window.shellTest.command('recent-generated'));
  await expect(outputFolder).toBeVisible();
  await expect(downloadsFolder).toBeVisible();

  await dialog.getByRole('button', { name: /^Remove folder .*\/fixtures\/downloads/ }).click();
  await expect(downloadsFolder).toBeHidden();
  await expect(notes).toBeHidden();
  await expect(outputFolder).toBeVisible();
  await report.click();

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
  await expect(dialog.getByText('Could not list recent files. Refresh and try again.')).toBeVisible();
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

for (const [format, path] of [
  ['absolute path', generatedDocument.displayPath],
  ['file URL', `file://${generatedDocument.displayPath}`],
]) {
  test(`Open by path in the recent panel reports a missing file and accepts a valid ${format}`, async ({ page }) => {
    await page.goto('/tests/integration-shell/fixture.html?recent-generated=unconfigured');
    const openRecent = page.getByRole('button', { name: 'Open Recently Generated Files', exact: true });
    await openRecent.click();
    const dialog = page.getByRole('dialog', { name: 'Recently generated' });
    const input = dialog.getByRole('textbox', { name: 'File path or file URL' });
    const submit = dialog.getByRole('button', { name: 'Open file', exact: true });
    await expect(dialog.getByRole('button', { name: 'Open by path…', exact: true })).toHaveCount(0);
    await expect(input).toBeVisible();
    await expect(input).toBeFocused();
    await input.press('Escape');
    await expect(dialog).toBeHidden();

    const missing = '/fixtures/ai-output/missing.md';
    await openRecent.click();
    await input.fill(missing);
    await submit.click();
    await expect(dialog.getByRole('alert')).toHaveText('The file was moved or is missing. Choose it again.');
    await expect(input).toHaveValue(missing);
    await expect(page.locator('.doc-row')).toHaveCount(0);
    await expect(dialog).toBeVisible();

    await input.fill(path);
    if (format === 'absolute path') await input.press('Enter');
    else await submit.click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('.doc-row')).toContainText('report.md');
    await expect(page.getByRole('heading', { name: 'Generated report', exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.shellTest.saved().activeDocumentId)).toBe(generatedDocument.id);
    expect(await page.evaluate(() => window.shellTest.counts().pickerCalls)).toBe(0);
  });
}
