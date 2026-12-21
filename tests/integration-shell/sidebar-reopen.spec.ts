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
  await expect(row(page, 'sidebar-0')).toHaveCount(0);
}

// Check the browser request and the final geometry separately. Under load a
// compositor can finish a smooth scroll between two main-thread scroll events.
async function expectSlide(page: Page, id: string, up: boolean) {
  const { before, immediate, requests } = await list(page).evaluate(async (el, id) => {
    const before = el.scrollTop, requests: ScrollToOptions[] = [];
    const scrollTo = el.scrollTo;
    el.scrollTo = new Proxy(scrollTo, {
      apply(target, receiver, args) {
        if (typeof args[0] === 'object') requests.push(args[0]);
        return Reflect.apply(target, receiver, args);
      },
    });
    try {
      await window.shellTest.open([id, id]);
      return { before, immediate: el.scrollTop, requests };
    } finally { el.scrollTo = scrollTo; }
  }, id);
  expect(immediate).toBe(before);
  expect(requests).toContainEqual({ behavior: 'smooth', top: expect.any(Number) });
  await expect(row(page, id)).toBeInViewport({ ratio: 1 });
  await expect(row(page, id)).toHaveAttribute('aria-current', 'page');
  const after = await list(page).evaluate(el => el.scrollTop);
  expect(up ? after < before : after > before).toBe(true);
}

test('reopens slide both ways through unmounted rows and preserve manual and pinned order', async ({ page }) => {
  await openList(page);
  await page.evaluate(async () => {
    const app = window.shellTest.app();
    await app.pin('sidebar-29');
    await app.pin('sidebar-28');
    app.move({ documentId: 'sidebar-26', targetGroup: 'reading', beforeId: 'sidebar-27' });
  });
  const initial = await order(page);
  expect(initial.readingIds.slice(0, 2)).toEqual(['sidebar-26', 'sidebar-27']);
  await page.getByRole('searchbox').focus();
  await expectSlide(page, 'sidebar-0', false);
  await expect(row(page, initial.pinnedIds[0])).toHaveCount(0);
  await expectSlide(page, initial.pinnedIds[0], true);
  await expect(page.getByRole('searchbox')).toBeFocused();
  expect(await order(page)).toEqual(initial);
  await page.evaluate(() => window.shellTest.restart());
  expect(await order(page)).toEqual(initial);
});

test('reveals the same active row without reloading, scrolling the reader or taking focus', async ({ page }) => {
  await openList(page);
  const reader = page.locator('.qf-md-source');
  await reader.focus();
  const before = await reader.evaluate(el => {
    el.scrollTop = 240;
    return { top: el.scrollTop, generation: window.shellTest.snapshot().generation };
  });
  await list(page).evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect(row(page, 'sidebar-29')).toHaveCount(0);
  await page.evaluate(() => window.shellTest.app().activate('sidebar-29'));
  await expect(row(page, 'sidebar-29')).toBeInViewport({ ratio: 1 });
  await expect(reader).toBeFocused();
  expect(await reader.evaluate(el => ({ top: el.scrollTop, generation: window.shellTest.snapshot().generation }))).toEqual(before);
  await expect(list(page)).toHaveJSProperty('scrollTop', 32);
  await list(page).evaluate(el => { el.scrollTop += 12; });
  await page.evaluate(() => window.shellTest.app().activate('sidebar-29'));
  await expect(list(page)).toHaveJSProperty('scrollTop', 32);
});

test('a visible target cancels an older reveal and repeated arrow keys keep their neighbors', async ({ page }) => {
  await openList(page);
  const initial = await order(page);
  await page.evaluate(async () => {
    await window.shellTest.app().activate('sidebar-0');
    await window.shellTest.app().activate('sidebar-29');
  });
  await expect(page.locator('.load-status')).toBeHidden();
  const result = await list(page).evaluate(async el => {
    let scrolls = 0;
    el.addEventListener('scroll', () => scrolls++);
    await window.shellTest.open(['sidebar-29']);
    const ids = [];
    el.querySelector<HTMLElement>('.active .doc-activate')!.focus({ preventScroll: true });
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp']) {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      ids.push(window.shellTest.snapshot().activeDocumentId);
    }
    await window.shellTest.app().flush();
    return { ids, scrolls, top: el.scrollTop };
  });
  expect(result).toEqual({ ids: ['sidebar-28', 'sidebar-27', 'sidebar-26', 'sidebar-27', 'sidebar-28'], scrolls: 0, top: 0 });
  await expect(row(page, 'sidebar-28')).toBeFocused();
  expect(await order(page)).toEqual(initial);
});

test('a picker reopening the active file reveals a clipped bottom edge and honors reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openList(page);
  await page.evaluate(() => window.shellTest.app().activate('sidebar-0'));
  const top = await list(page).evaluate(el => {
    const top = el.scrollTop;
    el.scrollTop -= 14;
    return top;
  });
  await page.evaluate(async () => {
    window.shellTest.picker(['sidebar-0']);
    await window.shellTest.app().open();
  });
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
