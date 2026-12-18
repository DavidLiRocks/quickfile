import { expect, test, type Page } from '@playwright/test';

const verify = expect.configure({ timeout: 1_500 });
test.beforeEach(async ({ page }) => { await page.goto('/tests/workspace/fixture.html'); await page.waitForFunction(() => window.workspaceReady); });
async function openReplace(page: Page) {
  await page.evaluate(() => window.workspaceTest.workspace.findCurrent('replace'));
  await page.getByRole('searchbox', { name: '源文查找' }).fill('hello');
  await expect(page.locator('.rw-search output')).toHaveText('0 / 3');
  await page.getByRole('button', { name: '下一处', exact: true }).click();
}

test('RV02-WORKSPACE-001 real keyboard selection supersedes an earlier search hit', async ({ page }) => {
  await openReplace(page); await page.locator('.cm-content').focus();
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
  for (let index = 0; index < 5; index++) await page.keyboard.press('Shift+ArrowRight');
  const before = await page.evaluate(() => {
    const h = window.workspaceTest, view = h.workspace.editor.view, range = view.state.selection.main;
    return { text: view.state.doc.toString(), selected: view.state.sliceDoc(range.from, range.to), from: range.from, to: range.to, revision: h.buffers.get('md').revision };
  });
  expect(before.selected).toBe('HELLO'); expect(before.revision).toBe(0);
  await page.getByRole('textbox', { name: '替换为', exact: true }).fill('FOUND'); await page.getByRole('button', { name: '替换', exact: true }).click();
  await verify.poll(() => page.evaluate(() => window.workspaceTest.buffers.get('md').state.doc.toString())).toBe(before.text.slice(0, before.from) + 'FOUND' + before.text.slice(before.to));
  await page.keyboard.press('Escape'); await page.locator('.cm-content').press('ControlOrMeta+z');
  expect(await page.evaluate(() => window.workspaceTest.buffers.get('md').state.doc.toString())).toBe(before.text);
});

test('RV02-WORKSPACE-002 Escape cancellation preserves the first following mode click', async ({ page }) => {
  const separator = page.locator('.rw-separator'), box = (await separator.boundingBox())!;
  await page.mouse.move(box.x, 220); await page.mouse.down(); await page.mouse.move(900, 240, { steps: 5 });
  await page.keyboard.press('Escape'); await page.mouse.up();
  await page.getByRole('button', { name: '源文', exact: true }).click();
  await verify.poll(() => page.evaluate(() => window.workspaceTest.workspace.captureView())).toMatchObject({ mode: 'source', splitRatio: .5 });
  await expect(page.locator('.rw-resize-shield')).toHaveCount(0);
});

test('RV02-WORKSPACE-003 direct more command restores a visible keyboard owner', async ({ page }) => {
  await page.evaluate(() => window.workspaceTest.set('code', { wrap: true }));
  await page.setViewportSize({ width: 315, height: 600 }); const more = page.getByRole('button', { name: '更多工具', exact: true }); await more.click();
  await page.locator('.rw-more-menu button[data-label="自动换行"]').focus(); await page.keyboard.press('Enter');
  expect(await page.evaluate(() => window.workspaceTest.workspace.captureView())).toMatchObject({ wrap: false });
  await verify(more).toBeFocused(); expect(await page.evaluate(() => !!document.activeElement?.closest('[hidden]'))).toBe(false);
});

test('RV02-WORKSPACE-004 arriving diagnostics retain the current recovery action focus', async ({ page }) => {
  await page.evaluate(() => window.workspaceTest.diagnostics.add({ documentId: 'md', category: 'save', code: 'SAVE_FAIL', message: 'failed save', severity: 'error', actions: [{ label: '重试保存', run() {} }] }));
  await page.getByRole('button', { name: '文档异常：1 项', exact: true }).click(); await expect(page.getByRole('button', { name: '重试保存', exact: true })).toBeFocused();
  await page.evaluate(() => window.workspaceTest.diagnostics.add({ documentId: 'md', category: 'read', code: 'READ_FAIL', message: 'failed read', severity: 'error' }));
  await verify(page.getByRole('button', { name: '重试保存', exact: true })).toBeFocused();
});

