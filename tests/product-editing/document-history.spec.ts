import { expect, test, type Page } from '@playwright/test';
import type {} from './fixture';

test.use({ timezoneId: 'Asia/Shanghai' });

const history = (page: Page) => page.getByRole('button', { name: 'Version history', exact: true });
const popup = (page: Page) => page.getByRole('dialog', { name: 'Version history' });
const current = (page: Page) => popup(page).getByRole('button', { name: 'Current version', exact: true });
const version = (page: Page, number: number) => popup(page).getByRole('button', { name: new RegExp(`^Version .?${number}`) });
const source = (page: Page) => page.locator('.rw-source .cm-content');
const saveStatus = (page: Page) => page.locator('.document-title h1 + .save-status');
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

test('only the first real save reveals history, and title feedback follows edits and undo', async ({ page }) => {
  await page.clock.install();
  await page.evaluate(() => window.productTest.open(['other']));
  await page.getByRole('button', { name: 'Split view', exact: true }).click();
  await expect(history(page)).toBeHidden();
  await expect(saveStatus(page)).toBeHidden();
  await expect(page.locator('.rw-toolbar button[data-label="Save"]')).toHaveCount(0);
  await source(page).click();
  await page.keyboard.insertText('draft');
  await expect(saveStatus(page)).toHaveText('Unsaved changes');
  await expect(history(page)).toBeHidden();
  await page.keyboard.press('Meta+z');
  await expect(saveStatus(page)).toBeHidden();
  await page.keyboard.press('Meta+Shift+z');
  await expect(saveStatus(page)).toHaveText('Unsaved changes');
  await page.keyboard.press('Meta+s');
  await expect(saveStatus(page)).toHaveText('Saved');
  await expect(page.locator('.rw-feedback')).toBeHidden();
  await expect(history(page)).toBeVisible();
  await page.clock.fastForward(2_100);
  await expect(saveStatus(page)).toBeHidden();
  await history(page).click();
  await expect(current(page)).toBeVisible();
  await expect(version(page, 1)).toBeVisible();
});

