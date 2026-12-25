import { expect, test, type Locator, type Page } from '@playwright/test';
import type {} from './fixture';

const toolbar = (page: Page) => page.locator('.toolbar').getByRole('button', { name: 'Choose a Messaging App', exact: true });
const selection = (page: Page) => page.locator('.share-selection');
const target = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true });
const composer = (page: Page) => page.locator('.share-dialog');
const calls = (page: Page) => page.evaluate(() => window.productTest.share.calls());

async function open(page: Page, ...ids: string[]) {
  await page.evaluate(ids => window.productTest.open(ids), ids);
}

async function selectText(locator: Locator): Promise<string> {
  return locator.evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    return selection.toString();
  });
}

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/product-editing/fixture.html?share=enabled&locale=en');
  await page.waitForFunction(() => !!window.productTest);
});

test('Share with Beta requires opt-in and removes the toolbar control immediately on opt-out', async ({ page }) => {
  await page.goto('/tests/product-editing/fixture.html?share&locale=en&macos-titlebar');
  await page.waitForFunction(() => !!window.productTest);
  await open(page, 'md');
  const paragraph = page.locator('.qf-md-preview-content p').first();
  await paragraph.click();
  await selectText(paragraph);
  await expect(page.locator('.share-trigger')).toHaveCount(0);

  const beta = page.getByRole('switch', { name: 'Enable Share with (Beta)' });
  await page.evaluate(() => window.productTest.share.openSettings());
  await expect(beta).not.toBeChecked();
  await expect(page.getByRole('tabpanel', { name: 'Share with' }).getByRole('switch')).toHaveCount(1);
  await expect(page.locator('.agent-tasks-trigger')).toHaveCount(0);
  await page.evaluate(() => window.productTest.share.holdSettings());
  await beta.click();
  await expect(beta).toBeChecked();
  await expect(page.locator('.share-trigger')).toHaveCount(0);
  await page.evaluate(() => window.productTest.share.releaseSettings());
  await expect(beta).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(toolbar(page)).toBeVisible();
  await paragraph.click();
  await selectText(paragraph);
  await expect(selection(page)).toHaveCount(0);

  await page.evaluate(() => window.productTest.share.openSettings());
  await expect(beta).toBeChecked();
  await page.evaluate(() => window.productTest.share.holdSettings());
  await beta.click();
  await expect(page.locator('.share-trigger')).toHaveCount(0);
  await page.evaluate(() => window.productTest.share.releaseSettings());
  await expect(beta).toBeEnabled();
  await page.keyboard.press('Escape');
  await paragraph.click();
  await selectText(paragraph);
  await page.keyboard.press('Tab');
  await expect(page.locator('.share-trigger, .share-menu, .share-selection-status')).toHaveCount(0);
  await page.evaluate(() => window.productTest.share.setEnabled(true));
  await expect(toolbar(page)).toHaveCount(1);
  await expect(selection(page)).toHaveCount(0);
  expect((await calls(page)).discover).toBe(0);
});

test('Share with settings only show progress for slow saves and stay quiet after success', async ({ page }) => {
  await page.evaluate(() => window.productTest.share.openSettings());
  const panel = page.getByRole('tabpanel', { name: 'Share with' });
  const status = panel.getByRole('status');
  const beta = panel.getByRole('switch', { name: 'Enable Share with (Beta)' });
  await page.clock.install();
  await beta.uncheck();
  await expect(beta).toBeEnabled();
  await page.clock.fastForward(1000);
  await expect(status).toBeEmpty();

  await page.keyboard.press('Escape');
  await page.evaluate(() => window.productTest.share.openSettings());
  await expect(beta).not.toBeChecked();
  await expect(status).toBeEmpty();
  await page.evaluate(() => window.productTest.share.holdSettings());
  await beta.check();
  await expect(status).toBeEmpty();
  await page.clock.fastForward(1000);
  await expect(status).toHaveText('Saving settings…');
  await page.evaluate(() => window.productTest.share.releaseSettings());
  await expect(status).toBeEmpty();
});

