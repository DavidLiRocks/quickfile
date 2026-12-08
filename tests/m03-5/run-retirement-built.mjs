import {build} from 'vite';import {chromium,webkit} from '@playwright/test';
import {createServer} from 'node:http';import{readFile,writeFile,mkdir,mkdtemp,cp}from'node:fs/promises';import path from'node:path';import os from'node:os';import assert from'node:assert/strict';import{createHash}from'node:crypto';
import {minifyShell} from '../../scripts/minify-shell.ts';
const root=process.cwd(),temporary=await mkdtemp(path.join(os.tmpdir(),'quickfile-retire-built-')),built=path.join(temporary,'built');
const out=path.resolve('docs/0.3/implementation/m03-5-attachments',new Date().toISOString().replaceAll(/[:.]/g,'-')+'-retirement-built');await mkdir(out);
const entry=path.join(root,'tests/m03-5/retirement-web/entry.ts');
await build({configFile:false,root,publicDir:false,plugins:[minifyShell()],build:{outDir:built,target:'safari16',minify:'oxc',manifest:true,modulePreload:{polyfill:false},rollupOptions:{input:path.join(root,'tests/m03-5/retirement-web/index.html'),output:{minify:{compress:{target:'safari16',treeshake:{propertyReadSideEffects:'always'}},mangle:true},manualChunks(id,meta){function startup(value,seen=new Set()){if(value===entry)return true;if(seen.has(value))return false;seen.add(value);return(meta.getModuleInfo(value)?.importers??[]).some(parent=>startup(parent,new Set(seen)));}return startup(id)?'shell':undefined;}}}}});
await cp(built,path.join(out,'built'),{recursive:true});
const graph=JSON.parse(await readFile(path.join(built,'.vite/manifest.json'))),chunk=graph['src/app/bulk-retirement.ts']?.file;assert.ok(chunk);
let productionOnly=false;
const results=[],server=createServer(async(req,res)=>{try{const url=new URL(req.url,'http://local.invalid'),base=productionOnly?path.join(root,'dist'):built;const rel=url.pathname.replace(/^\/production/,'');const file=path.resolve(base,'.'+rel);if(!file.startsWith(base+path.sep))throw Error('outside');res.setHeader('Content-Type',({'.js':'text/javascript','.html':'text/html','.css':'text/css','.json':'application/json'})[path.extname(file)]??'application/octet-stream');res.end(await readFile(file));}catch{res.statusCode=404;res.end();}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin=`http://127.0.0.1:${server.address().port}`;
try{for(const[name,driver]of[['chromium',chromium],['webkit',webkit]]){productionOnly=false;const browser=await driver.launch({headless:true}),record={engine:name,checks:[],requests:[],status:'running'};results.push(record);
try{
 const fresh=async()=>{const page=await browser.newPage();page.on('request',req=>record.requests.push(req.url()));await page.goto(origin+'/tests/m03-5/retirement-web/index.html');await page.waitForFunction(()=>!!window.retirementProbe);return page;};
 const page=await fresh();assert.equal(record.requests.filter(url=>url.endsWith('/'+chunk)).length,0);record.checks.push('real coordinator empty construction never requests terminal executor');
 let attempts=0;await page.route('**/'+chunk,async route=>{attempts++;if(attempts===1)await route.abort('failed');else await route.continue();});
 await page.evaluate(()=>window.retirementProbe.start());await page.waitForFunction(()=>window.retirementProbe.state().result?.status==='failed');
 const failed=await page.evaluate(()=>window.retirementProbe.state());assert.equal(failed.requests.length,0);assert.equal(failed.retired,false);assert.equal(failed.store.documents.length,1);assert.equal(failed.cursor.publishedThrough,0);assert.equal(failed.writes.at(-1).documents[0].fileRef,'00000000-0000-4000-8000-000000000003');
 await page.evaluate(()=>window.retirementProbe.retry());await page.waitForFunction(()=>window.retirementProbe.state().retired);
 const retried=await page.evaluate(()=>window.retirementProbe.state());assert.equal(attempts,2);assert.equal(retried.requests.length,1);assert.equal(retried.store.documents[0].registrationId,failed.store.documents[0].registrationId);assert.equal(retried.store.documents[0].fileRef,failed.store.documents[0].fileRef);assert.equal(retried.store.activeDocumentId,failed.store.activeDocumentId);assert.ok(retried.requests[0].committedRevision>0);record.checks.push({name:'actual chunk network abort preserves ACK owner/published prefix/real committed session; explicit original-context retry loads and retires once',failed,retried});await page.close();
 const delayed=await fresh();let release;const gate=new Promise(resolve=>{release=resolve;});let requested=false;await delayed.route('**/'+chunk,async route=>{requested=true;await gate;await route.continue();});await delayed.evaluate(()=>{window.retirementProbe.start();window.retirementProbe.start();});
 const deadline=Date.now()+10000;while(!requested&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,10));assert.ok(requested,'executor request reached bounded network wait');const waiting=await delayed.evaluate(()=>window.retirementProbe.state());assert.equal(waiting.requests.length,0);assert.equal(waiting.result,undefined);assert.ok(waiting.writes.length>0);await delayed.evaluate(()=>window.retirementProbe.dispose());release();await delayed.waitForFunction(()=>window.retirementProbe.state().result?.status==='failed');const ended=await delayed.evaluate(()=>window.retirementProbe.state());assert.equal(ended.requests.length,0);assert.equal(ended.retired,false);record.checks.push({name:'delayed real network request is awaited after actual session flush; dispose forbids late retire/cleanup',waiting,ended});await delayed.close();
 productionOnly=true;const main=await browser.newPage(),mainRequests=[],errors=[];
 main.on('request',request=>mainRequests.push(request.url()));main.on('pageerror',error=>errors.push(String(error)));
 await main.addInitScript(()=>{
  const calls=[],unknown=[];let callback=0;
  const internals={metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},transformCallback(){return ++callback;},unregisterCallback(){},async invoke(command,args){calls.push({command,args});
   if(command==='performance_observer_state')return{enabled:false};
   if(command==='read_app_settings')return{value:{schemaVersion:1,revision:0,theme:'auto',locale:'en',split:{mode:'minimum'}},writable:true,diagnostics:[]};
   if(command==='get_system_languages')return['en'];
   if(command==='plugin:event|listen')return ++callback;
   if(command==='plugin:event|unlisten'||command==='show_main_window'||command==='restore_window_size')return null;
   if(command==='list_pending_open_events')return{events:[],failures:[],bulkBatches:[]};
   if(command==='restore_session')return{snapshot:{schemaVersion:2,revision:0,activeDocumentId:null,documents:[],order:{pinnedIds:[],readingIds:[]},layout:{sidebarVisible:true,outlineVisible:false,sidebarWidth:228,outlineWidth:216,windowWidth:1180,windowHeight:800}},references:[]};
   if(command==='get_reader_fullscreen_state')return{operationId:'',requested:false,actual:false,confirmed:true};
   if(command==='get_active_watch_state')return{activationEpoch:0,snapshot:null};
   if(command==='set_active_watch')return{operationId:args.request.operationId,status:'applied',control:{activationEpoch:args.request.activationEpoch,snapshot:null}};
   unknown.push(command);throw Error('Unexpected diagnostic IPC '+command);
  }};Object.assign(window,{__TAURI_INTERNALS__:internals,emptyBoot:{calls,unknown}});
 });
 await main.goto(origin+'/production/index.html');await main.waitForFunction(()=>window.emptyBoot.calls.some(row=>row.command==='get_reader_fullscreen_state')).catch(async cause=>{record.emptyBootFailure={boot:await main.evaluate(()=>window.emptyBoot),errors,mainRequests};throw cause;});
 await main.waitForFunction(()=>document.querySelector('.sidebar [role=searchbox]')?.disabled===false);await main.waitForTimeout(100);
 const mainGraph=JSON.parse(await readFile(path.join(root,'dist/.vite/manifest.json'))),retirementFile=mainGraph['src/app/bulk-retirement.ts'].file;
 assert.equal(mainRequests.filter(url=>url.endsWith('/'+retirementFile)).length,0);const boot=await main.evaluate(()=>window.emptyBoot);assert.deepEqual(boot.unknown,[]);assert.deepEqual(errors,[]);
 record.checks.push({name:'exact production dist/index.html empty bootstrap initializes real AppController without requesting retirement chunk (IPC double; not native acceptance)',retirementFile,mainRequests,boot});await main.close();productionOnly=false;record.status='passed';
}catch(cause){record.status='failed';record.error=String(cause.stack??cause);process.exitCode=1;}finally{await browser.close();}}
}finally{await new Promise(resolve=>server.close(resolve));}
const hashes=[];for(const file of['src/app/bulk-open-coordinator.ts','src/app/bulk-retirement.ts','src/native/bulk-retirement.ts','scripts/minify-shell.ts','vite.config.ts','package-lock.json','tests/m03-5/run-retirement-built.mjs','tests/m03-5/retirement-web/entry.ts']){const bytes=await readFile(file);hashes.push({path:file,sha256:createHash('sha256').update(bytes).digest('hex')});}
await writeFile(path.join(out,'result.json'),JSON.stringify({scope:'Built shell Terser→OXC, real browser ESM/network failure, actual Store/Session coordinator, native transport double; diagnostic not ordinary native/performance acceptance',temporary,chunk,hashes,results},null,2)+'\n');console.log(JSON.stringify({out,results:results.map(r=>({engine:r.engine,status:r.status,error:r.error}))}));
