import { test, expect, type Page } from '@playwright/test';
import type {} from './fixture';
import type {} from '../product-editing/fixture';

const errors = new WeakMap<Page, string[]>();
test.beforeEach(async ({ page }) => { const list: string[] = []; errors.set(page, list); page.on('pageerror', error => list.push(error.message)); });
test.afterEach(async ({ page }) => { expect(errors.get(page)).toEqual([]); });
async function start(page: Page, count = 1000, pinned = 100, active: string | null = 'd0') {
  await page.goto('/tests/m03-1/fixture.html'); await page.waitForFunction(() => !!window.m1);
  await page.evaluate(([count, pinned, active]) => window.m1.setup(count as number, pinned as number, active as string | null), [count, pinned, active]);
}
const active = (page: Page) => page.evaluate(() => window.m1.state().activeDocumentId);
const row = (page: Page, id: string) => page.locator(`.doc-row[data-document-id="${id}"]`);

test('blank/brand/heading focus, ordinary buttons and true hover ownership', async ({ page }) => {
  await start(page, 4, 2);
  for (const selector of ['.brand', '.pinned h2', '.recent h2']) {
    await page.locator(selector).click(); await expect(page.locator('.sidebar')).toBeFocused();
    await page.keyboard.press('ArrowDown');
  }
  expect(await active(page)).toBe('d3');
  const search = page.getByRole('searchbox', { name: 'Search reading list' });
  await search.focus(); await page.keyboard.press('ArrowUp');
  expect(await active(page)).toBe('d3'); await expect(search).toBeFocused();
  await page.keyboard.press('Enter'); expect(await page.evaluate(() => window.m1.opens())).toBe(0);
  await page.locator('.toolbar-end button').nth(2).focus(); await page.locator('.sidebar').hover(); await page.keyboard.press('ArrowDown');
  expect(await active(page)).toBe('d3'); await expect(page.locator('.toolbar-end button').nth(2)).toBeFocused();
  await page.locator('.document-list').click({ position: { x: 20, y: 500 } }); await expect(page.locator('.sidebar')).toBeFocused();
  await page.keyboard.press('ArrowDown'); expect(await active(page)).toBe('d3');
});

test('hover-only icons keep container focus and width, and hidden focused icons return safely', async ({ page }) => {
  await start(page, 4, 0);
  await page.mouse.move(1100, 700); await page.locator('.sidebar').focus();
  const initial = await row(page, 'd0').locator('.filename-label').evaluate(node => node.clientWidth);
  await expect(row(page, 'd0').locator('.doc-actions')).toBeHidden();
  await page.keyboard.press('ArrowDown'); await expect(page.locator('.sidebar')).toBeFocused();
  await expect(row(page, 'd1').locator('.doc-actions')).toBeHidden();
  expect(await row(page, 'd1').locator('.filename-label').evaluate(node => node.clientWidth)).toBe(initial);
  await row(page, 'd0').hover(); const pin = row(page, 'd0').locator('.doc-actions button').first(); await pin.focus();
  await page.mouse.move(1100, 700); await expect(row(page, 'd0').locator('.doc-actions')).toBeHidden(); await expect(page.locator('.sidebar')).toBeFocused();
  await page.keyboard.press('ArrowDown'); expect(await active(page)).toBe('d2');
  await row(page, 'd0').hover(); await pin.focus(); await page.keyboard.press('Enter');
  expect(await page.evaluate(() => document.querySelector('.sidebar')!.contains(document.activeElement))).toBe(true);
  await page.mouse.move(1100, 700); await expect(page.locator('.sidebar')).toBeFocused();
  await row(page, 'd0').hover(); const close = row(page, 'd0').locator('.close-document'); await close.focus(); await page.keyboard.press('Enter');
  await expect(row(page, 'd0')).toHaveCount(0); await expect(page.locator('.sidebar')).toBeFocused();
});

test('no-active and empty boundaries, complete order from active instead of row focus', async ({ page }) => {
  await start(page, 1000, 100, null); await page.locator('.sidebar').focus(); await page.keyboard.press('ArrowUp');
  expect(await active(page)).toBe('d999'); await page.keyboard.press('ArrowDown'); expect(await active(page)).toBe('d999');
  await page.evaluate(() => window.m1.active('d99')); await page.keyboard.press('ArrowDown'); expect(await active(page)).toBe('d100');
  await page.evaluate(() => { window.m1.shell().focusDocument('d0'); window.m1.active('d500'); });
  await page.keyboard.press('ArrowDown'); expect(await active(page)).toBe('d501');
  await start(page, 10, 5, null); await page.locator('.sidebar').focus(); await page.keyboard.press('ArrowDown'); expect(await active(page)).toBe('d0');
  await page.keyboard.press('ArrowUp'); expect(await active(page)).toBe('d0');
  await start(page, 0, 0, null); await page.locator('.sidebar').focus(); await page.keyboard.press('ArrowDown'); expect(await active(page)).toBeNull();
});

