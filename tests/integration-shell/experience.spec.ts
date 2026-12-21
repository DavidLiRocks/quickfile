import { test, expect, type Page } from '@playwright/test';
import type {} from './fixture';
async function start(page: Page, ids = ['md', 'other', 'html']) {
  await page.goto('/tests/integration-shell/fixture.html'); await page.waitForFunction(() => !!window.shellTest);
  await page.evaluate(ids => window.shellTest.open(ids), ids); await expect(page.locator('.load-status')).toBeHidden();
}
const row = (page: Page, id: string) => page.locator(`[data-document-id="${id}"] .doc-activate`);
async function order(page: Page) { return page.evaluate(() => window.shellTest.snapshot().order); }
async function ready(page: Page, id: string) {
  await expect.poll(() => page.evaluate(() => {
    const state = window.shellTest.snapshot();
    return state.documents.find(entry => entry.id === state.activeDocumentId && entry.status === 'ready')?.id;
  })).toBe(id);
}
async function drag(page: Page, id: string, destination: { x: number; y: number }) {
  const box = (await row(page, id).boundingBox())!;
  await page.mouse.move(box.x + 35, box.y + 18); await page.mouse.down();
  await page.mouse.move(box.x + 42, box.y + 18); await page.mouse.move(destination.x, destination.y, { steps: 6 }); await page.mouse.up();
}

test('same-name files, repeat opens, pins and manual order survive restart', async ({ page }) => {
  await start(page, ['html', 'pdf']);
  await page.evaluate(async () => {
    await window.shellTest.app().pin('html');
    await window.shellTest.app().pin('pdf');
    window.shellTest.picker(['md']);
    await window.shellTest.app().open();
  });
  await ready(page, 'md');
  await page.evaluate(() => window.shellTest.drop(['other']));
  await ready(page, 'other');
  const initial = { pinnedIds: ['html', 'pdf'], readingIds: ['other', 'md'] };
  expect(await order(page)).toEqual(initial);
  await row(page, 'md').click();
  await ready(page, 'md');
  await expect(row(page, 'md')).toBeFocused();
  await expect(page.locator('.qf-md-source')).toContainText('# Root');
  expect(await order(page)).toEqual(initial);
  await row(page, 'pdf').click();
  await ready(page, 'pdf');
  expect(await order(page)).toEqual(initial);
  await page.evaluate(() => window.shellTest.app().move({ documentId: 'other', targetGroup: 'reading', beforeId: null }));
  await page.evaluate(() => window.shellTest.restart());
  await ready(page, 'pdf');
  expect(await order(page)).toEqual({ pinnedIds: ['html', 'pdf'], readingIds: ['md', 'other'] });
  await page.evaluate(() => window.shellTest.open(['md', 'other', 'other']));
  await ready(page, 'other');
  expect(await order(page)).toEqual(initial);
});

test('a document link promotes an existing file only when its body opens', async ({ page }) => {
  await start(page, ['html', 'other', 'md']);
  await page.evaluate(() => window.shellTest.holdReads(true));
  await page.getByRole('link', { name: 'Next', exact: true }).click();
  await expect(row(page, 'html')).toHaveAttribute('aria-current', 'page');
  expect((await order(page)).readingIds).toEqual(['md', 'html', 'other']);
  await page.evaluate(() => window.shellTest.holdReads(false));
  await ready(page, 'html');
  expect((await order(page)).readingIds).toEqual(['html', 'md', 'other']);
});

