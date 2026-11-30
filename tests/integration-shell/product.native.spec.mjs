import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir,homedir } from 'node:os';
import {pdfSample} from '../pdf/samples.ts';
const phase=process.env.M6_NATIVE_PHASE??'create';
const evidence=path.join(tmpdir(),'fast-file-m6-native');
const sessionFile=path.join(homedir(),'Library/Application Support/dev.fast-file.m6-test/session-v1.json');
async function invoke(command,args={}) {
 const result=await browser.executeAsync((command,args,done)=>{
  window.__TAURI_INTERNALS__.invoke(command,args).then(value=>done(JSON.stringify({value})),error=>done(JSON.stringify({nativeFailure:error})));
 },command,args);
 const parsed=JSON.parse(result);if(parsed.nativeFailure)throw new Error(JSON.stringify(parsed.nativeFailure));return parsed.value;
}
async function state(){return JSON.parse(await browser.execute(()=>JSON.stringify({busy:!document.querySelector('.load-status').hidden,failed:!document.querySelector('.document-error').hidden,
 reason:document.querySelector('.document-error').textContent,md:!!document.querySelector('.ff-md-source'),html:!!document.querySelector('iframe.html-reader'),pdf:!!document.querySelector('.ff-pdf-canvas')})));}
async function ready(kind){try{await browser.waitUntil(async()=>!(await state()).busy,{timeout:35000});}catch(cause){const detail=await browser.execute(()=>JSON.stringify({visibility:document.visibilityState,focus:document.hasFocus(),text:document.querySelector('.workspace').innerText,performance:performance.getEntriesByType('resource').map(r=>r.name),markup:document.querySelector('.renderer-mount').innerHTML.slice(0,2000)}));await writeFile(path.join(evidence,'timeout-'+kind+'.json'),detail);await browser.saveScreenshot(path.join(evidence,'timeout-'+kind+'.png'));throw cause;}const current=await state();assert.equal(current.failed,false,JSON.stringify(current));assert.equal(current[kind],true,JSON.stringify(current));}
async function activate(id,kind){await invoke('native_test_focus');await browser.waitUntil(()=>browser.execute(()=>document.visibilityState==='visible'),{timeout:10000});await browser.$('[data-document-id="'+id+'"] .doc-activate').click();await ready(kind);}
async function disk(predicate){let result;await browser.waitUntil(async()=>{try{result=JSON.parse(await readFile(sessionFile,'utf8'));return predicate(result);}catch{return false;}},{timeout:15000,interval:100});return result;}
async function closedDisk(predicate){const deadline=Date.now()+15000;while(Date.now()<deadline){try{const value=JSON.parse(await readFile(sessionFile,'utf8'));if(predicate(value))return value;}catch{/* Session file may be between atomic writes. */}await new Promise(resolve=>setTimeout(resolve,100));}throw new Error('Exit snapshot was not flushed');}
async function exit(){await invoke('native_test_request_close');const deadline=Date.now()+10000;while(Date.now()<deadline){try{await fetch('http://127.0.0.1:4466/status');}catch{browser.sessionId=undefined;return;}await new Promise(resolve=>setTimeout(resolve,100));}throw new Error('Test app did not exit');}
let fixture;
describe('M6 actual product WKWebView ('+phase+')',()=>{
 before(async()=>{await mkdir(evidence,{recursive:true});await invoke('native_test_focus');await browser.waitUntil(()=>browser.execute(()=>document.visibilityState==='visible'),{timeout:10000,timeoutMsg:'Native test window must be visible before layout assertions'});await browser.waitUntil(()=>browser.execute(()=>[...document.querySelectorAll('.open-primary')].some(node=>!node.disabled)),{timeout:20000});
  if(phase==='restore')fixture=JSON.parse(await readFile(path.join(evidence,'fixture.json'),'utf8'));
 });
 if(phase==='create'){
  it('renders all four diagram engines through the product Markdown adapter and routes modal CmdW',async()=>{
   while((await browser.$$('.doc-row')).length){const count=(await browser.$$('.doc-row')).length;await browser.execute(()=>document.querySelector('.doc-row .close-document').click());await browser.waitUntil(async()=>(await browser.$$('.doc-row')).length<count,{timeout:10000});}
   const root=path.join(tmpdir(),'fast-file-m6-'+Date.now());await mkdir(path.join(root,'styles'),{recursive:true});
   const md=path.join(root,'reader.md'),pdf=path.join(root,'book.pdf'),html=path.join(root,'static.html');
   const diagrams=['```mermaid\nflowchart LR\nA[中文] --> B[Done]\n```','```dot\ndigraph { a -> b }\n```','```flow\nst=>start: Start\ne=>end: End\nst->e\n```','```sequence\nAlice->Bob: Hello\nNote right of Bob: Read\n```'].join('\n\n');
   const text='# Native M6\n\n[Open HTML](static.html)\n\n![missing](missing.png)\n\n'+diagrams+'\n\n'+Array.from({length:140},(_,i)=>'## Section '+i+'\n\n中文正文 '+i+'\n').join('\n');
   await writeFile(md,text);await writeFile(pdf,pdfSample({pages:12,outline:true}));
   await writeFile(html,'<!doctype html><html><head><link rel="stylesheet" href="styles/main.css"></head><body><h1>Native HTML</h1><p class="styled">Static readable text.</p><img src="missing-html.png">'+Array.from({length:60},(_,i)=>'<h2 id="section-'+i+'">HTML Section '+i+'</h2><p style="height:90px">静态正文 '+i+'</p>').join('')+'</body></html>');
   await writeFile(path.join(root,'styles/main.css'),'.styled { color: rgb(25, 90, 35); }');
   const batch=await invoke('native_test_register',{paths:[pdf,html,md]});fixture={root,md,pdf,html,text,ids:Object.fromEntries(batch.successes.map(({document})=>[document.kind,document.id]))};
   await writeFile(path.join(evidence,'fixture.json'),JSON.stringify(fixture));await ready('md');
   for(let i=0;i<4;i++){
    await browser.execute(i=>document.querySelectorAll('.ff-diagram')[i].scrollIntoView({block:'center'}),i);
    await browser.waitUntil(()=>browser.execute(i=>!!document.querySelectorAll('.ff-diagram')[i]?.querySelector('img.ff-diagram-image')?.naturalWidth,i),{timeout:20000,timeoutMsg:'Native diagram engine '+i+' did not render'});
   }
   await browser.execute(()=>document.querySelector('.ff-diagram').scrollIntoView({block:'center'}));
   const expand=await browser.$('.ff-diagram button[aria-label*="放大查看"]');await expand.click();assert.equal((await browser.$$('dialog[open]')).length,1);
   await browser.keys(['Meta','w']);await browser.waitUntil(async()=>(await browser.$$('dialog[open]')).length===0);assert.equal((await browser.$$('.doc-row')).length,3);
   await browser.saveScreenshot(path.join(evidence,'diagrams.png'));
  });
  it('opens HTML with production parent CSP, native CSS resources and concrete resource diagnostics',async()=>{
   await activate(fixture.ids.html,'html');
   await browser.waitUntil(()=>browser.execute(()=>document.querySelector('.outline-tree').textContent.includes('Native HTML')),{timeout:10000});
   await browser.$('.resource-diagnostics summary').click();const diagnostic=await browser.$('.resource-diagnostics').getText();assert.match(diagnostic,/missing-html.png/);
   await browser.$('.outline-item*=HTML Section 20').click();
   await disk(s=>s.documents.find(d=>d.id===fixture.ids.html)?.viewState.anchor.id!==null);
   await browser.saveScreenshot(path.join(evidence,'html.png'));
  });
  it('switches across formats and keeps PDF zoom/page, Markdown position and failed reload body',async()=>{
   await activate(fixture.ids.pdf,'pdf');await browser.execute(()=>{const input=document.querySelector('[aria-label="PDF 页码"]');input.value='7';input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));});
   await disk(s=>s.documents.find(d=>d.id===fixture.ids.pdf)?.viewState.page===7);
   await browser.execute(()=>{const zoom=document.querySelector('[aria-label="PDF 缩放"]');zoom.value='1.5';zoom.dispatchEvent(new Event('change',{bubbles:true}));});
   await disk(s=>{const view=s.documents.find(d=>d.id===fixture.ids.pdf)?.viewState;return view?.page===7&&view.zoom.mode==='fixed'&&view.zoom.value===1.5;});
   await activate(fixture.ids.markdown,'md');await browser.$('.doc-row.active .doc-action').click();
   await browser.execute(()=>{const source=document.querySelector('.ff-md-source');source.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));source.scrollTop=1300;source.dispatchEvent(new Event('scroll'));});await disk(s=>s.documents.find(d=>d.id===fixture.ids.markdown)?.viewState.sourceLine>50);
   await activate(fixture.ids.pdf,'pdf');assert.equal(await browser.execute(()=>document.querySelector('[aria-label="PDF 页码"]').value),'7');
   await activate(fixture.ids.markdown,'md');assert.ok(await browser.execute(()=>document.querySelector('.ff-md-source').scrollTop>1100));
   await unlink(fixture.md);await browser.$('.toolbar-end button').click();await browser.waitUntil(()=>browser.execute(()=>!document.querySelector('.document-error').hidden));
   assert.ok(await browser.execute(()=>document.querySelector('.ff-md-source pre').textContent.includes('Native M6')));assert.ok((await browser.$$('.outline-item')).length>0);
   await writeFile(fixture.md,fixture.text+'\n\nReloaded M6');await browser.$('.toolbar-end button').click();await ready('md');
   assert.ok(await browser.execute(()=>document.querySelector('.ff-md-source pre').textContent.includes('Reloaded M6')));
   await activate(fixture.ids.html,'html');
   await browser.$('.outline-item*=HTML Section 20').click();
   const saved=await disk(s=>s.activeDocumentId===fixture.ids.html&&s.documents.find(d=>d.id===fixture.ids.pdf)?.viewState.page===7);
   const ua=await browser.execute(()=>navigator.userAgent);await writeFile(path.join(evidence,'create.json'),JSON.stringify({engine:'macOS WKWebView',ua,saved},null,2));
   await exit();await closedDisk(s=>s.documents.length===3&&s.activeDocumentId===fixture.ids.html);
  });
 }else{
  it('restores three formats, pin, positions and lazy background readers after normal exit',async()=>{
   await ready('html');assert.equal((await browser.$$('.doc-row')).length,3);assert.equal((await browser.$$('.renderer-mount iframe.html-reader')).length,1);assert.equal((await browser.$$('.ff-md-source,.ff-pdf')).length,0);
   await browser.waitUntil(()=>browser.execute(()=>document.querySelector('.outline-item.current-heading')?.textContent.includes('HTML Section 20')),{timeout:15000});
   await activate(fixture.ids.markdown,'md');assert.equal((await browser.$$('.pinned .doc-row')).length,1);assert.ok(await browser.execute(()=>document.querySelector('.ff-md-source').scrollTop>1100));
   await activate(fixture.ids.pdf,'pdf');assert.equal(await browser.execute(()=>document.querySelector('[aria-label="PDF 页码"]').value),'7');assert.equal(await browser.execute(()=>document.querySelector('[aria-label="PDF 缩放"]').value),'1.5');
   await browser.saveScreenshot(path.join(evidence,'restored.png'));await writeFile(path.join(evidence,'restore.json'),JSON.stringify({engine:'macOS WKWebView',results:'three-format normal-exit restoration passed'},null,2));
   await exit();
  });
 }
});
