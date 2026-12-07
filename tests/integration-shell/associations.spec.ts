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

test('the Settings dialog and file binding controls follow the app theme', async ({ page }) => {
  const dialog = page.getByRole('dialog');
  const tab = dialog.getByRole('tab', { name: 'File Associations' });
  const select = dialog.getByRole('combobox', { name: 'Finder default .md · .markdown' });
  await expect(select).toBeEnabled();
  await select.selectOption('quickfile');
  const apply = dialog.getByRole('button', { name: /^Apply/ });

  for (const theme of ['light', 'dark']) {
    const colors = await page.evaluate(theme => {
      document.documentElement.dataset.theme = theme;
      const swatch = document.createElement('span');
      document.body.append(swatch);
      const color = (token: string) => {
        swatch.style.color = `var(--${token})`;
        return getComputedStyle(swatch).color;
      };
      const tokens = { surface: color('surface'), sidebar: color('sidebar'), active: color('active'), accent: color('accent') };
      swatch.remove();
      return tokens;
    }, theme);
    await expect(dialog).toHaveCSS('background-color', colors.surface);
    await expect(tab).toHaveCSS('background-color', colors.active);
    await expect(select).toHaveCSS('background-color', colors.sidebar);
    await expect(apply).toHaveCSS('color', colors.accent);
  }
});

test('inline dropdown displays the current app and shows scope only for a change', async ({ page }) => {
  const markdown = page.getByRole('listitem', { name: '.md · .markdown' });
  const select = markdown.getByRole('combobox', { name: 'Finder default .md · .markdown' });
  await expect(select).toBeEnabled();
  await expect(select.locator('option:checked')).toHaveText('Fixture Editor');
  await expect(markdown.getByText('Markdown', { exact: true })).toHaveCount(0);
  await expect(markdown.getByText('Applies to all files', { exact: false })).toHaveCount(0);
  await expect(markdown.getByRole('button', { name: /^Apply/ })).toHaveCount(0);

  await select.focus();
  await select.selectOption('quickfile');
  await expect(select).toBeFocused();
  await expect(markdown.getByRole('button', { name: /^Apply/ })).toBeEnabled();
  await expect(select).toHaveAccessibleDescription(/all files.*\.mdown/);
  await select.selectOption({ label: 'Fixture Editor' });
  await expect(markdown.getByRole('button', { name: /^Apply/ })).toHaveCount(0);
  expect(await page.evaluate(() => window.associationFixture.requests())).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Open Settings' })).toBeFocused();
});

test('HTML shows the current application and explains why the browser default is protected', async ({ page }) => {
  const html = page.getByRole('listitem', { name: '.htm · .html' });
  const select = html.getByRole('combobox');
  await expect(select.locator('option:checked')).toHaveText('Fixture Editor');
  await expect(select).toBeDisabled();
  await expect(select).toHaveAccessibleDescription(/also changes the default web browser/);
  await expect(html.getByRole('button', { name: /^Apply/ })).toHaveCount(0);
  const bind = html.getByRole('button', { name: 'Set QuickFile for One HTML File…' });
  await bind.click();
  await expect(bind).toBeDisabled();
  await page.evaluate(() => window.associationFixture.completeHtmlBinding(false));
  await expect(bind).toBeEnabled();
  await bind.click();
  await page.evaluate(() => window.associationFixture.completeHtmlBinding(true));
  await expect(html.getByText('QuickFile is the default app for the selected file.')).toBeVisible();
  await expect(select.locator('option:checked')).toHaveText('Fixture Editor');
  expect(await page.evaluate(() => window.associationFixture.requests())).toEqual([]);
});

test('file bindings show the QuickFile candidates, current bindings and protected HTML type', async ({ page }) => {
  const rows = page.getByRole('listitem');
  // YAML has eligible third-party apps only, and plain text and filenames cannot be bound.
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toHaveAccessibleName('.md · .markdown');
  await expect(rows.nth(1)).toHaveAccessibleName('.htm · .html');
  await expect(rows.nth(2)).toHaveAccessibleName('.json');
  const existing = rows.nth(2).getByRole('combobox');
  await expect(existing.locator('option:checked')).toHaveText('QuickFile');
  await expect(existing).toBeEnabled();
});

test('Markdown comes first and the refresh icon reloads file types', async ({ page }) => {
  await expect(page.getByRole('listitem').first()).toHaveAccessibleName('.md · .markdown');
  const refresh = page.getByRole('button', { name: 'Refresh' });
  await expect(refresh.locator('svg')).toBeVisible();
  await expect(refresh).toHaveText('');
  const reads = await page.evaluate(() => window.associationFixture.reads());
  await refresh.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => window.associationFixture.reads())).toBeGreaterThan(reads);
});

