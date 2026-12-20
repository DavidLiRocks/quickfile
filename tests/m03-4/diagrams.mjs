import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { build } from 'vite';
import { chromium, webkit } from '@playwright/test';
const root=path.resolve(import.meta.dirname,'../..'), temp=await fs.mkdtemp(path.join(os.tmpdir(),'qf-m034-diagrams-'));
const source=path.join(temp,'source'), built=path.join(temp,'built');
const out=process.env.M034_EVIDENCE_DIR ?? path.join(root,'docs/0.3/implementation/m03-4-attachments/diagrams-attempt-01');await fs.mkdir(out,{recursive:true});
await fs.mkdir(source);await fs.cp(path.join(root,'src'),path.join(source,'src'),{recursive:true});await fs.cp(path.join(root,'tests/m03-4'),path.join(source,'tests/m03-4'),{recursive:true});await fs.symlink(path.join(root,'node_modules'),path.join(source,'node_modules'));
for(const file of ['tsconfig.json','package.json'])await fs.copyFile(path.join(root,file),path.join(source,file));
async function inventory(dir,prefix=''){const rows=[];for(const entry of(await fs.readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){if(entry.isSymbolicLink())continue;const p=path.join(dir,entry.name),name=path.join(prefix,entry.name);if(entry.isDirectory())rows.push(...await inventory(p,name));else rows.push({path:name,sha256:createHash('sha256').update(await fs.readFile(p)).digest('hex')});}return rows;}
const sourceInputs=await inventory(source),results=[];let server;
await fs.writeFile(path.join(out,'fingerprints.json'),JSON.stringify({source,temp,sourceInputs,assets:[]},null,2)+'\n');
try {
  await build({root:source,configFile:false,publicDir:false,logLevel:'warn',build:{target:'safari16',outDir:path.join(built,'runtime'),emptyOutDir:false,lib:{entry:path.join(source,'src/renderers/diagrams/runner.ts'),name:'QuickFileDiagramRunner',formats:['iife'],fileName:()=> 'diagram-runner.js'}}});
  await build({root:source,configFile:false,publicDir:false,logLevel:'warn',worker:{format:'es'},build:{target:'safari16',outDir:built,emptyOutDir:false,rollupOptions:{input:path.join(source,'tests/m03-4/diagram-fixture.html')}}});
  const assets=await inventory(built);await fs.writeFile(path.join(out,'fingerprints.json'),JSON.stringify({source,temp,sourceInputs,assets},null,2)+'\n');
  server=createServer(async(req,res)=>{try{const p=path.resolve(built,'.'+new URL(req.url,'http://probe.invalid').pathname);if(!p.startsWith(built+path.sep))throw Error('path');res.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.css':'text/css','.wasm':'application/wasm'})[path.extname(p)]??'application/octet-stream');res.end(await fs.readFile(p));}catch{res.statusCode=404;res.end();}});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  for(const [name,engine]of[['chromium',chromium],['webkit',webkit]]){
    const result={engine:name,status:'failed',checks:[],errors:[]};results.push(result);let browser;
    try{
      browser=await engine.launch({headless:true});const page=await browser.newPage({viewport:{width:1180,height:800}});page.on('pageerror',e=>result.errors.push(String(e)));
      await page.goto(`http://127.0.0.1:${server.address().port}/tests/m03-4/diagram-fixture.html`);
      await page.waitForFunction(()=>window.m034diagrams?.result().output.length===4,{},{timeout:30000});
      const light=await page.evaluate(()=>window.m034diagrams.result().output.map(o=>({engine:o.engine,svg:o.svg})));
      await page.evaluate(()=>window.m034diagrams.theme.setPreference('dark'));await page.waitForFunction(()=>window.m034diagrams.result().output.length===8,{},{timeout:30000});
      const dark=await page.evaluate(()=>window.m034diagrams.result().output.slice(4).map(o=>({engine:o.engine,svg:o.svg})));
      for(const a of light){const b=dark.find(b=>b.engine===a.engine);assert.ok(b);assert.notEqual(a.svg,b.svg,a.engine+' must have a real themed SVG');if(a.engine==='dot')assert.ok(b.svg.includes('#cc0000'),'explicit DOT author color preserved');}
      const palette=await page.evaluate(()=>{
        const style=getComputedStyle(document.documentElement);
        return ['--reader-bg','--reader-fg'].map(token=>style.getPropertyValue(token).trim());
      });
      for(const {engine,svg} of dark.filter(o=>o.engine!=='mermaid')){
        for(const color of palette)assert.ok(color && svg.includes(color),`${engine} must use the reader color ${color}`);
      }
      result.checks.push('DOT, Flow and Sequence use the reader palette inside the SVG');
      result.checks.push('four real engines generate different light/dark SVG; explicit DOT color preserved');
      for(let i=0;i<20;i++){await page.evaluate(theme=>window.m034diagrams.theme.setPreference(theme),i%2?'dark':'light');await page.waitForFunction(count=>window.m034diagrams.result().output.length>=count,12+i*4,{timeout:30000});}
      assert.equal((await page.evaluate(()=>window.m034diagrams.result())).urls,4);result.checks.push('20 effective theme changes keep one current lease per block');
      await page.evaluate(()=>{window.m034diagrams.theme.setPreference('light');window.m034diagrams.mount(true);});await page.waitForFunction(()=>window.m034diagrams.result().calls.length===1);
      await page.evaluate(()=>window.m034diagrams.resolve(0));await page.waitForFunction(()=>window.m034diagrams.result().output.length===1);
      await page.locator('[data-diagram-action=expand]').click();const modal=page.locator('.qf-diagram-modal');await modal.locator('input').fill('180');await modal.locator('input').dispatchEvent('input');await modal.locator('input').focus();
      await modal.locator('.qf-diagram-modal-viewport').evaluate(node=>{node.scrollLeft=200;node.scrollTop=220;});
      const before=await modal.evaluate(node=>({zoom:node.querySelector('input').value,focus:document.activeElement.tagName,src:node.querySelector('img').src,top:node.querySelector('.qf-diagram-modal-viewport').scrollTop}));
      await page.evaluate(()=>window.m034diagrams.theme.setPreference('dark'));await page.waitForFunction(()=>window.m034diagrams.result().calls.length===2);
      assert.equal(await modal.locator('img').getAttribute('src'),before.src,'old readable image retained during render');
      await page.evaluate(()=>window.m034diagrams.resolve(1));await page.waitForFunction(()=>window.m034diagrams.result().output.length===2);
      const after=await modal.evaluate(node=>({zoom:node.querySelector('input').value,focus:document.activeElement.tagName,src:node.querySelector('img').src,top:node.querySelector('.qf-diagram-modal-viewport').scrollTop}));
      assert.equal(after.zoom,before.zoom);assert.equal(after.focus,before.focus);assert.notEqual(after.src,before.src);assert.ok(Math.abs(after.top-before.top)<=2);result.checks.push('modal image swap preserves open DOM, zoom, focus and viewport anchor');
      await page.screenshot({path:path.join(out,name+'-modal-swap.png')});
      await page.evaluate(()=>{window.m034diagrams.i18n.setPreference('ar');window.m034diagrams.theme.setPreference('light');});await page.evaluate(()=>window.m034diagrams.i18n.ready());await page.waitForFunction(()=>window.m034diagrams.result().output.length===3);
      assert.equal(await modal.getAttribute('dir'),'rtl');assert.equal(await modal.locator('input').inputValue(),'180');result.checks.push('modal locale update preserves zoom and source text');
      await page.evaluate(()=>window.m034diagrams.theme.setPreference('dark'));await page.waitForFunction(()=>window.m034diagrams.result().output.length===4);
      // A fresh generation makes the next new source/theme fail after an old image exists.
      await page.keyboard.press('Escape');await page.evaluate(()=>{window.m034diagrams.mount(true);});await page.waitForFunction(()=>window.m034diagrams.result().calls.length===1);await page.evaluate(()=>window.m034diagrams.resolve(0));await page.waitForFunction(()=>window.m034diagrams.result().output.length===1);
      const retained=await page.locator('.slot img').getAttribute('src');await page.evaluate(()=>window.m034diagrams.theme.setPreference('light'));await page.waitForFunction(()=>window.m034diagrams.result().calls.length===2);await page.evaluate(()=>window.m034diagrams.reject(1));await page.waitForFunction(()=>document.querySelector('.slot').dataset.diagramState==='error');
      assert.equal(await page.locator('.slot img').getAttribute('src'),retained);assert.equal(await page.locator('.qf-diagram-surface').isVisible(),true);result.checks.push('new-theme failure preserves old readable image with error state');
      await page.evaluate(()=>{window.m034diagrams.mount(true);});await page.waitForFunction(()=>window.m034diagrams.result().calls.length===1);
      await page.evaluate(()=>{window.m034diagrams.theme.setPreference('dark');window.m034diagrams.theme.setPreference('light');window.m034diagrams.resolve(0);});
      await page.waitForFunction(()=>window.m034diagrams.result().calls.length===2);assert.equal((await page.evaluate(()=>window.m034diagrams.result())).output.length,0);
      await page.evaluate(()=>window.m034diagrams.resolve(1));await page.waitForFunction(()=>window.m034diagrams.result().output.length===1);
      assert.equal((await page.evaluate(()=>window.m034diagrams.result())).output[0].theme,'light');result.checks.push('light→dark→light ignores uninterruptible late output from earlier epoch');
      await page.evaluate(()=>{window.m034diagrams.holdDecode(true);window.m034diagrams.theme.setPreference('dark');});await page.waitForFunction(()=>window.m034diagrams.result().calls.length===3);await page.evaluate(()=>window.m034diagrams.resolve(2));
      await page.waitForFunction(()=>window.m034diagrams.result().snapshot.images===2);assert.equal((await page.evaluate(()=>window.m034diagrams.result())).urls,2);
      await page.evaluate(()=>window.m034diagrams.dispose());assert.equal((await page.evaluate(()=>window.m034diagrams.result())).urls,0);result.checks.push('dispose releases current and staged image URLs');
      await page.evaluate(()=>window.m034diagrams.holdDecode(false));await page.waitForTimeout(80);assert.equal((await page.evaluate(()=>window.m034diagrams.result())).output.length,1);result.checks.push('late decode after dispose cannot revive a staged theme image');
      assert.deepEqual(result.errors,[]);result.status='passed';await page.screenshot({path:path.join(out,name+'-final.png')});
    }catch(e){result.errors.push(e.stack??String(e));process.exitCode=1;}finally{await browser?.close();await fs.writeFile(path.join(out,'results.json'),JSON.stringify({kind:'built-browser-diagram-probe',nativeInstalledAcceptance:false,results},null,2)+'\n');}
  }
}catch(error){results.push({engine:'build',status:'failed',errors:[error.stack??String(error)]});process.exitCode=1;await fs.writeFile(path.join(out,'results.json'),JSON.stringify({results},null,2)+'\n');}finally{if(server)await new Promise(resolve=>server.close(resolve));}
console.log(JSON.stringify({temp,results},null,2));
