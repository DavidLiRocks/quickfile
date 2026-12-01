import { chromium, webkit } from '@playwright/test';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const base=new URL('./',import.meta.url),root=new URL('../../../../',base);
async function fingerprint(){const files=[];async function walk(p){for(const d of await readdir(new URL(p,root),{withFileTypes:true})){if(d.isDirectory())await walk(p+d.name+'/');else files.push(p+d.name);}}await walk('src/');const out={};for(const f of files.sort())out[f]=createHash('sha256').update(await readFile(new URL(f,root))).digest('hex');return out;}
const results=[];
async function open(page,ids=['md']){await page.evaluate(ids=>window.productTest.open(ids),ids);await page.waitForFunction(()=>!window.productTest.snapshot().pending);}
async function edit(page,text){await page.evaluate(text=>{const e=window.productTest.app().editing.workspace.editor;e.view.dispatch({changes:{from:e.view.state.doc.length,insert:text}});},text);}
async function get(page,id='md'){return page.evaluate(id=>window.productTest.buffer(id),id);}
const cases={
  'cancel reselect adopts known target without changing dirty/group/view/history':async page=>{
    await open(page);await edit(page,' TARGET');await page.evaluate(()=>window.productTest.app().pin('md'));const target=await get(page);
    const targetEntry=await page.evaluate(()=>window.productTest.snapshot().documents.find(d=>d.id==='md'));
    await open(page,['other']);await edit(page,' SOURCE');const source=await get(page,'other');
    await page.evaluate(()=>{void window.productTest.reselect('md');});
    await page.locator('dialog[open]').waitFor();await page.getByRole('button',{name:'取消',exact:true}).click();
    await page.waitForFunction(()=>window.productTest.counts().transfers===1);
    const after=await page.evaluate(()=>({snapshot:window.productTest.snapshot(),target:window.productTest.buffer('md'),source:window.productTest.buffer('other'),counts:window.productTest.counts(),nativeOwner:window.productTest.nativeOwners().find(d=>d.id==='md')}));
    assert.deepEqual(after.target,target);assert.deepEqual(after.source,source);assert.equal(after.snapshot.activeDocumentId,'other');assert.deepEqual(after.counts.released,[]);
    const entry=after.snapshot.documents.find(d=>d.id==='md');assert.equal(entry.registrationId,after.nativeOwner.registrationId);assert.equal(entry.group,targetEntry.group);assert.deepEqual(entry.viewState,targetEntry.viewState);
    await page.evaluate(()=>window.productTest.app().activate('md'));await page.waitForFunction(()=>!window.productTest.snapshot().pending);
    await page.evaluate(()=>window.productTest.app().editing.workspace.editor.undo());assert.equal((await get(page)).dirty,false);
    return after;
  },
  'unknown save blocks remove and close without releasing reservation':async page=>{
    await open(page);await edit(page,' UNKNOWN');const before=await get(page);
    await page.evaluate(()=>{window.productTest.unknownSave(true);window.productTest.command('save');});
    await page.waitForFunction(()=>window.productTest.app().editing.session.saves.hasUncertainResult('md'));
    await page.evaluate(()=>{void window.productTest.app().close('md');});await page.locator('dialog[open]').waitFor();
    assert.match(await page.locator('dialog[open]').innerText(),/保存结果尚未确定/);await page.getByRole('button',{name:'取消',exact:true}).click();
    await page.evaluate(()=>{void window.productTest.app().requestClose('unknown-case');});await page.locator('dialog[open]').waitFor();
    assert.match(await page.locator('dialog[open]').innerText(),/保存结果尚未确定/);await page.getByRole('button',{name:'取消',exact:true}).click();
    await page.waitForFunction(()=>window.productTest.counts().finish.includes(false));
    const after=await page.evaluate(()=>({buffer:window.productTest.buffer('md'),pending:window.productTest.app().editing.session.buffers.hasPendingSave('md'),counts:window.productTest.counts()}));
    assert.deepEqual(after.buffer,before);assert.equal(after.pending,true);assert.equal(after.counts.finish.includes(true),false);assert.deepEqual(after.counts.released,[]);return after;
  },
  'reload read failure retains exact draft baseline and undo':async page=>{
    await open(page);await edit(page,' RETAIN');const before=await get(page);
    await page.evaluate(()=>{window.productTest.failRead('md');void window.productTest.app().reload();});
    await page.locator('dialog[open]').waitFor();await page.getByRole('button',{name:'放弃修改',exact:true}).click();
    await page.waitForFunction(()=>window.productTest.app().editing.diagnostics.list('md').some(d=>d.category==='read'));
    const after=await get(page);assert.deepEqual(after,before);
    await page.evaluate(()=>window.productTest.app().editing.workspace.editor.undo());assert.equal((await get(page)).dirty,false);return{before,after};
  },
  'close session failure freezes input and pauses new system ownership until cancellation':async page=>{
    await open(page);await edit(page,' FROZEN');const before=await get(page);
    await page.evaluate(()=>{window.productTest.holdSession(true);window.productTest.failSession(true);void window.productTest.app().requestClose('freeze-case');});
    await page.locator('dialog[open]').waitFor();await page.getByRole('button',{name:'放弃修改',exact:true}).click();
    await page.waitForFunction(()=>window.productTest.app().editing.session.buffers.mutationsFrozen);
    const during=await page.evaluate(()=>{const t=window.productTest,b=t.app().editing.session.buffers;const edit=b.apply('md',{changes:{from:0,insert:'ILLEGAL'}});let composition='accepted';try{b.beginComposition('md');}catch(e){composition=String(e);}t.systemRepeats('md',1);return{edit,composition,owner:t.snapshot().documents[0].registrationId};});
    assert.equal(during.edit.accepted,false);assert.equal(during.edit.reason,'MUTATIONS_FROZEN');assert.match(during.composition,/MUTATIONS_FROZEN/);
    await page.waitForTimeout(50);assert.equal(await page.evaluate(()=>window.productTest.queue()),1);assert.equal(await page.evaluate(()=>window.productTest.snapshot().documents[0].registrationId),during.owner);
    await page.evaluate(()=>window.productTest.holdSession(false));await page.getByRole('button',{name:'取消退出',exact:true}).waitFor();
    await page.evaluate(()=>window.productTest.failSession(false));await page.getByRole('button',{name:'取消退出',exact:true}).click();
    await page.waitForFunction(()=>window.productTest.queue()===0&&!window.productTest.app().editing.session.buffers.mutationsFrozen);
    const after=await page.evaluate(()=>({buffer:window.productTest.buffer('md'),entry:window.productTest.snapshot().documents[0],nativeOwner:window.productTest.nativeOwners().find(d=>d.id==='md'),counts:window.productTest.counts()}));
    assert.deepEqual(after.buffer,before);assert.equal(after.entry.registrationId,after.nativeOwner.registrationId);assert.deepEqual(after.counts.finish,[false]);return{during,after};
  },
  'slow text load then PDF then prior draft preserves document capture identity':async page=>{
    await open(page);await edit(page,' IDENTITY');const before=await get(page);await page.getByRole('button',{name:'预览视图',exact:true}).click();
    await page.evaluate(()=>{window.productTest.holdRead('other');void window.productTest.open(['other']);});
    await page.waitForFunction(()=>window.productTest.snapshot().activeDocumentId==='other');
    assert.equal(await page.evaluate(()=>window.productTest.app().editing.workspace.editor.documentId),undefined);
    await page.evaluate(()=>{void window.productTest.open(['pdf']);});await page.waitForFunction(()=>window.productTest.snapshot().activeDocumentId==='pdf');
    await page.evaluate(()=>window.productTest.app().activate('md'));await page.evaluate(()=>window.productTest.holdRead(null));
    await page.waitForFunction(()=>window.productTest.snapshot().activeDocumentId==='md'&&!window.productTest.snapshot().pending);
    const after=await page.evaluate(()=>({buffer:window.productTest.buffer('md'),snapshot:window.productTest.snapshot(),editor:window.productTest.app().editing.workspace.editor.documentId}));
    assert.deepEqual(after.buffer,before);assert.equal(after.editor,'md');assert.equal(after.snapshot.documents.find(d=>d.id==='other').viewState.mode,'split');assert.equal(after.snapshot.documents.find(d=>d.id==='md').viewState.mode,'preview');return after;
  }
};
try{
  for(const [browserName,type]of Object.entries({chromium,webkit})){
    const browser=await type.launch();try{for(const[name,run]of Object.entries(cases)){
      const page=await browser.newPage({viewport:{width:1180,height:800}});page.setDefaultTimeout(8000);const errors=[];page.on('pageerror',e=>errors.push(e.message));const before=await fingerprint();const result={browser:browserName,name,before,errors};
      try{await page.goto('http://127.0.0.1:1486/docs/0.2/implementation/review-m02-2d-attachments/fixture.html');await page.waitForFunction(()=>window.productTest);result.observation=await run(page);result.status='passed';console.log('PASS',browserName,name);}
      catch(e){result.status='failed';result.error=String(e);console.log('FAIL',browserName,name,String(e));}
      finally{result.after=await fingerprint();result.changed=Object.keys(before).filter(p=>before[p]!==result.after[p]);results.push(result);await page.close();}
    }}finally{await browser.close();}
  }
}finally{await writeFile(new URL('boundaries-result.json',base),JSON.stringify({finished:new Date().toISOString(),results},null,2));}
if(results.some(r=>r.status!=='passed'))process.exitCode=1;