test('one row waits and reconciles a completion received before the setter reply', async ({ page }) => {
  const markdown = page.getByRole('listitem', { name: '.md · .markdown' });
  const select = markdown.getByRole('combobox');
  await expect(select).toBeEnabled();
  await select.selectOption('quickfile');
  await markdown.getByRole('button', { name: /^Apply/ }).click();
  await expect(markdown.getByText('Waiting for macOS confirmation…')).toBeVisible();
  await expect(markdown.getByRole('button')).toHaveCount(0);
  await expect(markdown.locator('option:checked')).toHaveText('Fixture Editor');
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
  await expect(markdown.locator('option:checked')).toHaveText('QuickFile');
  await page.evaluate(() => window.associationFixture.external());
  await expect(markdown.locator('option:checked')).toHaveText('Fixture Alternate');
  await expect(markdown).not.toContainText('macOS confirmed');
});

test('window activation discards an outdated choice without submitting', async ({ page }) => {
  const markdown = page.getByRole('listitem', { name: '.md · .markdown' });
  const select = markdown.getByRole('combobox');
  await select.focus();
  await select.selectOption('quickfile');
  await page.evaluate(() => window.associationFixture.external());
  await expect(select.locator('option:checked')).toHaveText('Fixture Alternate');
  await expect(select).toBeFocused();
  await expect(markdown.getByRole('button', { name: /^Apply/ })).toHaveCount(0);
  expect(await page.evaluate(() => window.associationFixture.requests())).toEqual([]);
});


test('an observed target stays locked until macOS confirms the original request', async ({ page }) => {
  const markdown = page.getByRole('listitem', { name: '.md · .markdown' });
  const select = markdown.getByRole('combobox');
  await expect(select).toBeEnabled();
  await select.selectOption('quickfile');
  await markdown.getByRole('button', { name: /^Apply/ }).click();
  await page.evaluate(() => {
    window.associationFixture.release();
    window.associationFixture.complete('unconfirmed');
  });
  await expect(markdown).toContainText('Changes for this type are paused.');
  await expect(markdown.getByRole('combobox')).toBeDisabled();
  await page.evaluate(() => window.associationFixture.complete('observed'));
  await expect(markdown).toContainText('remain paused until macOS confirms the original request.');
  await expect(markdown.getByRole('combobox')).toBeDisabled();
  await page.evaluate(() => window.associationFixture.complete('confirmed'));
  await expect(markdown.getByRole('combobox')).toBeEnabled();
});


test('the disappeared app result lets the user choose another application', async ({ page }) => {
  const markdown = page.getByRole('listitem', { name: '.md · .markdown' });
  const select = markdown.getByRole('combobox');
  await expect(select).toBeEnabled();
  await select.selectOption('quickfile');
  await markdown.getByRole('button', { name: /^Apply/ }).click();
  await page.evaluate(() => {
    window.associationFixture.release();
    window.associationFixture.complete('targetUnavailable');
  });
  await expect(markdown).toContainText('The selected application is no longer available for this type.');
  await expect(markdown.getByRole('combobox')).toBeEnabled();
});

test('an authoritative catalog clears waiting when the completion receipt is absent', async ({ page }) => {
  const markdown = page.getByRole('listitem', { name: '.md · .markdown' });
  const select = markdown.getByRole('combobox');
  await expect(select).toBeEnabled();
  await select.selectOption('quickfile');
  await markdown.getByRole('button', { name: /^Apply/ }).click();
  await expect(markdown.getByText('Waiting for macOS confirmation…')).toBeVisible();

  await page.evaluate(() => {
    window.associationFixture.complete('confirmed');
    window.associationFixture.external();
    window.associationFixture.release();
  });
  await expect(markdown.locator('option:checked')).toHaveText('Fixture Alternate');
  await expect(markdown.getByText('Waiting for macOS confirmation…')).toHaveCount(0);
  await expect(markdown.getByRole('combobox')).toBeEnabled();
});

test('delayed candidates show the current app and leave navigation focus alone', async ({ page }) => {
  const markdown = page.getByRole('listitem', { name: '.md · .markdown' });
  const select = markdown.getByRole('combobox');
  await expect(select).toBeEnabled();
  await page.getByRole('tab', { name: 'General' }).click();
  await page.evaluate(() => window.associationFixture.holdChoices());
  await page.getByRole('tab', { name: 'File Associations' }).click();
  await expect(select.locator('option:checked')).toHaveText('Fixture Editor');
  const tab = page.getByRole('tab', { name: 'File Associations' });
  await expect(tab).toBeFocused();
  await page.evaluate(() => window.associationFixture.releaseChoices());
  await expect(select).toBeEnabled();
  await expect(tab).toBeFocused();
});
