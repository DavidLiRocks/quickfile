import { expect, test, type Page } from '@playwright/test';
test.beforeEach(async ({ page }) => { await page.goto('/tests/workspace/fixture.html'); await page.waitForFunction(() => (window as any).workspaceReady); });
async function tool(page: Page, label: string) {
  const target = page.locator(`button[data-label="${label}"]`);
  if (!await target.isVisible()) await page.getByRole('button', { name: '更多工具', exact: true }).click();
  await target.click();
}
test('negative: replace one must honor the current source selection rather than the old search hit', async ({ page }, info) => {
  await tool(page, '源文替换');
  await page.getByRole('searchbox', { name: '查找源文' }).fill('hello'); await expect(page.locator('.rw-search output')).toHaveText('3 处匹配');
  await page.getByRole('button', { name: '下一处', exact: true }).click();
  const before = await page.evaluate(() => {
    const h = (window as any).workspaceTest, view = h.workspace.editor.view, text = view.state.doc.toString();
    const start = text.lastIndexOf('hello');
    view.dispatch({ selection: { anchor: start, head: start + 5 } });
    return { text, selected: view.state.selection.main.toJSON(), revision: h.buffers.get('md').revision };
  });
  await page.getByRole('textbox', { name: '替换为', exact: true }).fill('FOUND');
  await page.getByRole('button', { name: '替换', exact: true }).click();
  const after = await page.evaluate(() => (window as any).workspaceTest.buffers.get('md').state.doc.toString());
  await info.attach('selection-and-result', { body: JSON.stringify({ before, after }), contentType: 'application/json' });
  expect(after).toBe(before.text.slice(0, before.selected.anchor) + 'FOUND' + before.text.slice(before.selected.head));
});
test('negative: direct more-menu command returns keyboard focus to a visible owner', async ({ page }, info) => {
  await page.setViewportSize({ width: 800, height: 600 });
  const more = page.getByRole('button', { name: '更多工具', exact: true }); await more.click();
  const target = page.locator('button[data-label="同步滚动"]'); await expect(target).toBeVisible();
  await target.focus(); await page.keyboard.press('Enter');
  const observed = await page.evaluate(() => ({ active: document.activeElement?.outerHTML, menuHidden: (document.querySelector('.rw-more-menu') as HTMLElement).hidden,
    hiddenAncestor: !!document.activeElement?.closest('[hidden]') }));
  await info.attach('focus-after-command', { body: JSON.stringify(observed), contentType: 'application/json' });
  await expect(more).toBeFocused();
});
test('negative: Escape cancel releases the center splitter without swallowing the first following mode click', async ({ page }, info) => {
  const separator = page.locator('.rw-separator'); const box = (await separator.boundingBox())!;
  await page.mouse.move(box.x, 220); await page.mouse.down(); await page.mouse.move(900, 240, { steps: 5 });
  await page.keyboard.press('Escape'); await page.mouse.up();
  const before = await page.evaluate(() => (window as any).workspaceTest.workspace.captureView());
  await page.getByRole('button', { name: '源文视图', exact: true }).click();
  const after = await page.evaluate(() => (window as any).workspaceTest.workspace.captureView());
  await info.attach('first-click-after-cancel', { body: JSON.stringify({ before, after }), contentType: 'application/json' });
  expect(before.splitRatio).toBe(.5); expect(after.mode).toBe('source');
});
test('negative: an arriving diagnostic preserves focus inside an already-open diagnostic panel', async ({ page }, info) => {
  await page.evaluate(() => {
    const h = (window as any).workspaceTest;
    h.diagnostics.add({ documentId: 'md', category: 'save', code: 'SAVE_FAIL', message: 'failed save', severity: 'error', actions: [{ label: '重试保存', run() {} }] });
  });
  await page.getByRole('button', { name: '文档异常：1 项', exact: true }).click();
  await expect(page.getByRole('button', { name: '重试保存', exact: true })).toBeFocused();
  await page.evaluate(() => (window as any).workspaceTest.diagnostics.add({ documentId: 'md', category: 'read', code: 'READ_FAIL', message: 'failed read', severity: 'error' }));
  const active = await page.evaluate(() => document.activeElement?.outerHTML);
  await info.attach('focus-after-diagnostic', { body: JSON.stringify({ active }), contentType: 'application/json' });
  await expect(page.getByRole('button', { name: '重试保存', exact: true })).toBeFocused();
});
