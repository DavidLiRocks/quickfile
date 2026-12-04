import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium, webkit } from '@playwright/test';
const root=path.resolve(import.meta.dirname,'../..');
const out=process.env.M034_EVIDENCE_DIR ?? path.join(root,'docs/0.3/implementation/m03-4-attachments/browser-attempt-01');
fs.mkdirSync(out,{recursive:true});
const server=await createServer({root,configFile:false,server:{host:'127.0.0.1',port:0,strictPort:false}});
await server.listen();
const address=server.httpServer.address(), results=[];
try {
  for(const [name,engine] of [['chromium',chromium],['webkit',webkit]]) {
    const attempt={engine:name,startedAt:new Date().toISOString(),status:'failed',checks:[],errors:[]};results.push(attempt);
    let browser;
    try {
      browser=await engine.launch({headless:true}); const page=await browser.newPage({viewport:{width:800,height:560}});
      page.on('pageerror',error=>attempt.errors.push(String(error))); await page.goto(`http://127.0.0.1:${address.port}/tests/m03-4/fixture.html`);
      await page.waitForFunction(()=>!!window.m034); await page.evaluate(()=>window.m034.edit());
      const original=await page.evaluate(()=>window.m034.state()); assert.equal(original.text,'original draft');assert.equal(original.dirty,true);
      await page.locator('#open').click();await page.evaluate(()=>Promise.all([window.m034.dialog.open(),window.m034.dialog.open()]));
      assert.equal(await page.locator('dialog[open]').count(),1);assert.equal(await page.evaluate(()=>document.activeElement.tagName),'SELECT');
      assert.equal((await page.evaluate(()=>window.m034.counts())).before,1);attempt.checks.push('single modal and first theme focus');
      await page.keyboard.press('Shift+Tab');assert.equal(await page.evaluate(()=>document.activeElement.tagName),'BUTTON');
      await page.keyboard.press('Tab');assert.equal(await page.evaluate(()=>document.activeElement.tagName),'SELECT');attempt.checks.push('Tab and Shift+Tab loop');
      const locales=['en','zh-Hans','zh-Hant','ja','ko','de','fr','es','pt-BR','it','ru','ar','hi','id'];
      for(let i=0;i<20;i++) {
        const locale=locales[i%locales.length];
        await page.evaluate(async ({locale,i})=>{window.m034.settings.setTheme(i%2?'dark':'light');window.m034.settings.setLocale(locale);await window.m034.settings.flush();await window.m034.i18n.ready();},{locale,i});
        assert.equal(await page.locator('dialog').getAttribute('lang'),locale);
        assert.deepEqual(await page.evaluate(()=>window.m034.state()),original);
      }
      attempt.checks.push('20 theme/language choices preserve real EditorHost text, selection, revision, dirty and base');
      await page.evaluate(()=>{window.m034.composition(true);window.m034.settings.setLocale('ja');window.m034.settings.setLocale('ar');window.m034.settings.setTheme('dark');});
      assert.notEqual(await page.locator('dialog').getAttribute('lang'),'ar'); await page.evaluate(()=>window.m034.i18n.ready());await page.evaluate(()=>window.m034.composition(false));
      assert.equal(await page.locator('dialog').getAttribute('dir'),'rtl');attempt.checks.push('simulated composition delays locale and flushes latest Arabic RTL');
      await page.evaluate(()=>{document.documentElement.style.fontSize='200%';window.m034.settings.setLocale('de');});await page.evaluate(()=>window.m034.i18n.ready());
      const geometry=await page.locator('dialog').evaluate(node=>{const b=node.getBoundingClientRect();return {left:b.left,right:b.right,top:b.top,bottom:b.bottom,scroll:node.scrollWidth,client:node.clientWidth};});
      assert.ok(geometry.left>=0&&geometry.right<=800&&geometry.top>=0&&geometry.bottom<=560);assert.ok(geometry.scroll<=geometry.client+1);
      await page.screenshot({path:path.join(out,`${name}-de-200pct.png`)});attempt.checks.push('German at 200% stays within 800×560 with internal scrolling');
      await page.evaluate(()=>{window.m034.settings.setLocale('ar');document.documentElement.style.fontSize='100%';});await page.evaluate(()=>window.m034.i18n.ready());
      await page.screenshot({path:path.join(out,`${name}-ar.png`)});
      await page.keyboard.press('Meta+w');assert.equal(await page.locator('dialog[open]').count(),0);
      assert.equal(await page.evaluate(()=>document.activeElement.id),'open');assert.deepEqual(await page.evaluate(()=>window.m034.state()),original);
      attempt.checks.push('Cmd+W closes settings and restores focus without closing draft');
      await page.evaluate(()=>{window.m034.editor.undo();});assert.equal((await page.evaluate(()=>window.m034.state())).text,'original');
      await page.evaluate(()=>{window.m034.editor.redo();});assert.equal((await page.evaluate(()=>window.m034.state())).text,'original draft');attempt.checks.push('undo and redo history survives settings/theme changes');
      await page.locator('#open').click();await page.evaluate(async()=>{window.m034.failure(true);window.m034.settings.setTheme('light');await window.m034.settings.flush();});
      assert.equal(await page.evaluate(()=>window.m034.settings.snapshot().status),'failed');assert.ok(await page.locator('dialog output').textContent());
      await page.evaluate(async()=>{window.m034.failure(false);await window.m034.settings.retry();});assert.equal(await page.evaluate(()=>window.m034.settings.snapshot().status),'saved');
      await page.keyboard.press('Escape');assert.equal(await page.locator('dialog[open]').count(),0);attempt.checks.push('write failure visible, retry saved, Escape closes');
      assert.deepEqual(attempt.errors,[]);attempt.status='passed';
    } catch(error){attempt.errors.push(error.stack??String(error));process.exitCode=1;}
    finally {await browser?.close();attempt.finishedAt=new Date().toISOString();fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({kind:'isolated-browser-component-probe',nativeInstalledAcceptance:false,results},null,2)+'\n');}
  }
} finally {await server.close();}
console.log(JSON.stringify(results,null,2));
