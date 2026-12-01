# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: reviewer.spec.ts >> negative: direct more-menu command returns keyboard focus to a visible owner
- Location: docs/0.2/implementation/review-m02-2c-attachments/reviewer.spec.ts:24:1

# Error details

```
Error: expect(locator).toBeFocused() failed

Locator:  getByRole('button', { name: '更多工具', exact: true })
Expected: focused
Received: inactive
Timeout:  5000ms

Call log:
  - Expect "toBeFocused" getByRole('button', { name: '更多工具', exact: true }) with timeout 5000ms
  - waiting for getByRole('button', { name: '更多工具', exact: true })
    14 × locator resolved to <button title="更多工具" type="button" aria-label="更多工具" data-label="更多工具" aria-haspopup="menu" aria-expanded="false" class="rw-icon-button" aria-controls="reading-workspace-1-more">…</button>
       - unexpected value "inactive"

```

```yaml
- button "更多工具"
```

# Test source

```ts
  1  | import { expect, test, type Page } from '@playwright/test';
  2  | test.beforeEach(async ({ page }) => { await page.goto('/tests/workspace/fixture.html'); await page.waitForFunction(() => (window as any).workspaceReady); });
  3  | async function tool(page: Page, label: string) {
  4  |   const target = page.locator(`button[data-label="${label}"]`);
  5  |   if (!await target.isVisible()) await page.getByRole('button', { name: '更多工具', exact: true }).click();
  6  |   await target.click();
  7  | }
  8  | test('negative: replace one must honor the current source selection rather than the old search hit', async ({ page }, info) => {
  9  |   await tool(page, '源文替换');
  10 |   await page.getByRole('searchbox', { name: '查找源文' }).fill('hello'); await expect(page.locator('.rw-search output')).toHaveText('3 处匹配');
  11 |   await page.getByRole('button', { name: '下一处', exact: true }).click();
  12 |   const before = await page.evaluate(() => {
  13 |     const h = (window as any).workspaceTest, view = h.workspace.editor.view, text = view.state.doc.toString();
  14 |     const start = text.lastIndexOf('hello');
  15 |     view.dispatch({ selection: { anchor: start, head: start + 5 } });
  16 |     return { text, selected: view.state.selection.main.toJSON(), revision: h.buffers.get('md').revision };
  17 |   });
  18 |   await page.getByRole('textbox', { name: '替换为', exact: true }).fill('FOUND');
  19 |   await page.getByRole('button', { name: '替换', exact: true }).click();
  20 |   const after = await page.evaluate(() => (window as any).workspaceTest.buffers.get('md').state.doc.toString());
  21 |   await info.attach('selection-and-result', { body: JSON.stringify({ before, after }), contentType: 'application/json' });
  22 |   expect(after).toBe(before.text.slice(0, before.selected.anchor) + 'FOUND' + before.text.slice(before.selected.head));
  23 | });
  24 | test('negative: direct more-menu command returns keyboard focus to a visible owner', async ({ page }, info) => {
  25 |   await page.setViewportSize({ width: 800, height: 600 });
  26 |   const more = page.getByRole('button', { name: '更多工具', exact: true }); await more.click();
  27 |   const target = page.locator('button[data-label="同步滚动"]'); await expect(target).toBeVisible();
  28 |   await target.focus(); await page.keyboard.press('Enter');
  29 |   const observed = await page.evaluate(() => ({ active: document.activeElement?.outerHTML, menuHidden: (document.querySelector('.rw-more-menu') as HTMLElement).hidden,
  30 |     hiddenAncestor: !!document.activeElement?.closest('[hidden]') }));
  31 |   await info.attach('focus-after-command', { body: JSON.stringify(observed), contentType: 'application/json' });
> 32 |   await expect(more).toBeFocused();
     |                      ^ Error: expect(locator).toBeFocused() failed
  33 | });
  34 | test('negative: Escape cancel releases the center splitter without swallowing the first following mode click', async ({ page }, info) => {
  35 |   const separator = page.locator('.rw-separator'); const box = (await separator.boundingBox())!;
  36 |   await page.mouse.move(box.x, 220); await page.mouse.down(); await page.mouse.move(900, 240, { steps: 5 });
  37 |   await page.keyboard.press('Escape'); await page.mouse.up();
  38 |   const before = await page.evaluate(() => (window as any).workspaceTest.workspace.captureView());
  39 |   await page.getByRole('button', { name: '源文视图', exact: true }).click();
  40 |   const after = await page.evaluate(() => (window as any).workspaceTest.workspace.captureView());
  41 |   await info.attach('first-click-after-cancel', { body: JSON.stringify({ before, after }), contentType: 'application/json' });
  42 |   expect(before.splitRatio).toBe(.5); expect(after.mode).toBe('source');
  43 | });
  44 | test('negative: an arriving diagnostic preserves focus inside an already-open diagnostic panel', async ({ page }, info) => {
  45 |   await page.evaluate(() => {
  46 |     const h = (window as any).workspaceTest;
  47 |     h.diagnostics.add({ documentId: 'md', category: 'save', code: 'SAVE_FAIL', message: 'failed save', severity: 'error', actions: [{ label: '重试保存', run() {} }] });
  48 |   });
  49 |   await page.getByRole('button', { name: '文档异常：1 项', exact: true }).click();
  50 |   await expect(page.getByRole('button', { name: '重试保存', exact: true })).toBeFocused();
  51 |   await page.evaluate(() => (window as any).workspaceTest.diagnostics.add({ documentId: 'md', category: 'read', code: 'READ_FAIL', message: 'failed read', severity: 'error' }));
  52 |   const active = await page.evaluate(() => document.activeElement?.outerHTML);
  53 |   await info.attach('focus-after-diagnostic', { body: JSON.stringify({ active }), contentType: 'application/json' });
  54 |   await expect(page.getByRole('button', { name: '重试保存', exact: true })).toBeFocused();
  55 | });
  56 | 
```