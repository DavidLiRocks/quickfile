# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: docs/0.2/implementation/review-m02-1-attachments/recheck-9a3b3abe/browser.spec.ts >> independent RV02-M1-002: sidebar pointercancel restores authoritative layout and releases capture
- Location: docs/0.2/implementation/review-m02-1-attachments/recheck-9a3b3abe/browser.spec.ts:65:3

# Error details

```
Error: expect(locator).toBeHidden() failed

Locator:  locator('.load-status')
Expected: hidden
Received: visible

Call log:
  - Expect "toBeHidden" locator('.load-status') with timeout 5000ms
  - waiting for locator('.load-status')
    12 × locator resolved to <div role="status" class="load-status">正在加载文档…</div>
       - unexpected value "visible"
  - Test ended.

```

```yaml
- status: 正在加载文档…
```

# Test source

```ts
  1   | import { test, expect, type Page } from '@playwright/test';
  2   | const row = (page: Page, id: string) => page.locator(`[data-document-id="${id}"] .doc-activate`);
  3   | async function start(page: Page) {
  4   |   await page.goto('/tests/integration-shell/fixture.html');
  5   |   await page.waitForFunction(() => !!(window as any).shellTest);
  6   |   await page.evaluate(() => (window as any).shellTest.open(['md', 'other', 'html']));
> 7   |   await expect(page.locator('.load-status')).toBeHidden();
      |                                              ^ Error: expect(locator).toBeHidden() failed
  8   | }
  9   | async function drain(page: Page) { await page.evaluate(() => (window as any).shellTest.app().operations); }
  10  | async function next(page: Page) {
  11  |   await row(page, 'html').focus(); await page.keyboard.press('ArrowDown');
  12  |   expect(await page.evaluate(() => (window as any).shellTest.snapshot().activeDocumentId)).toBe('other');
  13  |   await expect(row(page, 'other')).toBeFocused();
  14  | }
  15  | async function observation(page: Page) {
  16  |   return page.evaluate(() => {
  17  |     const state = (window as any).shellTest.snapshot();
  18  |     return { active: state.activeDocumentId, generation: state.generation, order: state.order,
  19  |       focus: document.activeElement?.closest('[data-document-id]')?.getAttribute('data-document-id'),
  20  |       counts: (window as any).shellTest.counts() };
  21  |   });
  22  | }
  23  | for (const mode of ['acceptBatch', 'queuedPicker', 'pendingPicker', 'queuedDrop', 'pendingDrop'] as const) {
  24  |   test(`independent RV02-M1-001: ${mode} preserves newer active, generation and focus`, async ({ page }, info) => {
  25  |     await start(page);
  26  |     const queued = ['acceptBatch', 'queuedPicker', 'queuedDrop'].includes(mode);
  27  |     if (queued) {
  28  |       await page.evaluate(() => { const h = (window as any).shellTest; h.holdSaves(true); void h.app().close('md'); });
  29  |       await expect(row(page, 'md')).toHaveCount(0);
  30  |     }
  31  |     await page.evaluate(mode => {
  32  |       const h = (window as any).shellTest;
  33  |       if (mode === 'acceptBatch') void h.open(['pdf']);
  34  |       else if (mode.endsWith('Picker')) { h.picker(['pdf']); h.holdPicker(true); void h.app().open(); }
  35  |       else { h.holdDrops(true); h.drop(['pdf']); }
  36  |     }, mode);
  37  |     if (!queued) await expect.poll(() => page.evaluate(mode => {
  38  |       const h = (window as any).shellTest;
  39  |       return mode === 'pendingPicker' ? h.counts().pickerCalls : h.counts().dropClaims;
  40  |     }, mode)).toBe(1);
  41  |     await next(page); const before = await observation(page);
  42  |     await page.evaluate(() => { const h = (window as any).shellTest; h.holdSaves(false); h.holdPicker(false); h.holdDrops(false); });
  43  |     await drain(page); const after = await observation(page);
  44  |     expect(after.active).toBe('other'); expect(after.focus).toBe('other'); expect(after.generation).toBe(before.generation);
  45  |     if (mode === 'queuedPicker') {
  46  |       expect(after.counts.pickerCalls).toBe(0); await expect(row(page, 'pdf')).toHaveCount(0);
  47  |     } else await expect(row(page, 'pdf')).toBeVisible();
  48  |     await info.attach('correct-expectation-observation', { body: JSON.stringify({ before, after }), contentType: 'application/json' });
  49  |   });
  50  | }
  51  | test('independent RV02-M1-001: current-row reaffirmation and stale picker rejection retain focus', async ({ page }, info) => {
  52  |   await start(page);
  53  |   await page.evaluate(() => { const h = (window as any).shellTest; h.picker(['pdf']); h.holdPicker(true); void h.app().open(); });
  54  |   await expect.poll(() => page.evaluate(() => (window as any).shellTest.counts().pickerCalls)).toBe(1);
  55  |   await row(page, 'html').click();
  56  |   const before = await observation(page);
  57  |   await page.evaluate(() => (window as any).shellTest.holdPicker(false)); await drain(page);
  58  |   const after = await observation(page);
  59  |   expect(after.active).toBe('html'); expect(after.focus).toBe('html'); expect(after.generation).toBe(before.generation);
  60  |   await expect(row(page, 'pdf')).toBeVisible();
  61  |   await info.attach('same-row-reaffirmation', { body: JSON.stringify({ before, after }), contentType: 'application/json' });
  62  | });
  63  | 
  64  | for (const side of ['sidebar', 'outline'] as const) for (const cancel of ['Escape', 'pointercancel'] as const) {
  65  |   test(`independent RV02-M1-002: ${side} ${cancel} restores authoritative layout and releases capture`, async ({ page }, info) => {
  66  |     await start(page); await expect(page.locator('iframe.html-reader')).toBeVisible();
  67  |     const divider = page.locator(`.${side}-separator`), panel = page.locator(`.${side === 'sidebar' ? 'sidebar' : 'outline-panel'}`);
  68  |     const preferred = side === 'sidebar' ? 228 : 216;
  69  |     await page.evaluate(() => {
  70  |       (window as any).captureEvents = [];
  71  |       for (const type of ['pointerdown', 'pointerup', 'gotpointercapture', 'lostpointercapture', 'pointercancel', 'click']) {
  72  |         window.addEventListener(type, e => { const event = e as PointerEvent; (window as any).captureEvents.push({ type, id: event.pointerId, target: (event.target as Element)?.className }); }, true);
  73  |       }
  74  |     });
  75  |     const box = (await divider.boundingBox())!;
  76  |     await page.mouse.move(box.x + 4, 200); await page.mouse.down();
  77  |     await page.mouse.move(700, 210, { steps: 6 });
  78  |     await expect.poll(() => panel.evaluate(el => el.getBoundingClientRect().width)).not.toBe(preferred);
  79  |     const pointerId = await page.evaluate(() => (window as any).captureEvents.find((e: any) => e.type === 'pointerdown').id);
  80  |     if (cancel === 'Escape') await page.keyboard.press('Escape');
  81  |     else await page.evaluate(id => window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: id, bubbles: true })), pointerId);
  82  |     await expect(page.locator('.resize-shield')).toHaveCount(0);
  83  |     expect(await page.evaluate(() => (window as any).shellTest.app().shell.previewLayout)).toBeUndefined();
  84  |     expect(await panel.evaluate(el => el.getBoundingClientRect().width)).toBe(preferred);
  85  |     expect(await page.evaluate(() => document.documentElement.classList.contains('ff-interacting'))).toBe(false);
  86  |     await page.mouse.move(600, 300); expect(await panel.evaluate(el => el.getBoundingClientRect().width)).toBe(preferred);
  87  |     await page.mouse.up();
  88  |     expect(await divider.evaluate((node, id) => node.hasPointerCapture(id), pointerId)).toBe(false);
  89  |     expect(await page.evaluate(side => (window as any).shellTest.app().shell[`${side}Splitter`].releasePending, side)).toBeUndefined();
  90  |     const toggle = side === 'sidebar' ? page.getByRole('button', { name: '收起侧栏', exact: true }) : page.getByRole('button', { name: '大纲', exact: true });
  91  |     await toggle.click(); await expect(panel).toBeHidden();
  92  |     expect(await page.evaluate(side => (window as any).shellTest.snapshot().layout[`${side}Visible`], side)).toBe(false);
  93  |     await (side === 'sidebar' ? page.getByRole('button', { name: '展开侧栏', exact: true }) : toggle).click(); await expect(panel).toBeVisible();
  94  |     await divider.focus(); await page.keyboard.press(side === 'sidebar' ? 'ArrowRight' : 'ArrowLeft');
  95  |     expect(await panel.evaluate(el => el.getBoundingClientRect().width)).toBe(preferred + 8);
  96  |     expect(await page.evaluate(side => (window as any).shellTest.snapshot().layout[`${side}Width`], side)).toBe(preferred + 8);
  97  |     await row(page, 'other').click(); await expect(page.locator('.load-status')).toBeHidden();
  98  |     expect(await panel.evaluate(el => el.getBoundingClientRect().width)).toBe(preferred + 8);
  99  |     await info.attach('capture-and-cancel', { body: JSON.stringify(await page.evaluate(() => (window as any).captureEvents)), contentType: 'application/json' });
  100 |     await info.attach('post-cancel-layout', { body: await page.screenshot(), contentType: 'image/png' });
  101 |   });
  102 | }
  103 | for (const cancel of ['Escape', 'pointercancel'] as const) test(`independent RV02-M1-002: clipped preferred widths survive ${cancel} and subsequent gesture`, async ({ page }, info) => {
  104 |   await start(page); await row(page, 'md').click(); await expect(page.locator('.load-status')).toBeHidden();
  105 |   await page.locator('.outline-separator').focus(); await page.keyboard.press('End');
  106 |   expect(await page.evaluate(() => (window as any).shellTest.snapshot().layout.outlineWidth)).toBe(400);
  107 |   await page.setViewportSize({ width: 700, height: 560 });
```