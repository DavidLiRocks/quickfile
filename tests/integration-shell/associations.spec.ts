import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/integration-shell/associations-fixture.html');
});

test('keyboard chooser exposes shared scope and keeps broad types read-only', async ({ page }) => {
  const html = page.getByRole('listitem', { name: '.htm · .html' });
  await expect(html.getByText('Applies to all files', { exact: false })).toContainText('.shtml');
  const plain = page.getByRole('listitem', { name: '.text · .txt' });
  await expect(plain).toContainText('Control-click');
  await expect(plain.getByRole('button')).toHaveCount(0);

  const choose = html.getByRole('button', { name: /^Choose application/ });
  await choose.focus();
  await page.keyboard.press('Enter');
  const select = html.getByRole('combobox', { name: 'Application .htm · .html' });
  await expect(select).toBeFocused();
  await expect(html.getByRole('button', { name: /^Apply/ })).toBeDisabled();
  await expect(select.locator('option[value="editor"]')).toBeDisabled();
  await select.selectOption('quickfile');
  await expect(html.getByRole('button', { name: /^Apply/ })).toBeEnabled();
  await expect(select).toHaveAccessibleDescription(/all files.*\.shtml/);
  await html.getByRole('button', { name: 'Close application choices' }).click();
  await expect(choose).toBeFocused();
  expect(await page.evaluate(() => window.associationFixture.requests())).toEqual([]);
});

test('one row waits and reconciles a completion received before the setter reply', async ({ page }) => {
  const markdown = page.getByRole('listitem', { name: '.md · .markdown' });
  await markdown.getByRole('button', { name: /^Choose application/ }).click();
  await markdown.getByRole('combobox').selectOption('quickfile');
  await markdown.getByRole('button', { name: /^Apply/ }).click();
  await expect(markdown.getByText('Waiting for macOS confirmation…')).toBeVisible();
  await expect(markdown.getByRole('button')).toHaveCount(0);
  const requests = await page.evaluate(() => window.associationFixture.requests());
  expect(requests).toEqual([expect.objectContaining({ rowId: 'net.daringfireball.markdown', catalogRevision: '1',
    expectedHandler: 'editor', handlerId: 'quickfile' })]);

  await page.evaluate(() => window.associationFixture.complete('pending'));
  await expect(markdown.getByText('macOS has yet to confirm', { exact: false })).toBeVisible();
  await page.evaluate(() => {
    window.associationFixture.complete('confirmed');
    window.associationFixture.release();
  });
  await expect(markdown.getByText('macOS confirmed the new default.')).toBeVisible();
  await expect(markdown).toContainText('This QuickFile installation');
  await page.evaluate(() => window.associationFixture.external());
  await expect(markdown).toContainText('Fixture Alternate');
  await expect(markdown).not.toContainText('macOS confirmed');
});

test('window activation discards an outdated choice without submitting', async ({ page }) => {
  const markdown = page.getByRole('listitem', { name: '.md · .markdown' });
  await markdown.getByRole('button', { name: /^Choose application/ }).click();
  const select = markdown.getByRole('combobox');
  await expect(select).toBeFocused();
  await select.selectOption('quickfile');
  await page.evaluate(() => window.associationFixture.external());
  await expect(select).toHaveCount(0);
  await expect(markdown.getByRole('button', { name: /^Choose application/ })).toBeFocused();
  expect(await page.evaluate(() => window.associationFixture.requests())).toEqual([]);
});


test('an unresolved readback blocks a follow-up until Finder reports the target', async ({ page }) => {
  const markdown = page.getByRole('listitem', { name: '.md · .markdown' });
  await markdown.getByRole('button', { name: /^Choose application/ }).click();
  await markdown.getByRole('combobox').selectOption('quickfile');
  await markdown.getByRole('button', { name: /^Apply/ }).click();
  await page.evaluate(() => {
    window.associationFixture.release();
    window.associationFixture.complete('unconfirmed');
  });
  await expect(markdown).toContainText('Changes for this type are paused.');
  await expect(markdown.getByRole('button', { name: /^Choose application/ })).toHaveCount(0);
  await page.evaluate(() => window.associationFixture.complete('observed'));
  await expect(markdown).toContainText('The original confirmation was unavailable.');
  await expect(markdown.getByRole('button', { name: /^Choose application/ })).toBeEnabled();
});
