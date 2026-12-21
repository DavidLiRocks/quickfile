import { expect, test as base } from '@playwright/test';

const test = base.extend<{ mode: 'writable' | 'preview' | 'standalone' }>({ mode: 'writable' });

test.beforeEach(async ({ page, mode }) => {
  const query = mode === 'standalone' ? '?readonly&standalone&system' : mode === 'preview' ? '?readonly' : '';
  await page.goto(`/tests/integration-shell/associations-fixture.html${query}`);
  if (mode === 'standalone') return;
  const opener = page.getByRole('button', { name: 'Open Settings' });
  await opener.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tab', { name: 'General' })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'File associations' })).toBeFocused();
});

test.describe('standalone Settings window', () => {
  test.use({ mode: 'standalone', locale: 'zh-CN', viewport: { width: 760, height: 560 } });

  test('Chinese preview controls are clickable without changing system HTML mode', async ({ page }) => {
    await expect(page.getByRole('tabpanel', { name: '文件关联' })).toBeVisible();
    await expect(page.getByText(/只读预览.*不会保存/)).toBeVisible();
    const markdown = page.getByRole('combobox', { name: /Finder 默认应用 .md/ });
    await markdown.click({ trial: true });
    await markdown.selectOption('quickfile');
    await expect(page.getByRole('button', { name: /^应用更改 .md/ })).toBeDisabled();
    const html = page.getByRole('combobox', { name: '.htm · .html' });
    const add = page.getByRole('button', { name: '添加文件夹…' });
    await expect(add).toHaveCount(0);
    await html.click({ trial: true });
    await html.selectOption('quickfile');
    await expect(html).toHaveAccessibleDescription(/只读预览.*当前设置：系统默认.*网页链接/);
    await expect(page.getByRole('button', { name: /^应用更改 .htm/ })).toBeDisabled();
    await expect(add).toBeVisible();
    await expect(add).toBeDisabled();
    await expect(add).toHaveAccessibleDescription(/只读预览/);
    await add.dispatchEvent('click');
    await expect(markdown).toHaveValue('');
    await html.selectOption('system');
    await expect(add).toHaveCount(0);
    await html.selectOption('quickfile');
    await page.getByRole('button', { name: '刷新' }).click();
    await expect(html).toHaveValue('system');
    await expect(add).toHaveCount(0);
    expect(await page.evaluate(() => window.associationFixture.htmlWrites())).toBe(0);
  });
});

