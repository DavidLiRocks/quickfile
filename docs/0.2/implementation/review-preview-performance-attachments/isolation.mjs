import { chromium, webkit } from '@playwright/test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const paths=['src/app/text-preview-host.ts','src/app/text-product-renderers.ts','src/renderers/contracts.ts','src/renderers/text-preview.ts'];
const fingerprint=async()=>Object.fromEntries(await Promise.all(paths.map(async p=>[p,createHash('sha256').update(await readFile(p)).digest('hex')])));
const before=await fingerprint(),results=[];
for(const [engine,type] of [['chromium',chromium],['webkit',webkit]]){
 const browser=await type.launch();try{
  const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(String(e)));
  await page.goto('http://127.0.0.1:1499/docs/0.2/implementation/review-preview-performance-attachments/isolation.html');await page.waitForFunction(()=>!!window.isolation);
  await page.evaluate(()=>window.isolation.open('a','json','{"one":1}'));
  const separate=await page.evaluate(()=>window.isolation.open('b','json','{"two":2}'));assert.equal(separate.live,2);assert.equal(separate.workers.length,2);
  const warm=await page.evaluate(async()=>{for(let i=0;i<3;i++)await window.isolation.update('a',`{"value":${i}}`);return window.isolation.stats()});assert.equal(warm.workers.length,2);assert.equal(warm.workers[0].requests.length,4);assert.deepEqual(warm.workers[1].requests,['b']);
  const cleared=await page.evaluate(()=>window.isolation.clear('a'));assert.equal(cleared.live,2);
  const disposedA=await page.evaluate(()=>window.isolation.dispose('a'));assert.equal(disposedA.live,1);assert.equal(disposedA.workers[0].terminated,1);assert.equal(disposedA.workers[1].terminated,0);
  const bAfter=await page.evaluate(()=>window.isolation.update('b','{"stillAlive":true}'));assert.equal(bAfter.live,1);assert.equal(bAfter.workers.length,2);assert.equal(bAfter.workers[1].replies.length,2);
  const final=await page.evaluate(async()=>{await window.isolation.dispose('a');await window.isolation.dispose('b');return window.isolation.stats()});assert.equal(final.live,0);assert.ok(final.workers.every(w=>w.terminated===1));assert.deepEqual(errors,[]);
  results.push({engine,separate,warm,cleared,disposedA,bAfter,final,passed:true});
 }finally{await browser.close();}
}
assert.deepEqual(await fingerprint(),before);
await writeFile(new URL('./isolation-result.json',import.meta.url),JSON.stringify({recordedAt:new Date().toISOString(),scope:'independent two-host real-worker isolation and lifetime checks; browser diagnostic',source:before,stable:true,results},null,2)+'\n');console.log(JSON.stringify({passed:results.length,stable:true}));
