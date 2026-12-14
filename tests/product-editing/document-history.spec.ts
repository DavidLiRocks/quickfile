import { expect, test, type Page } from '@playwright/test';
import type {} from './fixture';

const history = (page: Page) => page.getByRole('button', { name: 'Version history', exact: true });
const popup = (page: Page) => page.getByRole('dialog', { name: 'Version history' });
const version = (page: Page, number: number) => popup(page).getByRole('button', { name: new RegExp(`^Version .?${number}`) });
const source = (page: Page) => page.locator('.rw-source .cm-content');
const buffer = (page: Page, id = 'md') => page.evaluate(id => window.productTest.buffer(id), id);
const disk = (page: Page) => page.evaluate(() => window.productTest.disk('md'));
const commits = (page: Page) => page.evaluate(() => window.productTest.counts().commits);
const archived = new TextEncoder().encode('\uFEFF# Archived\r\n\r\nMixed endings.\rLast line\n');

async function open(page: Page, ids = ['md']) {
  await page.evaluate(ids => window.productTest.open(ids), ids);
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().pending)).toBeNull();
  if (ids[0] !== ids[ids.length - 1]) {
    await page.evaluate(id => window.productTest.app().activate(id), ids[0]);
    await expect.poll(() => page.evaluate(() => window.productTest.snapshot().pending)).toBeNull();
  }
  await expect(history(page)).toBeEnabled();
}

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/product-editing/fixture.html?locale=en');
  await page.waitForFunction(() => !!window.productTest);
});

