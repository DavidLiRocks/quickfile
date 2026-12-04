import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const json=async file=>JSON.parse(await readFile(file,'utf8'));
const manifest=await json('src/domain/file-types.json');
const config=await json('src-tauri/tauri.conf.json');
const capability=await json('src-tauri/capabilities/main.json');
const acl=await json('src-tauri/gen/schemas/acl-manifests.json');
const compiledCapabilities=await json('src-tauri/gen/schemas/capabilities.json');
const productCommands=[
  'begin_document_read','read_document_bytes','end_document_read','pick_documents','claim_drop_batch',
  'reselect_document','release_document','resolve_resource','read_resource_bytes','restore_session','save_session',
  'finish_close','restore_window_size','register_link','issue_link_gesture','resolve_document_link','open_external_link',
  'begin_text_read','retain_text_baseline','release_text_baseline','transfer_text_baseline','open_document_resources',
  'close_document_resources','begin_document_save','write_document_save_chunk','commit_document_save','abort_document_save',
  'get_document_save_result','list_pending_open_events','ack_open_event','set_reader_fullscreen','get_reader_fullscreen_state',
];
const expected=productCommands.map(command=>`allow-${command.replaceAll('_','-')}`).concat(['core:event:allow-listen','core:event:allow-unlisten']).sort();
assert.deepEqual([...capability.permissions].sort(),expected);
assert.deepEqual(capability.webviews,['main']);assert.equal(capability.remote,undefined);
assert.deepEqual(config.app.security.capabilities,['main']);assert.ok(!config.app.withGlobalTauri);
assert.equal(config.build.frontendDist,'../dist');
const appPermissions=acl['__app-acl__'].permissions;
for(const command of productCommands)assert.deepEqual(appPermissions[`allow-${command.replaceAll('_','-')}`].commands.allow,[command]);
const serialized=JSON.stringify({acl,compiledCapabilities});
for(const forbidden of ['native_test_','native-test-','preflight_samples','preflight-samples','wdio-webdriver'])assert.ok(!serialized.includes(forbidden),forbidden);
const associations=(await json('src-tauri/tauri.macos.conf.json')).bundle.fileAssociations;
const allExtensions=associations.flatMap(entry=>entry.ext);
assert.equal(allExtensions.length,new Set(allExtensions).size);
assert.deepEqual(allExtensions.slice().sort(),manifest.flatMap(entry=>entry.extensions).concat(['gitignore','env']).sort());
for(const entry of associations) {
  assert.equal(entry.rank,'Alternate');
  assert.equal(entry.role,entry.ext.includes('pdf')?'Viewer':'Editor');
  assert.ok(!entry.ext.includes('*') && !entry.ext.includes(''));
  assert.ok(!entry.contentTypes?.includes('public.data'));
}
assert.deepEqual(manifest.flatMap(entry=>entry.names).sort(),['README','LICENSE','.gitignore','.env'].sort());
const files=['src/domain/file-types.json','src-tauri/src/main.rs','src-tauri/src/native02.rs','src-tauri/src/fullscreen.rs','src-tauri/src/open_events.rs','src-tauri/src/broker.rs','src-tauri/src/registry.rs','src-tauri/src/text_read.rs','src-tauri/src/save.rs','src-tauri/Cargo.toml','src-tauri/Cargo.lock','src-tauri/build.rs','src-tauri/capabilities/main.json','src-tauri/tauri.conf.json','tests/native-02/product_ownership.rs','tests/native-02/product-runtime.mjs','tests/native-02/product-web/probe.mjs'];
files.push('src-tauri/tauri.macos.conf.json');
const fingerprints={};for(const file of files)fingerprints[file]=createHash('sha256').update(await readFile(file)).digest('hex');
const result={status:'passed',checkedAt:new Date().toISOString(),productCommands:productCommands.length,mainPermissions:expected.length,extensionTags:allExtensions.length,exactSpecialNames:manifest.flatMap(entry=>entry.names),specialNameAssociationLimit:'LaunchServices extension tags offer .gitignore/.env; no exact basename association key for README/LICENSE. Finder manual verification remains unverified.',checks:['default generated ACL has all product commands and no test/driver descriptors','only local main has explicit command plus listen/unlisten permissions','production config retains dist and disables global Tauri','manifest extensions and association roles match'],fingerprints};
await writeFile('tests/native-02/product-evidence/product-contracts.json',JSON.stringify(result,null,2));
console.log(JSON.stringify(result,null,2));
