import { chromium, webkit } from '@playwright/test';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const base = new URL('./', import.meta.url), root = new URL('../../../../', base);
async function fingerprint() {
  const files = [];
  async function walk(path) { for (const d of await readdir(new URL(path, root),{withFileTypes:true})) {
    if(d.isDirectory()) await walk(path+d.name+'/'); else files.push(path+d.name);
  } }
  await walk('src/'); files.push('src-tauri/src/main.rs');
  const hashes={}; for(const f of files.sort())hashes[f]=createHash('sha256').update(await readFile(new URL(f,root))).digest('hex'); return hashes;
}
const evidence={started:new Date().toISOString(),before:await fingerprint(),results:[]};
try {
  for(const [name,type] of Object.entries({chromium,webkit})) {
    const browser=await type.launch();
    try {
      const page=await browser.newPage(); const errors=[];page.on('pageerror',e=>errors.push(e.message));
      await page.goto('http://127.0.0.1:1486/docs/0.2/implementation/review-m02-2d-attachments/fixture.html');
      await page.waitForFunction(()=>window.productTest);
      await page.evaluate(()=>window.productTest.open(['other','md']));
      await page.waitForFunction(()=>!window.productTest.snapshot().pending);
      await page.evaluate(()=>{
        const t=window.productTest,editor=t.app().editing.workspace.editor;
        editor.view.dispatch({changes:{from:editor.view.state.doc.length,insert:' DIRTY'}});
        // Model main.rs finish_close exactly: consume pending before the IPC reply.
        let pending='review-cancel',lose=true;
        window.reviewFinishCalls=[];
        t.transport().client.finishClose=async(requestId,exit)=>{
          window.reviewFinishCalls.push({requestId,exit,pending});
          if(pending!==requestId)throw 'TOKEN_EXPIRED';
          pending=null;
          if(!exit&&lose){lose=false;throw new Error('Simulated lost cancel reply after native consumed pending');}
        };
        void t.app().requestClose('review-cancel');
      });
      await page.locator('dialog[open]').waitFor();
      await page.getByRole('button',{name:'取消',exact:true}).click();
      await page.getByRole('button',{name:'取消退出',exact:true}).waitFor();
      const first=await page.evaluate(()=>({calls:window.reviewFinishCalls,buffer:window.productTest.buffer('md'),body:document.body.textContent}));
      await page.getByRole('button',{name:'取消退出',exact:true}).click();
      await page.waitForTimeout(150);
      await page.getByRole('button',{name:'重试保存',exact:true}).click();
      await page.locator('dialog[open]').waitFor();
      await page.getByRole('button',{name:'取消',exact:true}).click();
      await page.getByRole('button',{name:'取消退出',exact:true}).waitFor();
      await page.evaluate(()=>window.productTest.app().activate('other'));
      // A new native close request also gets ignored while the stale request remains active in JS.
      await page.evaluate(()=>window.productTest.app().requestClose('new-native-request'));
      const after=await page.evaluate(()=>({calls:window.reviewFinishCalls,active:window.productTest.snapshot().activeDocumentId,buffer:window.productTest.buffer('md'),body:document.body.textContent}));
      assert.equal(after.active,'md');
      assert.equal(after.calls.length,3);
      assert.equal(after.calls[1].pending,null);
      assert.equal(after.calls[2].pending,null);
      assert.equal(after.buffer.dirty,true);
      evidence.results.push({browser:name,case:'lost cancellation reply after native pending consumed',first,after,errors});
      console.log(name,JSON.stringify({calls:after.calls,active:after.active,dirty:after.buffer.dirty,pageErrors:errors}));
    } finally {await browser.close();}
  }
} catch(e){evidence.error=String(e);throw e;}
finally {
  evidence.after=await fingerprint();evidence.changed=Object.keys(evidence.before).filter(p=>evidence.before[p]!==evidence.after[p]);evidence.finished=new Date().toISOString();
  await writeFile(new URL('close-probe-result.json',base),JSON.stringify(evidence,null,2));console.log('changed:',JSON.stringify(evidence.changed));
}