test('Share with settings still report save failures and clear them after retry', async ({ page }) => {
  await page.evaluate(() => window.productTest.share.openSettings());
  const panel = page.getByRole('tabpanel', { name: 'Share with' });
  const status = panel.getByRole('status');
  const retry = panel.getByRole('button', { name: 'Retry' });
  await page.evaluate(() => window.productTest.share.bumpSettingsRevision());
  await panel.getByRole('switch', { name: 'Enable Share with (Beta)' }).uncheck();
  await expect(status).toHaveText('Couldn’t confirm whether your sharing settings were saved.');
  await retry.click();
  await expect(retry).toBeHidden();
  await expect(status).toBeEmpty();
});

test('toggles sharing in an already open static HTML document', async ({ page }) => {
  await open(page, 'html');
  const paragraph = page.frameLocator('iframe.html-reader').locator('p').first();
  await paragraph.click();
  await selectText(paragraph);
  await expect(selection(page)).toHaveCount(0);
  await page.evaluate(() => window.productTest.share.setEnabled(false));
  await expect(page.locator('.share-trigger')).toHaveCount(0);
  await paragraph.click();
  await selectText(paragraph);
  await page.keyboard.press('Tab');
  await expect(page.locator('iframe.html-reader')).not.toBeFocused();
  await page.evaluate(() => window.productTest.share.setEnabled(true));
  await paragraph.click();
  await selectText(paragraph);
  await expect(selection(page)).toHaveCount(0);
});

test('an obsolete shortcut cannot restore an Agent target after upgrade', async ({ page }) => {
  await page.evaluate(() => localStorage.setItem('quickfile.share.last-target.v1', 'codex'));
  await page.reload();
  await page.waitForFunction(() => !!window.productTest);
  await open(page, 'md');
  await expect(page.locator('.share-split-trigger > .share-trigger')).toHaveAttribute('data-target', 'feishu');
  await expect(page.locator('.agent-tasks-trigger, .agent-tasks-dialog, .share-selection')).toHaveCount(0);
  await toolbar(page).click();
  await expect(page.getByRole('menu').getByRole('group')).toHaveCount(1);
  await expect(page.getByRole('menu')).not.toContainText(/Codex|Claude Code|WorkBuddy|AI agents/);
  expect((await calls(page)).submitted).toHaveLength(0);
});

test('the split toolbar shortcut uses the first discovered target and keeps the menu on the arrow', async ({ page }) => {
  await open(page, 'md');
  await page.evaluate(() => {
    window.productTest.share.fileTargets('Feishu');
    window.productTest.share.result({ state: 'compose-opened' });
    window.productTest.share.holdSubmit();
  });
  const shortcut = page.locator('.share-split-trigger > .share-trigger');
  const menuTrigger = page.locator('.share-trigger-menu');
  await expect(shortcut).toHaveAttribute('data-target', 'feishu');
  await expect(shortcut.locator('.share-target-icon svg.qf-icon')).toBeVisible();
  await expect(menuTrigger).toHaveAttribute('aria-label', 'Choose a Messaging App');
  await menuTrigger.click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await shortcut.click();
  await expect.poll(async () => (await calls(page)).submitted.length).toBe(1);
  expect((await calls(page)).submitted[0]).toMatchObject({ action: 'compose', message: '' });
  await page.evaluate(() => window.productTest.share.releaseSubmit());
  await expect(page.getByRole('menu')).toBeHidden();
});

test('keeps the original file and typed message without capturing selected source text', async ({ page }) => {
  await expect(toolbar(page)).toBeDisabled();
  await open(page, 'other', 'md');
  await page.getByRole('button', { name: 'Source', exact: true }).click();
  const editor = page.locator('.rw-source .cm-content');
  await editor.fill('  alpha\n\tsecond  字');
  await page.keyboard.press('Meta+a');
  await expect(selection(page)).toHaveCount(0);
  await toolbar(page).click();
  await expect(target(page, 'Fixture Messenger')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(composer(page)).toContainText('The saved file will be attached.');
  await expect(composer(page)).toContainText('unsaved changes');
  const message = composer(page).getByRole('textbox', { name: 'Message' });
  await expect(message).toHaveValue('');
  await message.fill('  Line 1\n  Line 2');
  await page.evaluate(() => window.productTest.open(['other']));
  await expect(page.locator('.toolbar h1')).toContainText('other');
  await expect(composer(page)).toContainText('md.md');
  await page.evaluate(() => window.productTest.share.result({ state: 'compose-opened' }));
  await composer(page).getByRole('button', { name: 'Compose in App' }).click();
  await expect(composer(page)).toContainText('Opened the compose window.');
  expect((await calls(page)).prepared).toEqual(['md']);
  expect((await calls(page)).submitted).toEqual([{
    operationId: expect.any(String), action: 'compose', message: '  Line 1\n  Line 2',
  }]);
  await composer(page).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.locator('.reader-area')).toBeFocused();
});

