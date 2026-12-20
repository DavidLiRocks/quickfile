import {expect,test,type Page} from '@playwright/test';
import type {} from '../workspace/fixture';
test.beforeEach(async({page})=>{await page.goto('/tests/workspace/fixture.html');await page.waitForFunction(()=>window.workspaceReady);});
async function replace(page:Page){await page.evaluate(()=>window.workspaceTest.workspace.findCurrent('replace'));await page.getByRole('searchbox',{name:'源文查找'}).fill('hello');await expect(page.locator('.rw-search output')).toHaveText('0 / 3');}
test('original literal search count/selection/replaceAll/singleUndo remain exact',async({page})=>{
 const before=await page.evaluate(()=>({text:window.workspaceTest.buffers.get('md').state.doc.toString(),selection:window.workspaceTest.workspace.editor.view.state.selection.toJSON(),base:window.workspaceTest.buffers.get('md').baseVersion}));
 await replace(page);expect(await page.evaluate(()=>window.workspaceTest.workspace.editor.view.state.selection.toJSON())).toEqual(before.selection);
 await page.getByRole('button',{name:'区分大小写',exact:true}).click();await expect(page.locator('.rw-search output')).toHaveText('0 / 2');
 await page.getByRole('textbox',{name:'替换为',exact:true}).fill('NEW');await page.getByRole('button',{name:'全部替换',exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>window.workspaceTest.buffers.get('md').state.doc.toString())).toBe(before.text.replaceAll('hello','NEW'));
 expect(await page.evaluate(()=>window.workspaceTest.buffers.get('md').baseVersion)).toBe(before.base);
 await page.keyboard.press('Escape');await page.locator('.cm-content').press('ControlOrMeta+z');expect(await page.evaluate(()=>window.workspaceTest.buffers.get('md').state.doc.toString())).toBe(before.text);
});
test('original actual keyboard selection supersedes the earlier search match',async({page})=>{
 await replace(page);await page.getByRole('button',{name:'下一处',exact:true}).click();await page.locator('.cm-content').focus();await page.keyboard.press('ArrowRight');await page.keyboard.press('ArrowRight');for(let i=0;i<5;i++)await page.keyboard.press('Shift+ArrowRight');
 const b=await page.evaluate(()=>{const v=window.workspaceTest.workspace.editor.view,r=v.state.selection.main;return{text:v.state.doc.toString(),selected:v.state.sliceDoc(r.from,r.to),from:r.from,to:r.to};});expect(b.selected).toBe('HELLO');
 await page.getByRole('textbox',{name:'替换为',exact:true}).fill('FOUND');await page.locator('.rw-search').getByRole('button',{name:'替换',exact:true}).click();await expect.poll(()=>page.evaluate(()=>window.workspaceTest.buffers.get('md').state.doc.toString())).toBe(b.text.slice(0,b.from)+'FOUND'+b.text.slice(b.to));
});
for(const reverse of [false,true])test('original third-match '+(reverse?'reverse':'forward')+' selection replaces and undoes once',async({page})=>{
 await replace(page);const b=await page.evaluate(reverse=>{const h=window.workspaceTest,v=h.workspace.editor.view,text=v.state.doc.toString(),from=text.lastIndexOf('hello'),to=from+5;v.dispatch({selection:reverse?{anchor:to,head:from}:{anchor:from,head:to}});return{text,from,to,selection:v.state.selection.toJSON()};},reverse);
 await page.getByRole('textbox',{name:'替换为',exact:true}).fill('THIRD');await page.locator('.rw-search').getByRole('button',{name:'替换',exact:true}).click();await expect.poll(()=>page.evaluate(()=>window.workspaceTest.buffers.get('md').state.doc.toString())).toBe(b.text.slice(0,b.from)+'THIRD'+b.text.slice(b.to));
 await page.keyboard.press('Escape');await page.locator('.cm-content').press('ControlOrMeta+z');expect(await page.evaluate(()=>({text:window.workspaceTest.buffers.get('md').state.doc.toString(),selection:window.workspaceTest.workspace.editor.view.state.selection.toJSON()}))).toEqual({text:b.text,selection:b.selection});
});
test('original nonmatching selection refuses;new caret resolves actual next match',async({page})=>{
 await replace(page);const original=await page.evaluate(()=>{const h=window.workspaceTest;h.workspace.editor.view.dispatch({selection:{anchor:2,head:9}});return h.buffers.get('md').state.doc.toString();});
 await page.getByRole('textbox',{name:'替换为',exact:true}).fill('NEXT');await page.locator('.rw-search').getByRole('button',{name:'替换',exact:true}).click();await expect(page.locator('.rw-feedback')).toContainText('当前选区不是查找匹配');expect(await page.evaluate(()=>window.workspaceTest.buffers.get('md').revision)).toBe(0);
 await page.evaluate(()=>window.workspaceTest.workspace.editor.view.dispatch({selection:{anchor:17}}));await page.locator('.rw-search').getByRole('button',{name:'替换',exact:true}).click();await expect.poll(()=>page.evaluate(()=>window.workspaceTest.buffers.get('md').state.doc.toString())).toBe(original.replace('HELLO','NEXT'));
});
test('original preview/find/source/readonly boundaries remain',async({page})=>{
 await page.getByRole('button',{name:'预览',exact:true}).click();await page.evaluate(()=>window.workspaceTest.workspace.findCurrent('find'));expect(await page.evaluate(()=>window.workspaceTest.calls)).toContain('find:md');await expect(page.locator('.rw-search:not([hidden])')).toHaveCount(0);
 await page.evaluate(()=>window.workspaceTest.workspace.findCurrent('replace'));await expect(page.locator('.rw-search:not([hidden])')).toBeVisible();expect(await page.evaluate(()=>window.workspaceTest.workspace.captureView())).toMatchObject({mode:'source'});
 await page.keyboard.press('Escape');await page.evaluate(()=>window.workspaceTest.set('ro'));await page.locator('button[data-label="查找"]').click();await expect(page.locator('.rw-search button[aria-expanded]')).toBeDisabled();await page.getByRole('searchbox',{name:'源文查找'}).fill('only');await expect(page.locator('.rw-search output')).toHaveText('0 / 1');await expect(page.locator('.rw-search input[type="text"]')).toBeDisabled();
});
test('original dispose cancels search and preserves dirty/baseline',async({page})=>{
 await page.evaluate(()=>{const h=window.workspaceTest;h.workspace.editor.execute({type:'insert',text:'KEEP'});});await replace(page);
 const b=await page.evaluate(()=>{const h=window.workspaceTest,v=h.buffers.get('md');const before={text:v.state.doc.toString(),base:v.baseVersion,dirty:v.dirty};h.workspace.dispose();return before;});
 await expect(page.locator('.rw-search')).toHaveCount(0);expect(await page.evaluate(()=>{const v=window.workspaceTest.buffers.get('md');return{text:v.state.doc.toString(),base:v.baseVersion,dirty:v.dirty};})).toEqual(b);
});
