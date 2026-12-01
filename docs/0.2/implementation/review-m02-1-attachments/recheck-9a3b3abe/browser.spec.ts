import { test, expect, type Page } from '@playwright/test';
const row = (page: Page, id: string) => page.locator(`[data-document-id="${id}"] .doc-activate`);
async function start(page: Page) {
  await page.goto('/tests/integration-shell/fixture.html');
  await page.waitForFunction(() => !!(window as any).shellTest);
  await page.evaluate(() => (window as any).shellTest.open(['md', 'other', 'html']));
  await expect(page.locator('.load-status')).toBeHidden();
}
async function drain(page: Page) { await page.evaluate(() => (window as any).shellTest.app().operations); }
async function next(page: Page) {
  await row(page, 'html').focus(); await page.keyboard.press('ArrowDown');
  expect(await page.evaluate(() => (window as any).shellTest.snapshot().activeDocumentId)).toBe('other');
  await expect(row(page, 'other')).toBeFocused();
}
async function observation(page: Page) {
  return page.evaluate(() => {
    const state = (window as any).shellTest.snapshot();
    return { active: state.activeDocumentId, generation: state.generation, order: state.order,
      focus: document.activeElement?.closest('[data-document-id]')?.getAttribute('data-document-id'),
      counts: (window as any).shellTest.counts() };
  });
}
for (const mode of ['acceptBatch', 'queuedPicker', 'pendingPicker', 'queuedDrop', 'pendingDrop'] as const) {
  test(`independent RV02-M1-001: ${mode} preserves newer active, generation and focus`, async ({ page }, info) => {
    await start(page);
    const queued = ['acceptBatch', 'queuedPicker', 'queuedDrop'].includes(mode);
    if (queued) {
      await page.evaluate(() => { const h = (window as any).shellTest; h.holdSaves(true); void h.app().close('md'); });
      await expect(row(page, 'md')).toHaveCount(0);
    }
    await page.evaluate(mode => {
      const h = (window as any).shellTest;
      if (mode === 'acceptBatch') void h.open(['pdf']);
      else if (mode.endsWith('Picker')) { h.picker(['pdf']); h.holdPicker(true); void h.app().open(); }
      else { h.holdDrops(true); h.drop(['pdf']); }
    }, mode);
    if (!queued) await expect.poll(() => page.evaluate(mode => {
      const h = (window as any).shellTest;
      return mode === 'pendingPicker' ? h.counts().pickerCalls : h.counts().dropClaims;
    }, mode)).toBe(1);
    await next(page); const before = await observation(page);
    await page.evaluate(() => { const h = (window as any).shellTest; h.holdSaves(false); h.holdPicker(false); h.holdDrops(false); });
    await drain(page); const after = await observation(page);
    expect(after.active).toBe('other'); expect(after.focus).toBe('other'); expect(after.generation).toBe(before.generation);
    if (mode === 'queuedPicker') {
      expect(after.counts.pickerCalls).toBe(0); await expect(row(page, 'pdf')).toHaveCount(0);
    } else await expect(row(page, 'pdf')).toBeVisible();
    await info.attach('correct-expectation-observation', { body: JSON.stringify({ before, after }), contentType: 'application/json' });
  });
}
test('independent RV02-M1-001: current-row reaffirmation and stale picker rejection retain focus', async ({ page }, info) => {
  await start(page);
  await page.evaluate(() => { const h = (window as any).shellTest; h.picker(['pdf']); h.holdPicker(true); void h.app().open(); });
  await expect.poll(() => page.evaluate(() => (window as any).shellTest.counts().pickerCalls)).toBe(1);
  await row(page, 'html').click();
  const before = await observation(page);
  await page.evaluate(() => (window as any).shellTest.holdPicker(false)); await drain(page);
  const after = await observation(page);
  expect(after.active).toBe('html'); expect(after.focus).toBe('html'); expect(after.generation).toBe(before.generation);
  await expect(row(page, 'pdf')).toBeVisible();
  await info.attach('same-row-reaffirmation', { body: JSON.stringify({ before, after }), contentType: 'application/json' });
});

