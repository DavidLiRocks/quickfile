import {test,expect,type Page} from '@playwright/test';
import type {} from './fixture';
// The fixture import above is type-only at runtime; access is through the page.
async function ready(page:Page,kind='markdown'){
 await expect(page.locator('.load-status')).toBeHidden();await expect(page.locator('.document-error')).toBeHidden();
 await expect(page.locator(kind==='markdown'?'.qf-md-source':kind==='html'?'iframe.html-reader':'.qf-pdf-page canvas').first()).toBeVisible();
}
async function open(page:Page,ids:string[]){await page.evaluate(ids=>window.shellTest.open(ids),ids);await ready(page,ids.at(-1)==='html'?'html':ids.at(-1)==='pdf'?'pdf':'markdown');}
test.beforeEach(async({page})=>{await page.goto('/tests/integration-shell/fixture.html');await page.waitForFunction(()=>!!window.shellTest);});

for(const viewport of [{width:1512,height:855},{width:800,height:560}])test(`thirty long document names keep shell fixed with independent scroll at ${viewport.width}x${viewport.height}`,async({page},testInfo)=>{
 await page.setViewportSize(viewport);await page.reload();await page.waitForFunction(()=>!!window.shellTest);
 await page.evaluate(()=>window.shellTest.openMany());await ready(page);
 await expect(page.locator('.doc-row')).toHaveCount(30);
 const geometry=()=>page.evaluate(()=>{
  const box=(selector:string)=>{const {top,bottom,height}=document.querySelector(selector)!.getBoundingClientRect();return {top,bottom,height};};
  const list=document.querySelector<HTMLElement>('.document-list')!;
  return {viewport:innerHeight,shell:box('.app-shell'),sidebar:box('.sidebar'),toolbar:box('.toolbar'),brand:box('.brand'),
   list:{...box('.document-list'),scrollTop:list.scrollTop,clientHeight:list.clientHeight,scrollHeight:list.scrollHeight},
   outerScroll:[document.scrollingElement!.scrollTop,document.body.scrollTop,document.querySelector('#app')!.scrollTop,
    document.querySelector('.app-shell')!.scrollTop,document.querySelector('.workspace')!.scrollTop,document.querySelector('.sidebar')!.scrollTop,
    document.querySelector('.reader-area')!.scrollTop,document.querySelector('.renderer-mount')!.scrollTop]};
 });
 const assertFixed=async(label:string)=>{
  const value=await geometry();await testInfo.attach(label,{body:JSON.stringify(value,null,2),contentType:'application/json'});
  expect(value.shell.height).toBe(viewport.height);expect(value.sidebar.height).toBe(viewport.height);
  expect(value.toolbar.top).toBe(0);expect(value.brand.top).toBeGreaterThanOrEqual(0);
  expect(value.outerScroll).toEqual([0,0,0,0,0,0,0,0]);
  expect(value.list.clientHeight).toBeGreaterThan(0);expect(value.list.scrollHeight).toBeGreaterThan(value.list.clientHeight);
 };
 // Ordinary DOM focus/scrollIntoView can scroll overflow:hidden ancestors too.
 // Check both, not focus({preventScroll:true}) which would hide this regression.
 await testInfo.attach('initial',{body:JSON.stringify(await geometry(),null,2),contentType:'application/json'});
 const last=page.locator('.document-list .doc-activate').last();
 await last.evaluate(node=>(node as HTMLButtonElement).focus());await expect(last).toBeFocused();
 await assertFixed('after-bottom-focus');await expect.poll(()=>page.locator('.document-list').evaluate(node=>node.scrollTop)).toBeGreaterThan(0);
 await page.locator('.document-list').evaluate(node=>{node.scrollTop=0;});
 await last.evaluate(node=>node.scrollIntoView({block:'end'}));await assertFixed('after-bottom-scroll-into-view');
 expect((await geometry()).list.scrollTop).toBeGreaterThan(0);
 const source=page.locator('.qf-md-source');await source.hover();await page.mouse.wheel(0,600);
 await expect.poll(()=>source.evaluate(node=>node.scrollTop)).toBeGreaterThan(0);await assertFixed('after-markdown-wheel');
 await page.locator('.qf-md-preview h2').last().evaluate(node=>node.scrollIntoView({block:'end'}));
 await expect.poll(()=>page.locator('.qf-md-preview').evaluate(node=>node.scrollTop)).toBeGreaterThan(0);await assertFixed('after-markdown-preview-scroll-into-view');
 const pdf=page.locator('[data-document-id=sidebar-18] .doc-activate');await pdf.click();await ready(page,'pdf');
 const external=page.getByRole('link',{name:'外部链接：https://example.com/reader',exact:true});
 await expect(external).toHaveCount(1);await external.evaluate(node=>{(node as HTMLElement).focus();node.scrollIntoView({block:'nearest'});});
 await expect(external).toBeFocused();await assertFixed('after-pdf-link-focus');
 const pdfScroll=page.locator('.qf-pdf-scroll');await pdfScroll.hover();await page.mouse.wheel(0,600);
 await expect.poll(()=>pdfScroll.evaluate(node=>node.scrollTop)).toBeGreaterThan(0);await assertFixed('after-pdf-wheel');
 await page.locator('.document-list .doc-activate').first().evaluate(node=>(node as HTMLButtonElement).focus());
 await expect.poll(()=>page.locator('.document-list').evaluate(node=>node.querySelector('.doc-row')!.getBoundingClientRect().top >= node.getBoundingClientRect().top)).toBe(true);await assertFixed('after-top-focus');
});