test('late reads, failed opens, reload, restore and close fallback leave the list in place', async ({ page }) => {
  await start(page);
  const initial = { pinnedIds: [], readingIds: ['html', 'md', 'other'] };
  expect(await order(page)).toEqual(initial);
  await page.evaluate(() => window.shellTest.holdReads(true));
  await row(page, 'md').click();
  await expect(row(page, 'md')).toHaveAttribute('aria-current', 'page');
  expect(await order(page)).toEqual(initial);
  await page.evaluate(() => window.shellTest.fail('other', true));
  await row(page, 'other').click();
  await page.evaluate(() => window.shellTest.holdReads(false));
  await expect.poll(() => page.evaluate(() => window.shellTest.snapshot().pending)).toBeNull();
  expect(await page.evaluate(() => window.shellTest.snapshot().documents.find(doc => doc.id === 'other')?.status)).toBe('error');
  expect(await order(page)).toEqual(initial);
  await page.evaluate(async () => { window.shellTest.fail('other', false); await window.shellTest.app().reload(); });
  await ready(page, 'other');
  expect(await order(page)).toEqual(initial);
  await page.evaluate(() => window.shellTest.restart());
  await ready(page, 'other');
  expect(await order(page)).toEqual(initial);
  await page.evaluate(() => window.shellTest.app().close('other'));
  await ready(page, 'md');
  expect(await order(page)).toEqual({ pinnedIds: [], readingIds: ['html', 'md'] });
});

test('held and repeated arrows keep traversal stable at the edge and after Enter', async ({ page }) => {
  await start(page);
  await row(page, 'html').focus();
  await page.keyboard.down('ArrowDown');
  await ready(page, 'md');
  await page.waitForTimeout(450);
  expect((await order(page)).readingIds).toEqual(['html', 'md', 'other']);
  await page.keyboard.down('ArrowDown');
  await page.keyboard.down('ArrowDown');
  await page.keyboard.up('ArrowDown');
  await ready(page, 'other');
  for (const [key, id] of [['ArrowUp', 'md'], ['ArrowUp', 'html'], ['ArrowDown', 'md'], ['ArrowDown', 'other']]) {
    await page.waitForTimeout(500);
    await page.keyboard.press(key);
    await ready(page, id);
    await expect(row(page, id)).toBeFocused();
    expect((await order(page)).readingIds).toEqual(['html', 'md', 'other']);
  }
  await page.keyboard.press('Enter');
  expect(await order(page)).toEqual({ pinnedIds: [], readingIds: ['html', 'md', 'other'] });
  await expect(row(page, 'other')).toBeFocused();
  await expect(row(page, 'other')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.qf-md-source')).toContainText('# Other');
});

test('leaving the sidebar during a slow arrow selection preserves manual order through restart', async ({ page }) => {
  await start(page);
  await page.evaluate(() => {
    window.shellTest.app().move({ documentId: 'other', targetGroup: 'reading', beforeId: 'md' });
    window.shellTest.holdReads(true);
  });
  const initial = await order(page);
  await row(page, 'html').press('ArrowDown');
  await expect(row(page, 'other')).toBeFocused();
  await page.locator('.sidebar-toggle').focus();
  await page.evaluate(() => window.shellTest.holdReads(false));
  await ready(page, 'other');
  expect(await order(page)).toEqual(initial);
  await page.evaluate(() => window.shellTest.restart());
  await ready(page, 'other');
  expect(await order(page)).toEqual(initial);
});

test('opening a row near the end of the virtual list keeps that row visible and focused', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 560 });
  await start(page, ['md']);
  await page.evaluate(() => window.shellTest.openMany());
  await ready(page, 'sidebar-29');
  const initial = await order(page);
  const list = page.locator('.document-list');
  await list.hover({ trial: true });
  const top = await list.evaluate(node => { node.scrollTop = node.scrollHeight; return node.scrollTop; });
  const target = row(page, 'sidebar-27');
  await expect(target).toBeInViewport({ ratio: 1 });
  // Click the visible row without Playwright scrolling it into view first.
  const box = (await target.boundingBox())!;
  await page.mouse.click(box.x + 35, box.y + box.height / 2);
  await ready(page, 'sidebar-27');
  await expect(target).toBeInViewport({ ratio: 1 });
  await expect(target).toBeFocused();
  expect(await order(page)).toEqual(initial);
  await expect(list).toHaveJSProperty('scrollTop', top);
});