test('input/composition/modifiers/consumed events and separator exclude navigation', async ({ page }) => {
  await start(page, 20, 2);
  const result = await page.evaluate(() => {
    const sidebar = document.querySelector<HTMLElement>('.sidebar')!;
    for (const tag of ['input', 'textarea', 'select', 'div']) {
      const input = document.createElement(tag); if (tag === 'div') input.contentEditable = 'plaintext-only'; sidebar.append(input); input.focus();
      input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown' })); input.remove();
    }
    sidebar.focus();
    for (const init of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { shiftKey: true }, { isComposing: true }]) sidebar.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown', ...init }));
    const consumed = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowDown' }); consumed.preventDefault(); sidebar.dispatchEvent(consumed);
    return window.m1.state().activeDocumentId;
  });
  expect(result).toBe('d0'); await page.locator('.sidebar-separator').focus(); await page.keyboard.press('ArrowDown'); expect(await active(page)).toBe('d0');
});

test('1000/10000 bounded rows, offscreen navigation and focused-row recycling', async ({ page }, testInfo) => {
  const observations: unknown[] = [];
  for (const viewport of [{ width: 1180, height: 800 }, { width: 800, height: 560 }]) for (const count of [1000, 10000]) {
    await page.setViewportSize(viewport);
    await start(page, count, count / 10); await expect(page.locator('.doc-row')).not.toHaveCount(0);
    expect(await page.locator('.doc-row').count()).toBeLessThanOrEqual(200);
    await page.evaluate(() => window.m1.shell().focusDocument('d0'));
    await page.locator('.document-list').evaluate(node => { node.scrollTop = node.scrollHeight; });
    await expect(row(page, `d${count - 1}`)).toBeVisible(); await expect(page.locator('.sidebar')).toBeFocused();
    expect(await page.locator('.doc-row').count()).toBeLessThanOrEqual(200);
    await page.evaluate(() => window.m1.active('d0'));
    for (let index = 0; index < 105; index++) await page.keyboard.press('ArrowDown');
    expect(await active(page)).toBe('d105'); await expect(row(page, 'd105')).toBeVisible();
    await expect(page.locator('.sidebar')).toBeFocused();
    observations.push({ count, viewport, mountedRows: await page.locator('.doc-row').count(), active: await active(page), focus: await page.locator('.sidebar').evaluate(node => node === document.activeElement) });
  }
  await testInfo.attach('scale-observations.json', { body: JSON.stringify(observations), contentType: 'application/json' });
});

test('logical drag across groups including empty pinned, cancellation and next click', async ({ page }) => {
  await start(page, 1000, 0); const source = row(page, 'd0').locator('.doc-activate'); const rect = await source.boundingBox();
  await page.mouse.move(rect!.x + 35, rect!.y + 17); await page.mouse.down(); await page.mouse.move(rect!.x + 45, rect!.y + 28);
  await expect(page.locator('.pinned')).toBeVisible(); const target = await page.locator('.pinned h2').boundingBox();
  await page.mouse.move(target!.x + 35, target!.y + 20); await page.mouse.up();
  expect(await page.evaluate(() => window.m1.state().order.pinnedIds)).toEqual(['d0']);
  expect(await page.evaluate(() => window.m1.moves().length)).toBe(1);
  const moved = await row(page, 'd0').locator('.doc-activate').boundingBox();
  await page.mouse.move(moved!.x + 30, moved!.y + 17); await page.mouse.down(); await page.mouse.move(moved!.x + 42, moved!.y + 30);
  await page.keyboard.press('Escape'); await page.mouse.up();
  expect(await page.evaluate(() => window.m1.moves().length)).toBe(1);
  await start(page, 0, 0, null);
  await page.locator('.empty-state .open-primary').click(); expect(await page.evaluate(() => window.m1.opens())).toBe(1);
});

test('drag auto-scroll keeps capture after source unmount and commits one offscreen target', async ({ page }) => {
  await start(page, 1000, 100); const source = await row(page, 'd0').locator('.doc-activate').boundingBox();
  await page.mouse.move(source!.x + 30, source!.y + 17); await page.mouse.down(); await page.mouse.move(source!.x + 42, source!.y + 30);
  const list = await page.locator('.document-list').boundingBox(); await page.mouse.move(list!.x + 70, list!.y + list!.height - 3);
  await expect.poll(() => page.locator('.document-list').evaluate(node => node.scrollTop)).toBeGreaterThan(700);
  await expect(row(page, 'd0')).toHaveCount(0);
  await page.mouse.up(); expect(await page.evaluate(() => window.m1.moves().length)).toBe(1);
  expect(await active(page)).toBe('d0'); expect(await page.locator('.document-drag-ghost').count()).toBe(0);
});

