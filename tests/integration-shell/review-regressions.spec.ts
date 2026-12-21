import { test, expect, type Page } from '@playwright/test';
import type {} from './fixture';
const row = (page: Page, id: string) => page.locator(`[data-document-id="${id}"] .doc-activate`);
async function start(page: Page) {
  await page.goto('/tests/integration-shell/fixture.html'); await page.waitForFunction(() => !!window.shellTest);
  await page.evaluate(() => window.shellTest.open(['other', 'md', 'html'])); await expect(page.locator('.load-status')).toBeHidden();
}
async function newerArrow(page: Page) {
  await row(page, 'html').focus(); await page.keyboard.press('ArrowDown');
  expect(await page.evaluate(() => window.shellTest.snapshot().activeDocumentId)).toBe('other'); await expect(row(page, 'other')).toBeFocused();
}
async function stillOther(page: Page) {
  await expect(row(page, 'pdf')).toBeVisible(); expect(await page.evaluate(() => window.shellTest.snapshot().activeDocumentId)).toBe('other');
  await expect(row(page, 'other')).toBeFocused(); await expect(page.locator('.load-status')).toBeHidden();
}

test('RV02-M1-001: an accepted batch waiting behind close/flush retains a newer arrow selection and focus', async ({ page }) => {
  await start(page); await page.evaluate(() => { window.shellTest.holdSaves(true); void window.shellTest.app().close('md'); });
  await expect(row(page, 'md')).toHaveCount(0); await page.evaluate(() => { void window.shellTest.open(['pdf']); }); await newerArrow(page);
  await page.evaluate(() => window.shellTest.holdSaves(false)); await stillOther(page);
  expect(await page.evaluate(() => window.shellTest.snapshot().order.readingIds)).toEqual(['html', 'other', 'pdf']);
  await page.locator('.qf-md-source').focus();
  await expect.poll(() => page.evaluate(() => window.shellTest.snapshot().order.readingIds)).toEqual(['other', 'html', 'pdf']);
});

test('RV02-M1-001: an in-flight picker adopts its successes without reversing newer selection or restoring old focus', async ({ page }) => {
  await start(page); await page.evaluate(() => { window.shellTest.picker(['pdf']); window.shellTest.holdPicker(true); void window.shellTest.app().open(); });
  await expect.poll(() => page.evaluate(() => window.shellTest.counts().pickerCalls)).toBe(1); await newerArrow(page);
  await page.evaluate(() => window.shellTest.holdPicker(false)); await stillOther(page);
});

for (const queued of [false, true]) test(`RV02-M1-001: native drop keeps receipt intent through its claim (queued=${queued})`, async ({ page }) => {
  await start(page);
  if (queued) {
    await page.evaluate(() => { window.shellTest.holdSaves(true); void window.shellTest.app().close('md'); }); await expect(row(page, 'md')).toHaveCount(0);
  }
  await page.evaluate(() => { window.shellTest.holdDrops(true); window.shellTest.drop(['pdf']); });
  if (queued) expect(await page.evaluate(() => window.shellTest.counts().dropClaims)).toBe(0);
  else await expect.poll(() => page.evaluate(() => window.shellTest.counts().dropClaims)).toBe(1);
  await newerArrow(page); await page.evaluate(() => { window.shellTest.holdSaves(false); window.shellTest.holdDrops(false); }); await stillOther(page);
});

test('the current native drop activates its final success and focuses that row', async ({ page }) => {
  await start(page); await page.evaluate(() => window.shellTest.drop(['pdf'])); await expect(row(page, 'pdf')).toBeFocused();
  expect(await page.evaluate(() => window.shellTest.snapshot().activeDocumentId)).toBe('pdf');
});

test('the current picker activates its success and canceled pickers restore only the current opener', async ({ page }) => {
  await start(page); await page.evaluate(async () => { window.shellTest.picker(['pdf']); await window.shellTest.app().open(); });
  await expect(row(page, 'pdf')).toBeFocused(); expect(await page.evaluate(() => window.shellTest.snapshot().activeDocumentId)).toBe('pdf');
  const opener = page.getByRole('searchbox'); await opener.focus(); await page.evaluate(async () => { window.shellTest.picker([]); await window.shellTest.app().open(); });
  await expect(opener).toBeFocused();
  await row(page, 'html').click(); await opener.focus();
  await page.evaluate(() => { window.shellTest.picker([]); window.shellTest.holdPicker(true); void window.shellTest.app().open(); }); await newerArrow(page);
  await page.evaluate(async () => { window.shellTest.holdPicker(false); await window.shellTest.app().flush(); }); await expect(row(page, 'other')).toBeFocused();
});