test('three product adapters retain independent positions, pin and restart',async({page})=>{
 await open(page,['md','html','pdf','other']);
 await page.locator('[data-document-id=md] .doc-activate').click();await ready(page);
 await expect(page.locator('.qf-diagram-image')).toBeVisible();
 await page.evaluate(()=>{document.querySelector('.qf-md-source')!.scrollTop=700;});
 await page.locator('[data-document-id=md]').hover();await page.locator('[data-document-id=md] .doc-action').first().click();
 await page.locator('[data-document-id=html] .doc-activate').click();await ready(page,'html');
 await page.locator('.outline-item').filter({hasText:'HTML Section 20'}).click();
 await expect.poll(()=>page.evaluate(()=>window.shellTest.snapshot().documents.find(d=>d.id==='html')!.viewState)).toMatchObject({kind:'html',anchor:{id:expect.any(String)}});
 await page.locator('[data-document-id=pdf] .doc-activate').click();await ready(page,'pdf');
 const pageInput=page.getByRole('textbox',{name:'PDF 页码'});await pageInput.fill('5');await pageInput.press('Enter');
 await page.locator('[data-document-id=md] .doc-activate').click();await ready(page);
 await expect.poll(()=>page.locator('.qf-md-source').evaluate(el=>el.scrollTop)).toBeGreaterThan(600);
 await page.locator('[data-document-id=pdf] .doc-activate').click();await ready(page,'pdf');
 await expect(page.getByRole('textbox',{name:'PDF 页码'})).toHaveValue('5');
 await page.locator('[data-document-id=md] .doc-activate').click();await ready(page);
 expect(await page.evaluate(()=>window.shellTest.saved().documents.find(d=>d.id==='pdf')!.viewState)).toMatchObject({kind:'pdf',page:5});
 await page.evaluate(()=>window.shellTest.restart());await ready(page);
 expect(await page.locator('.doc-row').count()).toBe(4);await expect(page.locator('.pinned [data-document-id=md]')).toBeVisible();
 await expect.poll(()=>page.locator('.qf-md-source').evaluate(el=>el.scrollTop)).toBeGreaterThan(600);
 expect(await page.evaluate(()=>window.shellTest.leases())).toBe(1);
});

test('outline tree supports parent/child keys, collapse ancestor highlighting and document switches',async({page})=>{
 await open(page,['md','other']);await page.locator('[data-document-id=md] .doc-activate').click();await ready(page);
 const root=page.locator('.outline-item').filter({hasText:'Root'});await root.focus();
 await page.keyboard.press('ArrowRight');await expect(page.locator('.outline-item').filter({hasText:'Child'}).first()).toBeFocused();
 await page.keyboard.press('ArrowRight');await expect(page.locator('.outline-item').filter({hasText:'Grandchild'})).toBeFocused();
 await page.keyboard.press('Enter');await page.keyboard.press('ArrowLeft');await page.keyboard.press('ArrowLeft');
 await expect(page.locator('.outline-item').filter({hasText:'Child'}).first()).toHaveAttribute('aria-expanded','false');
 await expect(page.locator('.outline-item.current-heading')).toContainText('Child');
 await page.locator('[data-document-id=other] .doc-activate').click();await ready(page);
 await expect(page.locator('.outline-item').first()).toHaveAttribute('tabindex','0');
 await page.locator('[data-document-id=md] .doc-activate').click();await ready(page);
 await expect(page.locator('.outline-item').filter({hasText:'Child'}).first()).toHaveAttribute('aria-expanded','false');
});

