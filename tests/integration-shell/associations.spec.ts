import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/integration-shell/associations-fixture.html');
  const opener = page.getByRole('button', { name: 'Open Settings' });
  await opener.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tab', { name: 'General' })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'File Associations' })).toBeFocused();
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
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Open Settings' })).toBeFocused();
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


test('an observed target stays locked until macOS confirms the original request', async ({ page }) => {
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
  await expect(markdown).toContainText('remain paused until macOS confirms the original request.');
  await expect(markdown.getByRole('button', { name: /^Choose application/ })).toHaveCount(0);
  await page.evaluate(() => window.associationFixture.complete('confirmed'));
  await expect(markdown.getByRole('button', { name: /^Choose application/ })).toBeEnabled();
});


test('the disappeared app result lets the user choose another application', async ({ page }) => {
  const markdown = page.getByRole('listitem', { name: '.md · .markdown' });
  await markdown.getByRole('button', { name: /^Choose application/ }).click();
  await markdown.getByRole('combobox').selectOption('quickfile');
  await markdown.getByRole('button', { name: /^Apply/ }).click();
  await page.evaluate(() => {
    window.associationFixture.release();
    window.associationFixture.complete('targetUnavailable');
  });
  await expect(markdown).toContainText('The selected application is no longer available for this type.');
  await markdown.getByRole('button', { name: /^Choose application/ }).click();
  await expect(markdown.getByRole('combobox')).toBeVisible();
});

test('an authoritative catalog clears waiting when the completion receipt is absent', async ({ page }) => {
  const markdown = page.getByRole('listitem', { name: '.md · .markdown' });
  await markdown.getByRole('button', { name: /^Choose application/ }).click();
  await markdown.getByRole('combobox').selectOption('quickfile');
  await markdown.getByRole('button', { name: /^Apply/ }).click();
  await expect(markdown.getByText('Waiting for macOS confirmation…')).toBeVisible();

  await page.evaluate(() => {
    window.associationFixture.complete('confirmed');
    window.associationFixture.external();
    window.associationFixture.release();
  });
  await expect(markdown).toContainText('Fixture Alternate');
  await expect(markdown.getByText('Waiting for macOS confirmation…')).toHaveCount(0);
  await expect(markdown.getByRole('button', { name: /^Choose application/ })).toBeEnabled();
});

test('delayed candidates keep focus on the Settings tab after Shift+Tab', async ({ page }) => {
  await page.evaluate(() => window.associationFixture.holdChoices());
  const markdown = page.getByRole('listitem', { name: '.md · .markdown' });
  await markdown.getByRole('button', { name: /^Choose application/ }).click();
  await expect(markdown.getByRole('button', { name: 'Close application choices' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  const tab = page.getByRole('tab', { name: 'File Associations' });
  await expect(tab).toBeFocused();
  await page.evaluate(() => window.associationFixture.releaseChoices());
  await expect(markdown.getByRole('combobox')).toBeVisible();
  await expect(tab).toBeFocused();
});