test('tree defaults, visible ancestor, nested focus collapse and keyboard navigation', async ({ page }) => {
  await start(page, 3, 1);
  await page.evaluate(() => {
    const item = (id: string, children: any[] = []): any => ({ id, label: id, level: 2, target: { kind: 'markdown', blockId: id, sourceLine: 0 }, children });
    window.m1.shell().setOutline([item('A', [item('B', [item('C')])])]); window.m1.shell().setCurrentHeading('C');
  });
  await expect(page.getByRole('treeitem', { name: 'A', exact: true })).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('treeitem', { name: 'B', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('treeitem', { name: 'C', exact: true })).toHaveCount(0);
  await expect(page.getByRole('treeitem', { name: 'B', exact: true })).toHaveAttribute('aria-current', 'location');
  await page.getByRole('treeitem', { name: 'B', exact: true }).focus(); await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('treeitem', { name: 'C', exact: true })).toBeFocused();
  await page.getByRole('button', { name: '折叠 B', exact: true }).click(); await expect(page.getByRole('treeitem', { name: 'B', exact: true })).toBeFocused();
  await page.keyboard.press('Enter'); expect(await page.evaluate(() => window.m1.navigations().length)).toBe(1);
  await page.keyboard.press('Tab'); await expect(page.getByRole('treeitem', { name: 'B', exact: true })).not.toBeFocused();
});