test('arrows synchronously cross groups, clamp, and retain sidebar focus while read and save are blocked', async ({ page }) => {
  await start(page); await page.evaluate(async () => { await window.shellTest.app().pin('md'); await window.shellTest.app().activate('md'); });
  await row(page, 'md').focus();
  const result = await page.evaluate(() => {
    window.shellTest.holdReads(true); window.shellTest.holdSaves(true);
    const selections: (string | null)[] = [];
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp', 'ArrowUp']) {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      selections.push(window.shellTest.snapshot().activeDocumentId);
    }
    return { selections, focus: (document.activeElement as HTMLElement).closest<HTMLElement>('[data-document-id]')?.dataset.documentId };
  });
  expect(result).toEqual({ selections: ['html', 'other', 'other', 'html', 'md', 'md'], focus: 'md' });
  await page.evaluate(() => { window.shellTest.holdReads(false); window.shellTest.holdSaves(false); });
  await expect(page.locator('.load-status')).toBeHidden(); await expect(row(page, 'md')).toBeFocused();
  expect(await order(page)).toEqual({ pinnedIds: ['md'], readingIds: ['html', 'other'] });
});

test('sidebar arrows select and focus adjacent files after Settings closes', async ({ page }) => {
  await page.goto('/tests/integration-shell/fixture.html?recent-generated=configured');
  await page.waitForFunction(() => !!window.shellTest);
  await page.evaluate(() => window.shellTest.open(['md', 'other']));
  await ready(page, 'other');
  await row(page, 'md').click();
  await ready(page, 'md');
  expect((await order(page)).readingIds).toEqual(['other', 'md']);
  await expect(row(page, 'md')).toBeFocused();

  await page.evaluate(() => window.shellTest.command('settings'));
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await expect(settings).toBeVisible();
  await page.keyboard.press('ArrowUp');
  await expect(row(page, 'md')).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();
  await expect(row(page, 'md')).toBeFocused();

  await page.keyboard.press('ArrowUp');
  await expect(row(page, 'other')).toHaveAttribute('aria-current', 'page');
  await expect(row(page, 'other')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(row(page, 'md')).toHaveAttribute('aria-current', 'page');
  await expect(row(page, 'md')).toBeFocused();
});

test('modified arrows and reader/outline keys do not select a sidebar document', async ({ page }) => {
  await start(page, ['md', 'other']); await row(page, 'other').focus(); await page.keyboard.press('Shift+ArrowUp');
  expect(await page.evaluate(() => window.shellTest.snapshot().activeDocumentId)).toBe('other');
  await page.locator('.qf-md-source').focus(); await page.keyboard.press('ArrowUp');
  expect(await page.evaluate(() => window.shellTest.snapshot().activeDocumentId)).toBe('other');
  await row(page, 'other').focus(); await page.keyboard.press('Shift+F10'); await page.keyboard.press('ArrowDown');
  expect(await page.evaluate(() => window.shellTest.snapshot().activeDocumentId)).toBe('other');
  await page.keyboard.press('Escape'); await expect(row(page, 'other')).toBeFocused();
});

test('single rows, action width, end ellipsis and shared type icons', async ({ page }, testInfo) => {
  await start(page, ['md']); await page.evaluate(() => window.shellTest.openMany()); await expect(page.locator('.load-status')).toBeHidden();
  await page.locator('.toolbar').click(); await page.mouse.move(650, 100);
  const selector = '[data-document-id="sidebar-19"]';
  const idle = await page.locator(selector).evaluate(el => ({ height: el.getBoundingClientRect().height,
    actions: getComputedStyle(el.querySelector('.doc-actions')!).display, width: el.querySelector('.filename-label')!.getBoundingClientRect().width,
    overflow: getComputedStyle(el.querySelector('.filename-text')!).textOverflow, textWidth: el.querySelector('.filename-text')!.getBoundingClientRect().width }));
  expect(idle.height).toBe(32); expect(idle.actions).toBe('none'); expect(idle.overflow).toBe('ellipsis'); expect(idle.textWidth).toBe(idle.width);
  await expect(page.locator('.doc-row.active')).toHaveCSS('border-radius', '10px');
  await page.locator(selector).hover();
  const hover = await page.locator(selector).evaluate(el => el.querySelector('.filename-label')!.getBoundingClientRect().width);
  const actions = page.locator(selector + ' .doc-actions');
  const buttons = actions.locator('.icon-button');
  const buttonSize = 22;
  await expect(buttons).toHaveCount(2);
  await expect(actions).toHaveCSS('gap', '0px');
  expect(idle.width - hover).toBe(2 * buttonSize);
  for (const action of await buttons.all()) {
    await expect(action).toHaveCSS('width', `${buttonSize}px`);
    await expect(action).toHaveCSS('height', `${buttonSize}px`);
    await expect(action).toHaveCSS('border-radius', '10px');
  }
  const typeIcon = page.locator(selector + ' .type-icon');
  await expect(typeIcon).toHaveCSS('width', '20px');
  await expect(typeIcon.locator('svg.qf-icon')).toBeVisible();
  await expect(typeIcon.locator('svg.qf-icon')).toHaveCSS('width', '16px');
  await expect(typeIcon).toHaveAttribute('data-icon', 'type-markdown');
  await expect(page.locator('.outline-panel header button')).toHaveCount(0);
  expect(await page.locator('.toolbar').evaluate(el => el.getBoundingClientRect().height)).toBe(44);
  await testInfo.attach('single-line-product-shell', { body: await page.screenshot(), contentType: 'image/png' });
});

test('the title follows the selected file glyph and color when switching formats', async ({ page }) => {
  await start(page, ['md', 'html', 'pdf']);
  const header = page.locator('.header-type');
  for (const [id, icon] of [['html', 'type-html'], ['pdf', 'type-pdf'], ['md', 'type-markdown']]) {
    const button = row(page, id);
    await button.click();
    const type = button.locator('.type-icon');
    await expect(type).toHaveAttribute('data-icon', icon);
    await expect(header).toHaveAttribute('data-icon', icon);
    for (const slot of [type, header]) {
      const glyph = slot.locator('svg.qf-icon');
      await expect(glyph).toBeVisible();
      await expect(glyph).toHaveCSS('width', '16px');
      await expect(glyph).toHaveCSS('height', '16px');
      await expect(glyph).toHaveCSS('stroke-width', '2px');
      const offsetY = await glyph.evaluate(svg => {
        const centerY = ({ top, height }: DOMRect) => top + height / 2;
        return centerY(svg.getBoundingClientRect()) - centerY(svg.parentElement!.getBoundingClientRect());
      });
      expect(offsetY).toBe(1);
    }
    expect(await header.innerHTML()).toBe(await type.innerHTML());
    await expect(header).toHaveCSS('color', await type.evaluate(node => getComputedStyle(node).color));
  }
});

test('sidebar highlights span the full row across the filename, pin and remove buttons', async ({ page }) => {
  await start(page, ['md', 'other']);
  const transparent = 'rgba(0, 0, 0, 0)';
  for (const selector of ['.doc-row:not(.active)', '.doc-row.active']) {
    const item = page.locator(selector);
    await page.mouse.move(650, 100);
    const idle = await item.evaluate(el => ({ width: el.getBoundingClientRect().width, background: getComputedStyle(el).backgroundColor }));
    await item.locator('.doc-activate').hover();
    const highlight = await item.evaluate(el => getComputedStyle(el).backgroundColor);
    expect(highlight).not.toBe(transparent);
    if (idle.background !== transparent) expect(highlight).toBe(idle.background);
    for (const button of await item.locator('button').all()) {
      await button.hover();
      await expect(button).toHaveCSS('background-color', transparent);
      await expect(item).toHaveCSS('background-color', highlight);
      expect(await item.evaluate(el => el.getBoundingClientRect().width)).toBe(idle.width);
    }
  }
});

test('long sidebar filenames stay truncated on hover and show only the full path', async ({ page }) => {
  await start(page, ['md']); await page.evaluate(() => window.shellTest.openMany()); await expect(page.locator('.load-status')).toBeHidden();
  const button = page.locator('[data-document-id="sidebar-19"] .doc-activate');
  const text = button.locator('.filename-text');
  await expect.poll(() => button.evaluate(el => {
    const left = el.getBoundingClientRect().left;
    return ['.type-icon', '.filename-text'].map(selector => el.querySelector(selector)!.getBoundingClientRect().left - left);
  })).toEqual([7, 31]);
  await text.hover();
  await page.waitForTimeout(400);
  await expect(text).toHaveCSS('text-overflow', 'ellipsis');
  expect(await text.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await button.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
  await expect(button).toHaveAttribute('title', '/fixtures/long-parent-19/' + await text.textContent());
  await expect(button.locator('[title]')).toHaveCount(0);
});

test('pointer reorder uses ID anchors and a six pixel threshold; empty group is a drop target', async ({ page }) => {
  await start(page, ['md', 'other']);
  const box = (await row(page, 'md').boundingBox())!; await page.mouse.move(box.x + 35, box.y + 18); await page.mouse.down(); await page.mouse.move(box.x + 40, box.y + 18);
  await expect(page.locator('.document-drag-ghost')).toHaveCount(0); await page.mouse.move(box.x + 43, box.y + 18);
  await expect(page.locator('.document-drag-ghost')).toBeVisible(); await expect(page.locator('.pinned')).toBeVisible();
  const group = (await page.locator('.pinned').boundingBox())!; await page.mouse.move(group.x + 50, group.y + group.height - 15); await page.mouse.up();
  expect(await order(page)).toEqual({ pinnedIds: ['md'], readingIds: ['other'] });
  expect(await page.evaluate(() => window.shellTest.snapshot().activeDocumentId)).toBe('other');
  const other = (await row(page, 'other').boundingBox())!; await drag(page, 'md', { x: other.x + 40, y: other.y + 28 });
  expect(await order(page)).toEqual({ pinnedIds: [], readingIds: ['other', 'md'] });
});

test('drag cancellation, invalid drop, and same-group insertion preserve active and reader focus', async ({ page }) => {
  await start(page, ['md', 'other']); await page.locator('.qf-md-source').focus();
  const box = (await row(page, 'md').boundingBox())!; await page.mouse.move(box.x + 40, box.y + 18); await page.mouse.down(); await page.mouse.move(box.x + 60, box.y + 18); await page.keyboard.press('Escape'); await page.mouse.up();
  expect(await order(page)).toEqual({ pinnedIds: [], readingIds: ['other', 'md'] }); await expect(page.locator('.qf-md-source')).toBeFocused();
  await drag(page, 'md', { x: 700, y: 350 }); expect(await order(page)).toEqual({ pinnedIds: [], readingIds: ['other', 'md'] });
  const source = (await row(page, 'md').boundingBox())!; await page.mouse.move(source.x + 35, source.y + 18); await page.mouse.down(); await page.mouse.move(source.x + 43, source.y + 18);
  const other = (await row(page, 'other').boundingBox())!; await page.mouse.move(other.x + 40, other.y + 2); await page.mouse.up();
  expect(await order(page)).toEqual({ pinnedIds: [], readingIds: ['md', 'other'] }); await expect(page.locator('.qf-md-source')).toBeFocused();
});

test('menu sorting disables group edges and follows document focus', async ({ page }) => {
  await start(page, ['md', 'other']); await row(page, 'other').focus(); await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menu').getByRole('separator')).toHaveCount(1);
  await page.keyboard.press('End');
  await expect(page.getByRole('menuitem', { name: 'Close File', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(page.getByRole('menuitem', { name: 'Pin', exact: true })).toBeFocused();
  await expect(page.getByRole('menuitem', { name: 'Move Up', exact: true })).toBeDisabled();
  await page.getByRole('menuitem', { name: 'Move Down', exact: true }).click(); expect(await order(page)).toEqual({ pinnedIds: [], readingIds: ['md', 'other'] }); await expect(row(page, 'other')).toBeFocused();
  await page.keyboard.press('Shift+F10'); await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
  expect(await order(page)).toEqual({ pinnedIds: ['other'], readingIds: ['md'] }); await expect(row(page, 'other')).toBeFocused();
  await expect(page.getByRole('heading', { name: 'Pinned', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Recently opened', exact: true })).toBeVisible();
  await page.keyboard.press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Unpin', exact: true }).click();
  expect(await order(page)).toEqual({ pinnedIds: [], readingIds: ['other', 'md'] });
  await page.keyboard.press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Close File', exact: true }).click();
  await expect(row(page, 'other')).toHaveCount(0);
  await row(page, 'md').hover();
  await page.getByRole('button', { name: /^Close File .*readme\.md/ }).click();
  await expect(page.getByText('No recently opened files', { exact: true })).toBeVisible();
});

test('side splitters use 8px steps, cancellation, default reset, and independent toggle hit regions', async ({ page }) => {
  await start(page, ['md']); await page.locator('.sidebar-toggle').click();
  const divider = page.locator('.sidebar-separator'); await divider.focus(); await page.keyboard.press('ArrowRight');
  expect(await page.evaluate(() => window.shellTest.snapshot().layout.sidebarWidth)).toBe(236);
  const box = (await divider.boundingBox())!; await page.mouse.move(box.x + 4, 100); await page.mouse.down(); await page.mouse.move(box.x + 44, 100); await page.keyboard.press('Escape'); await page.mouse.up();
  expect(await page.locator('.sidebar').evaluate(el => el.getBoundingClientRect().width)).toBe(236);
  expect(await page.evaluate(() => window.shellTest.snapshot().layout.sidebarWidth)).toBe(236);
  await divider.dblclick({ position: { x: 4, y: 100 } }); expect(await page.evaluate(() => window.shellTest.snapshot().layout.sidebarWidth)).toBe(228);
  await page.getByRole('button', { name: 'Collapse Sidebar', exact: true }).click(); expect(await page.evaluate(() => window.shellTest.snapshot().layout.sidebarWidth)).toBe(228);
  await page.getByRole('button', { name: 'Expand Sidebar', exact: true }).click(); await expect(page.locator('.sidebar')).toBeVisible();
  const outline = page.locator('.outline-separator'); await outline.focus(); await page.keyboard.press('ArrowLeft');
  expect(await page.evaluate(() => window.shellTest.snapshot().layout.outlineWidth)).toBe(224);
});

test('narrow windows overlay outline before hiding sidebar and restore preferred widths', async ({ page }) => {
  await start(page, ['md']); await page.locator('.sidebar-toggle').click();
  await page.setViewportSize({ width: 940, height: 700 }); await expect(page.locator('.app-shell')).toHaveClass(/outline-overlay/); await expect(page.locator('.sidebar')).toBeVisible();
  await page.setViewportSize({ width: 800, height: 560 }); await page.locator('.sidebar-separator').focus(); await page.keyboard.press('End');
  const preferred = await page.evaluate(() => window.shellTest.snapshot().layout.sidebarWidth); expect(preferred).toBe(279);
  await page.setViewportSize({ width: 750, height: 560 }); await expect(page.locator('.sidebar')).toBeHidden();
  expect(await page.evaluate(() => window.shellTest.snapshot().layout.sidebarWidth)).toBe(preferred);
  await page.setViewportSize({ width: 1400, height: 800 }); await expect(page.locator('.sidebar')).toBeVisible(); await expect(page.locator('.app-shell')).not.toHaveClass(/outline-overlay/);
  expect(await page.locator('.sidebar').evaluate(el => el.getBoundingClientRect().width)).toBe(preferred);
});

test('Markdown separator occupies 1px with 6px hitbox and supports 2%, cancel, reset, and saved preferences', async ({ page }) => {
  await page.setViewportSize({ width: 1512, height: 855 }); await start(page, ['md']);
  const divider = page.locator('.qf-md-divider');
  const geometry = await divider.evaluate(el => ({ width: el.getBoundingClientRect().width, hit: getComputedStyle(el, '::after').width }));
  expect(geometry).toEqual({ width: 1, hit: '6px' });
  const color = await divider.evaluate(el => getComputedStyle(el).backgroundColor);
  await divider.hover();
  await expect(divider).toHaveCSS('cursor', 'col-resize');
  await expect(divider).toHaveCSS('background-color', color);
  await divider.focus(); await page.keyboard.press('ArrowRight');
  expect(await page.evaluate(() => window.shellTest.snapshot().documents[0].viewState)).toMatchObject({ splitRatio: 0.52, mode: 'split', wrap: false, codePreviewFormatting: false });
  const box = (await divider.boundingBox())!; await page.mouse.move(box.x, box.y + 80); await page.mouse.down(); await page.mouse.move(box.x + 80, box.y + 80); await page.keyboard.press('Escape'); await page.mouse.up();
  expect(await page.evaluate(() => window.shellTest.snapshot().documents[0].viewState)).toMatchObject({ splitRatio: 0.52 });
  await divider.dblclick({ force: true }); expect(await page.evaluate(() => window.shellTest.snapshot().documents[0].viewState)).toMatchObject({ splitRatio: 0.5 });
  await page.setViewportSize({ width: 800, height: 560 });
  const widths = await page.locator('.qf-md-source-wrap,.qf-md-preview').evaluateAll(els => els.map(el => el.getBoundingClientRect().width));
  expect(widths.every(width => width >= 260)).toBe(true);
});

test('edge drag scrolls the list; pointer cancellation restores order and leaves no capture layers', async ({ page }) => {
  await start(page, ['md']); await page.evaluate(() => window.shellTest.openMany()); await expect(page.locator('.load-status')).toBeHidden();
  const before = await order(page), source = (await row(page, 'sidebar-29').boundingBox())!;
  await page.mouse.move(source.x + 40, source.y + 18); await page.mouse.down(); await page.mouse.move(source.x + 48, source.y + 18);
  const list = (await page.locator('.document-list').boundingBox())!; await page.mouse.move(list.x + 50, list.y + list.height - 5);
  await expect.poll(() => page.locator('.document-list').evaluate(el => el.scrollTop)).toBeGreaterThan(100);
  await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true })));
  await page.mouse.up(); expect(await order(page)).toEqual(before);
  await expect(page.locator('.document-drag-ghost,.document-insertion-line,.resize-shield')).toHaveCount(0);
});

test('HTML iframe does not interrupt outer width drag; widths, order, and split preference survive restart', async ({ page }) => {
  await start(page, ['md', 'html']);
  const divider = page.locator('.sidebar-separator'), box = (await divider.boundingBox())!;
  await page.mouse.move(box.x + 4, 120); await page.mouse.down(); await page.mouse.move(700, 180, { steps: 8 });
  await expect(page.locator('.resize-shield')).toBeVisible(); await page.mouse.up();
  expect(await page.evaluate(() => window.shellTest.snapshot().layout.sidebarWidth)).toBe(420);
  await page.evaluate(() => window.shellTest.app().move({ documentId: 'html', targetGroup: 'pinned', beforeId: null }));
  await row(page, 'md').click(); await expect(page.locator('.load-status')).toBeHidden();
  await page.locator('.qf-md-divider').focus(); await page.keyboard.press('ArrowRight');
  const before = await page.evaluate(() => ({ order: window.shellTest.snapshot().order, layout: window.shellTest.snapshot().layout, view: window.shellTest.snapshot().documents.find(entry => entry.id === 'md')!.viewState }));
  await page.evaluate(() => window.shellTest.restart()); await expect(page.locator('.load-status')).toBeHidden();
  const after = await page.evaluate(() => ({ order: window.shellTest.snapshot().order, layout: window.shellTest.snapshot().layout, view: window.shellTest.snapshot().documents.find(entry => entry.id === 'md')!.viewState }));
  expect(after.order).toEqual(before.order); expect(after.layout.sidebarWidth).toBe(420); expect(after.view).toMatchObject({ splitRatio: (before.view as { splitRatio: number }).splitRatio, mode: 'split', wrap: false });
});

test('unregistered text and code kinds stay unavailable without a fake reading surface', async ({ page }) => {
  await start(page, ['md']);
  for (const kind of ['text', 'code'] as const) {
    await page.evaluate(kind => window.shellTest.app().acceptBatch({ successes: [{ inputIndex: 0, document: { id: kind, fileRef: `ref-${kind}`, kind, displayName: kind === 'code' ? 'main.ts' : 'notes.txt', displayPath: `/fixtures/${kind}`, language: kind === 'code' ? 'typescript' : null } }], failures: [] }), kind);
    await expect(page.locator('.document-error')).toContainText('阅读模块尚未接入');
    await expect(page.locator('.qf-md,iframe.html-reader,.qf-pdf')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '全屏预览（尚未接入）', exact: true })).toBeDisabled();
  }
});

test('a late reselect result adopts registration without reversing newer arrow selection', async ({ page }) => {
  await start(page, ['md', 'other', 'html']); await row(page, 'md').click(); await ready(page, 'md');
  await page.evaluate(() => { window.shellTest.holdReselect(true); void window.shellTest.app().reselect(); });
  await page.waitForTimeout(30); await row(page, 'md').focus(); await page.keyboard.press('ArrowDown');
  expect(await page.evaluate(() => window.shellTest.snapshot().activeDocumentId)).toBe('other');
  await page.evaluate(() => window.shellTest.holdReselect(false)); await page.evaluate(() => window.shellTest.app().flush());
  await expect(row(page, 'other')).toBeFocused(); expect(await page.evaluate(() => window.shellTest.snapshot().activeDocumentId)).toBe('other');
  expect(await order(page)).toEqual({ pinnedIds: [], readingIds: ['html', 'md', 'other'] });
});

test('constrained split keeps the preferred ratio on cancel and keyboard adjusts the visible ratio', async ({ page }) => {
  await page.setViewportSize({ width: 1512, height: 855 }); await start(page, ['md']);
  const divider = page.locator('.qf-md-divider'); await divider.focus(); await page.keyboard.press('End');
  const preferred = await page.evaluate(() => (window.shellTest.snapshot().documents[0].viewState as { splitRatio: number }).splitRatio);
  expect(preferred).toBeGreaterThan(0.7); await page.setViewportSize({ width: 800, height: 560 });
  const box = (await divider.boundingBox())!; await page.mouse.move(box.x, box.y + 80); await page.mouse.down(); await page.mouse.move(box.x - 15, box.y + 80); await page.keyboard.press('Escape'); await page.mouse.up();
  expect(await page.evaluate(() => (window.shellTest.snapshot().documents[0].viewState as { splitRatio: number }).splitRatio)).toBe(preferred);
  const ratio = await page.locator('.qf-md-body').evaluate(el => {
    const source = el.querySelector('.qf-md-source-wrap')!.getBoundingClientRect().width, preview = el.querySelector('.qf-md-preview')!.getBoundingClientRect().width;
    if (Math.abs(source + preview + 1 - el.getBoundingClientRect().width) > 0.1) throw new Error('Split tracks leave unused space');
    return source / (el.getBoundingClientRect().width - 1);
  });
  await divider.focus(); await page.keyboard.press('ArrowLeft');
  const after = await page.evaluate(() => (window.shellTest.snapshot().documents[0].viewState as { splitRatio: number }).splitRatio);
  expect(after).toBeCloseTo(ratio - 0.02, 3);
});
