# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: reviewer.spec.ts >> negative: replace one must honor the current source selection rather than the old search hit
- Location: docs/0.2/implementation/review-m02-2c-attachments/reviewer.spec.ts:8:1

# Error details

```
Error: expect(received).toBe(expected) // Object.is equality

- Expected  - 1
+ Received  + 1

  # Heading

- hello HELLO FOUND\n
+ FOUND HELLO hello\n
  body
  ↵
```

# Page snapshot

```yaml
- generic [ref=e1]:
  - complementary [ref=e2]:
    - button "侧栏文档" [ref=e3]
  - region "阅读工作区" [ref=e5]:
    - toolbar "文档操作" [ref=e6]:
      - group "视图模式" [ref=e7]:
        - button "源文视图" [ref=e8] [cursor=pointer]
        - button "预览视图" [ref=e9] [cursor=pointer]
        - button "源文与预览对照" [pressed] [ref=e10] [cursor=pointer]
      - generic [ref=e11]:
        - button "撤销" [ref=e12] [cursor=pointer]
        - button "重做" [ref=e13] [cursor=pointer]
        - button "查找" [ref=e14] [cursor=pointer]
        - button "源文替换" [ref=e15] [cursor=pointer]
        - button "软换行" [pressed] [ref=e16] [cursor=pointer]
        - button "增加缩进" [ref=e17] [cursor=pointer]
        - button "减少缩进" [ref=e18] [cursor=pointer]
        - button "加粗" [ref=e19] [cursor=pointer]
        - button "斜体" [ref=e20] [cursor=pointer]
        - button "Markdown 链接" [ref=e21] [cursor=pointer]
        - button "无序列表" [ref=e22] [cursor=pointer]
        - button "有序列表" [ref=e23] [cursor=pointer]
        - button "行内代码" [ref=e24] [cursor=pointer]
        - button "围栏代码" [ref=e25] [cursor=pointer]
        - button "引用" [ref=e26] [cursor=pointer]
        - button "标题级别" [ref=e27] [cursor=pointer]
        - button "任务列表" [ref=e28] [cursor=pointer]
        - button "同步滚动" [pressed] [ref=e29] [cursor=pointer]
      - generic [ref=e30]:
        - button "保存（有未保存修改）" [ref=e31] [cursor=pointer]
        - text: "0"
    - generic [ref=e32]:
      - generic "源文" [ref=e33]:
        - generic [ref=e35]:
          - generic [ref=e37]:
            - generic [ref=e38]: "1"
            - generic [ref=e39]: "2"
            - generic [ref=e40]: "3"
            - generic [ref=e41]: "4"
            - generic [ref=e42]: "5"
          - textbox [ref=e43]:
            - generic [ref=e44]: "# Heading"
            - generic [ref=e46]: FOUND HELLO hello\n
            - generic [ref=e47]: body
      - separator "调整源文与预览宽度" [ref=e50]
      - generic "文档预览" [ref=e51]:
        - iframe [ref=e53]:
          - generic [ref=f1e1]:
            - heading "Preview" [level=1] [ref=f1e2]
            - paragraph [ref=f1e3]: Author content
    - dialog "源文查找与替换" [ref=e54]:
      - strong [ref=e55]: 源文查找
      - generic [ref=e56]:
        - searchbox "查找源文" [ref=e57]: hello
        - button "区分大小写" [ref=e58] [cursor=pointer]: Aa
        - button "上一处" [ref=e59] [cursor=pointer]
        - button "下一处" [ref=e60] [cursor=pointer]
      - status [ref=e61]: 2 处匹配
      - generic [ref=e62]:
        - textbox "替换为" [ref=e63]: FOUND
        - button "替换" [active] [ref=e64] [cursor=pointer]
        - button "全部替换" [ref=e65] [cursor=pointer]
      - button "关闭查找" [ref=e66] [cursor=pointer]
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
> 22 |   expect(after).toBe(before.text.slice(0, before.selected.anchor) + 'FOUND' + before.text.slice(before.selected.head));
     |                 ^ Error: expect(received).toBe(expected) // Object.is equality
  23 | });
  24 | test('negative: direct more-menu command returns keyboard focus to a visible owner', async ({ page }, info) => {
  25 |   await page.setViewportSize({ width: 800, height: 600 });
  26 |   const more = page.getByRole('button', { name: '更多工具', exact: true }); await more.click();
  27 |   const target = page.locator('button[data-label="同步滚动"]'); await expect(target).toBeVisible();
  28 |   await target.focus(); await page.keyboard.press('Enter');
  29 |   const observed = await page.evaluate(() => ({ active: document.activeElement?.outerHTML, menuHidden: (document.querySelector('.rw-more-menu') as HTMLElement).hidden,
  30 |     hiddenAncestor: !!document.activeElement?.closest('[hidden]') }));
  31 |   await info.attach('focus-after-command', { body: JSON.stringify(observed), contentType: 'application/json' });
  32 |   await expect(more).toBeFocused();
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