test('the Settings dialog and file binding controls follow the app theme', async ({ page }) => {
  const dialog = page.getByRole('dialog');
  const tab = dialog.getByRole('tab', { name: 'File associations' });
  const select = dialog.getByRole('combobox', { name: 'Finder default .md · .markdown' });
  await expect(select).toBeEnabled();
  await select.selectOption('quickfile');
  const apply = dialog.getByRole('button', { name: /^Apply/ });

  for (const theme of ['light', 'dark']) {
    const colors = await page.evaluate(theme => {
      document.documentElement.dataset.theme = theme;
      const swatch = document.createElement('span');
      document.querySelector('.qf-settings')!.append(swatch);
      const color = (token: string) => {
        swatch.style.color = `var(--${token})`;
        return getComputedStyle(swatch).color;
      };
      const tokens = { surface: color('settings-canvas'), active: color('settings-selected'), accent: color('accent') };
      swatch.remove();
      return tokens;
    }, theme);
    await expect(dialog).toHaveCSS('background-color', colors.surface);
    await expect(tab).toHaveCSS('background-color', colors.active);
    await expect(tab.locator('.qf-icon')).toHaveCSS('color', 'rgb(255, 255, 255)');
    await expect(tab.locator('.qf-settings-badge')).not.toHaveCSS('background-image', 'none');
    await expect(select).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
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

test('HTML uses System and QuickFile folder rules without issuing a shared type change', async ({ page }) => {
  const html = page.getByRole('listitem', { name: '.htm · .html' });
  const select = html.getByRole('combobox', { name: '.htm · .html' });
  await expect(select.getByRole('option')).toHaveText(['System', 'QuickFile']);
  await expect(select).toHaveValue('system');
  const add = html.getByRole('button', { name: 'Add Folder…' });
  await expect(add).toHaveCount(0);

  await select.selectOption('quickfile');
  await add.click();
  await expect(html.getByText('/example/Reports', { exact: true })).toBeVisible();
  await expect(html.getByText('Scanning folders… 2 HTML files confirmed.')).toBeVisible();
  await expect(html.getByText(/web links still use your default browser/i)).toBeVisible();
  await select.selectOption('system');
  await expect(add).toHaveCount(0);
  await select.selectOption('quickfile');
  await html.getByRole('button', { name: 'Remove Folder /example/Reports' }).click();
  await expect(html.getByText('/example/Reports', { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => window.associationFixture.requests())).toEqual([]);
});

test('HTML polling distinguishes a stopped watcher from a slow scan and retries without changing rules', async ({ page }) => {
  const html = page.getByRole('listitem', { name: '.htm · .html' });
  await html.getByRole('combobox').selectOption('quickfile');
  await html.getByRole('button', { name: 'Add Folder…' }).click();
  await expect(html.getByText(/Scanning folders/)).toBeVisible();
  await page.evaluate(() => window.associationFixture.reportHtml({ service: 'unavailable', confirmed: 0 }));
  await expect(html.getByText('The background watcher is unavailable.')).toBeVisible();
  await expect(html.getByText(/Scanning folders|0 HTML files use/)).toHaveCount(0);
  const retry = html.getByRole('button', { name: 'Retry' });
  expect(await page.evaluate(() => window.associationFixture.htmlRetries())).toBe(0);
  await retry.click();
  await expect(html.getByText('Scanning folders… 0 HTML files confirmed.')).toBeVisible();
  await page.evaluate(() => window.associationFixture.reportHtml({ service: 'unavailable', processing: false, confirmed: 13 }));
  await expect(html.getByText('13 HTML files use QuickFile.')).toBeVisible();
  await expect(retry).toBeEnabled();
  await page.evaluate(() => window.associationFixture.reportHtml({ service: 'requiresApproval' }));
  await expect(html.getByRole('button', { name: 'Open Login Items & Extensions' })).toBeVisible();
  await expect(retry).toHaveCount(0);
  await page.evaluate(() => window.associationFixture.reportHtml({ service: 'enabled' }));
  await expect(html.getByText('13 HTML files use QuickFile.')).toBeVisible();
  await expect(html.getByRole('button', { name: 'Open Login Items & Extensions' })).toHaveCount(0);
  expect(await page.evaluate(() => window.associationFixture.htmlWrites())).toBe(2);
  expect(await page.evaluate(() => window.associationFixture.htmlRetries())).toBe(1);
  expect(await page.evaluate(() => window.associationFixture.requests())).toEqual([]);
});

test('retrying an interrupted HTML restore keeps System selected', async ({ page }) => {
  const html = page.getByRole('listitem', { name: '.htm · .html' });
  const select = html.getByRole('combobox');
  await select.selectOption('quickfile');
  await html.getByRole('button', { name: 'Add Folder…' }).click();
  await select.selectOption('system');
  await page.evaluate(() => window.associationFixture.reportHtml({ service: 'unavailable' }));
  await page.getByRole('button', { name: 'Refresh' }).click();
  await html.getByRole('button', { name: 'Retry' }).click();
  await expect(html.getByText('Restoring previous HTML file associations…')).toBeVisible();
  await page.evaluate(() => window.associationFixture.reportHtml({ processing: false, confirmed: 0 }));
  await expect(html.getByText(/Restoring/)).toHaveCount(0);
  await expect(select).toHaveValue('system');
  await expect(html.getByRole('button', { name: 'Add Folder…' })).toHaveCount(0);
  expect(await page.evaluate(() => window.associationFixture.htmlWrites())).toBe(3);
  expect(await page.evaluate(() => window.associationFixture.htmlRetries())).toBe(1);
});

test('file bindings show only QuickFile candidates and types already bound to QuickFile', async ({ page }) => {
  const rows = page.getByRole('listitem');
  // YAML has eligible third-party apps only, and plain text and filenames cannot be bound.
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toHaveAccessibleName('.md · .markdown');
  await expect(rows.nth(1)).toHaveAccessibleName('.pdf');
  await expect(rows.nth(2)).toHaveAccessibleName('.htm · .html');
  await expect(rows.nth(3)).toHaveAccessibleName('.json');
  const existing = rows.nth(3).getByRole('combobox');
  await expect(existing.locator('option:checked')).toHaveText('QuickFile');
  await expect(existing).toBeEnabled();
});

test.describe('read-only macOS builds', () => {
  test.use({ mode: 'preview' });

  test('show Finder defaults and existing HTML rules with a single installation notice', async ({ page }) => {
    const panel = page.getByRole('tabpanel');
    await expect(panel.locator('.qf-association-type')).toHaveText(['.md · .markdown', '.pdf', '.htm · .html', '.json']);
    await expect(panel.locator('option:checked')).toHaveText([
      'Fixture Editor', 'Fixture Editor', 'QuickFile', 'QuickFile · /Applications/QuickFile.app',
    ]);
    await expect(panel.getByText(/Read-only preview.*won’t be saved.*installed release/)).toBeVisible();
    await expect(panel.getByText('13 HTML files use QuickFile.')).toBeVisible();
    await expect(panel.locator('select:enabled')).toHaveCount(4);
    await expect(panel.getByRole('button', { name: 'Add Folder…' })).toBeDisabled();
    await expect(panel.getByRole('button', { name: 'Remove Folder /example/Reports' })).toBeDisabled();
    await expect(panel.getByRole('button', { name: 'Refresh' })).toBeEnabled();
    expect(await page.evaluate(() => window.associationFixture.requests())).toEqual([]);
  });

  test('preview a Finder default and its scope without submitting a change', async ({ page }) => {
    const markdown = page.getByRole('listitem', { name: '.md · .markdown' });
    const select = markdown.getByRole('combobox');
    const apply = markdown.getByRole('button', { name: /^Apply/ });
    await expect(select).toHaveAccessibleDescription(/Read-only preview/);
    await expect(select.getByRole('option')).toHaveText(['Fixture Editor', 'QuickFile', 'Fixture Alternate']);
    await expect(apply).toHaveCount(0);
    await select.selectOption('quickfile');
    await expect(select).toBeFocused();
    await expect(select).toHaveValue('quickfile');
    await expect(select).toHaveAccessibleDescription(/Read-only preview.*Current setting: Fixture Editor.*\.mdown/);
    await expect(apply).toBeDisabled();
    await expect(apply).toHaveAccessibleDescription(/Read-only preview/);
    await apply.dispatchEvent('click');
    await select.selectOption('alternate');
    await expect(apply).toBeDisabled();
    await select.selectOption('');
    await expect(apply).toHaveCount(0);
    await select.selectOption('quickfile');
    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect(select.locator('option:checked')).toHaveText('Fixture Editor');
    await expect(apply).toHaveCount(0);
    expect(await page.evaluate(() => window.associationFixture.requests())).toEqual([]);
  });

  test('HTML mode changes are local previews and reopening restores the saved rules', async ({ page }) => {
    const html = page.getByRole('listitem', { name: '.htm · .html' });
    const select = html.getByRole('combobox');
    await expect(select).toHaveAccessibleDescription(/Read-only preview/);
    await select.selectOption('system');
    await expect(select).toHaveValue('system');
    await expect(select).toHaveAccessibleDescription(/Read-only preview.*Current setting: QuickFile/);
    await expect(html.getByRole('button', { name: /^Apply/ })).toBeDisabled();
    await page.getByRole('tab', { name: 'General' }).click();
    await page.getByRole('tab', { name: 'File associations' }).click();
    await expect(select).toHaveValue('quickfile');
    await expect(html.getByText('/example/Reports')).toBeVisible();
    await expect(html.getByRole('button', { name: /^Apply/ })).toHaveCount(0);
    expect(await page.evaluate(() => window.associationFixture.htmlWrites())).toBe(0);
    expect(await page.evaluate(() => window.associationFixture.requests())).toEqual([]);
  });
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
  await expect(markdown.getByText('macOS hasn’t confirmed the change yet', { exact: false })).toBeVisible();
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
  await page.getByRole('tab', { name: 'File associations' }).click();
  await expect(select.locator('option:checked')).toHaveText('Fixture Editor');
  const tab = page.getByRole('tab', { name: 'File associations' });
  await expect(tab).toBeFocused();
  await page.evaluate(() => window.associationFixture.releaseChoices());
  await expect(select).toBeEnabled();
  await expect(tab).toBeFocused();
});
