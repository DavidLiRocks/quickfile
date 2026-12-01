import { chromium, webkit } from 'playwright';
import fs from 'node:fs';
const rows = [];
for (const [name, engine] of Object.entries({ chromium, webkit })) {
  const browser = await engine.launch(); const page = await browser.newPage({ viewport: { width: 1180, height: 800 } });
  await page.goto('http://127.0.0.1:1478/tests/workspace/fixture.html'); await page.waitForFunction(() => window.workspaceReady);
  await page.locator('button[data-label="源文替换"]').click();
  await page.getByRole('searchbox', { name: '查找源文' }).fill('hello');
  await page.waitForFunction(() => document.querySelector('.rw-search output').textContent === '3 处匹配');
  await page.getByRole('button', { name: '下一处', exact: true }).click();
  await page.locator('.cm-content').focus();
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
  for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowRight');
  const before = await page.evaluate(() => {
    const h = window.workspaceTest, view = h.workspace.editor.view, range = view.state.selection.main;
    return { source: view.state.doc.toString(), selection: range.toJSON(), selectedText: view.state.sliceDoc(range.from, range.to), revision: h.buffers.get('md').revision };
  });
  await page.getByRole('textbox', { name: '替换为', exact: true }).fill('FOUND'); await page.getByRole('button', { name: '替换', exact: true }).click();
  const after = await page.evaluate(() => window.workspaceTest.buffers.get('md').state.doc.toString());
  const expected = before.source.slice(0, before.selection.anchor) + 'FOUND' + before.source.slice(before.selection.head);
  rows.push({ browser: name, before, after, expected, correct: after === expected }); await browser.close();
}
fs.writeFileSync(new URL('./reviewer-keyboard.json', import.meta.url), JSON.stringify(rows, null, 2) + '\n');
console.log(JSON.stringify(rows, null, 2));
if (rows.some(row => !row.correct)) process.exitCode = 1;