test('the Chinese share menu distinguishes messaging apps from the message field', async ({ page }) => {
  await page.goto('/tests/product-editing/fixture.html?share=enabled&locale=zh-Hans');
  await page.waitForFunction(() => !!window.productTest);
  await open(page, 'md');
  await page.getByRole('button', { name: '选择聊天应用', exact: true }).click();
  await expect(page.getByRole('group', { name: 'AI Agent', exact: true })).toHaveCount(0);
  const apps = page.getByRole('group', { name: '聊天应用', exact: true });
  await apps.getByRole('menuitem', { name: 'Fixture Messenger' }).click();
  await expect(composer(page).getByRole('textbox', { name: '消息', exact: true })).toBeVisible();
});

test('refreshes discovery, ignores an obsolete scan and supports keyboard navigation', async ({ page }) => {
  await open(page, 'md');
  await page.evaluate(() => window.productTest.share.holdDiscover());
  await toolbar(page).focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menu')).toContainText('Looking for installed messaging apps');
  await page.keyboard.press('Escape');
  await expect(toolbar(page)).toBeFocused();
  await page.evaluate(() => {
    window.productTest.share.targets(true, true);
    window.productTest.share.releaseDiscover();
  });
  await toolbar(page).click();
  await expect(page.getByRole('menu')).toContainText('Couldn’t check some messaging apps');
  await expect(page.getByRole('group', { name: 'AI agents', exact: true })).toHaveCount(0);
  await page.evaluate(() => window.productTest.share.wechat());
  await target(page, 'Retry').click();
  await expect(page.getByRole('group', { name: 'Messaging apps', exact: true })).toContainText('Fixture Messenger');
  await expect(page.getByRole('group', { name: 'AI agents', exact: true })).toHaveCount(0);
  await expect(target(page, 'WeChat')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(target(page, 'Fixture Messenger')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(composer(page).getByRole('button', { name: 'Compose in App' })).toBeVisible();
  expect((await calls(page)).discover).toBe(3);
});

test('reopens from cache and keeps keyboard focus through silent app checks', async ({ page }) => {
  await open(page, 'md');
  await page.evaluate(() => window.productTest.share.fileTargets('Feishu'));
  await toolbar(page).click();
  await expect(target(page, 'Feishu')).toBeFocused();
  await page.keyboard.press('Escape');

  await page.evaluate(() => window.productTest.share.holdDiscover());
  await page.keyboard.press('ArrowDown');
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('status')).toHaveCount(0);
  await expect(target(page, 'Feishu')).toBeFocused();
  await page.keyboard.press('End');
  const teams = target(page, 'Microsoft Teams');
  await expect(teams).toBeFocused();
  const row = await teams.elementHandle();
  await page.evaluate(() => window.productTest.share.releaseDiscover());
  expect(await row.evaluate(node => node === document.activeElement)).toBe(true);
  await page.keyboard.press('Escape');

  await page.evaluate(() => {
    window.productTest.share.fileTargets('Microsoft Teams', false);
    window.productTest.share.holdDiscover();
  });
  await toolbar(page).click();
  await expect(teams).toBeEnabled();
  await page.keyboard.press('ArrowDown');
  await expect(target(page, 'WeChat')).toBeFocused();
  await page.evaluate(() => window.productTest.share.releaseDiscover());
  await expect(menu.getByRole('menuitem').first()).toContainText('Microsoft Teams');
  await expect(menu.getByRole('menuitem').first()).toBeDisabled();
  await expect(target(page, 'WeChat')).toBeFocused();
  expect((await calls(page)).discover).toBe(3);
});

test('a cached choice checks the current file and supersedes a late refresh', async ({ page }) => {
  await open(page, 'md');
  await page.evaluate(() => window.productTest.share.fileTargets('Feishu'));
  await toolbar(page).click();
  await expect(target(page, 'WeChat')).toBeVisible();
  await page.keyboard.press('Escape');
  await open(page, 'other');
  await page.evaluate(() => {
    window.productTest.share.targets(true, false);
    window.productTest.share.holdDiscover();
    window.productTest.share.holdPrepare();
  });
  await toolbar(page).click();
  const wechat = target(page, 'WeChat');
  await expect(wechat).toBeVisible();
  await wechat.click();
  await page.evaluate(() => window.productTest.share.releaseDiscover());
  await expect(wechat).toBeDisabled();
  expect((await calls(page)).prepared).toEqual(['other']);
  await page.evaluate(() => window.productTest.share.releasePrepare());
  await expect(page.getByRole('menu')).toBeHidden();
  expect((await calls(page)).submitted).toHaveLength(1);

  await page.evaluate(() => window.productTest.share.holdDiscover());
  await toolbar(page).click();
  await expect(wechat).toBeVisible();
  await page.evaluate(() => window.productTest.share.releaseDiscover());
  await expect(page.getByRole('menu')).toContainText('No supported messaging apps found.');
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    window.productTest.share.wechat();
    window.productTest.share.holdDiscover();
  });
  await toolbar(page).click();
  await expect(page.getByRole('menu')).toContainText('No supported messaging apps found.');
  await page.evaluate(() => window.productTest.share.releaseDiscover());
  await expect(wechat).toBeFocused();
});

