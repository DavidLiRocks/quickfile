import {chromium,webkit} from '@playwright/test';import {createServer} from 'node:http';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import { eagerFiles, htmlEntries } from '../../scripts/budget-graph.mjs';import path from 'node:path';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
const dist=path.resolve('dist'),hash=b=>createHash('sha256').update(b).digest('hex');
const out=path.resolve('docs/0.3/implementation/m03-5-attachments',new Date().toISOString().replaceAll(/[:.]/g,'-')+'-settings-exit-built');await mkdir(out,{recursive:true});
const graphBytes=await readFile(path.join(dist,'.vite/manifest.json')),graph=JSON.parse(graphBytes),chunk=graph['src/app/settings-exit-choice.ts']?.file;assert.ok(chunk,'real conditional decision chunk');
const updateEntry = graph['src/app/app-update.ts'];
assert.ok(updateEntry?.isDynamicEntry, 'Updater must be an async entry');
const shellEntries = htmlEntries(await readFile(path.join(dist, 'index.html'), 'utf8'), graph);
assert.ok(!eagerFiles(shellEntries, graph).has(updateEntry.file), 'Updater and its catalogs must stay out of the eager shell');
const server=createServer(async(req,res)=>{try{const file=path.resolve(dist,'.'+new URL(req.url,'http://local.invalid').pathname);if(!file.startsWith(dist+path.sep))throw Error('outside');res.setHeader('Content-Type',({'.js':'text/javascript','.html':'text/html','.css':'text/css','.json':'application/json'})[path.extname(file)]??'application/octet-stream');res.end(await readFile(file));}catch{res.statusCode=404;res.end();}});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`,results=[];
async function initialize(page, earlyMenu = false){
 await page.addInitScript(earlyMenu=>{
  let serial=0,failWrite=false,updatePreferences={schemaVersion:1,revision:0,autoUpdate:true};
  let updateState={currentVersion:'0.4.0',stateRevision:earlyMenu?1:0,manualCheckGeneration:earlyMenu?1:0,downloadId:null,phase:'idle',candidate:null,preferences:updatePreferences,startupNotice:null,error:null,received:0,total:null,automaticDownload:false};
  const callbacks=new Map(),listeners=new Map(),calls=[],unknown=[];
  let heldUpdate, releaseUpdate, rejectUpdate=false;
  const emit=(event,payload)=>{for(const id of listeners.get(event)??[])callbacks.get(id)?.({event,payload,id});};
  Object.assign(window,{__TAURI_EVENT_PLUGIN_INTERNALS__:{unregisterListener(){}},__TAURI_INTERNALS__:{metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},transformCallback(fn){const id=++serial;callbacks.set(id,fn);return id;},unregisterCallback(id){callbacks.delete(id);},async invoke(command,args){calls.push({command,args});
   if(command==='performance_observer_state')return{enabled:false};
   if(command==='read_app_settings')return{value:{schemaVersion:1,revision:0,theme:'auto',locale:'en',split:{mode:'minimum'}},writable:true,diagnostics:[]};
   if(command==='write_app_settings'){if(failWrite)throw{code:'SETTINGS_WRITE_FAILED',scope:'session',messageKey:'error.settings_write_failed',retryable:true,operationId:args.request.operationId};return{...args.request.value,revision:args.request.expectedRevision+1};}
   if(command==='read_update_preferences')return updatePreferences;
   if(command==='read_update_state')return updateState;
   if(command==='start_app_updater')return null;
   if(command==='write_update_preferences'){
    await heldUpdate;
    if(rejectUpdate)throw{code:'SETTINGS_WRITE_FAILED',scope:'session',messageKey:'error.settings_write_failed',retryable:true,operationId:args.request.operationId};
    if(args.request.expectedRevision!==updatePreferences.revision)throw Error('Unexpected update preferences revision');
    return updatePreferences={...updatePreferences,revision:updatePreferences.revision+1,autoUpdate:args.request.autoUpdate};
   }
   if(command==='get_system_languages')return['en'];
   if(command==='next_preview_history')return null;
   if(command==='plugin:event|listen'){const ids=listeners.get(args.event)??[];ids.push(args.handler);listeners.set(args.event,ids);return ++serial;}
   if(['plugin:event|unlisten','show_main_window','restore_window_size','finish_close','download_app_update','request_update_restart'].includes(command))return null;
   if(command==='list_pending_open_events')return{events:[],failures:[],bulkBatches:[]};
   if(command==='restore_session')return{snapshot:{schemaVersion:2,revision:0,activeDocumentId:null,documents:[],order:{pinnedIds:[],readingIds:[]},layout:{sidebarVisible:true,outlineVisible:true,sidebarWidth:228,outlineWidth:216,windowWidth:1180,windowHeight:800}},references:[]};
   if(command==='save_session')return{committedRevision:args.revision};
   if(command==='get_reader_fullscreen_state')return{operationId:'',requested:false,actual:false,confirmed:true};
   if(command==='get_active_watch_state')return{activationEpoch:0,snapshot:null};
   if(command==='set_active_watch')return{operationId:args.request.operationId,status:'applied',control:{activationEpoch:args.request.activationEpoch,snapshot:null}};
   unknown.push(command);throw Error('Unexpected diagnostic IPC '+command);
  }},exitDouble:{calls,unknown,failWrite(value){failWrite=value;},close(id){emit('quickfile:close-requested',id);},settings(){emit('quickfile:command',{command:'settings',operationId:crypto.randomUUID()});},
    showUpdate(){updateState={...updateState,stateRevision:updateState.stateRevision+1,manualCheckGeneration:updateState.manualCheckGeneration+1};emit('quickfile:update-state',updateState);},
    update(phase, error = null){
      updateState={...updateState,stateRevision:updateState.stateRevision+1,phase,error,downloadId:'download',candidate:{id:'candidate',version:'0.4.10',notes:'<b>Release text</b>'}};
      emit('quickfile:update-state',updateState);
    },
   holdUpdate(){heldUpdate=new Promise(resolve=>{releaseUpdate=resolve;});},releaseUpdate(){releaseUpdate();},
   rejectUpdate(value){rejectUpdate=value;},updateSaved(){return updatePreferences.autoUpdate;}}});
 }, earlyMenu);
 await page.goto(origin+'/index.html');await page.waitForFunction(()=>window.exitDouble.calls.some(row=>row.command==='start_app_updater')&&document.querySelector('.sidebar [role=searchbox]')?.disabled===false);
}
async function checkUpdateLanguages(page) {
  await page.evaluate(() => window.exitDouble.update('ready'));
  const panel = page.locator('.qf-app-update');
  await panel.waitFor();
  await page.evaluate(() => window.exitDouble.settings());
  const picker = page.locator('dialog.qf-settings[open] select[id$="-locale"]');
  await picker.waitFor();
  const languages = await picker.locator('option').evaluateAll(options => options.map(option => option.value).filter(value => value !== 'auto'));
  assert.equal(languages.length, 14);
  const readCatalog = async locale => JSON.parse(await readFile(new URL(`../../src/app/update-messages/${locale}.json`, import.meta.url), 'utf8'));
  const base = await readCatalog('en');
  for (const locale of languages) {
    const catalog = await readCatalog(locale);
    assert.deepEqual(Object.keys(catalog).sort(), Object.keys(base).sort(), locale);
    await picker.selectOption(locale);
    await page.waitForFunction(wanted => document.documentElement.lang === wanted, locale);
    assert.equal(await page.locator('html').getAttribute('dir'), locale === 'ar' ? 'rtl' : 'ltr');
    assert.equal(await panel.locator('h2').textContent(), catalog['update.version'].replace('{version}', '\u20680.4.10\u2069'), locale);
    assert.equal(await panel.locator('.qf-app-update-current-version').textContent(), catalog['update.currentVersion'].replace('{version}', '\u20680.4.0\u2069'), locale);
    assert.equal(await panel.locator('[role=status]').textContent(), catalog['update.ready'], locale);
    assert.ok((await panel.locator('button').allTextContents()).includes(catalog['update.restart']), locale);
    await page.evaluate(() => window.exitDouble.update('error', 'UPDATE_SIGNATURE_INVALID'));
    assert.equal(await panel.locator('[role=status]').textContent(), catalog['update.validation'], locale);
    const actions = await panel.locator('button').allTextContents();
    for (const key of ['update.download', 'update.release', 'update.later']) {
      assert.ok(actions.includes(catalog[key]), `${locale} ${key}`);
    }
    assert.equal(await panel.locator('.qf-app-update-notes').textContent(), '<b>Release text</b>', locale);
    await page.evaluate(() => window.exitDouble.update('ready'));
  }
  return languages;
}

try{for(const[name,driver]of[['chromium',chromium],['webkit',webkit]]){const record={engine:name,checks:[],status:'running',requests:[],pageErrors:[]};results.push(record);const browser=await driver.launch({headless:true});
try{
 const fresh=async earlyMenu=>{const page=await browser.newPage({viewport:{width:1180,height:800}});page.on('request',r=>record.requests.push(r.url()));page.on('pageerror',error=>record.pageErrors.push(String(error)));await initialize(page,earlyMenu);return page;};
 const saved=await fresh();assert.equal(record.requests.filter(url=>url.endsWith('/'+chunk)).length,0);await saved.evaluate(()=>window.exitDouble.close('normal-saved'));
 await saved.waitForFunction(()=>window.exitDouble.calls.some(row=>row.command==='finish_close'&&row.args.exit===true));
 const committedExit=await saved.evaluate(()=>window.exitDouble.calls.find(row=>row.command==='finish_close'&&row.args.exit).args);
 assert.equal(committedExit.updateProof.settingsRevision,0);
 assert.equal(committedExit.updateProof.preferenceRevision,0);
 assert.equal(committedExit.deferUpdate,undefined);
assert.equal(record.requests.filter(url=>url.endsWith('/'+chunk)).length,0);assert.deepEqual(await saved.evaluate(()=>window.exitDouble.unknown),[]);record.checks.push('Exact production main empty startup and normal successful settings flush/native close do not request optional decision chunk');await saved.close();
 const update=await fresh();
 await update.evaluate(()=>window.exitDouble.settings());
 const updateSwitch=update.getByRole('switch',{name:'Automatic updates'});
 await update.waitForFunction(()=>document.querySelector('input[role=switch]')?.checked);
 await updateSwitch.click();
 await update.waitForFunction(()=>window.exitDouble.updateSaved() === false);
 await update.keyboard.press('Escape');
 await update.evaluate(()=>window.exitDouble.settings());
 await update.waitForFunction(()=>window.exitDouble.calls.filter(row=>row.command==='read_update_preferences').length===2);
 assert.equal(await updateSwitch.isChecked(),false);
 assert.equal(await update.evaluate(()=>window.exitDouble.calls.filter(row=>row.command==='write_update_preferences').length),1);
 assert.deepEqual(await update.evaluate(()=>window.exitDouble.unknown),[]);
 record.checks.push('Settings shows automatic updates on by default and remembers an explicit opt-out on reopen');
 await update.close();

 const early=await fresh(true);
 await early.getByRole('heading',{name:'QuickFile Updates'}).waitFor();
 assert.equal(await early.locator('.qf-app-update-current-version').textContent(),'Current version: \u20680.4.0\u2069');
 await early.getByRole('button',{name:'Later'}).click();
 await early.evaluate(()=>window.exitDouble.update('available'));
 await early.locator('.qf-app-update:visible').waitFor();
 await early.getByRole('button',{name:'Later'}).click();
 await early.evaluate(()=>window.exitDouble.update('downloading'));
 assert.equal(await early.locator('.qf-app-update:visible').count(),0);
 await early.evaluate(()=>window.exitDouble.showUpdate());
 await early.locator('.qf-app-update:visible').waitFor();
 await early.close();
 record.checks.push('The updater reads early manual intent from native state, progress respects Later, and a new menu check reopens it');

 const notice=await fresh();
 await notice.evaluate(()=>window.exitDouble.update('available'));
 await notice.getByRole('heading',{name:/QuickFile .*0\.4\.10.* is available/}).waitFor();
 assert.equal(await notice.locator('.qf-app-update-notes').textContent(),'<b>Release text</b>');
 assert.equal(await notice.locator('.qf-app-update-notes b').count(),0);
 await notice.getByRole('button',{name:'Later'}).click();
 await notice.evaluate(()=>window.exitDouble.showUpdate());
 await notice.getByRole('button',{name:'Download and Update'}).click();
 await notice.waitForFunction(()=>window.exitDouble.calls.some(row=>row.command==='download_app_update'&&row.args.candidateId==='candidate'));
 await notice.evaluate(()=>window.exitDouble.update('ready'));
 await notice.getByRole('button',{name:'Restart and Update'}).click();
 await notice.waitForFunction(()=>window.exitDouble.calls.some(row=>row.command==='request_update_restart'&&row.args.candidateId==='candidate'&&row.args.downloadId==='download'));
 await notice.close();
 record.checks.push('An update appears with plain-text notes; Later keeps the candidate available from the menu, and download/restart use the same candidate ID');
 const localized=await fresh();
 const updateLocales=await checkUpdateLanguages(localized);
 record.checks.push({ name: 'Open updater follows all live Settings language changes, including RTL, status, validation errors and actions', updateLocales });
 await localized.close();
 const deferred=await fresh();
 await deferred.evaluate(()=>{window.exitDouble.failWrite(true);window.exitDouble.settings();});
 await deferred.locator('dialog.qf-settings[open]').waitFor();
 await deferred.locator('select[id$="-theme"]').selectOption('dark');
 await deferred.waitForFunction(()=>window.exitDouble.calls.some(row=>row.command==='write_app_settings'));
 await deferred.evaluate(()=>window.exitDouble.close('session-only'));
 await deferred.getByRole('button',{name:'Use for this session'}).click();
 await deferred.waitForFunction(()=>window.exitDouble.calls.some(row=>row.command==='finish_close'&&row.args.exit));
 const deferredExit=await deferred.evaluate(()=>window.exitDouble.calls.find(row=>row.command==='finish_close'&&row.args.exit).args);
 assert.equal(deferredExit.deferUpdate,true);
 assert.equal(deferredExit.updateProof,undefined);
 await deferred.close();
 record.checks.push('A session-only settings choice grants ordinary exit without native update proof');
 const withPendingPreference=async()=>{
  const page=await fresh();
  await page.evaluate(()=>{window.exitDouble.holdUpdate();window.exitDouble.settings();});
  await page.getByRole('switch',{name:'Automatic updates'}).click();
  await page.waitForFunction(()=>window.exitDouble.calls.some(row=>row.command==='write_update_preferences'));
  return page;
 };
 const holdCancel=await withPendingPreference();
 await holdCancel.evaluate(()=>window.exitDouble.close('cancel-pending-preference'));
 await holdCancel.locator('.exit-panel').getByText('Saving settings…').waitFor({timeout:3000});
 await holdCancel.locator('.exit-actions button').filter({hasText:'Cancel'}).click({timeout:7500});
 await holdCancel.waitForFunction(()=>document.querySelector('.exit-panel')?.hidden===true
    && window.exitDouble.calls.some(row=>row.command==='finish_close'&&row.args.exit===false));
 assert.equal(await holdCancel.evaluate(()=>window.exitDouble.updateSaved()),true);
 await holdCancel.evaluate(()=>{window.exitDouble.releaseUpdate();window.exitDouble.settings();});
 await holdCancel.waitForFunction(()=>document.querySelector('dialog[open] input[role=switch]')?.checked === false);
 assert.deepEqual(await holdCancel.evaluate(()=>window.exitDouble.calls.filter(row=>row.command==='finish_close').map(row=>row.args)),
   [{requestId:'cancel-pending-preference',exit:false}]);
 await holdCancel.keyboard.press('Escape');
 await holdCancel.evaluate(()=>window.exitDouble.close('after-preference-cancel'));
 await holdCancel.waitForFunction(()=>window.exitDouble.calls.some(row=>row.command==='finish_close'&&row.args.requestId==='after-preference-cancel'&&row.args.exit===true));
 record.checks.push('Cancel during a held preference reply resumes the workspace immediately and a late reply cannot grant the cancelled quit');
 await holdCancel.close();
 const holdRetry=await withPendingPreference();
 await holdRetry.evaluate(()=>{window.exitDouble.close('retry-pending-preference');window.exitDouble.close('retry-pending-preference');});
 const retryPreference=holdRetry.locator('.exit-actions button').filter({hasText:'Retry saving'});
 await retryPreference.waitFor({timeout:8000});
 await holdRetry.evaluate(()=>{window.exitDouble.close('retry-pending-preference');window.exitDouble.releaseUpdate();});
 await holdRetry.waitForFunction(()=>window.exitDouble.updateSaved() === false);
 assert.deepEqual(await holdRetry.evaluate(()=>window.exitDouble.calls.filter(row=>row.command==='finish_close')),[]);
 await retryPreference.click();
 await holdRetry.waitForFunction(()=>window.exitDouble.calls.some(row=>row.command==='finish_close'&&row.args.exit===true));
 assert.deepEqual(await holdRetry.evaluate(()=>window.exitDouble.calls.filter(row=>row.command==='finish_close').map(row=>row.args)),
   [{requestId:'retry-pending-preference',exit:true,updateProof:{sessionRevision:0,settingsRevision:0,preferenceRevision:1}}]);
 assert.equal(await holdRetry.evaluate(()=>window.exitDouble.calls.filter(row=>row.command==='write_update_preferences').length),1);
 record.checks.push('A held reply reaches Retry/Cancel, and completion after the deadline requires explicit retry without repeating the write');
 await holdRetry.close();
 const choiceRetry=await fresh();
 await choiceRetry.evaluate(()=>{window.exitDouble.rejectUpdate(true);window.exitDouble.settings();});
 await choiceRetry.getByRole('switch',{name:'Automatic updates'}).click();
 await choiceRetry.getByText('Couldn’t confirm the change',{exact:false}).waitFor();
 await choiceRetry.evaluate(()=>window.exitDouble.close('cancel-preference-retry'));
 const choice=choiceRetry.locator('dialog.rw-dialog[open]');
 await choice.waitFor();
 await choiceRetry.evaluate(()=>window.exitDouble.holdUpdate());
 await choice.getByRole('button',{name:'Retry',exact:true}).click();
 await choiceRetry.waitForFunction(()=>window.exitDouble.calls.filter(row=>row.command==='write_update_preferences').length===2);
 await choiceRetry.locator('.exit-panel').getByText('Saving settings…').waitFor({timeout:3000});
 await choiceRetry.locator('.exit-actions button').filter({hasText:'Cancel'}).click();
 await choiceRetry.waitForFunction(()=>document.querySelector('.exit-panel')?.hidden===true
    && window.exitDouble.calls.some(row=>row.command==='finish_close'&&row.args.exit===false));
 await choiceRetry.evaluate(()=>{window.exitDouble.releaseUpdate();window.exitDouble.settings();});
 await choiceRetry.getByText('Couldn’t confirm the change',{exact:false}).waitFor();
 assert.equal(await choice.count(),0);
 assert.deepEqual(await choiceRetry.evaluate(()=>window.exitDouble.calls.filter(row=>row.command==='finish_close').map(row=>row.args)),
   [{requestId:'cancel-preference-retry',exit:false}]);
 record.checks.push('Retry after a write rejection has the same cancellable wait, and a late rejection cannot reopen the exit decision');
 await choiceRetry.close();
 const fail=await fresh();await fail.evaluate(()=>{window.exitDouble.failWrite(true);window.exitDouble.settings();});await fail.locator('dialog.qf-settings[open]').waitFor();await fail.locator('select[id$="-theme"]').selectOption('dark');await fail.waitForFunction(()=>window.exitDouble.calls.some(row=>row.command==='write_app_settings'));await fail.evaluate(()=>{const dialog=document.querySelector('dialog.qf-settings');dialog.dispatchEvent(new Event('cancel',{cancelable:true}));});await fail.waitForFunction(()=>!document.querySelector('dialog.qf-settings[open]'));
 let requested=0;await fail.route('**/'+chunk,async route=>{requested++;if(requested===1)await route.abort('failed');else await route.continue();});await fail.evaluate(()=>window.exitDouble.close('failed-write'));
 await fail.locator('.exit-actions button').filter({hasText:'Retry saving'}).waitFor({timeout:8000}).catch(async cause=>{
  const state=await fail.evaluate(()=>({exit:document.querySelector('.exit-panel')?.innerText, dialogs:[...document.querySelectorAll('dialog[open]')].map(dialog=>dialog.innerText), calls:window.exitDouble.calls.slice(-8)}));
  throw new Error(JSON.stringify({requested, state}),{cause});
 });assert.equal(await fail.locator('dialog.rw-dialog[open]').count(),0);assert.equal(await fail.evaluate(()=>window.exitDouble.calls.filter(row=>row.command==='finish_close'&&row.args.exit).length),0);
 await fail.locator('.exit-actions button').filter({hasText:'Retry saving'}).click();await fail.locator('dialog.rw-dialog[open]').waitFor();assert.equal(requested,2);assert.equal(await fail.locator('dialog.rw-dialog[open]').count(),1);assert.equal(await fail.evaluate(()=>window.exitDouble.calls.filter(row=>row.command==='finish_close'&&row.args.exit).length),0);
 await fail.locator('dialog.rw-dialog[open] button').filter({hasText:'Cancel'}).click();await fail.waitForFunction(()=>window.exitDouble.calls.some(row=>row.command==='finish_close'&&row.args.exit===false));assert.equal(await fail.evaluate(()=>window.exitDouble.calls.filter(row=>row.command==='finish_close'&&row.args.exit).length),0);
 await fail.waitForFunction(()=>document.querySelector('.exit-panel')?.hidden===true);await fail.evaluate(()=>window.exitDouble.settings());await fail.locator('dialog.qf-settings[open]').waitFor();assert.equal(await fail.locator('select[id$="-theme"]').inputValue(),'dark');assert.equal(await fail.evaluate(()=>window.exitDouble.calls.filter(row=>row.command==='write_app_settings').length),1);
 record.checks.push({name:'Actual SettingsService failed write + real browser chunk network failure blocks exit, explicit original-context retry shows unchanged real UI once, cancel retains dark unsaved preference and never grants quit',requested,calls:await fail.evaluate(()=>window.exitDouble.calls)});await fail.close();
 for(const mode of ['dispose','new-attempt','other-modal','choice-modal']){
  const page=await fresh();await page.evaluate(()=>{window.exitDouble.failWrite(true);window.exitDouble.settings();});await page.locator('dialog.qf-settings[open]').waitFor();await page.locator('select[id$="-theme"]').selectOption('dark');await page.waitForFunction(()=>window.exitDouble.calls.some(row=>row.command==='write_app_settings'));await page.evaluate(()=>document.querySelector('dialog.qf-settings').dispatchEvent(new Event('cancel',{cancelable:true})));await page.waitForFunction(()=>!document.querySelector('dialog.qf-settings[open]'));
  let release,seen=0;const held=new Promise(resolve=>{release=resolve;});await page.route('**/'+chunk,async route=>{seen++;await held;await route.continue();});await page.evaluate(()=>{window.exitDouble.close('old');window.exitDouble.close('old');});const deadline=Date.now()+10000;while(!seen&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,10));assert.equal(seen,1);
  if(mode==='dispose')await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
  if(mode==='new-attempt'){await page.evaluate(()=>window.exitDouble.close('new'));await page.locator('.exit-actions button').filter({hasText:'Retry saving'}).click();}
  if(mode==='other-modal')await page.evaluate(()=>{const dialog=document.createElement('dialog');dialog.id='other';document.body.append(dialog);dialog.showModal();});
  release();if(mode==='choice-modal'){await page.locator('dialog.rw-dialog[open]').waitFor();await page.evaluate(()=>{const dialog=document.createElement('dialog');dialog.id='late-other';document.body.append(dialog);dialog.showModal();document.querySelectorAll('dialog.rw-dialog[open] button')[1].click();});await page.locator('.exit-actions button').filter({hasText:'Retry saving'}).waitFor();assert.equal(await page.evaluate(()=>window.exitDouble.calls.filter(row=>row.command==='finish_close'&&row.args.exit===true).length),0);}
  else if(mode==='new-attempt'){await page.locator('dialog.rw-dialog[open]').waitFor();assert.equal(await page.locator('dialog.rw-dialog[open]').count(),1);assert.equal(await page.evaluate(()=>window.exitDouble.calls.filter(row=>row.command==='finish_close'&&row.args.requestId==='old').length),0);await page.locator('dialog.rw-dialog[open] button').filter({hasText:'Cancel'}).click();}
  else{await page.waitForTimeout(150);assert.equal(await page.locator('dialog.rw-dialog[open]').count(),0);assert.equal(await page.evaluate(()=>window.exitDouble.calls.filter(row=>row.command==='finish_close'&&row.args.exit===true).length),0);}
  record.checks.push({name:`Actual pending network chunk + ${mode} invalidates old request; duplicate same-context close has one request/modal and no stale quit`,seen,calls:await page.evaluate(()=>window.exitDouble.calls)});await page.close();
 }
 assert.deepEqual(record.pageErrors,[]);record.status='passed';
}catch(cause){record.status='failed';record.error=String(cause.stack??cause);process.exitCode=1;}finally{await browser.close();await writeFile(path.join(out,'result.json'),JSON.stringify({scope:'Exact production dist/main/controller/settings/UI with native IPC double and actual browser ESM network; no native/ordinary performance claim',graphSha256:hash(graphBytes),offlineSha256:hash(await readFile(path.join(dist,'offline-assets.json'))),chunk,results},null,2)+'\n');}}
}finally{await new Promise(resolve=>server.close(resolve));}
console.log(JSON.stringify({out,results:results.map(row=>({engine:row.engine,status:row.status,checks:row.checks.length,error:row.error}))}));
