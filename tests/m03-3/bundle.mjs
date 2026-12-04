import { mkdir, cp, readFile, writeFile, readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { nativePDFLabels } from '../../scripts/quicklook-labels.mjs';
const prior=JSON.parse(await readFile(process.argv[2])), temporary=prior.temporary, source=path.join(temporary,'source');
const app=path.join(temporary,'bundle-check/QuickFile.app'), contents=path.join(app,'Contents/PlugIns/QuickFileQuickLook.appex/Contents'), assets=path.join(contents,'Resources/Assets');
const commands=[], sha=value=>createHash('sha256').update(value).digest('hex');
function run(command,args,input){const result=spawnSync(command,args,{encoding:'utf8',input});commands.push({command:[command,...args],exitCode:result.status,stdout:result.stdout,stderr:result.stderr});if(result.status!==0)throw Error(result.stderr);return result.stdout;}
let failure, observed;
try{
 await mkdir(assets,{recursive:true});await mkdir(path.join(contents,'MacOS'),{recursive:true});
 for(const file of ['preview.js','preview.css','index.html','runtime'])await cp(path.join(temporary,'built',file),path.join(assets,file),{recursive:true});
 await cp(path.join(temporary,'QuickFileQuickLook'),path.join(contents,'MacOS/QuickFileQuickLook'));
 const version=JSON.parse(await readFile(path.join(source,'package.json'))).version;
 const info=JSON.parse(run('/usr/bin/plutil',['-convert','json','-o','-',path.join(source,'quicklook/Info.plist')]));
 info.CFBundleShortVersionString=version;info.CFBundleVersion=version;await writeFile(path.join(contents,'Info.plist'),JSON.stringify(info));run('/usr/bin/plutil',['-convert','xml1',path.join(contents,'Info.plist')]);
 await writeFile(path.join(app,'Contents/Info.plist'),JSON.stringify({CFBundleVersion:version}));run('/usr/bin/plutil',['-convert','xml1',path.join(app,'Contents/Info.plist')]);
 const notices=await readFile('public/third-party-notices.json');await writeFile(path.join(contents,'Resources/third-party-notices.json'),notices);
 await cp(path.join(source,'src-tauri/icons/icon.icns'),path.join(contents,'Resources/QuickFile.icns'));
 await writeFile(path.join(contents,'Resources/pdf-labels.json'),JSON.stringify(await nativePDFLabels(source))+'\n');
 const files=[];async function walk(dir){for(const entry of (await readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){const file=path.join(dir,entry.name);if(entry.isDirectory())await walk(file);else{const bytes=await readFile(file);files.push({path:path.relative(assets,file),bytes:bytes.length,sha256:sha(bytes)});}}}await walk(assets);
 await writeFile(path.join(contents,'Resources/assets-manifest.json'),JSON.stringify({schemaVersion:1,files},null,2)+'\n');
 run('/usr/bin/codesign',['--force','--sign','-','--options','runtime','--entitlements',path.join(source,'quicklook/QuickLook.entitlements'),path.dirname(contents)]);
 run('/usr/bin/codesign',['--verify','--strict','--verbose=2',path.dirname(contents)]);
 const {inspectQuickLook}=await import(pathToFileURL(path.join(source,'scripts/quicklook-bundle.mjs')).href);
 observed=await inspectQuickLook(app,version);
}catch(error){failure=String(error);}
const result={status:failure?'failed':'passed',failure,app,observed,commands,sourceFingerprint:prior.sourceFingerprint,buildFingerprint:prior.buildFingerprint,testSha256:sha(await readFile('tests/m03-3/bundle.mjs')),scope:'isolated assembled/ad-hoc signed extension using same compiled Swift and exact built assets; no installation or provider registration'};
await writeFile(path.join(temporary,'bundle.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result,null,2));if(failure)process.exitCode=1;