test('failed checks keep prior rows for retry but never authorize shortcut sharing', async ({ page }) => {
  await open(page, 'md');
  await page.evaluate(() => window.productTest.share.fileTargets('Feishu'));
  await toolbar(page).click();
  await expect(target(page, 'WeChat')).toBeVisible();
  await page.keyboard.press('Escape');
  const shortcut = page.locator('.share-split-trigger > .share-trigger');
  await page.evaluate(() => window.productTest.share.failDiscover(true));
  await shortcut.click();
  const menu = page.getByRole('menu');
  await expect(menu).toContainText('Couldn’t check for installed messaging apps');
  await expect(target(page, 'Feishu')).toBeVisible();
  await page.keyboard.press('Escape');

  await page.evaluate(() => {
    window.productTest.share.failDiscover(false);
    window.productTest.share.targets(true, true);
  });
  await shortcut.click();
  await expect(menu).toContainText('Couldn’t check some messaging apps');
  await expect(target(page, 'WeChat')).toBeVisible();
  await expect(target(page, 'Feishu')).toHaveCount(0);
  await expect(target(page, 'Microsoft Teams')).toHaveCount(0);
  await page.evaluate(() => window.productTest.share.wechat(false));
  await target(page, 'Retry').click();
  await expect(target(page, 'WeChat Open System Settings')).toBeFocused();
  await expect(target(page, 'Retry')).toHaveCount(0);
  expect((await calls(page)).prepared).toEqual([]);
});

test('protects IME composition and uses the same operation for an unknown result', async ({ page }) => {
  await open(page, 'md');
  await selectText(page.locator('.qf-md-preview-content p').first());
  await toolbar(page).click();
  await target(page, 'Fixture Messenger').click();
  await expect(composer(page).locator('pre')).toBeHidden();
  await expect(composer(page)).toContainText('saved file will be attached');
  const message = composer(page).getByRole('textbox', { name: 'Message' });
  await message.fill('保留此消息');
  const confirm = composer(page).locator('.share-confirm');
  await message.dispatchEvent('compositionstart');
  await expect(confirm).toBeDisabled();
  await message.dispatchEvent('keydown', { key: 'Escape', isComposing: true });
  await expect(composer(page)).toBeVisible();
  await message.dispatchEvent('compositionend');
  await page.evaluate(() => {
    window.productTest.share.holdSubmit();
    window.productTest.share.result('transport-error');
    window.productTest.share.receipt({ state: 'compose-opened' });
  });
  await confirm.click();
  await expect(composer(page)).toContainText('Submitting');
  await confirm.dispatchEvent('click');
  await page.evaluate(() => window.productTest.share.releaseSubmit());
  await expect(composer(page)).toContainText('couldn’t confirm whether the app received your request');
  await expect(message).toHaveValue('保留此消息');
  await composer(page).getByRole('button', { name: 'Check Status' }).click();
  await expect(composer(page)).toContainText('Opened the compose window.');
  const observed = await calls(page);
  expect(observed.submitted).toEqual([{ operationId: expect.any(String), action: 'compose', message: '保留此消息' }]);
  expect(observed.checked).toEqual([observed.submitted[0].operationId]);
});

