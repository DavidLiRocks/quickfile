import { expect, test } from '@playwright/test';
import type {} from './fixture';

test('reading-list query handles IME, all virtual rows, ordering, focus, cancellation and session restore', async ({ page }) => {
  await page.goto('/tests/integration-shell/fixture.html');
  await page.waitForFunction(() => !!window.shellTest);
  await page.evaluate(async () => {
    await window.shellTest.openMany();
    await window.shellTest.app().pin('sidebar-1');
    await window.shellTest.app().activate('sidebar-0');
  });
  const search = page.getByRole('searchbox', { name: 'Search reading list' });
  const status = page.locator('.list-search-status');
  const list = page.locator('.document-list');
  const active = () => page.evaluate(() => window.shellTest.snapshot().activeDocumentId);
  const searches = () => page.evaluate(() => window.shellTest.searches());
  const rows = () => list.locator('.doc-row').evaluateAll(nodes => nodes.map(node => (node as HTMLElement).dataset.documentId));
  const initialOrder = await page.evaluate(() => window.shellTest.snapshot().order);
  await page.locator('.sidebar-toggle').click();
  await expect(search).toBeHidden();
  await page.keyboard.press('Meta+Shift+f');
  await expect(search).toBeFocused();
  const anchor = await list.evaluate(node => { node.scrollTop = 140; return node.scrollTop; });

  await search.evaluate((input: HTMLInputElement) => {
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    input.value = '季';
    input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape', cancelable: true }));
  });
  await page.waitForTimeout(300);
  expect(await searches()).toHaveLength(0);
  await expect(search).toHaveValue('季');
  await search.evaluate((input: HTMLInputElement) => {
    input.value = '季度\u0085budget　季度';
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
  });
  await expect(status).toHaveText('Searching…');
  await expect.poll(async () => (await searches()).length).toBe(1);
  const [first] = await searches();
  expect(first.terms).toEqual(['季度', 'budget']);
  expect(first.targets).toHaveLength(30);
  expect(first.targets).toContain('sidebar-29');
  await search.fill(' a.b   -draft ');
  await expect.poll(async () => (await searches()).length).toBe(2);
  expect((await searches())[0].aborted).toBe(true);
  expect((await searches())[1].terms).toEqual(['a.b', '-draft']);
  await page.evaluate(() => {
    window.shellTest.finishSearch(0, [{ documentId: 'sidebar-0', status: 'matched', source: 'path' }]);
    window.shellTest.finishSearch(1, [
      { documentId: 'sidebar-29', status: 'matched', source: 'content' },
      { documentId: 'sidebar-1', status: 'matched', source: 'path' },
      ...window.shellTest.searches()[1].targets.filter(id => !['sidebar-29', 'sidebar-1'].includes(id))
        .map(documentId => ({ documentId, status: 'unmatched' as const })),
    ]);
  });
  await expect(status).toContainText('Results');
  expect(await rows()).toEqual(['sidebar-1', 'sidebar-29']);
  expect(await active()).toBe('sidebar-0');
  await search.press('ArrowDown');
  await expect(list.locator('.doc-activate').first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(list.locator('.doc-activate').last()).toBeFocused();
  expect(await active()).toBe('sidebar-0');
  await page.keyboard.press('Enter');
  await expect.poll(active).toBe('sidebar-29');
  const selected = list.getByRole('listitem').last();
  await expect(selected).toHaveAttribute('aria-setsize', '1');

  const rect = await selected.boundingBox();
  await page.mouse.move(rect!.x + 20, rect!.y + 12);
  await page.mouse.down();
  await page.mouse.move(rect!.x + 25, rect!.y - 35, { steps: 4 });
  await page.mouse.up();
  expect(await page.locator('.document-drag-ghost').count()).toBe(0);
  expect(await page.evaluate(() => window.shellTest.snapshot().order)).toEqual(initialOrder);
  await search.focus();
  await search.press('Escape');
  await expect(status).toBeHidden();
  await expect(search).toHaveValue('');
  expect(await list.evaluate(node => node.scrollTop)).toBe(anchor);

  await search.fill('will cancel after remove');
  await expect.poll(async () => (await searches()).length).toBe(3);
  await page.evaluate(() => window.shellTest.app().close('sidebar-29'));
  await expect.poll(async () => (await searches()).length).toBe(4);
  expect((await searches())[3].targets).not.toContain('sidebar-29');
  await page.evaluate(() => window.shellTest.finishSearch(2, [{ documentId: 'sidebar-29', status: 'matched', source: 'path' }]));
  await search.focus();
  await search.press('Escape');
  expect((await searches())[3].aborted).toBe(true);
  await page.evaluate(() => window.shellTest.restart());
  await expect(search).toHaveValue('');
  const order = await page.evaluate(() => window.shellTest.snapshot().order);
  expect(order.pinnedIds).toEqual(initialOrder.pinnedIds);
  expect(order.readingIds).toEqual(initialOrder.readingIds.filter(id => id !== 'sidebar-29'));
});

test('Cmd+O from the search field still opens files', async ({ page }) => {
  await page.goto('/tests/integration-shell/fixture.html');
  await page.waitForFunction(() => !!window.shellTest);
  const search = page.getByRole('searchbox');
  await search.focus();
  await page.evaluate(() => window.shellTest.picker(['pdf']));
  await page.keyboard.press('Meta+o');
  await expect.poll(() => page.evaluate(() => window.shellTest.counts().pickerCalls)).toBe(1);
  await expect(page.locator('.qf-pdf-canvas').first()).toBeVisible();
});