for (const direction of ['forward', 'reverse'] as const) test(`RV02-WORKSPACE-001 ${direction} selection at the third match replaces once and undoes once`, async ({ page }) => {
  await openReplace(page);
  const before = await page.evaluate(reverse => {
    const h = window.workspaceTest, view = h.workspace.editor.view, text = view.state.doc.toString(), from = text.lastIndexOf('hello'), to = from + 5;
    view.dispatch({ selection: reverse ? { anchor: to, head: from } : { anchor: from, head: to } });
    return { text, from, to, selection: view.state.selection.toJSON(), revision: h.buffers.get('md').revision };
  }, direction === 'reverse');
  expect(before.revision).toBe(0); await page.getByRole('textbox', { name: '替换为', exact: true }).fill('THIRD');
  await page.getByRole('button', { name: '替换', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.workspaceTest.buffers.get('md').state.doc.toString())).toBe(before.text.slice(0, before.from) + 'THIRD' + before.text.slice(before.to));
  expect(await page.evaluate(() => window.workspaceTest.buffers.get('md').revision)).toBe(1);
  await page.keyboard.press('Escape'); await page.locator('.cm-content').press('ControlOrMeta+z');
  expect(await page.evaluate(() => ({ text: window.workspaceTest.buffers.get('md').state.doc.toString(), selection: window.workspaceTest.workspace.editor.view.state.selection.toJSON() }))).toEqual({ text: before.text, selection: before.selection });
});

test('RV02-WORKSPACE-001 nonmatching selection refuses replacement and a moved caret resolves the next match', async ({ page }) => {
  await openReplace(page);
  const original = await page.evaluate(() => {
    const h = window.workspaceTest; h.workspace.editor.view.dispatch({ selection: { anchor: 2, head: 9 } }); return h.buffers.get('md').state.doc.toString();
  });
  await page.getByRole('textbox', { name: '替换为', exact: true }).fill('NEXT'); await page.getByRole('button', { name: '替换', exact: true }).click();
  await expect(page.locator('.rw-feedback')).toContainText('当前选区不是查找匹配');
  expect(await page.evaluate(() => window.workspaceTest.buffers.get('md').state.doc.toString())).toBe(original);
  expect(await page.evaluate(() => window.workspaceTest.buffers.get('md').revision)).toBe(0);
  await page.evaluate(() => window.workspaceTest.workspace.editor.view.dispatch({ selection: { anchor: 17 } }));
  await page.getByRole('button', { name: '替换', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.workspaceTest.buffers.get('md').state.doc.toString())).toBe(original.replace('HELLO', 'NEXT'));
});

for (const cancellation of ['pointercancel', 'lostpointercapture', 'switch-document'] as const) test(`RV02-WORKSPACE-002 ${cancellation} cleans the gesture without consuming the next click`, async ({ page }) => {
  const separator = page.locator('.rw-separator'), box = (await separator.boundingBox())!;
  await separator.evaluate(node => node.addEventListener('pointerdown', event => { (node as HTMLElement).dataset.pointer = String((event as PointerEvent).pointerId); }, { once: true }));
  await page.mouse.move(box.x, 220); await page.mouse.down(); await page.mouse.move(900, 240, { steps: 4 });
  if (cancellation === 'switch-document') await page.evaluate(() => window.workspaceTest.set('other'));
  else await separator.evaluate((node, type) => node.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: Number((node as HTMLElement).dataset.pointer) })), cancellation);
  await expect(page.locator('.rw-resize-shield')).toHaveCount(0); await page.mouse.up();
  await page.getByRole('button', { name: '源文', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.workspaceTest.workspace.captureView())).toMatchObject({ mode: 'source', splitRatio: .5 });
  expect(await separator.evaluate(node => node.hasPointerCapture(Number((node as HTMLElement).dataset.pointer)))).toBe(false);
});

test('RV02-WORKSPACE-002 canceled capture permits another drag and dispose releases pending capture', async ({ page }) => {
  const separator = page.locator('.rw-separator'); let box = (await separator.boundingBox())!;
  await page.mouse.move(box.x, 220); await page.mouse.down(); await page.mouse.move(900, 240); await page.keyboard.press('Escape'); await page.mouse.up();
  box = (await separator.boundingBox())!; await page.mouse.move(box.x, 220); await page.mouse.down(); await page.mouse.move(box.x + 100, 240); await page.mouse.up();
  expect(await page.evaluate(() => (window.workspaceTest.workspace.captureView() as { splitRatio: number }).splitRatio)).toBeGreaterThan(.55);
  box = (await separator.boundingBox())!; await page.mouse.move(box.x, 220); await page.mouse.down(); await page.mouse.move(900, 240); await page.keyboard.press('Escape');
  await page.evaluate(() => {
    document.querySelector('#sidebar')!.addEventListener('click', () => window.workspaceTest.calls.push('after-dispose'));
    window.workspaceTest.workspace.dispose();
  });
  await page.mouse.up(); await page.locator('#sidebar').click(); expect(await page.evaluate(() => window.workspaceTest.calls)).toContain('after-dispose');
  await expect(page.locator('.rw-resize-shield')).toHaveCount(0);
});