test('constrains the composer at a narrow viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 520 });
  await open(page, 'md');
  await toolbar(page).click();
  await target(page, 'Fixture Messenger').click();
  const box = (await composer(page).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(box.y + box.height).toBeLessThanOrEqual(520);
  await expect(composer(page).getByRole('button', { name: 'Compose in App' })).toBeVisible();
});

test('quit recovery takes focus while an in-flight share retains its original operation', async ({ page }) => {
  await open(page, 'md');
  await toolbar(page).click();
  await target(page, 'Fixture Messenger').click();
  await composer(page).getByRole('textbox', { name: 'Message' }).fill('Keep this message');
  await page.evaluate(() => {
    window.productTest.share.holdSubmit();
    window.productTest.share.result('transport-error');
    window.productTest.share.receipt({ state: 'compose-opened' });
  });
  await composer(page).getByRole('button', { name: 'Compose in App' }).click();
  await expect(composer(page)).toContainText('Submitting');
  await page.evaluate(() => {
    window.productTest.failFinish(true);
    window.productTest.nativeClose('share-pending-quit-recovery');
  });
  const cancelQuit = page.getByRole('button', { name: 'Cancel Quit', exact: true });
  await expect(cancelQuit).toBeVisible();
  await expect(composer(page)).toBeHidden();
  await page.evaluate(() => window.productTest.failFinish(false));
  await cancelQuit.click();
  await expect(composer(page)).toContainText('Submitting');
  await page.evaluate(() => window.productTest.share.releaseSubmit());
  await expect(composer(page).getByRole('textbox', { name: 'Message' })).toHaveValue('Keep this message');
  await composer(page).getByRole('button', { name: 'Check Status' }).click();
  const observed = await calls(page);
  expect(observed.submitted).toHaveLength(1);
  expect(observed.checked).toEqual([observed.submitted[0].operationId]);
});

test('quit discards an unconfirmed share draft without submitting it', async ({ page }) => {
  await open(page, 'md');
  await toolbar(page).click();
  await target(page, 'Fixture Messenger').click();
  await composer(page).getByRole('textbox', { name: 'Message' }).fill('Unconfirmed draft');
  await page.evaluate(() => {
    window.productTest.failFinish(true);
    window.productTest.nativeClose('share-unconfirmed-quit');
  });
  await expect(composer(page)).toBeHidden();
  const cancelQuit = page.getByRole('button', { name: 'Cancel Quit', exact: true });
  await expect(cancelQuit).toBeVisible();
  await page.evaluate(() => window.productTest.failFinish(false));
  await cancelQuit.click();
  await toolbar(page).click();
  await target(page, 'Fixture Messenger').click();
  await expect(composer(page).getByRole('textbox', { name: 'Message' })).toHaveValue('');
  expect((await calls(page)).submitted).toHaveLength(0);
});

test('keeps Markdown, code, static HTML and PDF selections local to the reader', async ({ page }) => {
  for (const [id, selector] of [
    ['md', '.qf-md-preview-content p'],
    ['code', '.rw-source .cm-line'],
    ['html', 'p'],
    ['pdf', '.qf-pdf-page[data-state=ready] .qf-pdf-text span'],
  ]) {
    await open(page, id);
    const text = id === 'html' ? page.frameLocator('iframe.html-reader').locator(selector).first() : page.locator(selector).first();
    await expect(text).toBeVisible();
    await text.click();
    const raw = await selectText(text);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await expect(selection(page)).toHaveCount(0);
    await toolbar(page).click();
    await target(page, 'Fixture Messenger').click();
    expect(raw.length).toBeGreaterThan(0);
    await expect(composer(page).locator('pre')).toHaveCount(0);
    await expect(composer(page).getByRole('textbox')).toHaveValue('');
    await composer(page).getByRole('button', { name: 'Cancel' }).click();
  }
});