test('context menu, shortcut echo and modal close preserve document and focus',async({page})=>{
 await open(page,['md','other']);const row=page.locator('[data-document-id=md] .doc-activate');await row.focus();await page.keyboard.press('Shift+F10');
 await expect(page.getByRole('menu')).toBeVisible();await page.keyboard.press('Escape');await expect(row).toBeFocused();
 await page.keyboard.press('Shift+F10');await page.getByRole('menuitem',{name:'Move to Pinned Reading',exact:true}).click();
 await expect(page.locator('.pinned [data-document-id=md]')).toBeVisible();await expect(row).toBeFocused();await row.click();await ready(page);
 await expect(page.locator('.qf-diagram-image')).toBeVisible();await page.getByRole('button',{name:/Enlarge diagram/}).click();
 await expect(page.locator('dialog[open]')).toBeVisible();await page.keyboard.press('Meta+w');
 await expect(page.locator('dialog[open]')).toHaveCount(0);expect(await page.locator('.doc-row').count()).toBe(2);
 await page.evaluate(()=>window.shellTest.command('close'));
 expect(await page.locator('.doc-row').count()).toBe(2);
 await page.waitForTimeout(280);await page.keyboard.press('Meta+w');await expect(page.locator('.doc-row')).toHaveCount(1);
});

test('minimum layout overlay closes on outside/Escape and dark theme remains readable',async({page})=>{
 await page.setViewportSize({width:800,height:560});await page.reload();await page.waitForFunction(()=>!!window.shellTest);await open(page,['md']);
 const panes=await page.locator('.qf-md-source,.qf-md-preview').evaluateAll(els=>els.map(el=>({width:el.getBoundingClientRect().width,x:el.getBoundingClientRect().x,y:el.getBoundingClientRect().y})));
 expect(panes[0].width).toBeGreaterThanOrEqual(260);expect(panes[1].width).toBeGreaterThanOrEqual(260);expect(panes[0].y).toBe(panes[1].y);
 await page.locator('.sidebar-toggle').click();await expect(page.locator('.app-shell')).toHaveClass(/outline-overlay/);
 await expect(page.locator('.outline-panel')).toBeVisible();
 await page.locator('.document-title').click();await expect(page.locator('.outline-panel')).toBeHidden();
 await page.getByRole('button',{name:'Document outline',exact:true}).click();await page.keyboard.press('Escape');await expect(page.locator('.outline-panel')).toBeHidden();
 await page.emulateMedia({colorScheme:'dark'});await expect.poll(()=>page.locator('.workspace').evaluate(el=>getComputedStyle(el).backgroundColor)).toBe('rgb(37, 37, 39)');
});

test('resource details and trusted links, reload failures retain readable body and outline',async({page})=>{
 await open(page,['md']);await expect(page.locator('.resource-diagnostics summary')).toContainText('2');await page.locator('.resource-diagnostics summary').click();
 await expect(page.locator('.resource-diagnostics')).toContainText('missing.png');await expect(page.locator('.resource-diagnostics')).toContainText('https://invalid.example/image.png');
 const link=page.locator('.qf-md-preview a').first();await link.evaluate(el=>(el as HTMLElement).click());expect((await page.evaluate(()=>window.shellTest.counts())).gestures).toBe(0);
 await page.getByRole('link',{name:'Outside',exact:true}).click();await expect(page.locator('.resource-diagnostics')).toContainText('../outside.md');await expect(page.locator('.resource-diagnostics')).toContainText('file picker');
 await expect(page.locator('.toolbar .reload-document')).toHaveCount(0);
 await page.evaluate(()=>window.shellTest.fail('md',true));await page.keyboard.press('Control+r');
 await expect(page.locator('.document-error')).toBeVisible();await expect(page.locator('.qf-md-source')).toBeVisible();await expect(page.locator('.outline-item').first()).toContainText('Root');
 await link.focus();await page.keyboard.press('Enter');await ready(page,'html');expect((await page.evaluate(()=>window.shellTest.counts())).gestures).toBe(2);
});