test('opens lazily, sorts by save time, previews as an undoable edit and saves exact archived bytes', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Split view', exact: true }).click();
  const before = await buffer(page);
  const original = await disk(page);
  expect(await page.evaluate(() => window.productTest.history.calls())).toEqual([]);
  expect(await history(page).evaluate(button => button.previousElementSibling?.getAttribute('aria-label'))).toMatch(/^Save/);

  await history(page).focus();
  await page.keyboard.press('Enter');
  await expect(version(page, 7)).toBeFocused();
  await expect(popup(page).locator('time')).toHaveText([/Dec 10, 2026/, /Dec 5, 2026/, /Dec 2, 2026/]);
  expect(await popup(page).locator('li span').allTextContents()).toEqual(['Version 7', 'Version 5', 'Version 9']);
  await page.keyboard.press('Escape');
  await expect(popup(page)).toBeHidden();
  await expect(history(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(version(page, 7)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(popup(page)).toBeHidden();
  await expect(source(page)).toContainText('Mixed endings.');
  await expect(page.locator('.rw-preview-root').getByRole('heading', { name: 'Archived' })).toBeVisible();
  expect(await buffer(page)).toMatchObject({ dirty: true, baseVersion: before.baseVersion });
  expect(await disk(page)).toEqual(original);
  expect(await commits(page)).toBe(0);
  expect(await page.evaluate(() => window.productTest.history.calls())).toEqual([
    { command: 'list_document_history', request: { documentId: 'md', registrationId: 'reg-md-0' } },
    { command: 'list_document_history', request: { documentId: 'md', registrationId: 'reg-md-0' } },
    { command: 'read_document_history', request: { documentId: 'md', registrationId: 'reg-md-0', version: 7 } },
  ]);
  await source(page).click();
  await page.keyboard.press('Meta+z');
  await expect.poll(() => buffer(page)).toMatchObject({ text: before.text, dirty: false });
  await page.keyboard.press('Meta+Shift+z');
  await expect.poll(() => buffer(page)).toMatchObject({ dirty: true });
  await page.keyboard.press('Meta+s');
  await expect.poll(() => buffer(page)).toMatchObject({ dirty: false });
  expect(await disk(page)).toEqual([...archived]);
});

test('confirms dirty draft replacement, restores the draft with Undo, and uses normal save conflicts', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Split view', exact: true }).click();
  await source(page).click();
  await page.keyboard.insertText('draft');
  const draft = await buffer(page);
  await history(page).click();
  await version(page, 7).click();
  await expect(popup(page).getByText(/replaces your unsaved edits/)).toBeVisible();
  await expect(popup(page).getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await popup(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(await buffer(page)).toEqual(draft);
  expect((await page.evaluate(() => window.productTest.history.calls())).map(call => call.command)).toEqual(['list_document_history']);
  await version(page, 7).click();
  await popup(page).getByRole('button', { name: 'Preview version' }).click();
  await expect(source(page)).toContainText('Archived');
  await source(page).click();
  await page.keyboard.press('Meta+z');
  await expect.poll(() => buffer(page)).toMatchObject({ text: draft.text, dirty: true });
  await page.keyboard.press('Meta+Shift+z');
  await page.evaluate(() => window.productTest.update('md', '# External change\n'));
  await page.getByRole('button', { name: /^Save/ }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(await disk(page)).toEqual([...new TextEncoder().encode('# External change\n')]);
  expect(await commits(page)).toBe(0);
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect.poll(() => buffer(page)).toMatchObject({ dirty: true, baseVersion: draft.baseVersion });
});

test('ignores stale version reads after a second selection, new edits or a document switch', async ({ page }) => {
  await open(page, ['md', 'other']);
  await page.evaluate(() => window.productTest.history.hold('md:7'));
  await history(page).click();
  await version(page, 7).click();
  await expect(popup(page).getByText('Loading this version…')).toBeVisible();
  await version(page, 5).click();
  await expect(page.locator('.rw-preview-root').getByRole('heading', { name: 'Intermediate' })).toBeVisible();
  await page.evaluate(() => window.productTest.history.release('md:7'));
  const selected = await buffer(page);
  expect(selected.text).toBe('# Intermediate\n');

  await page.evaluate(() => window.productTest.history.hold('md:7'));
  await history(page).click();
  await version(page, 7).click();
  await popup(page).getByRole('button', { name: 'Preview version' }).click();
  await expect(popup(page).getByText('Loading this version…')).toBeVisible();
  await page.evaluate(() => {
    window.productTest.app().editing!.session.buffers.apply('md', { changes: { from: 0, insert: 'New edit\n' } });
    window.productTest.history.release('md:7');
  });
  await expect(popup(page).getByText(/changed/i)).toBeVisible();
  const changed = await buffer(page);
  expect(changed.text).toBe('New edit\n# Intermediate\n');

  await page.evaluate(() => window.productTest.history.hold('md:7'));
  await version(page, 7).click();
  await popup(page).getByRole('button', { name: 'Preview version' }).click();
  await expect(popup(page).getByText('Loading this version…')).toBeVisible();
  await page.evaluate(() => window.productTest.app().activate('other'));
  await expect(page.locator('.rw-preview-root').getByRole('heading', { name: 'Other' })).toBeVisible();
  await expect(popup(page)).toBeHidden();
  await page.evaluate(() => window.productTest.history.release('md:7'));
  expect(await buffer(page)).toEqual(changed);
  expect((await buffer(page, 'other')).dirty).toBe(false);
});

test('discards a late list and handles empty, unavailable and retried history', async ({ page }) => {
  await open(page, ['md', 'other']);
  await page.evaluate(() => window.productTest.history.hold('md:list'));
  await history(page).click();
  await expect(popup(page).getByText('Loading saved versions…')).toBeVisible();
  await page.evaluate(() => window.productTest.app().activate('other'));
  await expect(history(page)).toBeEnabled();
  await history(page).click();
  await expect(popup(page).getByText('No saved versions yet.')).toBeVisible();
  await page.evaluate(() => window.productTest.history.release('md:list'));
  await expect(popup(page).getByRole('button')).toHaveCount(0);
  await page.evaluate(() => {
    window.productTest.history.fail('md:list', true);
    return window.productTest.app().activate('md');
  });
  await history(page).click();
  await expect(popup(page).getByText('Could not load version history.')).toBeVisible();
  await page.evaluate(() => {
    window.productTest.history.fail('md:list', false);
    window.productTest.history.fail('md:7', true);
  });
  await popup(page).getByRole('button', { name: 'Retry' }).click();
  const before = await buffer(page);
  await version(page, 7).click();
  await expect(popup(page).getByText('Could not load this version.')).toBeVisible();
  expect(await buffer(page)).toEqual(before);
});