for (const side of ['sidebar', 'outline'] as const) for (const cancel of ['Escape', 'pointercancel'] as const) {
  test(`RV02-M1-002: ${side} ${cancel} clears preview before immediate toggle, keyboard and navigation`, async ({ page }) => {
    await start(page); const panel = page.locator(side === 'sidebar' ? '.sidebar' : '.outline-panel'), divider = page.locator(`.${side}-separator`);
    const widthField: 'sidebarWidth' | 'outlineWidth' = side === 'sidebar' ? 'sidebarWidth' : 'outlineWidth';
    const visibleField: 'sidebarVisible' | 'outlineVisible' = side === 'sidebar' ? 'sidebarVisible' : 'outlineVisible';
    const preferred = await page.evaluate((field: 'sidebarWidth' | 'outlineWidth') => window.shellTest.snapshot().layout[field], widthField);
    // Wait for the opening transition before sampling a fixed drag coordinate.
    await divider.hover({ trial: true, position: { x: 4, y: 160 } });
    const box = (await divider.boundingBox())!; await page.mouse.move(box.x + 4, 200); await page.mouse.down();
    await page.mouse.move(box.x + (side === 'sidebar' ? 44 : -36), 200);
    await expect.poll(() => panel.evaluate(el => el.getBoundingClientRect().width)).not.toBe(preferred);
    if (cancel === 'Escape') await page.keyboard.press('Escape');
    else await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1 })));
    await page.mouse.up(); await expect(page.locator('.resize-shield')).toHaveCount(0);
    expect(await page.evaluate((field: 'sidebarWidth' | 'outlineWidth') => window.shellTest.snapshot().layout[field], widthField)).toBe(preferred);
    expect(await panel.evaluate(el => el.getBoundingClientRect().width)).toBe(preferred);
    const toggle = side === 'sidebar' ? page.getByRole('button', { name: 'Collapse Sidebar', exact: true }) : page.getByRole('button', { name: 'Document outline', exact: true });
    await toggle.click(); expect(await page.evaluate((field: 'sidebarVisible' | 'outlineVisible') => window.shellTest.snapshot().layout[field], visibleField)).toBe(false); await expect(panel).toBeHidden();
    await (side === 'sidebar' ? page.getByRole('button', { name: 'Expand Sidebar', exact: true }) : toggle).click(); await expect(panel).toBeVisible();
    await divider.focus(); await page.keyboard.press(side === 'sidebar' ? 'ArrowRight' : 'ArrowLeft');
    expect(await page.evaluate((field: 'sidebarWidth' | 'outlineWidth') => window.shellTest.snapshot().layout[field], widthField)).toBe(preferred + 8);
    expect(await panel.evaluate(el => el.getBoundingClientRect().width)).toBe(preferred + 8);
    await newerArrow(page); expect(await panel.evaluate(el => el.getBoundingClientRect().width)).toBe(preferred + 8);
  });
}

test('canceling a clipped outline keeps its preferred width and later toggles authoritative', async ({ page }) => {
  await start(page); const divider = page.locator('.outline-separator'); await divider.focus(); await page.keyboard.press('End');
  expect(await page.evaluate(() => window.shellTest.snapshot().layout.outlineWidth)).toBe(400);
  // A transient viewport below the native window minimum exercises the overlay's
  // width-minus-320 cap with a legal 400px preferred width.
  await page.setViewportSize({ width: 700, height: 560 });
  await expect.poll(() => page.locator('.outline-panel').evaluate(el => el.getBoundingClientRect().width)).toBe(380);
  const box = (await divider.boundingBox())!; await page.mouse.move(box.x + 4, 200); await page.mouse.down(); await page.mouse.move(box.x + 24, 200);
  await page.keyboard.press('Escape'); await page.mouse.up();
  expect(await page.evaluate(() => window.shellTest.snapshot().layout.outlineWidth)).toBe(400);
  await expect.poll(() => page.locator('.outline-panel').evaluate(el => el.getBoundingClientRect().width)).toBe(380);
  await page.keyboard.press('Escape'); await expect(page.locator('.outline-panel')).toBeHidden();
  await page.getByRole('button', { name: 'Document outline', exact: true }).click(); await expect(page.locator('.outline-panel')).toBeVisible();
  await page.setViewportSize({ width: 1180, height: 800 });
  expect(await page.evaluate(() => window.shellTest.snapshot().layout.outlineWidth)).toBe(400);
  await expect.poll(() => page.locator('.outline-panel').evaluate(el => el.getBoundingClientRect().width)).toBe(400);
});
