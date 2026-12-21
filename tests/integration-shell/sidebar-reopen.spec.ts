import { expect, test, type Page } from '@playwright/test';
import type {} from './fixture';

const row = (page: Page, id: string) => page.locator(`[data-document-id="${id}"] .doc-activate`);
const order = (page: Page) => page.evaluate(() => window.shellTest.snapshot().order);
const list = (page: Page) => page.locator('.document-list');

async function openList(page: Page, query = '') {
  await page.setViewportSize({ width: 1080, height: 480 });
  await page.goto('/tests/integration-shell/fixture.html' + query);
  await page.waitForFunction(() => !!window.shellTest);
  await page.evaluate(() => window.shellTest.openMany());
  await expect(page.locator('.load-status')).toBeHidden();
  await expect(row(page, 'sidebar-28')).toHaveCount(0);
  await expect(list(page)).toHaveJSProperty('scrollTop', 0);
}

// Record both the native request and the position just before it. Checking
// only the final viewport would miss a jump to the old row before the reveal.
async function reopen(page: Page, id: string) {
  return list(page).evaluate(async (el, id) => {
    const before = el.scrollTop, requests: { top: number; options: ScrollToOptions }[] = [];
    const scrollTo = el.scrollTo;
    el.scrollTo = new Proxy(scrollTo, {
      apply(target, receiver, args) {
        requests.push({ top: el.scrollTop, options: args[0] });
        return Reflect.apply(target, receiver, args);
      },
    });
    try {
      await window.shellTest.open([id, id]);
      while (window.shellTest.snapshot().pending) await new Promise(requestAnimationFrame);
      return { before, requests };
    } finally { el.scrollTo = scrollTo; }
  }, id);
}

test('a visible row moves above the viewport and slides once to the final reading position', async ({ page }) => {
  await openList(page);
  await page.evaluate(async () => {
    const app = window.shellTest.app();
    await app.pin('sidebar-29');
    await app.pin('sidebar-28');
    app.move({ documentId: 'sidebar-26', targetGroup: 'reading', beforeId: 'sidebar-0' });
  });
  const initial = await order(page);
  await page.getByRole('searchbox').focus();
  await list(page).evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect(row(page, 'sidebar-27')).toBeInViewport({ ratio: 1 });
  await expect(row(page, 'sidebar-26')).toHaveCount(0);
  const { before, requests } = await reopen(page, 'sidebar-27');
  expect(requests).toEqual([{ top: before, options: { behavior: 'smooth', top: 136 } }]);
  await expect(list(page)).toHaveJSProperty('scrollTop', 136);
  await expect(row(page, 'sidebar-27')).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('searchbox')).toBeFocused();
  const final = { pinnedIds: initial.pinnedIds, readingIds: ['sidebar-27', ...initial.readingIds.slice(0, -1)] };
  expect(await order(page)).toEqual(final);
  await page.evaluate(() => window.shellTest.restart());
  await expect(page.locator('.load-status')).toBeHidden();
  expect(await order(page)).toEqual(final);
});

test('an unmounted old row moves into view without scrolling or visiting its old location', async ({ page }) => {
  await openList(page);
  const initial = await order(page);
  expect(await reopen(page, 'sidebar-28')).toEqual({ before: 0, requests: [] });
  await expect(list(page)).toHaveJSProperty('scrollTop', 0);
  await expect(row(page, 'sidebar-28')).toBeInViewport({ ratio: 1 });
  expect((await order(page)).readingIds).toEqual(['sidebar-28', ...initial.readingIds.slice(0, -1)]);
});

test('a long pinned group puts the reading head below the viewport, with nearest-edge reveals both ways', async ({ page }) => {
  await openList(page);
  await page.evaluate(async () => {
    for (let i = 0; i < 25; i++) await window.shellTest.app().pin('sidebar-' + i);
  });
  const initial = await order(page);
  const bottom = await list(page).evaluate(el => 32 + 25 * 32 + 8 + 32 + 32 - el.clientHeight);
  expect(await reopen(page, 'sidebar-27')).toEqual({ before: 0, requests: [{ top: 0, options: { behavior: 'smooth', top: bottom } }] });
  await expect(list(page)).toHaveJSProperty('scrollTop', bottom);
  await expect(row(page, 'sidebar-27')).toBeInViewport({ ratio: 1 });
  const first = initial.pinnedIds[0];
  await expect(row(page, first)).toHaveCount(0);
  expect((await reopen(page, first)).requests).toEqual([{ top: bottom, options: { behavior: 'smooth', top: 32 } }]);
  await expect(list(page)).toHaveJSProperty('scrollTop', 32);
  expect(await order(page)).toEqual({ pinnedIds: initial.pinnedIds, readingIds: ['sidebar-27', ...initial.readingIds.filter(id => id !== 'sidebar-27')] });
});