test('native and keyboard open share the command router',async({page})=>{
 const opener=page.locator('.empty-state .open-primary');
 await page.evaluate(()=>window.shellTest.holdPicker(true));
 await opener.focus();
 await page.keyboard.press('Meta+o');
 await page.evaluate(()=>window.shellTest.command('open','op-1'));
 await expect(opener).toBeDisabled();
 await expect(opener).toBeFocused();
 await page.keyboard.press('Enter');
 expect((await page.evaluate(()=>window.shellTest.counts())).pickerCalls).toBe(1);
 await page.evaluate(()=>window.shellTest.holdPicker(false));
 await expect(opener).toBeEnabled();
 await expect(opener).toBeFocused();
});

test('HTML READY under the production parent CSP',async({page},testInfo)=>{
 const consoleErrors:string[]=[];page.on('console',message=>{if(message.type()==='error')consoleErrors.push(message.text());});
 await page.route('**/tests/integration-shell/fixture.html',async route=>{
  const response=await route.fetch();await route.fulfill({response,headers:{...response.headers(),'content-security-policy':"default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline' blob:; img-src 'self' blob: data:; font-src 'self' blob: data:; connect-src 'self'; worker-src 'self' blob:; frame-src 'self' blob:; object-src 'none'"}});
 });
 await page.reload();await page.waitForFunction(()=>!!window.shellTest);await page.evaluate(()=>window.shellTest.open(['html']));
 await expect(page.locator('.load-status')).toBeHidden();
 await testInfo.attach('parent-csp-console',{body:JSON.stringify(consoleErrors,null,2),contentType:'application/json'});
 await expect(page.locator('.document-error')).toBeHidden();await expect(page.locator('iframe.html-reader')).toBeVisible();
});

test('reselect merges into an existing identity and retains target group and position',async({page})=>{
 await open(page,['md','other']);
 const source=page.locator('.qf-md-source');
 await source.hover();await page.mouse.wheel(0,650);
 await expect.poll(()=>source.evaluate(el=>el.scrollTop)).toBeGreaterThan(500);
 await page.locator('[data-document-id=md] .doc-activate').click();await ready(page);
 await page.locator('[data-document-id=md]').hover();await page.locator('[data-document-id=md] .doc-action').first().click();
 await page.locator('.qf-md-source').evaluate(el=>{el.scrollTop=800;});
 await page.evaluate(()=>{window.shellTest.fail('md',true);window.shellTest.command('reload');});await expect(page.locator('.document-error')).toBeVisible();
 await page.getByRole('button',{name:'Choose file again',exact:true}).click();await ready(page);
 await expect(page.locator('.doc-row')).toHaveCount(1);await expect(page.locator('.recent [data-document-id=other]')).toBeVisible();
 await expect.poll(()=>page.locator('.qf-md-source').evaluate(el=>el.scrollTop)).toBeGreaterThan(500);
 await expect(page.locator('[data-document-id=other] .doc-activate')).toBeFocused();
});

test('exit save failure can be cancelled and retried while retaining the latest session',async({page})=>{
 await open(page,['md']);await page.evaluate(async()=>{await window.shellTest.app().flush();window.shellTest.saveFailure(true);});
 await page.evaluate(()=>window.shellTest.app().requestClose('close-one'));await expect(page.getByRole('button',{name:'取消退出'})).toBeVisible();
 expect(await page.evaluate(()=>window.shellTest.finished())).toEqual([]);
 await page.getByRole('button',{name:'取消退出'}).click();await expect(page.locator('.exit-panel')).toBeHidden();
 await page.evaluate(()=>{window.shellTest.saveFailure(false);document.querySelector('.qf-md-source')!.scrollTop=1100;});
 await page.evaluate(()=>window.shellTest.app().requestClose('close-two'));
 const result=await page.evaluate(()=>({finished:window.shellTest.finished(),saved:window.shellTest.saved()}));
 expect(result.finished).toEqual([{id:'close-one',exit:false},{id:'close-two',exit:true}]);
 expect(result.saved.documents[0].viewState).toMatchObject({kind:'markdown',sourceLine:expect.any(Number)});
 expect((result.saved.documents[0].viewState as {sourceLine:number}).sourceLine).toBeGreaterThan(20);
});