for (const command of [{ label: '增加缩进', key: 'Space', width: 410 }, { label: '撤销', key: 'Enter', width: 310 }]) test(`RV02-WORKSPACE-003 ${command.label} via ${command.key} returns focus after a direct edit`, async ({ page }) => {
  await page.evaluate(() => window.workspaceTest.set('html', { mode: 'source' }));
  if (command.label === '撤销') await page.evaluate(() => window.workspaceTest.workspace.editor.execute({ type: 'insert', text: 'DIRTY' }));
  await page.setViewportSize({ width: command.width, height: 600 }); const more = page.getByRole('button', { name: '更多工具', exact: true }); await more.click();
  const button = page.locator(`.rw-more-menu button[data-label="${command.label}"]`); await expect(button).toBeVisible(); await button.focus(); await page.keyboard.press(command.key);
  await expect(more).toBeFocused(); await expect(page.locator('.rw-more-menu')).toBeHidden();
  const text = await page.evaluate(() => window.workspaceTest.buffers.get('html').state.doc.toString());
  if (command.label === '增加缩进') expect(text).toMatch(/^\s+<pre>/); else expect(text).not.toContain('DIRTY');
});

test('RV02-WORKSPACE-003 a command opening a layer transfers focus into that layer', async ({ page }) => {
  await page.evaluate(() => window.workspaceTest.set('html', { mode: 'source' }));
  await page.setViewportSize({ width: 380, height: 600 }); await page.getByRole('button', { name: '更多工具', exact: true }).click();
  await page.locator('.rw-more-menu button[data-label="插入"]').press('Enter');
  await page.getByRole('menuitem', { name: '包裹 HTML 标签' }).press('Enter');
  await expect(page.getByRole('textbox', { name: '标签名' })).toBeFocused();
  await page.keyboard.press('Escape'); await expect(page.getByRole('button', { name: '更多工具', exact: true })).toBeFocused();
});

test('RV02-WORKSPACE-004 stable actions survive reorder and use the latest callback', async ({ page }) => {
  await page.evaluate(() => {
    const h = window.workspaceTest;
    h.diagnostics.add({ id: 'save', documentId: 'md', category: 'save', code: 'SAVE_FAIL', message: 'old save', severity: 'warning', actions: [{ label: '重试保存', run: () => { h.calls.push('old-action'); } }] });
  });
  await page.getByRole('button', { name: '文档异常：1 项', exact: true }).click();
  const action = page.getByRole('button', { name: '重试保存', exact: true }); await expect(action).toBeFocused();
  const sameNode = await page.evaluate(() => {
    const h = window.workspaceTest, before = document.activeElement;
    h.diagnostics.add({ documentId: 'md', category: 'read', code: 'READ_FAIL', message: 'new high-severity read', severity: 'error' });
    h.diagnostics.add({ id: 'save', documentId: 'md', category: 'save', code: 'SAVE_FAIL', message: 'latest save', severity: 'warning', actions: [{ label: '重试保存', run: () => { h.calls.push('latest-action'); } }] });
    return document.activeElement === before;
  });
  expect(sameNode).toBe(true); await expect(action).toBeFocused(); await page.keyboard.press('Enter');
  expect(await page.evaluate(() => window.workspaceTest.calls)).toEqual(['latest-action']);
});

test('RV02-WORKSPACE-004 removal falls back inside the panel and arrivals preserve outside owners', async ({ page }) => {
  await page.evaluate(() => {
    const h = window.workspaceTest;
    h.diagnostics.add({ id: 'save', documentId: 'md', category: 'save', code: 'SAVE_FAIL', message: 'save', severity: 'error', actions: [{ label: '重试保存', run() {} }] });
    h.diagnostics.add({ id: 'read', documentId: 'md', category: 'read', code: 'READ_FAIL', message: 'read', severity: 'error', actions: [{ label: '重新读取', run() {} }] });
  });
  await page.getByRole('button', { name: '文档异常：2 项', exact: true }).click(); await expect(page.getByRole('button', { name: '重试保存', exact: true })).toBeFocused();
  await page.evaluate(() => window.workspaceTest.diagnostics.clear('md', 'save')); await expect(page.getByRole('button', { name: '重新读取', exact: true })).toBeFocused();
  await page.locator('#sidebar').focus();
  await page.evaluate(() => window.workspaceTest.diagnostics.add({ documentId: 'md', category: 'resource', code: 'RESOURCE_FAIL', message: 'new resource', severity: 'error' }));
  await expect(page.locator('#sidebar')).toBeFocused();
  await page.evaluate(() => window.workspaceTest.diagnostics.clear('md')); await expect(page.locator('#sidebar')).toBeFocused();
});