test('a confirmed rejection can retry with a new operation and preserves the typed text', async ({ page }) => {
  await open(page, 'md');
  await toolbar(page).click();
  await target(page, 'Fixture Messenger').click();
  const confirm = composer(page).getByRole('button', { name: 'Compose in App' });
  const message = composer(page).getByRole('textbox', { name: 'Message' });
  await message.fill('sample message');
  await page.evaluate(() => window.productTest.share.result({ state: 'rejected', reason: 'error.file_changed', retryable: true }));
  await confirm.click();
  await expect(composer(page)).toContainText('The file changed');
  await composer(page).getByRole('button', { name: 'Retry' }).click();
  await expect(message).toHaveValue('sample message');
  await page.evaluate(() => window.productTest.share.result({ state: 'unknown' }));
  await confirm.click();
  await expect(composer(page)).toContainText('couldn’t confirm whether the app received your request');
  const observed = await calls(page);
  expect(observed.prepared).toEqual(['md', 'md']);
  expect(observed.submitted[0].operationId).not.toBe(observed.submitted[1].operationId);
  await page.evaluate(() => window.productTest.share.receipt({ state: 'sent' }));
  await composer(page).getByRole('button', { name: 'Check Status' }).click();
  await expect(composer(page)).toContainText('Message sent.');
  expect((await calls(page)).checked).toEqual([observed.submitted[1].operationId]);
});


test('shows an empty local scan, then waits for readback before offering sharing', async ({ page }) => {
  await open(page, 'md');
  await page.evaluate(() => window.productTest.share.targets(true, false));
  await toolbar(page).click();
  await expect(page.getByRole('menu')).toContainText('No supported messaging apps found.');
  await expect(page.getByRole('menu').getByRole('menuitem')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.evaluate(async () => {
    window.productTest.share.targets(false, false);
    await window.productTest.share.failSettingsRead(true);
  });
  await expect(page.locator('.share-trigger')).toHaveCount(0);
  await page.evaluate(() => window.productTest.share.failSettingsRead(false));
  await toolbar(page).click();
  await target(page, 'Fixture Messenger').click();
  await expect(composer(page).getByRole('button', { name: 'Compose in App' })).toBeVisible();
  expect((await calls(page)).submitted).toHaveLength(0);
});

test('text selection adds no Share with layer before leaving fullscreen', async ({ page }) => {
  await open(page, 'md');
  await page.getByRole('button', { name: 'Enter Focus Mode', exact: true }).click();
  await expect(page.locator('.app-shell')).toHaveClass(/reader-fullscreen/);
  const paragraph = page.locator('.qf-md-preview-content p');
  await paragraph.click();
  await selectText(paragraph);
  await expect(selection(page)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('.app-shell')).not.toHaveClass(/reader-fullscreen/);
  expect((await calls(page)).submitted).toHaveLength(0);
});

for (const name of ['Feishu', 'Microsoft Teams'] as const) {
  test(`${name} hands off only the saved attachment from the toolbar with or without text selected`, async ({ page }) => {
    await open(page, 'md');
    await page.evaluate(first => {
      window.productTest.share.fileTargets(first);
      window.productTest.share.result({ state: 'compose-opened' });
      window.productTest.share.holdSubmit();
    }, name);
    const client = target(page, name);
    await toolbar(page).click();
    const app = name === 'Microsoft Teams' ? 'Teams' : 'Feishu';
    const drag = `Drag the file card into a ${app} chat.`;
    await expect(client).toHaveAccessibleDescription(drag);
    await expect(client).not.toContainText(/⌘V|copy|paste/i);
    await client.click();
    await expect(client).toBeDisabled();
    await expect(target(page, name === 'Feishu' ? 'Microsoft Teams' : 'Feishu')).toBeDisabled();
    await expect(target(page, 'WeChat')).toBeDisabled();
    await expect(composer(page)).toBeHidden();
    await page.keyboard.press('Enter');
    await page.evaluate(() => window.productTest.share.releaseSubmit());
    await expect(page.getByRole('menu')).toBeHidden();
    await expect(toolbar(page)).toBeFocused();

    await page.getByRole('button', { name: 'Source', exact: true }).click();
    await page.locator('.rw-source .cm-content').fill('private draft');
    await page.keyboard.press('Meta+a');
    await expect(selection(page)).toHaveCount(0);
    await toolbar(page).click();
    await expect(client).toContainText('without unsaved changes');
    await expect(client).toContainText(drag);
    await expect(client).not.toContainText(/⌘V|copy|paste/i);
    await expect(target(page, 'WeChat')).not.toContainText('⌘V');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menu')).toBeHidden();
    await expect(composer(page)).toBeHidden();
    expect((await calls(page)).submitted).toEqual(Array.from({ length: 2 }, () =>
      ({ operationId: expect.any(String), action: 'compose', message: '' })));
  });

  test(`${name} cancels preflight and keeps recovery separate from WeChat`, async ({ page }) => {
    await open(page, 'md');
    await page.evaluate(first => {
      window.productTest.share.fileTargets(first);
      window.productTest.share.holdPrepare();
    }, name);
    await toolbar(page).click();
    await target(page, name).click();
    await expect(target(page, name)).toBeDisabled();
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      window.productTest.share.releasePrepare();
      window.productTest.share.result('transport-error');
    });
    await toolbar(page).click();
    await target(page, name).click();
    await expect(target(page, `${name} Check Status`)).toBeFocused();
    await target(page, `${name} Check Status`).click();
    await expect(target(page, `${name} Check Status`)).toBeFocused();
    await page.evaluate(() => window.productTest.share.result({ state: 'compose-opened' }));
    await target(page, 'WeChat').click();
    await expect(page.getByRole('menu')).toBeHidden();
    const { submitted, checked, settings } = await calls(page);
    expect(submitted).toHaveLength(2);
    expect(submitted[1].operationId).not.toBe(submitted[0].operationId);
    expect(checked).toEqual([submitted[0].operationId]);
    expect(settings).toBe(0);
  });
}

