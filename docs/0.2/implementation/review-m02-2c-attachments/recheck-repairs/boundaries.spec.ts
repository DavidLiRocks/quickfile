import { expect, test, type Page } from '@playwright/test';
test.beforeEach(async ({ page }) => { await page.goto('/tests/workspace/fixture.html'); await page.waitForFunction(() => (window as any).workspaceReady); });
async function search(page: Page) {
  await page.locator('button[data-label="源文替换"]').click(); await page.getByRole('searchbox', { name: '查找源文' }).fill('hello');
  await expect(page.locator('.rw-search output')).toHaveText('3 处匹配');
}
test('independent 001: a changed selection during pending navigation rejects the obsolete replacement', async ({ page }, info) => {
  await search(page); await page.getByRole('textbox', { name: '替换为', exact: true }).fill('WRONG');
  await page.evaluate(() => {
    const h = (window as any).workspaceTest, s = h.workspace.search;
    h.workspace.editor.view.dispatch({ selection: { anchor: 0 } });
    const original = s.navigate.bind(s); let release: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    (window as any).releaseSelectionGate = () => release();
    s.navigate = async (direction: 1 | -1) => { const match = await original(direction); (window as any).selectionGateReady = true; await gate; return match; };
    (window as any).replacementPending = s.replace(false);
  });
  await page.waitForFunction(() => (window as any).selectionGateReady);
  const original = await page.evaluate(() => {
    const h = (window as any).workspaceTest;
    h.workspace.editor.view.dispatch({ selection: { anchor: 23, head: 28 } });
    return h.buffers.get('md').state.doc.toString();
  });
  await page.evaluate(async () => { (window as any).releaseSelectionGate(); await (window as any).replacementPending; });
  expect(await page.evaluate(() => (window as any).workspaceTest.buffers.get('md').state.doc.toString())).toBe(original);
  await expect(page.locator('.rw-feedback')).toContainText('源文选区已变化');
  await info.attach('selection-cas', { body: JSON.stringify({ original, revision: await page.evaluate(() => (window as any).workspaceTest.buffers.get('md').revision) }), contentType: 'application/json' });
});
test('independent 002: cancel then narrow before physical release retains preferred ratio and first click', async ({ page }, info) => {
  await page.evaluate(() => (window as any).workspaceTest.set('md', { splitRatio: .7 }));
  const divider = page.locator('.rw-separator'), box = (await divider.boundingBox())!;
  await page.mouse.move(box.x, 220); await page.mouse.down(); await page.mouse.move(930, 240); await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 681, height: 600 }); await page.mouse.up();
  const widths = await page.locator('.rw-source,.rw-preview').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().width));
  expect(widths).toEqual([260, 260]);
  expect(await page.evaluate(() => (window as any).workspaceTest.workspace.captureView().splitRatio)).toBe(.7);
  await page.getByRole('button', { name: '源文视图', exact: true }).click();
  expect(await page.evaluate(() => (window as any).workspaceTest.workspace.captureView())).toMatchObject({ splitRatio: .7, mode: 'source' });
  await expect(page.locator('.rw-resize-shield')).toHaveCount(0);
  await info.attach('clipped-cancel', { body: JSON.stringify({ widths, view: await page.evaluate(() => (window as any).workspaceTest.workspace.captureView()) }), contentType: 'application/json' });
});
test('independent 002: disposal during an active drag leaves the external first click functional', async ({ page }) => {
  const box = (await page.locator('.rw-separator').boundingBox())!;
  await page.mouse.move(box.x, 220); await page.mouse.down(); await page.mouse.move(900, 240);
  await page.evaluate(() => {
    document.querySelector('#sidebar')!.addEventListener('click', () => { (window as any).externalClicks = ((window as any).externalClicks ?? 0) + 1; });
    (window as any).workspaceTest.workspace.dispose();
  });
  await page.mouse.up(); await page.locator('#sidebar').click();
  expect(await page.evaluate(() => (window as any).externalClicks)).toBe(1);
  await expect(page.locator('.rw-resize-shield')).toHaveCount(0);
});
test('independent 004: duplicate labels retain their ordinal focus and receive the latest callback', async ({ page }) => {
  await page.evaluate(() => {
    const h = (window as any).workspaceTest;
    h.diagnostics.add({ id: 'two', documentId: 'md', category: 'save', code: 'TWO', message: 'two actions', severity: 'warning',
      actions: [{ label: '重试', run: () => h.calls.push('old-0') }, { label: '重试', run: () => h.calls.push('old-1') }] });
  });
  await page.getByRole('button', { name: '文档异常：1 项', exact: true }).click(); const second = page.getByRole('button', { name: '重试', exact: true }).nth(1); await second.focus();
  const same = await page.evaluate(() => {
    const h = (window as any).workspaceTest, node = document.activeElement;
    h.diagnostics.add({ id: 'urgent', documentId: 'md', category: 'read', code: 'READ', message: 'urgent', severity: 'error' });
    h.diagnostics.add({ id: 'two', documentId: 'md', category: 'save', code: 'TWO', message: 'new callbacks', severity: 'warning',
      actions: [{ label: '重试', run: () => h.calls.push('new-0') }, { label: '重试', run: () => h.calls.push('new-1') }] });
    return document.activeElement === node;
  });
  expect(same).toBe(true); await expect(second).toBeFocused(); await page.keyboard.press('Space');
  expect(await page.evaluate(() => (window as any).workspaceTest.calls)).toEqual(['new-1']);
});
test('independent 004: resolving the last issue while its action owns focus falls back to a visible owner', async ({ page }, info) => {
  await page.evaluate(() => {
    const h = (window as any).workspaceTest;
    h.diagnostics.add({ id: 'last', documentId: 'md', category: 'save', code: 'SAVE', message: 'last issue', severity: 'error', actions: [{ label: '处理并清除', run: () => h.diagnostics.clear('md') }] });
  });
  await page.getByRole('button', { name: '文档异常：1 项', exact: true }).click(); await page.keyboard.press('Enter');
  await expect(page.locator('.rw-popover[aria-label="文档异常"]')).toBeHidden();
  const focus = await page.evaluate(() => {
    const node = document.activeElement as HTMLElement;
    return { active: node.outerHTML, visible: node !== document.body && !node.closest('[hidden],[inert]') && !!node.getClientRects().length };
  });
  await info.attach('last-issue-focus', { body: JSON.stringify(focus), contentType: 'application/json' }); expect(focus.visible).toBe(true);
});
test('independent 004: clearing the final issue never changes a source editor owner outside the popup', async ({ page }) => {
  await page.evaluate(() => (window as any).workspaceTest.diagnostics.add({ id: 'last', documentId: 'md', category: 'save', code: 'SAVE', message: 'last', severity: 'error', actions: [{ label: '处理', run() {} }] }));
  await page.getByRole('button', { name: '文档异常：1 项', exact: true }).click(); await page.locator('.cm-content').focus();
  await page.evaluate(() => (window as any).workspaceTest.diagnostics.clear('md'));
  await expect(page.locator('.cm-content')).toBeFocused(); await expect(page.locator('.rw-popover[aria-label="文档异常"]')).toBeHidden();
});