test('checks history availability, sorts by save time, previews as an undoable edit and saves exact archived bytes', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-17T10:00:00Z'));
  await open(page);
  await page.getByRole('button', { name: 'Split view', exact: true }).click();
  const before = await buffer(page);
  const original = await disk(page);
  const list = { command: 'list_document_history', request: { documentId: 'md', registrationId: 'reg-md-0' } };
  expect(await page.evaluate(() => window.productTest.history.calls())).toEqual([list]);

  await history(page).focus();
  await page.keyboard.press('Enter');
  await expect(version(page, 7)).toBeFocused();
  await expect(popup(page).locator('time')).toHaveText(['Dec 10', 'Dec 5', 'Dec 2']);
  await expect(popup(page).locator('time').first()).toHaveAttribute('title', /Dec 10, 2026/);
  await expect(popup(page).locator('time').first()).toHaveAttribute('datetime', '2026-12-10T10:00:00.000Z');
  expect(await popup(page).locator('li span').allTextContents()).toEqual(['Current version', 'Version 7', 'Version 5', 'Version 9']);
  await expect(current(page)).toHaveAttribute('aria-current', 'true');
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
    list, list, list,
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

test('Chinese history labels use relative time and a short local date in the same list', async ({ page }) => {
  await page.goto('/tests/product-editing/fixture.html');
  await page.waitForFunction(() => !!window.productTest);
  await page.clock.install({ time: new Date('2026-12-10T10:59:10Z') });
  await page.evaluate(() => window.productTest.open(['md']));
  await page.getByRole('button', { name: '版本历史' }).click();
  await expect(page.locator('.rw-history-versions time')).toHaveText(['59分钟前', '5天前', '12月2日']);
  await page.clock.fastForward(60_000);
  await expect(page.locator('.rw-history-versions time')).toHaveText(['1小时前', '5天前', '12月2日']);
});

test('switches between archives and current in one click and keeps a genuine draft protected', async ({ page }) => {
  await open(page);
  const before = await buffer(page);
  await history(page).click();
  await version(page, 7).click();
  await history(page).click();
  await expect(version(page, 7)).toHaveAttribute('aria-current', 'true');
  await version(page, 5).click();
  await expect(popup(page)).toBeHidden();
  expect((await buffer(page)).text).toBe('# Intermediate\n');
  await history(page).click();
  await expect(current(page)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(version(page, 7)).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await expect(popup(page)).toBeHidden();
  expect(await buffer(page)).toMatchObject({ dirty: false, baseVersion: before.baseVersion, text: before.text });
  expect(await commits(page)).toBe(0);
  await page.evaluate(() => window.productTest.app().editing!.session.buffers.apply('md', { changes: { from: 0, insert: 'Draft' } }));
  await history(page).click();
  await current(page).click();
  await expect(popup(page).getByText(/replaces your unsaved edits/)).toBeVisible();
  await popup(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  expect((await buffer(page)).text).toBe('Draft' + before.text);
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
  expect((await page.evaluate(() => window.productTest.history.calls())).map(call => call.command)).toEqual(['list_document_history', 'list_document_history']);
  await version(page, 7).click();
  await popup(page).getByRole('button', { name: 'Preview version' }).click();
  await expect(source(page)).toContainText('Archived');
  await source(page).click();
  await page.keyboard.press('Meta+z');
  await expect.poll(() => buffer(page)).toMatchObject({ text: draft.text, dirty: true });
  await page.keyboard.press('Meta+Shift+z');
  await page.evaluate(() => window.productTest.update('md', '# External change\n'));
  await page.evaluate(() => window.productTest.command('save'));
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(saveStatus(page)).toHaveText('Unsaved changes');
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

test('discards a late history check and keeps the current-only document quiet', async ({ page }) => {
  await page.evaluate(() => window.productTest.history.hold('md:list'));
  await page.evaluate(() => window.productTest.open(['md']));
  await expect.poll(() => page.evaluate(() => window.productTest.history.calls().length)).toBe(1);
  await expect(history(page)).toBeHidden();
  await page.evaluate(() => window.productTest.open(['other']));
  await expect(page.locator('.rw-preview-root').getByRole('heading', { name: 'Other' })).toBeVisible();
  await page.evaluate(() => window.productTest.history.release('md:list'));
  await expect(history(page)).toBeHidden();
  await expect(saveStatus(page)).toBeHidden();
  await expect(popup(page)).toBeHidden();
});

test('keeps popup loading and retry behavior after history becomes available', async ({ page }) => {
  await open(page);
  await page.evaluate(() => window.productTest.history.hold('md:list'));
  await history(page).click();
  await expect(popup(page).getByText('Loading saved versions…')).toBeVisible();
  await page.evaluate(() => {
    window.productTest.history.fail('md:list', true);
    window.productTest.history.release('md:list');
  });
  await expect(popup(page).getByText('Could not load version history.')).toBeVisible();
  await expect(current(page)).toBeVisible();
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

test('previews immutable PDFs and returns to the live file without a text read or save', async ({ page }) => {
  await open(page, ['pdf']);
  const pages = page.locator('.rw-page-button');
  await expect(pages).toHaveText('1 / 3');
  const original = await page.evaluate(() => window.productTest.disk('pdf'));
  await history(page).click();
  await expect(current(page)).toHaveAttribute('aria-current', 'true');
  await version(page, 2).click();
  await expect(pages).toHaveText('1 / 2');
  await expect(popup(page)).toBeHidden();
  await expect(page.locator('.rw-preview-status')).toHaveText('Version 2');
  await history(page).click();
  await expect(version(page, 2)).toHaveAttribute('aria-current', 'true');
  await version(page, 1).click();
  await expect(pages).toHaveText('1 / 1');
  await history(page).click();
  await current(page).click();
  await expect(pages).toHaveText('1 / 3');
  await expect(page.locator('.rw-preview-status')).toBeHidden();
  await expect(popup(page)).toBeHidden();
  expect(await page.evaluate(() => window.productTest.disk('pdf'))).toEqual(original);
  expect(await page.evaluate(() => window.productTest.counts())).toMatchObject({ commits: 0, textReads: 0 });
  expect(await page.evaluate(() => window.productTest.history.calls().filter(call => call.command !== 'list_document_history')))
    .toEqual([2, 1].map(version => ({ command: 'begin_document_read', request: { documentId: 'pdf', registrationId: 'reg-pdf-0', version } })));
  await expect.poll(() => page.evaluate(() => window.productTest.history.pdfReads())).toBe(1);
});

test('a live PDF replacement retires an in-flight preview and becomes the new current version', async ({ page }) => {
  await open(page, ['pdf']);
  const pages = page.locator('.rw-page-button');
  await page.evaluate(() => window.productTest.history.hold('pdf:2'));
  await history(page).click();
  await version(page, 2).click();
  await expect(popup(page).getByText('Loading this version…')).toBeVisible();
  await page.evaluate(() => window.productTest.history.replacePdf());
  await expect(popup(page)).toBeHidden();
  await page.evaluate(() => window.productTest.history.release('pdf:2'));
  await expect(pages).toHaveText('1 / 4');
  await expect.poll(() => page.evaluate(() => window.productTest.history.pdfReads())).toBe(1);
  await history(page).click();
  await expect(current(page)).toHaveAttribute('aria-current', 'true');
  await version(page, 1).click();
  await expect(pages).toHaveText('1 / 1');
  await history(page).click();
  await current(page).click();
  await expect(pages).toHaveText('1 / 4');
});

test('keeps the last good PDF after a failure and releases a superseded read', async ({ page }) => {
  await open(page, ['pdf', 'md']);
  const pages = page.locator('.rw-page-button');
  await expect(pages).toHaveText('1 / 3');
  await page.evaluate(() => window.productTest.history.fail('pdf:2', true));
  await history(page).click();
  await version(page, 2).click();
  await expect(popup(page).getByText('Could not load this version.')).toBeVisible();
  await expect(pages).toHaveText('1 / 3');
  await page.evaluate(() => {
    window.productTest.history.fail('pdf:2', false);
    window.productTest.history.hold('pdf:2');
  });
  await version(page, 2).click();
  await expect(popup(page).getByText('Loading this version…')).toBeVisible();
  await version(page, 1).click();
  await expect(pages).toHaveText('1 / 1');
  await page.evaluate(() => window.productTest.history.release('pdf:2'));
  await expect.poll(() => page.evaluate(() => window.productTest.history.pdfReads())).toBe(1);
  await expect(pages).toHaveText('1 / 1');
  await page.evaluate(() => window.productTest.history.hold('pdf:2'));
  await history(page).click();
  await version(page, 2).click();
  await expect(popup(page).getByText('Loading this version…')).toBeVisible();
  await page.evaluate(() => window.productTest.app().activate('md'));
  await page.evaluate(() => window.productTest.history.release('pdf:2'));
  await expect(page.locator('.rw-preview-root').getByRole('heading', { name: 'Alpha' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.productTest.history.pdfReads())).toBe(0);
});
