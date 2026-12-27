import { expect, test } from '@playwright/test';
import type {} from './fixture';

test('empty workspace keeps its actions and shortcuts when changing language', async ({ page }) => {
  await page.goto('/tests/integration-shell/fixture.html?recent-generated=configured');
  await page.waitForFunction(() => !!window.shellTest);
  const home = page.locator('.empty-state');
  const buttons = home.getByRole('button');
  const mac = await page.evaluate(() => navigator.platform.startsWith('Mac'));
  const shortcuts = mac ? ['⌘O', '⇧⌘O', '⌘,'] : ['Ctrl+O', 'Ctrl+Shift+O', 'Ctrl+,'];
  await expect(home.getByRole('heading')).toHaveText('Drag files here to open');
  await expect(home.locator('.empty-mark img')).toHaveCSS('width', '64px');
  await expect(buttons).toHaveCount(3);
  await expect(buttons.nth(0)).toHaveAccessibleName('Open files');
  await expect(buttons.nth(1)).toHaveAccessibleName('Recently generated');
  await expect(buttons.nth(2)).toHaveAccessibleName('Settings');
  await expect(home.locator('kbd')).toHaveText(shortcuts);
  expect(await page.evaluate(() => window.shellTest.recentCalls())).toEqual([]);

  await buttons.nth(1).press('Enter');
  await expect(page.getByRole('dialog', { name: 'Recently generated' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(buttons.nth(1)).toBeFocused();
  await buttons.nth(2).click();
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.evaluate(() => window.shellTest.setLocale('zh-Hans'));
  await expect(home.getByRole('heading')).toHaveText('将文件拖到这里打开');
  await expect(buttons.nth(0)).toHaveAccessibleName('打开文件');
  await expect(buttons.nth(1)).toHaveAccessibleName('最近生成');
  await expect(buttons.nth(2)).toHaveAccessibleName('设置');
  await expect(home.locator('kbd')).toHaveText(shortcuts);
  await expect(home.locator('svg')).toHaveCount(3);
  await buttons.nth(0).click();
  await expect.poll(() => page.evaluate(() => window.shellTest.counts().pickerCalls)).toBe(1);
});

test('the sidebar has no open buttons and menu commands open the intended destination', async ({ page }) => {
  await page.goto('/tests/integration-shell/fixture.html?recent-generated=unconfigured');
  await page.waitForFunction(() => !!window.shellTest);

  await expect(page.locator('.sidebar').getByRole('button', { name: /^(Open Files|Open Recently Generated Files)…?$/i })).toHaveCount(0);
  const emptyOpen = page.locator('.empty-state').getByRole('button', { name: 'Open files', exact: true });
  await expect(emptyOpen).toBeVisible();
  await page.evaluate(() => window.shellTest.command('open'));
  await expect.poll(() => page.evaluate(() => window.shellTest.counts().pickerCalls)).toBe(1);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.evaluate(() => window.shellTest.command('recent-generated'));
  const recent = page.getByRole('dialog', { name: 'Recently generated', exact: true });
  await expect(recent).toBeVisible();
  await expect(recent.getByRole('heading', { name: 'Recently generated', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.shellTest.counts().pickerCalls)).toBe(1);
  await expect(recent.getByText('Add a monitored folder to see newly created files here.', { exact: true })).toBeVisible();
  await expect(recent.getByRole('button', { name: 'Refresh' })).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(recent).toBeHidden();
  await emptyOpen.click();
  await expect.poll(() => page.evaluate(() => window.shellTest.counts().pickerCalls)).toBe(2);
  await page.keyboard.press('Meta+o');
  await expect.poll(() => page.evaluate(() => window.shellTest.counts().pickerCalls)).toBe(3);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('Shift+Cmd+O and the native command show recent files and open a report', async ({ page }) => {
  await page.goto('/tests/integration-shell/fixture.html?recent-generated=configured');
  await page.waitForFunction(() => !!window.shellTest);
  const dialog = page.getByRole('dialog', { name: 'Recently generated', exact: true });

  await page.keyboard.press('Meta+Shift+o');
  await expect(dialog).toBeVisible();
  expect(await page.evaluate(() => window.shellTest.counts().pickerCalls)).toBe(0);
  const report = dialog.getByRole('button', { name: /report\.md/ });
  const notes = dialog.getByRole('button', { name: /notes\.md/ });
  await expect(report).toBeVisible();
  await expect(notes).toBeVisible();
  const rows = dialog.getByRole('list').getByRole('listitem');
  await expect(rows).toHaveText([/^notes\.md/, /^report\.md/]);
  await expect(dialog.getByRole('textbox', { name: 'File path or file URL' })).toBeHidden();
  await expect(dialog.getByRole('button', { name: 'Browse Files…' })).toBeEnabled();
  await expect(dialog.getByText('Monitored folders', { exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: /^(Add Folder|Remove Folder)/ })).toHaveCount(0);
  await expect(dialog.getByRole('list')).toHaveCount(1);

  const scans = () => page.evaluate(() => window.shellTest.recentCalls().filter(command => command === 'list_recent_generated').length);
  const scansBeforeRefresh = await scans();
  await dialog.getByRole('button', { name: 'Refresh' }).click();
  await expect.poll(scans).toBe(scansBeforeRefresh + 1);

  await page.keyboard.press('Meta+w');
  await expect(dialog).toBeHidden();
  await page.evaluate(() => window.shellTest.command('recent-generated'));
  await expect(notes).toBeVisible();
  await report.click();

  await expect(dialog).toBeHidden();
  await expect(page.locator('.doc-row')).toHaveCount(1);
  await expect(page.locator('.doc-row')).toContainText('report.md');
  await expect(page.getByRole('heading', { name: 'Generated report', exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.shellTest.recentOpens())).toEqual(['00000000-0000-4000-8000-000000000006']);
  expect(await page.evaluate(() => window.shellTest.counts().pickerCalls)).toBe(0);
});

test('arrows enter and navigate the recent files list and Enter opens the focused file', async ({ page }) => {
  await page.goto('/tests/integration-shell/fixture.html?recent-generated=configured');
  await page.waitForFunction(() => !!window.shellTest);
  await page.keyboard.press('Meta+Shift+o');
  const dialog = page.getByRole('dialog', { name: 'Recently generated', exact: true });
  const notes = dialog.getByRole('button', { name: /notes\.md/ });
  const report = dialog.getByRole('button', { name: /report\.md/ });
  await expect(notes).toBeEnabled();
  await expect(dialog.getByRole('heading', { name: 'Recently generated' })).toBeFocused();

  await page.keyboard.press('ArrowDown');
  await expect(notes).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(report).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(notes).toBeFocused();

  await dialog.getByRole('button', { name: 'Open by Path…' }).press('Enter');
  const path = dialog.getByRole('textbox', { name: 'File path or file URL' });
  await expect(path).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(path).toBeFocused();
  await page.keyboard.press('Escape');
  await page.keyboard.press('ArrowUp');
  await expect(report).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Generated report', exact: true })).toBeVisible();
});

test('files in Recently generated reflect folders added and removed in Settings', async ({ page }) => {
  await page.goto('/tests/integration-shell/fixture.html?recent-generated=unconfigured');
  await page.waitForFunction(() => !!window.shellTest);
  const settings = page.getByRole('dialog', { name: 'Settings' });
  const tab = settings.getByRole('tab', { name: 'Monitored folders', exact: true });
  const panel = settings.getByRole('tabpanel', { name: 'Monitored folders', exact: true });
  const add = panel.getByRole('button', { name: 'Add Folder…' });
  const outputFolder = panel.getByText('/fixtures/ai-output', { exact: true });
  const downloadsFolder = panel.getByText('/fixtures/downloads', { exact: true });
  const help = panel.getByText('Add folders where you download or save files. You’ll see supported files created recently in those folders.', { exact: true });

  await page.evaluate(() => window.shellTest.command('recent-generated'));
  const recent = page.getByRole('dialog', { name: 'Recently generated', exact: true });
  await recent.getByRole('button', { name: 'Set Up Monitored Folders' }).press('Enter');
  await expect(recent).toBeHidden();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(tab).toBeFocused();
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'Monitored folders', exact: true })).toBeVisible();
  await expect(help).toBeVisible();
  await expect(add).toHaveAttribute('aria-label', 'Add Folder…');
  await expect(add).toHaveAttribute('title', 'Add Folder…');
  await expect(add).toHaveText('');
  await expect(add.locator('svg')).toBeVisible();
  await expect(add).toBeEnabled();
  await add.focus();
  await add.press('Enter');
  await expect(outputFolder).toBeVisible();
  await expect(help).toBeVisible();
  await add.click();
  await expect(downloadsFolder).toBeVisible();
  await expect(help).toBeVisible();
  await add.click();
  await expect.poll(() => page.evaluate(() => window.shellTest.recentCalls().filter(command => command === 'add_recent_generated_directory').length)).toBe(3);
  await expect(outputFolder).toBeVisible();
  await expect(downloadsFolder).toBeVisible();

  expect(await page.evaluate(() => window.shellTest.recentCalls().filter(command => command === 'list_recent_generated'))).toHaveLength(1);
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();
  await page.evaluate(() => window.shellTest.command('recent-generated'));
  await expect(recent.getByRole('button', { name: /notes\.md/ })).toBeVisible();
  await expect(recent.getByRole('button', { name: /report\.md/ })).toBeVisible();
  await expect(recent.getByRole('button', { name: 'Set Up Monitored Folders' })).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(recent).toBeHidden();

  await page.evaluate(() => window.shellTest.command('settings'));
  await tab.click();
  await expect(outputFolder).toBeVisible();
  await expect(downloadsFolder).toBeVisible();
  await expect(help).toBeVisible();
  await panel.getByRole('button', { name: /^Remove Folder .*\/fixtures\/ai-output/ }).click();
  await expect(outputFolder).toBeHidden();
  await expect(downloadsFolder).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();
  await page.evaluate(() => window.shellTest.command('recent-generated'));
  await expect(recent.getByRole('button', { name: /notes\.md/ })).toBeVisible();
  await expect(recent.getByRole('button', { name: /report\.md/ })).toBeHidden();

  await page.keyboard.press('Escape');
  await page.evaluate(() => window.shellTest.command('settings'));
  await tab.click();
  await panel.getByRole('button', { name: /^Remove Folder .*\/fixtures\/downloads/ }).click();
  await expect(downloadsFolder).toBeHidden();
  await expect(help).toBeVisible();
});

test('stale monitored folders show the affected paths and a keyboard route to Settings', async ({ page }) => {
  await page.goto('/tests/integration-shell/fixture.html?recent-generated=stale');
  await page.waitForFunction(() => !!window.shellTest);
  await page.evaluate(() => window.shellTest.command('recent-generated'));
  const dialog = page.getByRole('dialog', { name: 'Recently generated' });
  await expect(dialog.getByText(/Can’t access .*\/fixtures\/ai-output and \/fixtures\/downloads.*Add Folder/)).toBeVisible();
  await expect(dialog.getByRole('list')).toBeHidden();
  await dialog.getByRole('button', { name: 'Set Up Monitored Folders' }).press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('tab', { name: 'Monitored folders' })).toBeFocused();
  await expect(page.getByRole('button', { name: 'Add Folder…' })).toBeEnabled();
});

test('a scan limit explains partial results and keeps listed files usable', async ({ page }) => {
  await page.goto('/tests/integration-shell/fixture.html?recent-generated=limited');
  await page.waitForFunction(() => !!window.shellTest);
  await page.evaluate(() => window.shellTest.command('recent-generated'));
  const dialog = page.getByRole('dialog', { name: 'Recently generated' });
  await expect(dialog.getByText('QuickFile reached the scan limit. This list may be incomplete.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Set Up Monitored Folders' })).toBeHidden();
  await dialog.getByRole('button', { name: /report\.md/ }).click();
  await expect(page.getByRole('heading', { name: 'Generated report', exact: true })).toBeVisible();
});

test('an unavailable recent list preserves the current reader and still offers Browse Files', async ({ page }) => {
  await page.goto('/tests/integration-shell/fixture.html?recent-generated=unavailable');
  await page.waitForFunction(() => !!window.shellTest);
  await page.evaluate(() => window.shellTest.open(['other']));
  await page.locator('.sidebar-toggle').click();
  const activeRow = page.locator('.doc-activate');
  const dialog = page.getByRole('dialog', { name: 'Recently generated', exact: true });

  await activeRow.focus();
  await page.evaluate(() => window.shellTest.command('recent-generated'));
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Could not list recent files. Refresh and try again.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Set Up Monitored Folders' })).toBeHidden();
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
  await dialog.getByRole('button', { name: 'Browse Files…' }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.shellTest.counts().pickerCalls)).toBe(1);
  expect(await page.evaluate(() => window.shellTest.snapshot().activeDocumentId)).toBe('other');
});

for (const format of ['absolute path', 'file URL']) {
  test(`Open by Path in the recent panel reports a missing file and accepts a valid ${format}`, async ({ page }) => {
    await page.goto('/tests/integration-shell/fixture.html?recent-generated=unconfigured');
    await page.waitForFunction(() => !!window.shellTest);
    const generatedDocument = await page.evaluate(() => window.shellTest.generatedDocument);
    const path = format === 'absolute path' ? generatedDocument.displayPath : `file://${generatedDocument.displayPath}`;
    await page.keyboard.press('Meta+Shift+o');
    const dialog = page.getByRole('dialog', { name: 'Recently generated', exact: true });
    const disclosure = dialog.getByRole('button', { name: 'Open by Path…', exact: true });
    const input = dialog.getByRole('textbox', { name: 'File path or file URL' });
    const submit = dialog.getByRole('button', { name: 'Open File', exact: true });
    await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    await expect(disclosure).toHaveText('');
    await expect(disclosure.locator('svg')).toBeVisible();
    await expect(input).toBeHidden();
    await disclosure.press('Enter');
    await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
    await expect(input).toBeVisible();
    await expect(input).toBeFocused();
    await expect(disclosure).toHaveAttribute('aria-controls', await input.evaluate(element => (element as HTMLInputElement).form!.id));
    await input.press('Escape');
    await expect(dialog).toBeVisible();
    await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    await expect(disclosure).toBeFocused();
    await expect(input).toBeHidden();
    await disclosure.press('Escape');
    await expect(dialog).toBeHidden();

    const missing = '/fixtures/ai-output/missing.md';
    await page.keyboard.press('Meta+Shift+o');
    await disclosure.click();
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