test('unverified Teams cannot prepare a file card', async ({ page }) => {
  await open(page, 'md');
  await page.evaluate(() => window.productTest.share.fileTargets('Microsoft Teams', false));
  await toolbar(page).click();
  const teams = page.getByRole('menuitem', { name: /Microsoft Teams/ });
  await expect(teams).toBeDisabled();
  await expect(teams).not.toContainText(/⌘V|file card/i);
  await teams.focus();
  await page.keyboard.press('Enter');
  expect((await calls(page)).prepared).toHaveLength(0);
  await expect(composer(page)).toBeHidden();
});

test('WeChat opens directly from the toolbar with selected text without ever showing a composer', async ({ page }) => {
  await open(page, 'md');
  await page.evaluate(() => {
    window.productTest.share.wechat();
    window.productTest.share.result({ state: 'compose-opened' });
    window.productTest.share.holdSubmit();
    const show = HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal = function () {
      this.dataset.shown = 'true';
      show.call(this);
    };
  });
  await toolbar(page).click();
  const wechat = target(page, 'WeChat');
  await expect(wechat).toHaveText('WeChat');
  await expect(wechat.locator('small')).toHaveCount(0);
  await expect(wechat).not.toHaveAttribute('aria-describedby');
  await wechat.click();
  await expect(wechat).toBeDisabled();
  await page.keyboard.press('Enter');
  expect((await calls(page)).submitted).toHaveLength(1);
  await page.evaluate(() => window.productTest.share.releaseSubmit());
  await expect(page.getByRole('menu')).toBeHidden();
  await expect(toolbar(page)).toBeFocused();

  await page.getByRole('button', { name: 'Source', exact: true }).click();
  const editor = page.locator('.rw-source .cm-content');
  await editor.fill('unsaved private selection');
  await page.keyboard.press('Meta+a');
  await toolbar(page).click();
  await expect(wechat).toContainText('unsaved changes');
  await expect(page.getByRole('menu')).not.toContainText('unsaved private selection');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menu')).toBeHidden();
  expect((await calls(page)).submitted).toEqual(Array.from({ length: 2 }, () =>
    ({ operationId: expect.any(String), action: 'compose', message: '' })));
  await expect(composer(page)).not.toHaveAttribute('data-shown', 'true');
  await toolbar(page).click();
  await target(page, 'Fixture Messenger').click();
  await expect(composer(page).getByRole('textbox', { name: 'Message' })).toBeVisible();
});

