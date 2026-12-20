import {chromium,webkit} from '@playwright/test';import {createServer} from 'node:http';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import { eagerFiles, htmlEntries } from '../../scripts/budget-graph.mjs';import path from 'node:path';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
const dist=path.resolve('dist'),hash=b=>createHash('sha256').update(b).digest('hex');
const out=process.env.QF_SETTINGS_RESULTS ?? path.resolve('docs/0.3/implementation/m03-5-attachments',new Date().toISOString().replaceAll(/[:.]/g,'-')+'-settings-exit-built');await mkdir(out,{recursive:true});
const graphBytes=await readFile(path.join(dist,'.vite/manifest.json')),graph=JSON.parse(graphBytes),chunk=graph['src/app/settings-exit-choice.ts']?.file;assert.ok(chunk,'real conditional decision chunk');
const updateEntry = graph['src/app/app-update.ts'];
assert.ok(updateEntry?.isDynamicEntry, 'Updater must be an async entry');
const shellEntries = htmlEntries(await readFile(path.join(dist, 'index.html'), 'utf8'), graph);
assert.ok(!eagerFiles(shellEntries, graph).has(updateEntry.file), 'Updater and its catalogs must stay out of the eager shell');
const server=createServer(async(req,res)=>{try{const file=path.resolve(dist,'.'+new URL(req.url,'http://local.invalid').pathname);if(!file.startsWith(dist+path.sep))throw Error('outside');res.setHeader('Content-Type',({'.js':'text/javascript','.html':'text/html','.css':'text/css','.json':'application/json'})[path.extname(file)]??'application/octet-stream');res.end(await readFile(file));}catch{res.statusCode=404;res.end();}});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`,results=[];
async function initialize(page, earlyMenu = false){
 await page.addInitScript(earlyMenu=>{
  const label = window === window.top ? 'main' : window.frameElement?.id === 'settings-window' ? 'settings' : 'update';
  let updateView, settingsView;
  let sharePreferences = {schemaVersion:1,revision:0,enabled:false,executeImmediately:true};
  let serial=0,failWrite=false,updatePreferences={schemaVersion:1,revision:0,autoUpdate:true,connectionMode:'system'};
  let updateState={currentVersion:'0.4.0',stateRevision:earlyMenu?1:0,manualCheckGeneration:earlyMenu?1:0,downloadId:null,phase:'idle',candidate:null,preferences:updatePreferences,startupNotice:null,error:null,received:0,total:null,automaticDownload:false};
  const callbacks=new Map(),listeners=new Map(),calls=[],unknown=[];
  let heldUpdate, releaseUpdate, rejectUpdate=false;
  const emit=(event,payload)=>{for(const id of listeners.get(event)??[])callbacks.get(id)?.({event,payload,id});};
  Object.assign(window,{__TAURI_EVENT_PLUGIN_INTERNALS__:{unregisterListener(){}},__TAURI_INTERNALS__:{metadata:{currentWindow:{label},currentWebview:{label}},transformCallback(fn){const id=++serial;callbacks.set(id,fn);return id;},unregisterCallback(id){callbacks.delete(id);},async invoke(command,args){calls.push({command,args});
   if(command==='publish_settings_window'){
    if(args.view&&!args.activate&&args.view.id!==settingsView?.id)return;
    if(!args.view&&settingsView)emit('quickfile:settings-dismissed',settingsView.id);
    settingsView=args.view;
    let frame=document.querySelector('#settings-window');
    if(!frame&&settingsView){
     frame=document.createElement('iframe');frame.id='settings-window';frame.src='/index.html';
     frame.style='position:fixed;inset:100px auto auto 200px;width:760px;height:560px;z-index:100;border:0';
     document.body.append(frame);
    }
    if(frame){
     if(!settingsView)frame.hidden=true;
     frame.contentWindow.exitDouble?.emit('quickfile:settings-window',settingsView);
    }
    return;
   }
   if(command==='read_settings_window')return window.parent.exitDouble.settingsView();
   if(command==='show_settings_window'){window.frameElement.hidden=false;return;}
   if(command==='settings_window_action'){
    if(args.action.type==='close')return window.parent.__TAURI_INTERNALS__.invoke('publish_settings_window',{view:null,activate:false});
    return window.parent.exitDouble.emit('quickfile:settings-action',args.action);
   }
   if(command==='publish_update_window'){
    updateView=args.view;
    let frame=document.querySelector('#update-window');
    if(!frame && updateView){
     frame=document.createElement('iframe');frame.id='update-window';frame.src='/index.html';
     frame.style='position:fixed;inset:15px auto auto 15px;z-index:99;border:0';
     document.body.append(frame);
    }
    if(frame){
     frame.hidden=!updateView;
     if(updateView)frame.contentWindow.exitDouble?.emit('quickfile:update-window',updateView);
    }
    return;
   }
   if(command==='read_update_window')return window.parent.exitDouble.view();
   if(command==='update_window_action')return window.parent.exitDouble.emit('quickfile:update-action',args);
   if(command==='layout_update_window'){
    window.frameElement.width=window.parent.exitDouble.view().compact?412:550;
    window.frameElement.height=Math.max(args.height,108);
    return;
   }
   if(command==='dismiss_app_update')return;
   if(command==='performance_observer_state')return{enabled:false};
   if(command==='read_app_settings')return{value:{schemaVersion:1,revision:0,theme:'auto',locale:'en',split:{mode:'minimum'}},writable:true,diagnostics:[]};
   if(command==='write_app_settings'){if(failWrite)throw{code:'SETTINGS_WRITE_FAILED',scope:'session',messageKey:'error.settings_write_failed',retryable:true,operationId:args.request.operationId};return{...args.request.value,revision:args.request.expectedRevision+1};}
   if(command==='read_share_preferences')return sharePreferences;
   if(command==='write_share_preferences'){
    const {expectedRevision,enabled,executeImmediately}=args.request;
    if(expectedRevision!==sharePreferences.revision)throw Error('Unexpected share preferences revision');
    return sharePreferences={schemaVersion:1,revision:expectedRevision+1,enabled,executeImmediately};
   }
   if(command==='read_update_preferences')return updatePreferences;
   if(command==='read_update_state')return updateState;
   if(command==='start_app_updater')return null;
   if(command==='write_update_preferences'){
    await heldUpdate;
    if(rejectUpdate)throw{code:'SETTINGS_WRITE_FAILED',scope:'session',messageKey:'error.settings_write_failed',retryable:true,operationId:args.request.operationId};
    if(args.request.expectedRevision!==updatePreferences.revision)throw Error('Unexpected update preferences revision');
    updatePreferences={...updatePreferences,revision:updatePreferences.revision+1,autoUpdate:args.request.autoUpdate,connectionMode:args.request.connectionMode};
    updateState={...updateState,preferences:updatePreferences,stateRevision:updateState.stateRevision+1};
    emit('quickfile:update-state',updateState);
    return updatePreferences;
   }
   if(command==='get_system_languages')return['en'];
   if(command==='next_preview_history')return null;
   if(command==='plugin:event|listen'){const ids=listeners.get(args.event)??[];ids.push(args.handler);listeners.set(args.event,ids);return ++serial;}
   if(['sync_view_menu','sync_file_menu','plugin:event|unlisten','plugin:window|set_theme','show_main_window','restore_window_size','finish_close','download_app_update','request_update_restart'].includes(command))return null;
   if(command==='list_pending_open_events')return{events:[],failures:[],bulkBatches:[]};
   if(command==='restore_session')return{snapshot:{schemaVersion:2,revision:0,activeDocumentId:null,documents:[],order:{pinnedIds:[],readingIds:[]},layout:{sidebarVisible:true,outlineVisible:true,sidebarWidth:228,outlineWidth:216,windowWidth:1180,windowHeight:800}},references:[]};
   if(command==='save_session')return{committedRevision:args.revision};
   if(command==='get_reader_fullscreen_state')return{operationId:'',requested:false,actual:false,confirmed:true};
   if(command==='get_active_watch_state')return{activationEpoch:0,snapshot:null};
   if(command==='set_active_watch')return{operationId:args.request.operationId,status:'applied',control:{activationEpoch:args.request.activationEpoch,snapshot:null}};
   unknown.push(command);throw Error('Unexpected diagnostic IPC '+command);
  }},exitDouble:{calls,unknown,emit,view:()=>updateView,settingsView:()=>settingsView,failWrite(value){failWrite=value;},close(id){emit('quickfile:close-requested',id);},settings(){emit('quickfile:command',{command:'settings',operationId:crypto.randomUUID()});},
    showUpdate(){updateState={...updateState,stateRevision:updateState.stateRevision+1,manualCheckGeneration:updateState.manualCheckGeneration+1};emit('quickfile:update-state',updateState);},
    update(phase, error = null, automatic = false, details = {}){
      updateState={...updateState,stateRevision:updateState.stateRevision+1,phase,error,automaticPending:automatic,automaticDownload:automatic,received:2400000,total:28000000,downloadId:phase==='available'?null:'download',candidate:{id:'candidate',version:'0.4.10',notes:'<b>Release text</b>'},...details};
      emit('quickfile:update-state',updateState);
    },
   holdUpdate(){heldUpdate=new Promise(resolve=>{releaseUpdate=resolve;});},releaseUpdate(){releaseUpdate();},
   rejectUpdate(value){rejectUpdate=value;},updateSaved(){return updatePreferences.autoUpdate;}}});
 }, earlyMenu);
 await page.goto(origin+'/index.html');await page.waitForFunction(()=>window.exitDouble.calls.some(row=>row.command==='start_app_updater')&&document.querySelector('.sidebar [role=searchbox]')?.disabled===false);
}
const panelOf = page => page.frameLocator('#settings-window').locator('.qf-settings-window[open]');
async function checkSystemTheme(page) {
  const calls = command => page.evaluate(command => window.exitDouble.calls.filter(row => row.command === command).map(row => row.args), command);
  assert.deepEqual(await calls('show_main_window'), [{ theme: 'auto' }]);
  await page.evaluate(() => window.exitDouble.update('ready', null, true));
  const update = page.frameLocator('#update-window');
  await update.locator('.qf-app-update').waitFor();
  const expectTheme = async theme => {
    for (const view of [page, update]) {
      await view.locator(`html[data-theme="${theme}"]`).waitFor();
      assert.equal(await view.locator('html').evaluate(html => html.style.colorScheme), theme);
    }
  };
  for (const colorScheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme });
    await expectTheme(colorScheme);
  }
  assert.deepEqual(await calls('write_app_settings'), []);
  assert.deepEqual(await calls('plugin:window|set_theme'), []);
  await page.evaluate(() => window.exitDouble.settings());
  const picker = panelOf(page);
  await picker.waitFor();
  assert.equal(await page.locator('dialog.qf-settings').count(),0);
  assert.equal(await picker.getAttribute('aria-modal'),null);
  await page.evaluate(()=>window.exitDouble.settings());
  assert.equal(await page.locator('#settings-window').count(),1);
  for (const theme of ['light', 'dark', 'auto']) {
    await picker.locator(`input[value="${theme}"]`).check();
    await page.waitForFunction(value => window.exitDouble.calls.some(row =>
      row.command === 'plugin:window|set_theme' && row.args.value === value), theme === 'auto' ? null : theme);
    await page.emulateMedia({ colorScheme: theme === 'light' ? 'dark' : 'light' });
    await expectTheme(theme === 'auto' ? 'light' : theme);
  }
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectTheme('dark');
  assert.equal(await picker.locator('input[value="auto"]').isChecked(), true);
  assert.deepEqual((await calls('plugin:window|set_theme')).map(args => args.value), ['light', 'dark', null]);
  assert.deepEqual((await calls('write_app_settings')).map(args => args.request.value.theme), ['light', 'dark', 'auto']);
}
async function checkUpdateLanguages(page) {
  await page.evaluate(() => window.exitDouble.update('ready',null,true));
  const panel = page.frameLocator('#update-window').locator('.qf-app-update');
  await panel.waitFor();
  await page.evaluate(() => window.exitDouble.settings());
  const picker = panelOf(page).locator('select[id$="-locale"]');
  await picker.waitFor();
  await page.locator('#settings-window').evaluate(frame=>{frame.style.width='640px';frame.style.height='440px';});
  const languages = await picker.locator('option').evaluateAll(options => options.map(option => option.value).filter(value => value !== 'auto'));
  assert.equal(languages.length, 14);
  const readCatalog = async locale => JSON.parse(await readFile(new URL(`../../src/app/update-messages/${locale}.json`, import.meta.url), 'utf8'));
  const base = await readCatalog('en');
  for (const locale of languages) {
    const catalog = await readCatalog(locale);
    assert.deepEqual(Object.keys(catalog).sort(), Object.keys(base).sort(), locale);
    await picker.selectOption(locale);
    await page.waitForFunction(wanted => document.documentElement.lang === wanted, locale);
    await page.frameLocator('#settings-window').locator(`html[lang="${locale}"]`).waitFor();
    assert.equal(await panelOf(page).evaluate(root=>[root,...root.querySelectorAll('.qf-settings-sidebar,.qf-settings-body:not([hidden])')]
      .every(node=>node.scrollWidth<=node.clientWidth+1)),true,locale);
    assert.equal(await page.locator('html').getAttribute('dir'), locale === 'ar' ? 'rtl' : 'ltr');
    await page.waitForFunction(locale=>window.exitDouble.view()?.content.locale===locale,locale);
    await panel.locator('h2').filter({hasText:catalog['update.readyVersion'].split('{')[0]}).waitFor();
    assert.equal(await panel.locator('h2').textContent(), catalog['update.readyVersion'].replace('{version}', '\u20680.4.10\u2069'), locale);
    assert.equal(await panel.locator('.qf-app-update-current-version').textContent(), catalog['update.currentVersion'].replace('{version}', '\u20680.4.0\u2069'), locale);
    assert.equal(await panel.locator('[role=status]').textContent(), catalog['update.ready'], locale);
    assert.ok((await panel.locator('button').allTextContents()).includes(catalog['update.restart']), locale);
    await page.evaluate(() => window.exitDouble.update('error', 'UPDATE_SIGNATURE_INVALID'));
    await panel.locator('[role=status]').filter({hasText:catalog['update.validation']}).waitFor();
    const actions = await panel.locator('button').allTextContents();
    for (const key of ['update.retry', 'update.release']) {
      assert.ok(actions.includes(catalog[key]), `${locale} ${key}`);
    }
    assert.equal(await panel.locator('.qf-app-update-notes p').textContent(), '<b>Release text</b>', locale);
    await page.evaluate(() => window.exitDouble.update('ready',null,true));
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
 const appearance=await fresh();
 await checkSystemTheme(appearance);
 await appearance.close();
 record.checks.push('System appearance changes reach the reader and update window without pinning or persisting the resolved theme');
 const update=await fresh();
 await update.evaluate(()=>window.exitDouble.settings());
 const updateSwitch=panelOf(update).getByRole('switch',{name:'Automatic updates'});
 const connectionSelect=panelOf(update).getByRole('combobox',{name:'Update connection'});
 await panelOf(update).locator('input[id$="-auto-update"]:checked').waitFor();
 await updateSwitch.click();
 await update.waitForFunction(()=>window.exitDouble.updateSaved() === false);
 assert.equal(await connectionSelect.inputValue(),'system');
 await connectionSelect.selectOption('direct');
 await update.waitForFunction(()=>window.exitDouble.calls.filter(row=>row.command==='write_update_preferences').length===2);
 await update.keyboard.press('Escape');
 await update.evaluate(()=>window.exitDouble.settings());
 await update.waitForFunction(()=>window.exitDouble.calls.filter(row=>row.command==='read_update_preferences').length===2);
 assert.equal(await updateSwitch.isChecked(),false);
 assert.equal(await connectionSelect.inputValue(),'direct');
 assert.equal(await update.evaluate(()=>window.exitDouble.calls.filter(row=>row.command==='write_update_preferences').length),2);
 assert.deepEqual(await update.evaluate(()=>window.exitDouble.unknown),[]);
 record.checks.push('Settings shows automatic updates on by default, follow-system connection, and remembers explicit changes on reopen');
 await update.close();

 const share=await fresh();
 await share.evaluate(()=>window.exitDouble.settings());
 const preferences=panelOf(share);
 await preferences.getByRole('tab',{name:'Share with'}).click();
 const enabled=preferences.getByRole('switch',{name:'Enable Share with (Beta)'});
 const immediate=preferences.getByRole('switch',{name:'Run Tasks Immediately'});
 await enabled.check();
 await immediate.uncheck();
 await share.waitForFunction(()=>window.exitDouble.settingsView()?.content.share.confirmed?.revision===2);
 await share.keyboard.press('Escape');
 await share.locator('#settings-window').waitFor({state:'hidden'});
 await share.evaluate(()=>window.exitDouble.settings());
 await preferences.getByRole('tab',{name:'Share with'}).click();
 assert.ok(await enabled.isChecked());
 assert.ok(!await immediate.isChecked());
 assert.equal(await share.evaluate(()=>window.exitDouble.calls.filter(row=>row.command==='write_share_preferences').length),2);
 assert.equal(await share.frameLocator('#settings-window').locator('body').evaluate(()=>window.exitDouble.calls.some(row=>row.command.startsWith('write_'))),false);
 record.checks.push('Settings presents sharing switches; the reader owns both writes and preserves them across reopen');
 await share.close();

 const auto=await fresh();
 await auto.evaluate(()=>{for (const phase of ['available','downloading','verifying'])window.exitDouble.update(phase,null,true);});
 assert.equal(await auto.locator('#update-window').count(),0);
 await auto.evaluate(()=>window.exitDouble.update('ready',null,true));
 const autoFrame=auto.frameLocator('#update-window');
 await autoFrame.getByRole('button',{name:'Install on Quit'}).waitFor();
 await autoFrame.getByRole('button',{name:'Skip This Version'}).click();
 await auto.locator('#update-window').waitFor({state:'hidden'});
 assert.ok(await auto.evaluate(()=>window.exitDouble.calls.some(c=>c.command==='dismiss_app_update'&&c.args.action==='skip'&&c.args.downloadId==='download')));
 await auto.close();
 record.checks.push('Silent automatic discovery, download and verification show only one full ready prompt with a version-bound skip');
 const early=await fresh(true);
 const earlyFrame=early.frameLocator('#update-window');
 await earlyFrame.getByRole('heading',{name:'QuickFile updates'}).waitFor();
 assert.equal(await earlyFrame.locator('.qf-app-update-current-version').textContent(),'Current version: \u20680.4.0\u2069');
 await earlyFrame.getByRole('button',{name:'Close'}).click();
 await early.evaluate(()=>window.exitDouble.update('available'));
 await early.locator('#update-window:visible').waitFor();
 await earlyFrame.getByRole('button',{name:'Remind Me Later'}).click();
 await early.locator('#update-window').waitFor({state:'hidden'});
 await early.evaluate(()=>window.exitDouble.update('downloading'));
 assert.equal(await early.locator('#update-window:visible').count(),0);
 await early.evaluate(()=>window.exitDouble.showUpdate());
 await early.locator('#update-window:visible').waitFor();
 await earlyFrame.getByRole('button',{name:'Cancel'}).click();
 await early.waitForFunction(()=>window.exitDouble.calls.some(c=>c.command==='dismiss_app_update'&&c.args.action==='cancel'));
 await early.close();
 record.checks.push('The updater reads early manual intent from native state, progress respects Later, and a new menu check reopens it');

 const notice=await fresh();
 const dialog=notice.frameLocator('#update-window');
 await notice.evaluate(()=>window.exitDouble.update('available'));
 await dialog.getByRole('heading',{name:/QuickFile .*0\.4\.10.* is available/}).waitFor();
 assert.equal(await dialog.locator('.qf-app-update-notes p').textContent(),'<b>Release text</b>');
 assert.equal(await dialog.locator('.qf-app-update-notes b').count(),0);
 await dialog.getByRole('button',{name:'Remind Me Later'}).click();
 await notice.locator('#update-window').waitFor({state:'hidden'});
 await notice.evaluate(()=>window.exitDouble.showUpdate());
 await dialog.getByRole('button',{name:'Download Update'}).click();
 await notice.waitForFunction(()=>window.exitDouble.calls.some(row=>row.command==='download_app_update'&&row.args.candidateId==='candidate'));
 await notice.evaluate(()=>window.exitDouble.update('downloading'));
 await dialog.getByText('2.4 MB / 28.0 MB').waitFor();
 assert.equal(await dialog.locator('.qf-app-update-notes:visible').count(),0);
 await dialog.locator('.qf-app-update').screenshot({path:path.join(out,name+'-downloading.png')});
 await notice.evaluate(()=>window.exitDouble.update('verifying'));
 await dialog.getByText('Verifying the update…').waitFor();
 await notice.evaluate(()=>window.exitDouble.update('ready'));
 await dialog.getByText('Ready to Install').waitFor();
 await dialog.locator('.qf-app-update').screenshot({path:path.join(out,name+'-ready.png')});
 assert.equal(await dialog.locator('[role=progressbar]').getAttribute('aria-valuenow'),'100');
 await dialog.getByRole('button',{name:'Install and Relaunch'}).click();
 await notice.waitForFunction(()=>window.exitDouble.calls.some(row=>row.command==='request_update_restart'&&row.args.candidateId==='candidate'&&row.args.downloadId==='download'));
 await notice.close();
 record.checks.push('An update appears with plain-text notes; Later keeps the candidate available from the menu, and download/restart use the same candidate ID');
 const dark=await fresh();
 const target={id:'preview',version:'0.4.1',published:1797206400,
   notes:'## 新功能\n- 从标题栏前进或后退，快速切换最近查看的文件。\n- 在保存按钮旁查看版本历史，预览并恢复旧版本。\n\n## 问题修复\n- 修复部分 Mermaid 流程图无法预览的问题。'};
 await dark.evaluate(()=>window.exitDouble.settings());
 const settings=panelOf(dark);
 await settings.locator('select[id$="-locale"]').selectOption('zh-Hans');
 await dark.waitForFunction(()=>document.documentElement.lang==='zh-Hans');
 await settings.locator('input[value="light"]').check();
 await settings.locator('h4').filter({hasText:'配色'}).waitFor();
 await settings.screenshot({path:path.join(out,name+'-settings-light.png')});
 await settings.locator('input[value="dark"]').check();
 await dark.frameLocator('#settings-window').locator('html[data-theme="dark"]').waitFor();
 await settings.screenshot({path:path.join(out,name+'-settings-dark.png')});
 await settings.locator('input[id$="-auto-update"]').click();
 await dark.waitForFunction(()=>!window.exitDouble.updateSaved());
 await dark.keyboard.press('Escape');
 const preview=dark.frameLocator('#update-window');
 const shot=async state=>dark.locator('#update-window').screenshot({path:path.join(out,name+'-zh-'+state+'.png')});
 await dark.evaluate(candidate=>window.exitDouble.update('available',null,false,{candidate}),target);
 await preview.getByRole('button',{name:'下载更新'}).waitFor();
 assert.equal(await preview.locator('html').getAttribute('data-theme'),'dark');
 assert.equal(await preview.locator('li').count(),3);
 await shot('offer');
 await preview.getByRole('checkbox').click();
 await dark.waitForFunction(()=>window.exitDouble.updateSaved());
 assert.equal(await dark.evaluate(()=>window.exitDouble.calls.some(c=>c.command==='download_app_update')),false);
 assert.equal(await dark.evaluate(()=>window.exitDouble.calls.findLast(c=>c.command==='write_update_preferences').args.futureFor),'preview');
 await preview.getByRole('button',{name:'下载更新'}).click();
 await dark.evaluate(candidate=>window.exitDouble.update('downloading',null,false,{candidate}),target);
 await preview.getByText('2.4 MB / 28.0 MB').waitFor();
 await shot('downloading');
 await dark.evaluate(candidate=>window.exitDouble.update('downloading',null,false,{candidate,total:null}),target);
 await preview.getByText('2.4 MB',{exact:true}).waitFor();
 assert.equal(await preview.locator('[role=progressbar]').getAttribute('aria-valuenow'),null);
 await dark.evaluate(candidate=>window.exitDouble.update('error','UPDATE_DOWNLOAD_INTERRUPTED',false,{candidate,downloadId:null}),target);
 await preview.getByRole('button',{name:'重新下载'}).waitFor();
 await shot('interrupted');
 await preview.getByRole('button',{name:'重新下载'}).click();
 await dark.evaluate(candidate=>window.exitDouble.update('verifying',null,false,{candidate}),target);
 await preview.getByText('正在校验更新…').waitFor();
 await dark.evaluate(candidate=>window.exitDouble.update('ready',null,false,{candidate}),target);
 await preview.getByText('更新已就绪',{exact:true}).waitFor();
 assert.equal(await preview.locator('.compact .summary').isVisible(),false);
 assert.equal(await preview.locator('.compact .size').isVisible(),false);
 await shot('ready');
 await dark.evaluate(()=>window.exitDouble.showUpdate());
 await preview.getByRole('button',{name:'退出时安装'}).waitFor();
 await shot('ready-full');
 await preview.getByRole('button',{name:'退出时安装'}).click();
 await dark.locator('#update-window').waitFor({state:'hidden'});
 assert.equal(await dark.evaluate(()=>window.exitDouble.calls.some(c=>c.command==='request_update_restart')),false);
 assert.equal(await dark.locator('#update-window').count(),1);
 await dark.close();
 record.checks.push('Chinese dark mode, future preference, unknown total, retry and reuse of a single window through verification, ready and install-on-quit');
 const localized=await fresh();
 const updateLocales=await checkUpdateLanguages(localized);
 record.checks.push({ name: 'Open updater follows all live Settings language changes, including RTL, status, validation errors and actions', updateLocales });
 await localized.close();
 const deferred=await fresh();
 await deferred.evaluate(()=>{window.exitDouble.failWrite(true);window.exitDouble.settings();});
 await panelOf(deferred).locator('input[value="dark"]').check();
 await deferred.waitForFunction(()=>window.exitDouble.calls.some(row=>row.command==='write_app_settings'));
 await deferred.evaluate(()=>window.exitDouble.close('session-only'));
 await deferred.getByRole('button',{name:'Use for This Session'}).click();
 await deferred.waitForFunction(()=>window.exitDouble.calls.some(row=>row.command==='finish_close'&&row.args.exit));
 const deferredExit=await deferred.evaluate(()=>window.exitDouble.calls.find(row=>row.command==='finish_close'&&row.args.exit).args);
 assert.equal(deferredExit.deferUpdate,true);
 assert.equal(deferredExit.updateProof,undefined);
 await deferred.close();
 record.checks.push('A session-only settings choice grants ordinary exit without native update proof');
 const withPendingPreference=async()=>{
  const page=await fresh();
  await page.evaluate(()=>{window.exitDouble.holdUpdate();window.exitDouble.settings();});
  await panelOf(page).getByRole('switch',{name:'Automatic updates'}).click();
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
 await panelOf(holdCancel).locator('input[id$="-auto-update"]:enabled:not(:checked)').waitFor();
 assert.deepEqual(await holdCancel.evaluate(()=>window.exitDouble.calls.filter(row=>row.command==='finish_close').map(row=>row.args)),
   [{requestId:'cancel-pending-preference',exit:false}]);
 await holdCancel.keyboard.press('Escape');
 await holdCancel.evaluate(()=>window.exitDouble.close('after-preference-cancel'));
 await holdCancel.waitForFunction(()=>window.exitDouble.calls.some(row=>row.command==='finish_close'&&row.args.requestId==='after-preference-cancel'&&row.args.exit===true));
 record.checks.push('Cancel during a held preference reply resumes the workspace immediately and a late reply cannot grant the cancelled quit');
 await holdCancel.close();
 const holdRetry=await withPendingPreference();
 await holdRetry.evaluate(()=>{window.exitDouble.close('retry-pending-preference');window.exitDouble.close('retry-pending-preference');});
 const retryPreference=holdRetry.locator('.exit-actions button').filter({hasText:'Retry Saving'});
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
 await panelOf(choiceRetry).getByRole('switch',{name:'Automatic updates'}).click();
 await panelOf(choiceRetry).getByText('Couldn’t confirm the change',{exact:false}).waitFor();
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
 await panelOf(choiceRetry).getByText('Couldn’t confirm the change',{exact:false}).waitFor();
 assert.equal(await choice.count(),0);
 assert.deepEqual(await choiceRetry.evaluate(()=>window.exitDouble.calls.filter(row=>row.command==='finish_close').map(row=>row.args)),
   [{requestId:'cancel-preference-retry',exit:false}]);
 record.checks.push('Retry after a write rejection has the same cancellable wait, and a late rejection cannot reopen the exit decision');
 await choiceRetry.close();
 async function failedWrite(page) {
  await page.evaluate(()=>{window.exitDouble.failWrite(true);window.exitDouble.settings();});
  await panelOf(page).locator('input[value="dark"]').check();
  await page.waitForFunction(()=>window.exitDouble.calls.some(row=>row.command==='write_app_settings'));
  await page.keyboard.press('Escape');
  await page.locator('#settings-window').waitFor({state:'hidden'});
 }
 const fail=await fresh();await failedWrite(fail);
 let requested=0;await fail.route('**/'+chunk,async route=>{requested++;if(requested===1)await route.abort('failed');else await route.continue();});await fail.evaluate(()=>window.exitDouble.close('failed-write'));
 await fail.locator('.exit-actions button').filter({hasText:'Retry Saving'}).waitFor({timeout:8000}).catch(async cause=>{
  const state=await fail.evaluate(()=>({exit:document.querySelector('.exit-panel')?.innerText, dialogs:[...document.querySelectorAll('dialog[open]')].map(dialog=>dialog.innerText), calls:window.exitDouble.calls.slice(-8)}));
  throw new Error(JSON.stringify({requested, state}),{cause});
 });assert.equal(await fail.locator('dialog.rw-dialog[open]').count(),0);assert.equal(await fail.evaluate(()=>window.exitDouble.calls.filter(row=>row.command==='finish_close'&&row.args.exit).length),0);
 await fail.locator('.exit-actions button').filter({hasText:'Retry Saving'}).click();await fail.locator('dialog.rw-dialog[open]').waitFor();assert.equal(requested,2);assert.equal(await fail.locator('dialog.rw-dialog[open]').count(),1);assert.equal(await fail.evaluate(()=>window.exitDouble.calls.filter(row=>row.command==='finish_close'&&row.args.exit).length),0);
 await fail.locator('dialog.rw-dialog[open] button').filter({hasText:'Cancel'}).click();await fail.waitForFunction(()=>window.exitDouble.calls.some(row=>row.command==='finish_close'&&row.args.exit===false));assert.equal(await fail.evaluate(()=>window.exitDouble.calls.filter(row=>row.command==='finish_close'&&row.args.exit).length),0);
 await fail.waitForFunction(()=>document.querySelector('.exit-panel')?.hidden===true);await fail.evaluate(()=>window.exitDouble.settings());await panelOf(fail).waitFor();assert.equal(await panelOf(fail).locator('input[value="dark"]').isChecked(),true);assert.equal(await fail.evaluate(()=>window.exitDouble.calls.filter(row=>row.command==='write_app_settings').length),1);
 record.checks.push({name:'Actual SettingsService failed write + real browser chunk network failure blocks exit, explicit original-context retry shows unchanged real UI once, cancel retains dark unsaved preference and never grants quit',requested,calls:await fail.evaluate(()=>window.exitDouble.calls)});await fail.close();
 for(const mode of ['dispose','new-attempt','other-modal','choice-modal']){
  const page=await fresh();await failedWrite(page);
  let release,seen=0;const held=new Promise(resolve=>{release=resolve;});await page.route('**/'+chunk,async route=>{seen++;await held;await route.continue();});await page.evaluate(()=>{window.exitDouble.close('old');window.exitDouble.close('old');});const deadline=Date.now()+10000;while(!seen&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,10));assert.equal(seen,1);
  if(mode==='dispose')await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
  if(mode==='new-attempt'){await page.evaluate(()=>window.exitDouble.close('new'));await page.locator('.exit-actions button').filter({hasText:'Retry Saving'}).click();}
  if(mode==='other-modal')await page.evaluate(()=>{const dialog=document.createElement('dialog');dialog.id='other';document.body.append(dialog);dialog.showModal();});
  release();if(mode==='choice-modal'){await page.locator('dialog.rw-dialog[open]').waitFor();await page.evaluate(()=>{const dialog=document.createElement('dialog');dialog.id='late-other';document.body.append(dialog);dialog.showModal();document.querySelectorAll('dialog.rw-dialog[open] button')[1].click();});await page.locator('.exit-actions button').filter({hasText:'Retry Saving'}).waitFor();assert.equal(await page.evaluate(()=>window.exitDouble.calls.filter(row=>row.command==='finish_close'&&row.args.exit===true).length),0);}
  else if(mode==='new-attempt'){await page.locator('dialog.rw-dialog[open]').waitFor();assert.equal(await page.locator('dialog.rw-dialog[open]').count(),1);assert.equal(await page.evaluate(()=>window.exitDouble.calls.filter(row=>row.command==='finish_close'&&row.args.requestId==='old').length),0);await page.locator('dialog.rw-dialog[open] button').filter({hasText:'Cancel'}).click();}
  else{await page.waitForTimeout(150);assert.equal(await page.locator('dialog.rw-dialog[open]').count(),0);assert.equal(await page.evaluate(()=>window.exitDouble.calls.filter(row=>row.command==='finish_close'&&row.args.exit===true).length),0);}
  record.checks.push({name:`Actual pending network chunk + ${mode} invalidates old request; duplicate same-context close has one request/modal and no stale quit`,seen,calls:await page.evaluate(()=>window.exitDouble.calls)});await page.close();
 }
 assert.deepEqual(record.pageErrors,[]);record.status='passed';
}catch(cause){record.status='failed';record.error=String(cause.stack??cause);process.exitCode=1;}finally{await browser.close();await writeFile(path.join(out,'result.json'),JSON.stringify({scope:'Exact production dist/main/controller/settings/UI with native IPC double and actual browser ESM network; no native/ordinary performance claim',graphSha256:hash(graphBytes),offlineSha256:hash(await readFile(path.join(dist,'offline-assets.json'))),chunk,results},null,2)+'\n');}}
}finally{await new Promise(resolve=>server.close(resolve));}
console.log(JSON.stringify({out,results:results.map(row=>({engine:row.engine,status:row.status,checks:row.checks.length,error:row.error}))}));