test('PDF group disables only its title navigation and retains enabled subtree semantics', async ({ page }, testInfo) => {
  await start(page, 3, 1);
  await page.evaluate(() => window.m1.shell().setOutline([{ id: 'pdf-group', label: 'PDF Group', level: 1, target: null,
    children: [{ id: 'pdf-child', label: 'Page 7', level: 2, target: { kind: 'pdf', page: 7, x: null, y: null }, children: [] }] }]));
  const group = page.getByRole('treeitem', { name: 'PDF Group', exact: true }), child = page.getByRole('treeitem', { name: 'Page 7', exact: true });
  await expect(group).not.toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByRole('button', { name: 'PDF Group（无有效目标）', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Page 7', exact: true })).toBeEnabled();
  const snapshot = await page.getByRole('tree').ariaSnapshot();
  expect(snapshot).not.toMatch(/treeitem "PDF Group"[^\n]*\[disabled\]/);
  await testInfo.attach('pdf-group-aria.txt', { body: snapshot, contentType: 'text/plain' });
  await group.focus(); await page.keyboard.press('Enter'); expect(await page.evaluate(() => window.m1.navigations().length)).toBe(0);
  await page.keyboard.press('ArrowLeft'); await expect(child).toHaveCount(0); await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
  await expect(child).toBeFocused(); await page.keyboard.press('Enter');
  expect(await page.evaluate(() => window.m1.navigations())).toEqual([{ kind: 'pdf', page: 7, x: null, y: null }]);
});

test('long tree Home/End and cross-screen arrows reveal titles in the outline viewport only', async ({ page }) => {
  await start(page, 3, 1);
  await page.evaluate(() => {
    const children = Array.from({ length: 250 }, (_, i) => ({ id: `chapter-${i}`, label: `Chapter ${i}`, level: 2, children: [], target: { kind: 'markdown' as const, blockId: `chapter-${i}`, sourceLine: i } }));
    window.m1.shell().setOutline([{ id: 'root', label: 'Root', level: 1, children, target: { kind: 'markdown', blockId: 'root', sourceLine: 0 } }]);
    const reader = document.createElement('div'); reader.id = 'reader-scroll-probe'; reader.style.cssText = 'height:400px;overflow:auto'; reader.innerHTML = '<p style="height:4000px">Body</p>';
    document.querySelector('.renderer-mount')!.append(reader); reader.scrollTop = 900;
  });
  const root = page.getByRole('treeitem', { name: 'Root', exact: true }); await root.focus();
  const visibleTitle = () => page.evaluate(() => {
    const focused = document.activeElement as HTMLElement, label = focused.querySelector<HTMLElement>(':scope > .outline-item')!, viewport = document.querySelector<HTMLElement>('.outline-tree')!;
    const rect = label.getBoundingClientRect(), bounds = viewport.getBoundingClientRect();
    return rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1;
  });
  await page.keyboard.press('End'); await expect(page.getByRole('treeitem', { name: 'Chapter 249', exact: true })).toBeFocused(); expect(await visibleTitle()).toBe(true);
  await page.keyboard.press('Home'); await expect(root).toBeFocused(); expect(await visibleTitle()).toBe(true);
  for (let i = 0; i < 40; i++) await page.keyboard.press('ArrowDown'); expect(await visibleTitle()).toBe(true);
  await page.keyboard.press('ArrowLeft'); await expect(root).toBeFocused(); expect(await visibleTitle()).toBe(true);
  expect(await page.locator('#reader-scroll-probe').evaluate(node => node.scrollTop)).toBe(900);
  expect(await page.evaluate(() => window.m1.navigations().length)).toBe(0);
});

test('split minimum, Home/doubleclick and ratio cancellation preserve full policy', async ({ page }) => {
  await start(page, 3, 1); await page.evaluate(() => window.m1.split());
  const separator = page.locator('#split .rw-separator'), source = page.locator('#split .rw-source');
  expect((await source.boundingBox())!.width).toBe(260); await separator.focus(); await page.keyboard.press('ArrowRight');
  expect(await page.evaluate(() => window.m1.preference().mode)).toBe('ratio');
  await page.keyboard.press('Home'); expect(await page.evaluate(() => window.m1.preference())).toEqual({ mode: 'minimum' });
  const rect = await separator.boundingBox(); await page.mouse.move(rect!.x, rect!.y + 60); await page.mouse.down(); await page.mouse.move(rect!.x + 150, rect!.y + 60);
  await page.keyboard.press('Escape'); await page.mouse.up(); expect(await page.evaluate(() => window.m1.preference())).toEqual({ mode: 'minimum' });
  expect((await source.boundingBox())!.width).toBe(260);
  await separator.focus(); await page.keyboard.press('End'); await separator.dblclick(); expect(await page.evaluate(() => window.m1.preference())).toEqual({ mode: 'minimum' });
  await page.locator('#split').evaluate(node => { node.style.width = '521px'; });
  await separator.focus(); await page.keyboard.press('Home'); expect((await source.boundingBox())!.width).toBe(260);
});

test('actual product keeps EditorState, new mode order and minimum source width', async ({ page }, testInfo) => {
  await page.goto('/tests/product-editing/fixture.html'); await page.waitForFunction(() => !!window.productTest);
  await page.evaluate(() => window.productTest.open(['md'])); await expect(page.locator('.qf-md-preview')).toBeVisible();
  await expect(page.locator('.outline-tree').getByRole('treeitem').first()).toBeVisible();
  await expect(page.locator('.outline-tree')).not.toContainText('打开文档后查看大纲');
  expect(await page.locator('.outline-tree').evaluate(node => [...node.childNodes].filter(child => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()).length)).toBe(0);
  expect(await page.locator('.rw-modes button').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')))).toEqual(['预览视图', '源文视图', '双栏视图']);
  await page.evaluate(() => { (window as any).m1EditorState = window.productTest.app().editing!.workspace.editor.view.state; });
  await page.getByRole('button', { name: '双栏视图', exact: true }).click();
  await expect(page.locator('.rw-source')).toBeVisible(); expect((await page.locator('.rw-source').boundingBox())!.width).toBe(260);
  await testInfo.attach('product-split.png', { body: await page.screenshot(), contentType: 'image/png' });
  await page.getByRole('button', { name: '预览视图', exact: true }).click();
  expect(await page.evaluate(() => (window as any).m1EditorState === window.productTest.app().editing!.workspace.editor.view.state)).toBe(true);
});

test('actual controller keeps sidebar context and final document when an older load is delayed', async ({ page }) => {
  await page.goto('/tests/product-editing/fixture.html'); await page.waitForFunction(() => !!window.productTest);
  await page.evaluate(() => window.productTest.open(['md', 'other'])); await expect(page.locator('.qf-md-preview')).toBeVisible();
  await page.evaluate(() => window.productTest.holdRead('md')); await page.locator('.brand').click();
  await page.evaluate(() => window.productTest.app().editing!.workspace.editor.view.dispatch({ changes: { from: 0, insert: 'M1 preserved draft\n' } }));
  for (let index = 0; index < 50; index++) { await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowUp'); }
  await page.evaluate(() => window.productTest.holdRead(null));
  await expect.poll(() => page.evaluate(() => window.productTest.snapshot().activeDocumentId)).toBe('other');
  await expect(page.locator('.sidebar')).toBeFocused(); await expect(page.locator('.qf-md-preview')).toContainText('Other');
  expect(await page.evaluate(() => window.productTest.buffer('other'))).toMatchObject({ dirty: true, text: expect.stringContaining('M1 preserved draft') });
});
