import { build } from 'vite';
import { chromium, webkit } from '@playwright/test';
import { readFile, writeFile, mkdir, cp, mkdtemp, readdir, symlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
const root=process.cwd(), base=path.join(root,'docs/0.3/implementation'), prior=JSON.parse(await readFile(path.join(base,'m03-3-handoff.json')));
const temporary=await mkdtemp(path.join(os.tmpdir(),'quickfile-m03-3-boundary-')), source=path.join(temporary,'source'), built=path.join(temporary,'built');
const sha=value=>createHash('sha256').update(value).digest('hex');
await mkdir(source);await cp(path.join(prior.sourceSnapshot,'src'),path.join(source,'src'),{recursive:true});
await cp(path.join(root,'quicklook'),path.join(source,'quicklook'),{recursive:true});
for(const file of ['package.json','package-lock.json'])await cp(path.join(prior.sourceSnapshot,file),path.join(source,file));
for(const file of ['src/quicklook/runtime.ts','src/quicklook/quicklook.css'])await cp(path.join(root,file),path.join(source,file));
await mkdir(path.join(source,'tests/m03-3'),{recursive:true});await cp(path.join(root,'tests/m03-3/fix-boundary.mjs'),path.join(source,'tests/m03-3/fix-boundary.mjs'));await symlink(path.join(root,'node_modules'),path.join(source,'node_modules'),'dir');
const inputs=[];async function inventory(dir,prefix,rows){for(const entry of (await readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){const file=path.join(dir,entry.name),rel=path.join(prefix,entry.name);if(entry.isDirectory())await inventory(file,rel,rows);else rows.push({path:rel,sha256:sha(await readFile(file))});}}
await inventory(path.join(source,'src'),'src',inputs);await inventory(path.join(source,'quicklook'),'quicklook',inputs);await inventory(path.join(source,'tests'),'tests',inputs);
const reports=[], errors=[];let server,failure;
try{
 await build({root:source,configFile:false,publicDir:false,logLevel:'warn',worker:{format:'iife'},build:{outDir:built,target:'safari16',lib:{entry:path.join(source,'src/quicklook/main.ts'),name:'QuickFileQuickLook',formats:['es'],fileName:()=>'preview.js',cssFileName:'preview'}}});
 const html=(await readFile(path.join(source,'src/quicklook/index.html'),'utf8')).replace('<title>','<link rel="stylesheet" href="./preview.css"><title>').replace('./main.ts','./preview.js');await writeFile(path.join(built,'index.html'),html);await cp(path.join(prior.builtArtifacts,'runtime'),path.join(built,'runtime'),{recursive:true});
 server=createServer(async(req,res)=>{try{const file=path.resolve(built,'.'+new URL(req.url,'http://fixture.invalid').pathname);if(!file.startsWith(built+path.sep))throw Error('OUTSIDE');res.setHeader('Content-Type',({'.js':'text/javascript','.css':'text/css','.html':'text/html'})[path.extname(file)]??'application/octet-stream');res.end(await readFile(file));}catch{res.statusCode=404;res.end();}});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin=`http://127.0.0.1:${server.address().port}`;
 for(const [name,driver] of [['chromium',chromium],['webkit',webkit]]){
  const browser=await driver.launch();
  try{for(const deviceScaleFactor of [1,2]){
   const page=await browser.newPage({viewport:{width:536,height:700},deviceScaleFactor});page.on('pageerror',error=>errors.push({browser:name,error:error.message}));
   await page.addInitScript(()=>{window.qlMessages=[];window.resizeLedger=new Set();const Original=ResizeObserver;window.ResizeObserver=class extends Original{observe(...args){window.resizeLedger.add(this);return super.observe(...args);}disconnect(){window.resizeLedger.delete(this);return super.disconnect();}};window.webkit={messageHandlers:{quickLook:{async postMessage(message){window.qlMessages.push(message);return true;}}}};window.quickFileQuickLookRequestId='00000000-0000-4000-8000-000000000001';});
   await page.goto(origin+'/index.html');await page.waitForFunction(()=>window.quickFileQuickLook);
   const baselineObservers=await page.evaluate(()=>window.resizeLedger.size);
   for(const [scenario,width] of [['viewport',535],['viewport',536],['viewport',537],['fixed-root',535],['fixed-root',535.75],['fixed-root',535.99],['fixed-root',536],['fixed-root',536.01],['fixed-root',537]]){
    await page.setViewportSize({width:scenario==='viewport'?width:900,height:700});await page.locator('#quicklook').evaluate((node,width)=>{node.style.width=width===null?'':width+'px';},scenario==='viewport'?null:width);
    await page.evaluate(value=>window.quickFileQuickLook.render(value),{requestId:randomUUID(),name:'boundary.md',text:'# Root\n\n## Child\n\n'+'paragraph\n\n'.repeat(25),systemAppearance:'light',preferredLanguages:['en']});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const metrics=await page.evaluate(()=>{const run=document.querySelector('.ql-run'),body=document.querySelector('.ql-body'),outline=document.querySelector('.ql-outline'),content=document.querySelector('.ql-content');return{width:run.getBoundingClientRect().width,clientWidth:run.clientWidth,body:body.getBoundingClientRect().width,outline:outline.getBoundingClientRect().width,outlinePosition:getComputedStyle(outline).position,columns:getComputedStyle(content).gridTemplateColumns,narrow:run.dataset.narrow,devicePixelRatio,scale:visualViewport.scale};});
    const narrow=metrics.width<536;assert.equal(metrics.narrow,String(narrow));assert.equal(metrics.outlinePosition,narrow?'absolute':'static');assert.ok(Math.abs(metrics.body-(narrow?metrics.width:metrics.width-216))<0.02);assert.equal(metrics.outline,216);
    if(scenario==='fixed-root'&&width===536&&deviceScaleFactor===1)await page.screenshot({path:path.join(temporary,name+'-fixed536.png')});
    await page.getByRole('button',{name:'折叠 Root',exact:true}).click();assert.equal(await page.locator('.ql-outline').isVisible(),true);await page.getByRole('button',{name:'展开 Root',exact:true}).click();
    const consumed=await page.evaluate(()=>{const e=new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true});document.querySelector('.ql-body').dispatchEvent(e);return e.defaultPrevented;});assert.equal(consumed,narrow);assert.equal(await page.locator('.ql-outline').isVisible(),!narrow);
    if(narrow)await page.getByRole('button',{name:'大纲',exact:true}).click();
    await page.getByRole('treeitem',{name:'Child',exact:true}).locator(':scope > .outline-item').click();await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await page.locator('.ql-outline').isVisible(),!narrow);if(narrow)assert.equal(await page.evaluate(()=>document.activeElement?.className),'qf-md-preview');
    assert.equal(await page.evaluate(()=>window.qlMessages.filter(message=>message.type==='rendered').length),reports.filter(row=>row.browser===name&&row.deviceScaleFactor===deviceScaleFactor).length+1);
    reports.push({browser:name,deviceScaleFactor,scenario,requestedWidth:width,...metrics,escapeConsumed:consumed,navigationCloses:narrow,foldKeepsOpen:true});
    await page.evaluate(()=>window.quickFileQuickLook.dispose());assert.equal(await page.evaluate(()=>window.resizeLedger.size),baselineObservers);
   }
   await page.close();
  }}finally{await browser.close();}
 }
 assert.deepEqual(errors,[]);
}catch(error){failure=String(error)+'\n'+error.stack;}
finally{if(server)await new Promise(resolve=>server.close(resolve));}
const artifacts=[];await inventory(built,'built',artifacts);
const result={status:failure?'failed':'passed',failure,temporary,source,assets:built,sourceFingerprint:sha(JSON.stringify(inputs)),buildFingerprint:sha(JSON.stringify(artifacts)),inputs,artifacts,reports,errors,baselineSourceFingerprint:prior.sourceFingerprint,baselineBuildFingerprint:prior.buildFingerprint,scope:'targeted 535/536/537 and fractional content boundaries, DPR1/2, Chromium/WebKit; CSS state/navigation/Escape/fold/observer disposal; no diagram engine rerun or Finder claim'};
const reportIndex=process.argv.indexOf('--report'),report=reportIndex<0?path.join(temporary,'result.json'):path.resolve(process.argv[reportIndex+1]);await writeFile(report,JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify({status:result.status,failure,temporary,sourceFingerprint:result.sourceFingerprint,buildFingerprint:result.buildFingerprint,checks:reports.length,errors},null,2));if(failure)process.exitCode=1;
