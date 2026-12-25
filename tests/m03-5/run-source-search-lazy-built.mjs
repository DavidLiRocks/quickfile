// Bounded actual production Workspace/EditorHost/SourceSearch with HTTP import control.
import {chromium,webkit} from '@playwright/test';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {readFile,writeFile,mkdir,mkdtemp,cp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
const out=path.resolve(process.argv[2]??'');await mkdir(out,{recursive:false});
const temporary=await mkdtemp(path.join(tmpdir(),'quickfile-source-search-lazy-'));
const child=spawn('node_modules/.bin/vite',['build','--config','tests/m03-5/source-search-lazy.vite.config.ts','--outDir',temporary],{stdio:['ignore','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);
const code=await new Promise((r,j)=>{child.once('error',j);child.once('close',r);});await writeFile(path.join(out,'build.json'),JSON.stringify({code,stdout,stderr},null,2)+'\n');assert.equal(code,0);
await cp(temporary,path.join(out,'frontend'),{recursive:true});
const graph=JSON.parse(await readFile(path.join(temporary,'.vite/manifest.json'))),sourceChunk=graph['src/ui/source-search.ts']?.file;
assert.ok(sourceChunk,'SourceSearch must have a distinct dynamic entry');
const results=[];let browser;
const server=createServer(async(req,res)=>{try{const file=path.resolve(temporary,'.'+new URL(req.url,'http://invalid').pathname);if(!file.startsWith(temporary+path.sep))throw Error('outside');res.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.css':'text/css'})[path.extname(file)]??'application/octet-stream');res.end(await readFile(file));}catch{res.statusCode=404;res.end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
const start=Date.now(),deadline=setTimeout(()=>{browser?.close();server.close();},120000);
async function fresh(){const page=await browser.newPage({viewport:{width:1180,height:800}});await page.goto(origin+'/tests/m03-5/source-search-lazy-web/index.html');await page.waitForFunction(()=>!!window.sourceSearchLazy);return page;}
const open=p=>p.evaluate(()=>window.sourceSearchLazy.workspace.findCurrent('replace'));
const visible=p=>p.locator('.rw-search:not([hidden])');
async function test(engine,name,fn){const page=await fresh();try{await fn(page);results.push({engine,name,status:'passed'});}catch(e){results.push({engine,name,status:'failed',error:String(e.stack??e)});process.exitCode=1;}finally{await page.close();await writeFile(path.join(out,'result.json'),JSON.stringify({sourceChunk,results,scope:'built browser components/realCM;no native/ordinary/performance'},null,2)+'\n');}}
try{for(const[engine,driver]of [['chromium',chromium],['webkit',webkit]]){
 browser=await driver.launch({headless:true});
 await test(engine,'empty-and-preview-do-not-fetch;first-explicit-open-and-hot-reuse',async p=>{let count=0;p.on('request',r=>{if(r.url().endsWith('/'+sourceChunk))count++;});
  await p.evaluate(()=>{window.sourceSearchLazy.clear();window.sourceSearchLazy.show();window.sourceSearchLazy.workspace.findCurrent('find');});assert.equal(count,0);assert.equal(await p.locator('.rw-search').count(),0);
  await open(p);await visible(p).waitFor();assert.equal(count,1);await p.keyboard.press('Escape');await open(p);await visible(p).waitFor();assert.equal(count,1);
 });
 await test(engine,'real-import-network-failure-feedback-and-explicit-retry',async p=>{let n=0;await p.route('**/'+sourceChunk,r=>++n===1?r.abort('failed'):r.continue());
  await open(p);await p.waitForFunction(()=>{const feedback=document.querySelector('.rw-feedback');return feedback instanceof HTMLElement&&!feedback.hidden&&!!feedback.textContent;});assert.equal(await visible(p).count(),0);
  await open(p);await visible(p).waitFor();assert.equal(n,2);
 });
 for(const cancel of ['escape','close','document','mode','clear','dispose','tab','outside','focus'])await test(engine,'pending-import-'+cancel+'-never-opens-or-steals-focus',async p=>{
  let release,seen=false;const hold=new Promise(r=>release=r);await p.route('**/'+sourceChunk,async r=>{seen=true;await hold;await r.continue();});await open(p);
  await p.waitForFunction(()=>!!document.querySelector('[aria-busy="true"]'));const until=Date.now()+5000;while(!seen&&Date.now()<until)await new Promise(r=>setTimeout(r,10));assert.equal(seen,true);
  if(cancel==='escape'||cancel==='tab')await p.keyboard.press(cancel==='escape'?'Escape':'Tab');
  else if(cancel==='outside')await p.locator('#outside').click();
  else if(cancel==='focus')await p.locator('#outside').focus();
  else await p.evaluate(kind=>{const h=window.sourceSearchLazy;if(kind==='close')h.workspace.closeTopLayer();if(kind==='document')h.show('other','source');if(kind==='mode')h.tool('mode.preview');if(kind==='clear')h.clear();if(kind==='dispose')h.workspace.dispose();},cancel);
  const before=await p.evaluateHandle(()=>({active:document.activeElement,text:window.sourceSearchLazy.buffers.get('first').state.doc.toString()}));release();await p.waitForTimeout(100);
  assert.equal(await visible(p).count(),0);assert.equal(await p.locator('[aria-busy="true"]').count(),0);
  assert.equal(await p.evaluate(previous=>document.activeElement===previous.active,before),true);
  assert.equal(await p.evaluate(previous=>window.sourceSearchLazy.buffers.get('first').state.doc.toString()===previous.text,before),true);
 });
 await test(engine,'newer-open-same-import-wins-once',async p=>{let release,n=0;const hold=new Promise(r=>release=r);await p.route('**/'+sourceChunk,async r=>{n++;await hold;await r.continue();});await open(p);await p.waitForFunction(()=>!!document.querySelector('[aria-busy="true"]'));
  await p.evaluate(()=>{const h=window.sourceSearchLazy;h.show('other','source');h.workspace.findCurrent('replace');});release();await visible(p).waitFor();assert.equal(n,1);assert.equal(await p.locator('.rw-search').count(),1);assert.equal(await p.evaluate(()=>window.sourceSearchLazy.workspace.documentId),'other');
 });
 await test(engine,'real-search-replace-undo-readonly-and-IME',async p=>{await open(p);await visible(p).waitFor();const input=p.locator('.rw-search input[type="search"]');await input.fill('hello');await p.waitForFunction(()=>document.querySelector('.rw-search output')?.textContent?.includes('3'));
  const before=await p.evaluate(()=>window.sourceSearchLazy.buffers.get('first').state.doc.toString());await p.locator('.rw-search input[type="text"]').fill('FOUND');await p.locator('.rw-search-row button').last().click();await p.waitForFunction(()=>window.sourceSearchLazy.buffers.get('first').state.doc.toString().includes('FOUND'));
  await p.keyboard.press('Escape');await p.locator('.cm-content').press('ControlOrMeta+z');assert.equal(await p.evaluate(()=>window.sourceSearchLazy.buffers.get('first').state.doc.toString()),before);
  await p.evaluate(()=>{const h=window.sourceSearchLazy;h.show('readonly','source');h.workspace.findCurrent('find');});await visible(p).waitFor();await input.fill('hello');assert.equal(await p.locator('.rw-search input[type="text"]').isDisabled(),true);
  await p.keyboard.press('Escape');await p.evaluate(()=>{const h=window.sourceSearchLazy;h.show('first','source');h.workspace.editor.view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));h.workspace.findCurrent('find');});assert.equal(await p.locator('[aria-busy="true"]').count(),0);assert.equal(await visible(p).count(),0);
  await p.evaluate(()=>window.sourceSearchLazy.workspace.editor.view.contentDOM.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true})));
 });
 await browser.close();browser=undefined;
}}finally{clearTimeout(deadline);await browser?.close();await new Promise(r=>server.close(r));await writeFile(path.join(out,'cleanup.json'),JSON.stringify({stoppedAt:new Date().toISOString(),elapsedMs:Date.now()-start,browserClosed:!browser||!browser.isConnected(),serverClosed:true,nativeAppOrGuard:false},null,2)+'\n');}
console.log(JSON.stringify({out,results}));
