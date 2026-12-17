import { expect, test, type Page } from '@playwright/test';
import type {} from './fixture';

async function active(page: Page, id: string) {
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe(id);
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().pending)).toBeNull();
}

async function openFixture(page: Page, query = 'macos-titlebar&share=enabled') {
  await page.goto('/tests/product-editing/fixture.html?' + query);
  await page.waitForFunction(() => !!window.productTest);
}

for (const layout of [
  { name: 'macOS', query: 'macos-titlebar&share', toolbar: '.rw-toolbar' },
  { name: 'workspace', query: 'share', toolbar: '.workspace > .toolbar' },
]) {
  test(`${layout.name} outline divider aligns with the adjacent toolbar`, async ({ page }) => {
    await openFixture(page, layout.query);
    await page.evaluate(() => window.productTest.open(['md']));
    await active(page, 'md');

    const toolbar = page.locator(layout.toolbar);
    const outline = page.locator('.outline-panel > header');
    const divider = (node: Element) => ({
      bottom: node.getBoundingClientRect().bottom,
      border: getComputedStyle(node).borderBottom,
    });

    for (const width of [1180, 800]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(toolbar).toBeVisible();
      await expect(outline).toBeVisible();
      const expected = await toolbar.evaluate(divider);
      expect(expected.border).toMatch(/^1px solid /);
      expect(await outline.evaluate(divider)).toEqual(expected);
    }
  });
}

test('macOS toolbar stays aligned across sidebar changes, narrow windows and fullscreen', async ({ page }) => {
  await openFixture(page);
  const bar = page.locator('.app-shell > .toolbar');
  await expect(bar).toHaveAttribute('data-tauri-drag-region', '');
  await expect(page.locator('.brand,.sidebar-toggle-slot')).toHaveCount(0);
  await expect(bar.locator('.filename-text')).toHaveText('QuickFile');
  await expect(bar.locator('.file-back,.file-forward')).toHaveCount(2);
  await expect(bar.locator('.file-back')).toBeDisabled();
  await expect(bar.locator('.file-forward')).toBeDisabled();
  await page.evaluate(() => window.productTest.open(['md']));
  await active(page, 'md');
  const geometry = () => bar.evaluate(node => {
    const box = (selector: string) => node.querySelector(selector)!.getBoundingClientRect();
    const controls = ['.sidebar-toggle', '.file-back', '.file-forward', '.header-type', '.filename-label'].map(box);
    const left = controls.map(rect => rect.left);
    const centers = controls.map(rect => rect.top + rect.height / 2);
    return { left, centers, height: node.getBoundingClientRect().height, end: innerWidth - box('.toolbar-end').right,
      space: box('.toolbar-end').left - box('.filename-label').right };
  });
  const initial = await geometry();
  expect(initial.height).toBe(44);
  expect(initial.centers).toEqual([22, 22, 22, 22, 22]);
  expect(initial.end).toBe(12);
  expect(initial.left[0]).toBeGreaterThan(75);
  expect(initial.left).toEqual([...initial.left].sort((a, b) => a - b));
  expect(initial.left.at(-1)).toBeLessThan(260);
  expect(initial.space).toBeGreaterThan(100);
  await expect(page.locator('.sidebar')).toBeHidden();
  await bar.locator('.sidebar-toggle').click();
  await expect(page.locator('.sidebar')).toBeVisible();
  expect(await geometry()).toEqual(initial);
  await bar.locator('.sidebar-toggle').click();
  await expect(page.locator('.sidebar')).toBeHidden();
  await page.setViewportSize({ width: 800, height: 560 });
  await page.evaluate(async () => {
    const app = window.productTest.app(), entry = app.getSnapshot().documents.find(item => item.id === 'md')!;
    const displayPath = '/Projects/' + 'folder/'.repeat(30) + 'architecture.md';
    await app.acceptBatch({ successes: [{ inputIndex: 0, document: { ...entry, fileRef: entry.fileRef!, displayName: 'architecture.md', displayPath } }], failures: [] });
  });
  await expect(bar.locator('.filename-text .path-basename')).toHaveText('architecture.md');
  await expect.poll(() => bar.locator('.filename-text').evaluate(label => {
    const prefix = label.firstElementChild!, name = label.lastElementChild!;
    return prefix.scrollWidth > prefix.clientWidth && name.scrollWidth <= name.clientWidth
      && name.getBoundingClientRect().right <= label.getBoundingClientRect().right + 1;
  })).toBe(true);
  expect((await geometry()).end).toBe(12);
  await bar.locator('.filename-text .path-basename').click({ clickCount: 3 });
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('/Projects/' + 'folder/'.repeat(30) + 'architecture.md');
  await bar.locator('.share-trigger').click();
  await expect(page.locator('.share-menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await bar.locator('.toolbar-end button').last().click();
  await expect(bar).toBeHidden();
  await page.locator('.reader-fullscreen-exit').click();
  await expect(bar).toBeVisible();
});

test('macOS back and forward follow actual visits, prune closed files and branch on open', async ({ page }) => {
  await openFixture(page);
  const back = page.locator('.file-back'), forward = page.locator('.file-forward');
  for (const id of ['md', 'other', 'plain']) {
    await page.evaluate(value => window.productTest.open([value]), id);
    await active(page, id);
  }
  await back.click(); await active(page, 'other');
  await forward.click(); await active(page, 'plain');
  await page.keyboard.press('Alt+ArrowLeft'); await active(page, 'other');
  await page.keyboard.press('Alt+ArrowRight'); await active(page, 'plain');
  await back.click(); await active(page, 'other');
  await page.evaluate(() => window.productTest.open(['code'])); await active(page, 'code');
  await expect(forward).toBeDisabled();
  await page.locator('[data-document-id="md"] .doc-activate').click(); await active(page, 'md');
  await page.locator('[data-document-id="md"] .doc-activate').click();
  await back.click(); await active(page, 'code');
  await page.evaluate(() => window.productTest.app().close('other'));
  await back.click(); await active(page, 'md');
  await expect(back).toBeDisabled();
  await forward.click(); await active(page, 'code');
});