for (const side of ['sidebar', 'outline'] as const) for (const cancel of ['Escape', 'pointercancel'] as const) {
  test(`independent RV02-M1-002: ${side} ${cancel} restores authoritative layout and releases capture`, async ({ page }, info) => {
    await start(page); await expect(page.locator('iframe.html-reader')).toBeVisible();
    const divider = page.locator(`.${side}-separator`), panel = page.locator(`.${side === 'sidebar' ? 'sidebar' : 'outline-panel'}`);
    const preferred = side === 'sidebar' ? 228 : 216;
    await page.evaluate(() => {
      (window as any).captureEvents = [];
      for (const type of ['pointerdown', 'pointerup', 'gotpointercapture', 'lostpointercapture', 'pointercancel', 'click']) {
        window.addEventListener(type, e => { const event = e as PointerEvent; (window as any).captureEvents.push({ type, id: event.pointerId, target: (event.target as Element)?.className }); }, true);
      }
    });
    const box = (await divider.boundingBox())!;
    await page.mouse.move(box.x + 4, 200); await page.mouse.down();
    await page.mouse.move(700, 210, { steps: 6 });
    await expect.poll(() => panel.evaluate(el => el.getBoundingClientRect().width)).not.toBe(preferred);
    const pointerId = await page.evaluate(() => (window as any).captureEvents.find((e: any) => e.type === 'pointerdown').id);
    if (cancel === 'Escape') await page.keyboard.press('Escape');
    else await page.evaluate(id => window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: id, bubbles: true })), pointerId);
    await expect(page.locator('.resize-shield')).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).shellTest.app().shell.previewLayout)).toBeUndefined();
    expect(await panel.evaluate(el => el.getBoundingClientRect().width)).toBe(preferred);
    expect(await page.evaluate(() => document.documentElement.classList.contains('ff-interacting'))).toBe(false);
    await page.mouse.move(600, 300); expect(await panel.evaluate(el => el.getBoundingClientRect().width)).toBe(preferred);
    await page.mouse.up();
    expect(await divider.evaluate((node, id) => node.hasPointerCapture(id), pointerId)).toBe(false);
    expect(await page.evaluate(side => (window as any).shellTest.app().shell[`${side}Splitter`].releasePending, side)).toBeUndefined();
    const toggle = side === 'sidebar' ? page.getByRole('button', { name: '收起侧栏', exact: true }) : page.getByRole('button', { name: '大纲', exact: true });
    await toggle.click(); await expect(panel).toBeHidden();
    expect(await page.evaluate(side => (window as any).shellTest.snapshot().layout[`${side}Visible`], side)).toBe(false);
    await (side === 'sidebar' ? page.getByRole('button', { name: '展开侧栏', exact: true }) : toggle).click(); await expect(panel).toBeVisible();
    await divider.focus(); await page.keyboard.press(side === 'sidebar' ? 'ArrowRight' : 'ArrowLeft');
    expect(await panel.evaluate(el => el.getBoundingClientRect().width)).toBe(preferred + 8);
    expect(await page.evaluate(side => (window as any).shellTest.snapshot().layout[`${side}Width`], side)).toBe(preferred + 8);
    await row(page, 'other').click(); await expect(page.locator('.load-status')).toBeHidden();
    expect(await panel.evaluate(el => el.getBoundingClientRect().width)).toBe(preferred + 8);
    await info.attach('capture-and-cancel', { body: JSON.stringify(await page.evaluate(() => (window as any).captureEvents)), contentType: 'application/json' });
    await info.attach('post-cancel-layout', { body: await page.screenshot(), contentType: 'image/png' });
  });
}
for (const cancel of ['Escape', 'pointercancel'] as const) test(`independent RV02-M1-002: clipped preferred widths survive ${cancel} and subsequent gesture`, async ({ page }, info) => {
  await start(page); await row(page, 'md').click(); await expect(page.locator('.load-status')).toBeHidden();
  await page.locator('.outline-separator').focus(); await page.keyboard.press('End');
  expect(await page.evaluate(() => (window as any).shellTest.snapshot().layout.outlineWidth)).toBe(400);
  await page.setViewportSize({ width: 700, height: 560 });
  const divider = page.locator('.outline-separator'), panel = page.locator('.outline-panel');
  await expect.poll(() => panel.evaluate(el => el.getBoundingClientRect().width)).toBe(380);
  const box = (await divider.boundingBox())!; await page.mouse.move(box.x + 4, 250); await page.mouse.down(); await page.mouse.move(box.x + 28, 250);
  if (cancel === 'Escape') await page.keyboard.press('Escape');
  else await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true })));
  await page.mouse.up();
  expect(await page.evaluate(() => (window as any).shellTest.snapshot().layout.outlineWidth)).toBe(400);
  expect(await panel.evaluate(el => el.getBoundingClientRect().width)).toBe(380);
  // In overlay mode the panel covers the header's right-side icon. Escape is
  // the specified dismissal path; after dismissal the icon is reachable again.
  await page.keyboard.press('Escape'); await expect(panel).toBeHidden();
  await page.getByRole('button', { name: '大纲', exact: true }).click(); await expect(panel).toBeVisible();
  await page.setViewportSize({ width: 1180, height: 800 }); await expect.poll(() => panel.evaluate(el => el.getBoundingClientRect().width)).toBe(400);
  // A second gesture must still commit correctly after cancel has released the old capture/listeners.
  const second = (await divider.boundingBox())!; await page.mouse.move(second.x + 4, 250); await page.mouse.down(); await page.mouse.move(second.x + 28, 250); await page.mouse.up();
  expect(await page.evaluate(() => (window as any).shellTest.snapshot().layout.outlineWidth)).toBe(376);
  await expect(page.locator('.resize-shield')).toHaveCount(0);
  await info.attach('preferred-effective', { body: JSON.stringify(await page.evaluate(() => (window as any).shellTest.snapshot().layout)), contentType: 'application/json' });
});