test('disabled WeChat guides to Settings and refreshes on return without sharing', async ({ page }) => {
  await open(page, 'html');
  await page.evaluate(() => window.productTest.share.wechat(false));
  await toolbar(page).click();
  const settings = target(page, 'WeChat Open System Settings');
  await expect(settings).toBeFocused();
  await expect(settings).toContainText('turn on Sharing');
  await page.keyboard.press('Enter');
  await expect(target(page, 'Check Again')).toBeVisible();
  expect((await calls(page)).settings).toBe(1);
  await page.evaluate(() => {
    window.productTest.share.wechat();
    window.dispatchEvent(new Event('focus'));
  });
  await expect(target(page, 'WeChat')).toBeFocused();
  await expect(target(page, 'WeChat')).toHaveText('WeChat');
  expect((await calls(page)).prepared).toEqual([]);
  expect((await calls(page)).submitted).toEqual([]);
  await page.evaluate(() => window.productTest.share.result({ state: 'compose-opened' }));
  await target(page, 'WeChat').click();
  await expect(page.getByRole('menu')).toBeHidden();
  expect((await calls(page)).submitted).toHaveLength(1);
});

test('WeChat gives manual directions if Settings cannot open and allows a rescan', async ({ page }) => {
  await open(page, 'md');
  await page.evaluate(() => window.productTest.share.wechat(false, true));
  await toolbar(page).click();
  await target(page, 'WeChat Open System Settings').click();
  await expect(page.getByRole('menu')).toContainText('General → Login Items & Extensions → WeChat');
  await page.evaluate(() => window.productTest.share.wechat());
  await target(page, 'Check Again').click();
  await expect(target(page, 'WeChat')).toBeVisible();
  expect((await calls(page)).submitted).toEqual([]);
});

test('Escape cancels a pending WeChat preflight and an unknown receipt is only queried', async ({ page }) => {
  await open(page, 'md');
  await page.evaluate(() => {
    window.productTest.share.wechat();
    window.productTest.share.holdPrepare();
  });
  await toolbar(page).click();
  await target(page, 'WeChat').click();
  await expect(target(page, 'WeChat')).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    window.productTest.share.releasePrepare();
    window.productTest.share.result('transport-error');
    window.productTest.share.receipt({ state: 'compose-opened' });
  });
  await toolbar(page).click();
  await target(page, 'WeChat').click();
  await target(page, 'WeChat Check Status').click();
  await expect(page.getByRole('menu')).toBeHidden();
  const { submitted, checked } = await calls(page);
  expect(submitted).toHaveLength(1);
  expect(checked).toEqual([submitted[0].operationId]);
});

test('WeChat shows setup in place when access changes during handoff', async ({ page }) => {
  await open(page, 'md');
  await page.evaluate(() => {
    window.productTest.share.wechat();
    window.productTest.share.result({ state: 'rejected', reason: 'wechatSharingUnavailable', retryable: true });
  });
  await toolbar(page).click();
  await target(page, 'WeChat').click();
  await target(page, 'WeChat Open System Settings').click();
  await expect(composer(page)).toBeHidden();
  expect((await calls(page)).settings).toBe(1);
  expect((await calls(page)).submitted).toHaveLength(1);
});

test('WeChat detects an enabled service even if the webview never lost focus', async ({ page }) => {
  await open(page, 'md');
  await page.evaluate(() => window.productTest.share.wechat(false));
  await toolbar(page).click();
  await target(page, 'WeChat Open System Settings').click();
  await page.evaluate(() => window.productTest.share.wechat());
  await expect(target(page, 'WeChat')).toBeFocused();
  expect((await calls(page)).prepared).toEqual([]);
  expect((await calls(page)).submitted).toEqual([]);
});

test('leaving the settings guide cancels the check without reopening the menu', async ({ page }) => {
  await open(page, 'md');
  await page.evaluate(() => window.productTest.share.wechat(false));
  await toolbar(page).click();
  await page.clock.install();
  await target(page, 'WeChat Open System Settings').click();
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    window.productTest.share.wechat();
    window.dispatchEvent(new Event('focus'));
  });
  await page.clock.fastForward(5000);
  await expect(page.getByRole('menu')).toBeHidden();
  expect((await calls(page)).discover).toBe(1);
  expect((await calls(page)).prepared).toEqual([]);
});
