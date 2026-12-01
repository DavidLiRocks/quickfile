import { chromium, webkit } from '@playwright/test';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const base=new URL('./',import.meta.url),root=new URL('../../../../',base);
async function fingerprint(){const files=[];async function walk(p){for(const d of await readdir(new URL(p,root),{withFileTypes:true})){if(d.isDirectory())await walk(p+d.name+'/');else files.push(p+d.name);}}await walk('src/');files.push('src-tauri/src/main.rs');const out={};for(const f of files.sort())out[f]=createHash('sha256').update(await readFile(new URL(f,root))).digest('hex');return out;}
const results=[];
try{
for(const[browserName,type]of Object.entries({chromium,webkit})){
 const browser=await type.launch();try{for(const channel of ['save_session','finish_close']){
  const before=await fingerprint(),result={browser:browserName,channel,before};const page=await browser.newPage();page.setDefaultTimeout(8000);
  try{
   await page.goto('http://127.0.0.1:1486/docs/0.2/implementation/review-m02-2d-attachments/fixture.html');await page.waitForFunction(()=>window.productTest);
   await page.evaluate(()=>window.productTest.open(['md']));await page.waitForFunction(()=>!window.productTest.snapshot().pending);await page.evaluate(()=>window.productTest.app().flush());
   await page.clock.install();
   await page.evaluate(channel=>{
    const t=window.productTest,client=t.transport().client;
    window.noReply={calls:[],pending:'no-reply-close',allowed:false,heartbeat:0};setInterval(()=>window.noReply.heartbeat++,1000);
    if(channel==='save_session')client.saveSession=async snapshot=>{window.noReply.calls.push({command:'save_session',revision:snapshot.revision});return new Promise(()=>{});};
    // A delayed true invocation has not executed. false is evaluated against the native request ID at execution.
    client.finishClose=(requestId,exit)=>{
     window.noReply.calls.push({command:'finish_close',requestId,exit});
     const execute=()=>{if(window.noReply.pending!==requestId)throw 'TOKEN_EXPIRED';window.noReply.pending=null;window.noReply.allowed=exit;};
     if(exit&&channel==='finish_close')return new Promise((resolve,reject)=>{window.executeDelayedTrue=()=>{try{execute();resolve();}catch(e){window.noReply.lateTrueError=String(e);reject(e);}};});
     try{execute();return Promise.resolve();}catch(e){return Promise.reject(e);}
    };
    void t.app().requestClose('no-reply-close');
   },channel);
   await page.waitForFunction(channel=>window.noReply.calls.some(c=>c.command===channel),channel);
   await page.clock.runFor(60000);
   result.observation=await page.evaluate(()=>{
    const t=window.productTest;return{alive:true,native:window.noReply,buffers:t.app().editing.session.buffers.list(),frozen:t.app().editing.session.buffers.mutationsFrozen,editor:t.app().editing.workspace.editor.documentId??null,exitText:document.querySelector('.exit-panel').textContent,exitVisible:!document.querySelector('.exit-panel').hidden,exitButtons:[...document.querySelectorAll('.exit-panel button')].map(b=>b.textContent),inert:{workspace:document.querySelector('.workspace').inert,sidebar:document.querySelector('.sidebar').inert}};
   });
   assert.equal(result.observation.native.heartbeat,60);assert.equal(result.observation.exitVisible,true);assert.equal(result.observation.native.allowed,false);assert.equal(result.observation.native.pending,'no-reply-close');
   if(channel==='finish_close'){
    assert.equal(result.observation.frozen,true);assert.deepEqual(result.observation.exitButtons,[]);assert.deepEqual(result.observation.buffers,[]);assert.equal(result.observation.editor,null);
    // Native-contract control only, outside product UI: confirm false before executing the queued old true.
    await page.evaluate(async()=>{await window.productTest.transport().client.finishClose('no-reply-close',false);window.executeDelayedTrue();});
    result.nativeControl=await page.evaluate(()=>window.noReply);
    assert.equal(result.nativeControl.allowed,false);assert.equal(result.nativeControl.lateTrueError,'TOKEN_EXPIRED');
   }else {assert.deepEqual(result.observation.buffers,['md']);assert.equal(result.observation.frozen,false);assert.deepEqual(result.observation.exitButtons,['重试保存','取消退出']);await page.getByRole('button',{name:'取消退出',exact:true}).click();result.recovered=await page.evaluate(()=>({native:window.noReply,exitHidden:document.querySelector('.exit-panel').hidden,frozen:window.productTest.app().editing.session.buffers.mutationsFrozen}));assert.equal(result.recovered.exitHidden,true);assert.equal(result.recovered.native.allowed,false);assert.equal(result.recovered.native.pending,null);}
   result.status=channel==='finish_close'?'reproduced':'passed';console.log(browserName,channel,JSON.stringify({observation:result.observation,nativeControl:result.nativeControl}));
  }catch(e){result.status='probe-error';result.error=String(e);console.log('ERROR',browserName,channel,String(e));}
  finally{result.after=await fingerprint();result.changed=Object.keys(before).filter(p=>before[p]!==result.after[p]);results.push(result);await page.close();}
 }}finally{await browser.close();}
}
}finally{await writeFile(new URL('no-reply-result.json',base),JSON.stringify({finished:new Date().toISOString(),elapsedClockMs:60000,results},null,2));}
if(results.some(r=>!['reproduced','passed'].includes(r.status)))process.exitCode=1;
