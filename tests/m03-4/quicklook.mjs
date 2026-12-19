import fs from 'node:fs/promises';import path from'node:path';import os from'node:os';import assert from'node:assert/strict';import{createHash,randomUUID}from'node:crypto';import{createServer}from'node:http';import{build}from'vite';import{chromium,webkit}from'@playwright/test';
const root=process.cwd(),temp=await fs.mkdtemp(path.join(os.tmpdir(),'qf-m034-quicklook-')),source=path.join(temp,'source'),built=path.join(temp,'built');
const out=process.env.M034_EVIDENCE_DIR??path.join(root,'docs/0.3/implementation/m03-4-attachments/quicklook-attempt-01');await fs.mkdir(out,{recursive:true});await fs.mkdir(source);
for(const dir of ['src','quicklook','tests/m03-3','tests/m03-4','tests/quicklook','tests/fixtures/preview-regressions'])await fs.cp(path.join(root,dir),path.join(source,dir),{recursive:true});
for(const file of ['tsconfig.json','package.json'])await fs.copyFile(path.join(root,file),path.join(source,file));await fs.symlink(path.join(root,'node_modules'),path.join(source,'node_modules'));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');async function inventory(dir,prefix=''){const rows=[];for(const e of(await fs.readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){if(e.isSymbolicLink())continue;const p=path.join(dir,e.name),name=path.join(prefix,e.name);if(e.isDirectory())rows.push(...await inventory(p,name));else rows.push({path:name,sha256:hash(await fs.readFile(p))});}return rows;}
const inputs=await inventory(source),results=[];let server;await fs.writeFile(path.join(out,'fingerprints.json'),JSON.stringify({temp,source,built,inputs},null,2)+'\n');
try{
 await build({root:source,configFile:false,publicDir:false,logLevel:'warn',worker:{format:'iife'},build:{target:'safari16',outDir:built,lib:{entry:path.join(source,'src/quicklook/main.ts'),name:'QuickFileQuickLook',formats:['es'],fileName:()=> 'preview.js',cssFileName:'preview'}}});
 await build({root:source,configFile:false,publicDir:false,logLevel:'warn',build:{target:'safari16',outDir:path.join(built,'runtime'),lib:{entry:path.join(source,'src/renderers/diagrams/runner.ts'),name:'QuickFileDiagramRunner',formats:['iife'],fileName:()=> 'diagram-runner.js'}}});
 const html=(await fs.readFile(path.join(source,'src/quicklook/index.html'),'utf8')).replace('<title>','<link rel="stylesheet" href="./preview.css"><title>').replace('./main.ts','./preview.js');await fs.writeFile(path.join(built,'index.html'),html);
 await build({root:source,configFile:false,publicDir:false,logLevel:'warn',base:'./',build:{target:'safari16',outDir:path.join(built,'probe'),rollupOptions:{input:path.join(source,'tests/m03-3/lifecycle.html')}}});
 const artifacts=await inventory(built);await fs.writeFile(path.join(out,'fingerprints.json'),JSON.stringify({temp,source,built,inputs,sourceFingerprint:hash(JSON.stringify(inputs)),artifacts,buildFingerprint:hash(JSON.stringify(artifacts))},null,2)+'\n');
 const js=await fs.readFile(path.join(built,'preview.js'),'utf8');assert.ok(!js.includes('read_app_settings')&&!js.includes('write_app_settings')&&!js.includes('settings-v1.json'),'extension must not pull main settings transport');
 server=createServer(async(req,res)=>{try{const p=path.resolve(built,'.'+new URL(req.url,'http://probe.invalid').pathname);if(!p.startsWith(built+path.sep))throw Error();res.setHeader('Content-Type',({'.js':'text/javascript','.css':'text/css','.html':'text/html'})[path.extname(p)]??'application/octet-stream');res.end(await fs.readFile(p));}catch{res.statusCode=404;res.end();}});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin=`http://127.0.0.1:${server.address().port}`;
 const catalogs=JSON.parse(await fs.readFile(path.join(source,'src/i18n/messages/en.json'),'utf8'));
 const markdown='# 作者 Root\n\n## Child\n\n### Deep\n\n'+('Author body\n\n'.repeat(50))+'# Tail\n\n```mermaid\ngraph TD\nA-->B\n```\n\n[external](https://example.com)\n\n![missing](missing.png)';
 for(const[name,engine]of[['chromium',chromium],['webkit',webkit]]){const result={engine:name,status:'failed',checks:[],errors:[]};results.push(result);let browser;try{
  browser=await engine.launch({headless:true});const page=await browser.newPage({viewport:{width:900,height:700}});page.on('pageerror',e=>result.errors.push(String(e)));
  await page.addInitScript(()=>{window.qlMessages=[];window.qlResources={workers:new Set(),urls:new Set(),observers:new Set()};const live=window.qlResources,W=Worker;window.Worker=class extends W{constructor(...args){super(...args);live.workers.add(this);}terminate(){live.workers.delete(this);super.terminate();}};const R=ResizeObserver;window.ResizeObserver=class extends R{observe(...args){live.observers.add(this);return super.observe(...args);}disconnect(){live.observers.delete(this);return super.disconnect();}};const c=URL.createObjectURL.bind(URL),r=URL.revokeObjectURL.bind(URL);URL.createObjectURL=b=>{const u=c(b);if(!b.type.startsWith('text/javascript'))live.urls.add(u);return u;};URL.revokeObjectURL=u=>{live.urls.delete(u);r(u);};window.quickFileQuickLookRequestId='00000000-0000-4000-8000-000000000001';window.webkit={messageHandlers:{quickLook:{async postMessage(m){window.qlMessages.push(m);if(m.type==='imageResult')return {requestId:m.requestId,status:'unavailable'};return true;}}}};});
  await page.goto(origin+'/index.html');await page.waitForFunction(()=>!!window.quickFileQuickLook);const input={requestId:randomUUID(),name:'作者.md',text:markdown,systemAppearance:'light',preferredLanguages:['en-US']};
  await page.evaluate(value=>window.quickFileQuickLook.render(value),input);await page.locator('.qf-md-preview').evaluate(n=>{n.scrollTop=n.scrollHeight;});await page.waitForFunction(()=>!!document.querySelector('.qf-diagram-image'),{},{timeout:30000});
  const tree=await page.locator('.floating-outline').elementHandle(),preview=await page.locator('.qf-md-preview').elementHandle();
  const rail=page.locator('.floating-outline-rail'),panel=page.locator('.floating-outline-panel');
  await rail.press('Enter');
  const authorText=()=>page.locator('.qf-md-preview-content').evaluate(node=>{const copy=node.cloneNode(true);for(const n of copy.querySelectorAll('.qf-diagram'))n.remove();return copy.textContent.trim();});const contentBefore=await authorText();
  for(const locale of ['en','zh-Hans','zh-Hant','ja','ko','de','fr','es','pt-BR','it','ru','ar','hi','id']){const c=JSON.parse(await fs.readFile(path.join(source,`src/i18n/messages/${locale}.json`),'utf8'));
   assert.equal(await page.evaluate(value=>window.quickFileQuickLook.updateEnvironment(value),{requestId:input.requestId,systemAppearance:'light',preferredLanguages:['xx-ZZ',locale]}),true);
   await page.evaluate(()=>window.quickFileQuickLook.ready());
   assert.equal(await page.locator('html').getAttribute('lang'),locale);assert.equal(await rail.getAttribute('aria-label'),c['quicklook.outline']);
   assert.equal(await tree.getAttribute('aria-label'),c['outline.title']);
   assert.equal(await panel.evaluate(n=>getComputedStyle(n).direction),locale==='ar'?'rtl':'ltr');
   assert.equal((await panel.boundingBox()).x,(await rail.boundingBox()).x);
   assert.equal(await tree.evaluate(n=>n.isConnected),true);assert.equal(await preview.evaluate(n=>n.isConnected),true);assert.equal(await authorText(),contentBefore);assert.equal(await panel.locator('button').first().textContent(),'作者 Root');
   assert.equal(await page.locator('.qf-diagram [data-diagram-action=expand]').getAttribute('title'),c['diagram.expand']);
  }result.checks.push('all 14 system languages update extension-owned labels, existing diagnostics and diagram tools; author text/tree/preview DOM preserved');
  await page.keyboard.press('Escape');
  await page.locator('.qf-diagram [data-diagram-action=expand]').click();const modal=page.locator('.qf-diagram-modal');await modal.locator('input').fill('160');await modal.locator('input').dispatchEvent('input');await modal.locator('input').focus();
  const backgrounds=new Set();
  for(let i=0;i<20;i++){
   const appearance=i%2?'light':'dark';
   await page.evaluate(value=>window.quickFileQuickLook.updateEnvironment(value),{requestId:input.requestId,systemAppearance:appearance,preferredLanguages:[i%2?'de':'ar']});
   await page.waitForTimeout(30);assert.equal(await modal.locator('input').inputValue(),'160');assert.equal(await modal.locator('input').evaluate(n=>document.activeElement===n),true);
   const colors=await page.evaluate(()=>['html','.ql-run','.floating-outline-panel','.qf-md','.qf-diagram-surface','.qf-diagram-modal','.qf-diagram-modal-viewport'].map(selector=>getComputedStyle(document.querySelector(selector)).backgroundColor));
   assert.equal(new Set(colors).size,1);backgrounds.add(colors[0]);
  }
  assert.equal(backgrounds.size,2);result.checks.push('Quick Look, outline, Markdown and diagram surfaces share both reader backgrounds');
  await page.waitForTimeout(500);await page.screenshot({path:path.join(out,name+'-modal.png')});await page.keyboard.press('Escape');assert.equal(await page.locator('.qf-diagram-image').count(),1);result.checks.push('20 system theme/locale updates preserve enlarged diagram zoom and focus');
  assert.equal(await page.evaluate(value=>window.quickFileQuickLook.updateEnvironment(value),{...input,requestId:randomUUID(),systemAppearance:'dark',preferredLanguages:['ja']}),false);assert.equal(await page.locator('html').getAttribute('lang'),'de');
  for (const width of [535,535.75,535.99,536,536.01,537]) {
    await page.locator('#quicklook').evaluate((n,width)=>n.style.width=width+'px',width);
    await page.waitForFunction(() => {
      const run = document.querySelector('.ql-run');
      return run.dataset.narrow === String(run.getBoundingClientRect().width < 536);
    });
    const full = await page.locator('.ql-run').evaluate(n=>n.getBoundingClientRect().width >= 536);
    assert.equal(await rail.isVisible(), full);
    assert(!await panel.isVisible());
  }
  result.checks.push('late request environment rejected; fractional <536 ResizeObserver boundary retained');
  await page.evaluate(async()=>{const common={systemAppearance:'light',preferredLanguages:['fr']};await Promise.all([window.quickFileQuickLook.render({...common,requestId:'00000000-0000-4000-8000-000000000001',name:'A.md',text:'# A\n\n'+'body\n\n'.repeat(1000)}),window.quickFileQuickLook.render({...common,requestId:'00000000-0000-4000-8000-000000000002',name:'B.md',text:'# B'}),window.quickFileQuickLook.render({...common,requestId:'00000000-0000-4000-8000-000000000001',name:'A.md',text:'# Final A\n\n## Child'})]);});
  await rail.press('Enter');assert.equal(await panel.locator('button').first().textContent(),'Final A');
  await page.evaluate(()=>window.quickFileQuickLook.dispose());await page.waitForTimeout(120);assert.deepEqual(await page.evaluate(()=>({workers:window.qlResources.workers.size,urls:window.qlResources.urls.size,observers:window.qlResources.observers.size})),{workers:0,urls:0,observers:0});
  result.checks.push('A→B→A generation isolation and dispose release workers/URLs/ResizeObservers');assert.deepEqual(result.errors,[]);result.status='passed';
 }catch(e){result.errors.push(e.stack??String(e));process.exitCode=1;}finally{await browser?.close();await fs.writeFile(path.join(out,'results.json'),JSON.stringify({kind:'built-extension-browser-probe',nativeInstalledAcceptance:false,results},null,2)+'\n');}}
 assert.ok(Object.keys(catalogs).length>300);
}catch(e){results.push({engine:'build',status:'failed',errors:[e.stack??String(e)]});process.exitCode=1;await fs.writeFile(path.join(out,'results.json'),JSON.stringify({results},null,2)+'\n');}finally{if(server)await new Promise(resolve=>server.close(resolve));}
console.log(JSON.stringify({temp,results},null,2));
