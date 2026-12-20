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
  const search = page.getByRole('searchbox', { name: 'Search files', exact: true });
  const status = page.locator('.list-search-status');
  const list = page.locator('.document-list');
  const active = () => page.evaluate(() => window.shellTest.snapshot().activeDocumentId);
  const searches = () => page.evaluate(() => window.shellTest.searches());
  const rows = () => list.locator('.doc-row').evaluateAll(nodes => nodes.map(node => (node as HTMLElement).dataset.documentId));
  await expect(page.locator('.load-status')).toBeHidden();
  const initialOrder = await page.evaluate(() => window.shellTest.snapshot().order);
  await page.locator('.sidebar-toggle').click();
  await expect(search).toBeHidden();
  await page.keyboard.press('Meta+Shift+f');
  await expect(search).toBeHidden();
  await page.keyboard.press('Meta+k');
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
  expect(await page.evaluate(() => window.shellTest.snapshot().order)).toEqual(initialOrder);
  await page.keyboard.press('Enter');
  await expect.poll(active).toBe('sidebar-29');
  const selected = list.getByRole('listitem').last();
  await expect(selected).toHaveAttribute('aria-setsize', '1');

  const promoted = { pinnedIds: initialOrder.pinnedIds, readingIds: ['sidebar-29', ...initialOrder.readingIds.filter(id => id !== 'sidebar-29')] };
  await expect.poll(() => page.evaluate(() => window.shellTest.snapshot().order)).toEqual(promoted);
  const rect = await selected.boundingBox();
  await page.mouse.move(rect!.x + 20, rect!.y + 12);
  await page.mouse.down();
  await page.mouse.move(rect!.x + 25, rect!.y - 35, { steps: 4 });
  await page.mouse.up();
  expect(await page.locator('.document-drag-ghost').count()).toBe(0);
  expect(await page.evaluate(() => window.shellTest.snapshot().order)).toEqual(promoted);
  await search.focus();
  await search.press('Escape');
  await expect(status).toBeHidden();
  await expect(search).toHaveValue('');
  // The same anchor row now follows one extra result in the unfiltered list.
  expect(await list.evaluate(node => node.scrollTop)).toBe(anchor + rect!.height);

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
  await page.keyboard.press('Meta+k');
  await expect(search).toBeFocused();
  await page.evaluate(() => window.shellTest.picker(['pdf']));
  await page.keyboard.press('Meta+o');
  await expect.poll(() => page.evaluate(() => window.shellTest.counts().pickerCalls)).toBe(1);
  await expect(page.locator('.qf-pdf-canvas').first()).toBeVisible();
});

test('rapid typing keeps the original lower viewport priority until the query is cleared', async ({ page }) => {
  await page.goto('/tests/integration-shell/fixture.html');
  await page.waitForFunction(() => !!window.shellTest);
  await page.evaluate(() => window.shellTest.openMany());
  const list = page.locator('.document-list');
  const search = page.getByRole('searchbox');
  const searches = () => page.evaluate(() => window.shellTest.searches());
  await expect(page.locator('.load-status')).toBeHidden();
  const order = await page.evaluate(() => window.shellTest.snapshot().order.readingIds);

  const scroll = await list.evaluate(node => { node.scrollTop = 720; return node.scrollTop; });
  expect(scroll).toBeGreaterThan(200);
  await search.fill('single edit');
  await expect.poll(async () => (await searches()).length).toBe(1);
  const first = (await searches())[0].targets;
  expect(first[0]).not.toBe(order[0]);
  await search.press('Escape');
  expect(await list.evaluate(node => node.scrollTop)).toBe(scroll);

  await search.evaluate((input: HTMLInputElement) => {
    for (const value of ['t', 'tw', 'two']) {
      input.value = value;
      input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    }
  });
  await expect.poll(async () => (await searches()).length).toBe(2);
  expect((await searches())[1]).toMatchObject({ terms: ['two'], targets: first });
  await search.press('Escape');

  await list.evaluate(node => { node.scrollTop = 0; });
  await search.fill('new viewport');
  await expect.poll(async () => (await searches()).length).toBe(3);
  expect((await searches())[2].targets).toEqual(order);
});