test('reveals the same active row without reloading, scrolling the reader or taking focus', async ({ page }) => {
  await openList(page);
  const reader = page.locator('.qf-md-source');
  await reader.focus();
  const before = await reader.evaluate(el => {
    el.scrollTop = 240;
    return { top: el.scrollTop, generation: window.shellTest.snapshot().generation };
  });
  await page.evaluate(() => window.shellTest.app().move({ documentId: 'sidebar-29', targetGroup: 'reading', beforeId: null }));
  const initial = await order(page);
  const bottom = await list(page).evaluate(el => 32 + 30 * 32 - el.clientHeight);
  await expect(row(page, 'sidebar-29')).toHaveCount(0);
  await page.evaluate(() => window.shellTest.app().activate('sidebar-29'));
  await expect(row(page, 'sidebar-29')).toBeInViewport({ ratio: 1 });
  await expect(reader).toBeFocused();
  expect(await order(page)).toEqual(initial);
  expect(await reader.evaluate(el => ({ top: el.scrollTop, generation: window.shellTest.snapshot().generation }))).toEqual(before);
  await expect(list(page)).toHaveJSProperty('scrollTop', bottom);
  await list(page).evaluate(el => { el.scrollTop -= 12; });
  await page.evaluate(() => window.shellTest.app().activate('sidebar-29'));
  await expect(list(page)).toHaveJSProperty('scrollTop', bottom);
  expect(await order(page)).toEqual(initial);
});

test('failed and superseded opens never scroll to the old or new row', async ({ page }) => {
  await openList(page);
  const initial = await order(page);
  await list(page).evaluate(el => { el.scrollTop = 420; });
  await page.evaluate(async () => {
    const s = window.shellTest;
    s.holdReads(true);
    await s.app().activate('sidebar-28');
    s.fail('sidebar-0', true);
    await s.app().activate('sidebar-0');
    s.holdReads(false);
  });
  await page.waitForFunction(() => !window.shellTest.snapshot().pending);
  await expect(list(page)).toHaveJSProperty('scrollTop', 420);
  expect(await order(page)).toEqual(initial);
});

test('cancelling a picker and superseding a slow open do not promote or reveal either target', async ({ page }) => {
  await openList(page);
  const initial = await order(page);
  await list(page).evaluate(el => { el.scrollTop = 400; });
  await page.evaluate(async () => {
    const s = window.shellTest;
    s.holdReads(true);
    await s.app().activate('sidebar-28');
    s.picker([]);
    await s.app().open();
    s.holdReads(false);
  });
  await page.waitForFunction(() => !window.shellTest.snapshot().pending);
  expect(await order(page)).toEqual(initial);
  await expect(list(page)).toHaveJSProperty('scrollTop', 400);
});

test('a visible target interrupts an in-flight reveal without jumping back', async ({ page }) => {
  await openList(page);
  await page.evaluate(async () => {
    await window.shellTest.app().pin('sidebar-12');
    await window.shellTest.app().pin('sidebar-13');
    for (let i = 0; i < 12; i++) await window.shellTest.app().pin('sidebar-' + i);
  });
  await list(page).evaluate(el => { el.scrollTop = 360; });
  await page.evaluate(() => window.shellTest.app().activate('sidebar-12'));
  await page.waitForFunction(() => document.querySelector('.document-list')!.scrollTop < 360);
  await page.evaluate(() => window.shellTest.app().activate('sidebar-7'));
  await expect(page.locator('.load-status')).toBeHidden();
  await page.waitForTimeout(550);
  await expect(row(page, 'sidebar-7')).toBeInViewport({ ratio: 1 });
});

test('a picker reopening the active file reveals a clipped bottom edge and honors reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openList(page);
  await page.evaluate(async () => {
    for (let i = 1; i <= 15; i++) await window.shellTest.app().pin('sidebar-' + i);
    await window.shellTest.open(['sidebar-0']);
  });
  await expect(page.locator('.load-status')).toBeHidden();
  expect((await order(page)).readingIds[0]).toBe('sidebar-0');
  await expect(row(page, 'sidebar-0')).toBeInViewport({ ratio: 1 });
  const top = await list(page).evaluate(el => {
    const top = el.scrollTop;
    el.scrollTop -= 14;
    return top;
  });
  await page.evaluate(async () => {
    window.shellTest.picker(['sidebar-0']);
    await window.shellTest.app().open();
  });
  await page.waitForFunction(() => !window.shellTest.snapshot().pending);
  expect(await list(page).evaluate(el => el.scrollTop)).toBe(top);
  await expect(row(page, 'sidebar-0')).toBeInViewport({ ratio: 1 });
});

test('a filtered-out reopen keeps the query, result position, focus and original scroll anchor', async ({ page }) => {
  await openList(page);
  const search = page.getByRole('searchbox');
  await list(page).evaluate(el => { el.scrollTop = 300; });
  await search.fill('matched');
  await page.waitForFunction(() => window.shellTest.searches().length === 1);
  await page.evaluate(() => window.shellTest.finishSearch(0, window.shellTest.searches()[0].targets.map(documentId =>
    documentId === 'sidebar-0' ? { documentId, status: 'unmatched' } : { documentId, status: 'matched', source: 'path' })));
  await expect(page.locator('.list-search-status')).toContainText('Results');
  await list(page).evaluate(el => { el.scrollTop = 120; });
  await page.evaluate(() => window.shellTest.open(['sidebar-0']));
  await expect(page.locator('.load-status')).toBeHidden();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('matched');
  await expect(list(page)).toHaveJSProperty('scrollTop', 120);
  await search.press('Escape');
  await expect(list(page)).toHaveJSProperty('scrollTop', 300);
});
