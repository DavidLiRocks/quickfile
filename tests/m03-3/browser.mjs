import { chromium, webkit } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import assert from 'node:assert/strict';
const out = process.env.QF_QL_OUT, reportPath = process.env.QF_QL_REPORT;
const server = createServer(async (req,res) => {
  try {
    const file = path.resolve(out, '.' + new URL(req.url, 'http://fixture.invalid').pathname);
    if (!file.startsWith(out + path.sep)) throw Error('OUTSIDE');
    const bytes = await readFile(file); res.setHeader('Content-Type', ({ '.html':'text/html','.js':'text/javascript','.css':'text/css','.wasm':'application/wasm' })[path.extname(file)] ?? 'application/octet-stream'); res.end(bytes);
  } catch { res.statusCode=404; res.end(); }
});
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
const origin = `http://127.0.0.1:${server.address().port}`, reports = [];
const fixture = await readFile(path.join(process.env.QF_QL_SNAPSHOT, 'tests/fixtures/preview-regressions/chatkit-direct.md'));
assert.equal(createHash('sha256').update(fixture).digest('hex'),'bdffb8f86841ac847c7b5a0eafcd5b3990c20fdf1589c65f134fcd3b23a50bc0');
const input = (text,name='test.md',requestId=randomUUID()) => ({ requestId,name,text,systemAppearance:'light',preferredLanguages:['en-US','zh-Hans-CN'] });
const headings = '# Root\n\nintro\n\n## Child\n\nchild\n\n### Deep\n\n' + 'paragraph\n\n'.repeat(80) + '# Tail\n\nend';
let failure;
try {
  for (const [browserName,driver] of [['chromium',chromium],['webkit',webkit]].filter(([name])=>!process.env.QF_QL_BROWSERS || process.env.QF_QL_BROWSERS.split(',').includes(name))) {
    const browser = await driver.launch(); const checks = [], rows = [], errors = [], outbound = [];
    checks.push = (...values) => { console.log(browserName, ...values); return Array.prototype.push.apply(checks,values); };
    try {
      const page = await browser.newPage({viewport:{width:900,height:700}});
      page.on('pageerror',e=>errors.push(e.message));
      page.on('request',r=>{ if (!r.url().startsWith(origin) && !/^(blob:|data:|about:)/.test(r.url())) outbound.push(r.url()); });
      await page.addInitScript(() => {
        window.qlMessages=[]; window.qlResources={ workers:new Set(),urls:new Set(),observers:new Set() };
        const live=window.qlResources, NativeWorker=Worker;
        window.Worker=class extends NativeWorker { constructor(...args) { super(...args);live.workers.add(this); } terminate() { live.workers.delete(this);super.terminate(); } };
        for (const key of ['ResizeObserver','IntersectionObserver','MutationObserver']) {
          const Original=window[key]; window[key]=class extends Original { observe(...args) { this.qlKind=key;this.qlTarget=args[0]?.outerHTML?.slice(0,200);this.qlStack=new Error().stack;if(!this.qlStack.includes('_setupGlobalListenersRemovalDetection'))live.observers.add(this);return super.observe(...args); } disconnect() { live.observers.delete(this);return super.disconnect(); } };
        }
        const create=URL.createObjectURL.bind(URL), revoke=URL.revokeObjectURL.bind(URL);
        // Vite inline workers revoke their bootstrap URL inside the worker realm.
        // This parent ledger counts asset URLs; worker lifetime is tracked separately.
        URL.createObjectURL=value=>{const url=create(value);if(!value.type.startsWith('text/javascript'))live.urls.add(url);return url;};
        URL.revokeObjectURL=url=>{live.urls.delete(url);return revoke(url);};
        window.quickFileQuickLookRequestId='00000000-0000-4000-8000-000000000000';
        window.webkit={messageHandlers:{quickLook:{postMessage(message){window.qlMessages.push(message);if(message.type==='image' && message.reference==='delayed.png') return new Promise(resolve=>{window.qlImageReply=resolve;});if(message.type==='image') return Promise.reject(Error('RESOURCE_UNAVAILABLE'));return Promise.resolve(true);}}}};
      });
      const render = async value => page.evaluate(value=>window.quickFileQuickLook.render(value),value);
      await page.goto(origin+'/index.html'); await page.waitForFunction(()=>window.quickFileQuickLook);
      const first=input(headings); await render(first);
      assert.equal(await page.locator('[role=treeitem]').count(),3); assert.equal(await page.getByRole('treeitem',{name:'Root',exact:true}).getAttribute('aria-expanded'),'true');
      assert.equal(await page.getByRole('treeitem',{name:'Child',exact:true}).getAttribute('aria-expanded'),'false');
      assert.equal((await page.locator('.ql-outline').boundingBox()).width,216);
      await page.getByRole('button',{name:'展开 Child',exact:true}).click();
      assert.equal(await page.locator('[role=treeitem]').count(),4);
      await page.getByRole('treeitem',{name:'Deep',exact:true}).locator(':scope > .outline-item').click();
      await page.waitForFunction(()=>document.querySelector('[aria-current=location]')?.getAttribute('aria-label')==='Deep');
      await page.getByRole('button',{name:'折叠 Child',exact:true}).click();
      assert.equal(await page.locator('[aria-current=location]').getAttribute('aria-label'),'Child');
      await page.getByRole('button',{name:'展开 Child',exact:true}).click();
      assert.equal(await page.locator('[aria-current=location]').getAttribute('aria-label'),'Deep');
      await page.getByRole('treeitem',{name:'Root',exact:true}).focus();await page.keyboard.press('ArrowDown');
      assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label')),'Child');
      await page.keyboard.press('ArrowDown');assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label')),'Deep');
      await page.keyboard.press('ArrowLeft');assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label')),'Child');
      await page.keyboard.press('End');await page.keyboard.press('Space');
      // Tail navigation remains current even when the viewport cannot top-align it.
      await page.getByRole('treeitem',{name:'Tail',exact:true}).locator(':scope > .outline-item').click();
      await page.waitForFunction(()=>document.querySelector('[aria-current=location]')?.getAttribute('aria-label')==='Tail');
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      checks.push('shared defaults/deep collapse/exact-current/visible-ancestor/tail/focused-tree-keyboard');
      await page.setViewportSize({width:500,height:700});
      const before=await page.locator('.ql-body').boundingBox();
      assert.equal(before.width,500); assert.equal((await page.locator('.ql-outline').boundingBox()).x,284);
      await page.getByRole('button',{name:'折叠 Root',exact:true}).click(); assert.equal(await page.locator('.ql-outline').isVisible(),true);
      await page.getByRole('treeitem',{name:'Root',exact:true}).locator(':scope > .outline-item').click();
      await page.waitForFunction(()=>document.querySelector('.ql-outline').hidden);
      assert.equal(await page.evaluate(()=>document.activeElement?.className),'qf-md-preview');
      await page.getByRole('button',{name:'大纲',exact:true}).click();
      await page.keyboard.press('Escape'); assert.equal(await page.locator('.ql-outline').isVisible(),false);
      assert.equal(await page.evaluate(()=>{ const e=new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true});document.activeElement.dispatchEvent(e);return e.defaultPrevented; }),false);
      assert.equal(await page.evaluate(()=>{const e=new KeyboardEvent('keydown',{key:' ',bubbles:true,cancelable:true});document.querySelector('.qf-md-preview').dispatchEvent(e);return e.defaultPrevented;}),false);
      await page.setViewportSize({width:100,height:400});
      await page.getByRole('button',{name:'大纲',exact:true}).click();
      const icon=await page.locator('.ql-toggle').boundingBox(), panel=await page.locator('.ql-outline').boundingBox();
      assert.ok(icon.x>=0 && icon.x+icon.width<=100);assert.equal(panel.width,100);assert.equal((await page.locator('.ql-body').boundingBox()).width,100);
      await page.setViewportSize({width:900,height:700});
      assert.equal(await page.getByRole('treeitem',{name:'Root',exact:true}).getAttribute('aria-expanded'),'false');
      assert.equal(await page.evaluate(()=>window.qlMessages.filter(m=>m.type==='rendered').length),1);
      checks.push('216px/536px-overlay/extreme-narrow/fold-keeps-overlay/navigation-focus/Escape-Space-pass/resize-keeps-tree');
      assert.equal(await page.evaluate(value=>window.quickFileQuickLook.updateEnvironment(value),{...first,systemAppearance:'dark',text:undefined}),true);
      assert.equal(await page.locator('html').getAttribute('data-system-appearance'),'dark');
      assert.equal(await page.evaluate(value=>window.quickFileQuickLook.updateEnvironment(value),{...first,requestId:randomUUID(),systemAppearance:'light'}),false);
      for (const bad of [{...first,preferredLanguages:Array(17).fill('en')},{...first,systemAppearance:'auto'},{...first,requestId:'bad'},{...first,text:'a'.repeat(5*1024*1024+1)},{...first,preferredLanguages:['x'.repeat(65)]}]) {
        assert.equal(await page.evaluate(async value=>{try{await window.quickFileQuickLook.render(value);return false;}catch{return true;}},bad),true);
      }
      assert.equal(await page.locator('h1').first().textContent(),'Root');checks.push('bounded-input/stale-environment/system-theme');
      await render(input('No headings here.'));assert.equal(await page.locator('.ql-outline').isVisible(),false);
      await page.getByRole('button',{name:'大纲',exact:true}).click();assert.equal(await page.locator('.outline-empty').textContent(),'未找到标题');checks.push('committed-empty-outline-toggle');
      await render(input('# Links\n\n[tail](#tail)\n\n'+'body\n\n'.repeat(50)+'# Tail\n\n[external](https://example.com)\n<script>window.compromised=true</script>'));
      await page.locator('a').first().click();await page.waitForFunction(()=>document.querySelector('[aria-current=location]')?.getAttribute('aria-label')==='Tail');
      await page.locator('a').last().click();assert.equal(await page.locator('#issues').isVisible(),true);assert.equal(await page.evaluate(()=>window.compromised),undefined);
      await page.locator('.qf-md-preview').hover();await page.mouse.wheel(0,-10000);
      await page.waitForFunction(()=>document.querySelector('[aria-current=location]')?.getAttribute('aria-label')==='Links');
      checks.push('scroll-current/internal-links/passive-document/external-system-open-guidance');
      await render(input(fixture.toString('utf8'),'chatkit-direct.md'));
      assert.equal(await page.locator('.qf-md-preview-content :is(h1,h2,h3,h4,h5,h6)').count(),13);
      for (let index=0;index<3;index++) {
        const block=page.locator('[data-diagram-state]').nth(index);await block.scrollIntoViewIfNeeded();
        await page.waitForFunction(index=>document.querySelectorAll('[data-diagram-state]')[index]?.dataset.diagramState==='ready',index,{timeout:30000});
        const image=block.locator('.qf-diagram-surface img');await image.waitFor();
        const metrics=await image.evaluate(img=>({width:img.naturalWidth,height:img.naturalHeight,complete:img.complete}));
        assert.ok(metrics.complete && metrics.width>100 && metrics.height>100);rows.push({diagram:index+1,...metrics});
        await block.getByRole('button',{name:/：放大查看$/}).click();assert.equal(await page.locator('dialog[open]').count(),1);
        await page.keyboard.press('Escape');assert.equal(await page.locator('dialog[open]').count(),0);
      }
      assert.equal(await page.locator('#issues').isVisible(),false);checks.push('fixed-ChatKit-13-headings/three-real-offline-diagrams/decode/modal-Escape');
      await page.screenshot({path:path.join(path.dirname(reportPath),browserName+'-chatkit.png')});
      const four='# Four engines\n\n| A | B |\n| --- | --- |\n| one | two |\n\n'+[['mermaid','flowchart TB\nA[Start] --> B[End]'],['dot','digraph { A -> B }'],['flow','st=>start: Start\ne=>end: End\nst->e'],['sequence','Alice->Bob: hello']].map(([lang,text])=>'```'+lang+'\n'+text+'\n```').join('\n\n');
      await render(input(four));assert.equal(await page.locator('table').count(),1);
      for(let index=0;index<4;index++){const block=page.locator('[data-diagram-state]').nth(index);await block.scrollIntoViewIfNeeded();await page.waitForFunction(i=>document.querySelectorAll('[data-diagram-state]')[i]?.dataset.diagramState==='ready',index,{timeout:30000});}
      checks.push('four-real-offline-engines/Markdown-table');
      await render(input('# Old image\n\n![pending](delayed.png)'));await page.waitForFunction(()=>window.qlImageReply);await render(input('# New image owner'));
      await page.evaluate(()=>window.qlImageReply('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aT0AAAAASUVORK5CYII='));
      await page.evaluate(async()=>{const base={systemAppearance:'light',preferredLanguages:['en']};await Promise.all([window.quickFileQuickLook.render({...base,requestId:'00000000-0000-4000-8000-000000000001',name:'A.md',text:'# A\n\n'+'body\n\n'.repeat(3000)}),window.quickFileQuickLook.render({...base,requestId:'00000000-0000-4000-8000-000000000002',name:'B.md',text:'# B'}),window.quickFileQuickLook.render({...base,requestId:'00000000-0000-4000-8000-000000000001',name:'A.md',text:'# Final A'})]);});
      assert.equal(await page.locator('.ql-body h1').textContent(),'Final A');assert.equal(await page.locator('.ql-run').count(),1);
      checks.push('real-parser-A-B-A/late-native-image-dropped');
      await page.evaluate(()=>window.quickFileQuickLook.dispose());
      console.log('resources-after-dispose',await page.evaluate(()=>({counts:Object.fromEntries(Object.entries(window.qlResources).map(([key,value])=>[key,value.size])),observers:[...window.qlResources.observers].map(o=>({kind:o.qlKind,target:o.qlTarget,stack:o.qlStack}))})));
      await page.waitForFunction(()=>window.qlResources.workers.size===0 && window.qlResources.observers.size===0 && window.qlResources.urls.size===0);
      for(let n=0;n<8;n++){await render(input('# Cycle '+n));await page.evaluate(()=>window.quickFileQuickLook.dispose());}
      const resourceCounts=await page.evaluate(()=>Object.fromEntries(Object.entries(window.qlResources).map(([key,value])=>[key,value.size])));
      assert.deepEqual(resourceCounts,{workers:0,urls:0,observers:0});checks.push('idempotent-worker/Blob/observer-release-eight-cycles');
      // Independently controlled asynchronous cleanup proves the generation gate.
      await page.goto(origin+'/probe/tests/m03-3/lifecycle.html');await page.waitForFunction(()=>window.lifecycle);
      const a=input('A','A.md'), b=input('B','B.md');
      await page.evaluate(()=>window.lifecycle.holdDispose());await page.evaluate(v=>window.lifecycle.runtime.render(v),a);
      await page.evaluate(()=>{window.oldDispose=window.lifecycle.runtime.dispose();});await page.evaluate(v=>window.lifecycle.runtime.render(v),b);
      await page.evaluate(()=>window.lifecycle.release(0));await page.evaluate(()=>window.oldDispose);assert.equal(await page.locator('.ql-body').textContent(),'B');
      await page.evaluate(v=>window.lifecycle.runtime.render(v),a);
      await page.evaluate(()=>{const c=window.lifecycle.contexts[0];c.publish({type:'outline',outline:[]});c.publish({type:'current-heading',id:'stale'});});
      assert.equal(await page.locator('[role=treeitem]').getAttribute('aria-label'),'A.md');
      await page.evaluate(()=>{window.lifecycle.holdDispose();window.lifecycle.failPrepare();});
      await page.evaluate(v=>{window.failedRender=window.lifecycle.runtime.render(v);},input('failure'));
      await page.evaluate(v=>window.lifecycle.runtime.render(v),b);await page.evaluate(()=>window.lifecycle.release(3));await page.evaluate(()=>window.failedRender);
      assert.equal(await page.locator('.ql-body').textContent(),'B');
      checks.push('delayed-dispose-does-not-clear-new-run/A-B-A-generation/late-events/failure-cleanup-race');
      assert.deepEqual(errors,[]);assert.deepEqual(outbound,[]);
      reports.push({browser:browserName,status:'passed',checks,chatkit:rows,resourceCounts,errors,outbound});
    } catch(error){reports.push({browser:browserName,status:'failed',checks,chatkit:rows,errors,outbound,error:String(error),stack:error.stack});throw error;}
    finally{await browser.close();}
  }
} catch(error){failure=String(error);}
finally{await new Promise(resolve=>server.close(resolve));await writeFile(reportPath,JSON.stringify({status:failure?'failed':'passed',failure,scope:'built browser renderer + substituted native bridge; lifecycle fault injection; not Finder',fixtureSha256:createHash('sha256').update(fixture).digest('hex'),reports},null,2)+'\n');}
if(failure){console.error(JSON.stringify(reports,null,2));process.exitCode=1;}else console.log(JSON.stringify(reports,null,2));
