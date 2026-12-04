import fs from 'node:fs/promises';import path from'node:path';import{spawn}from'node:child_process';import{createHash}from'node:crypto';
const record=JSON.parse(await fs.readFile(process.argv[2],'utf8')),source=record.source,temp=record.temp,assets=record.built;
const out=path.resolve(process.env.M034_EVIDENCE_DIR??'docs/0.3/implementation/m03-4-attachments/native-quicklook-attempt-01');await fs.mkdir(out,{recursive:true});
const commands=[],observations=[];const sha=b=>createHash('sha256').update(b).digest('hex');
for(const input of record.inputs)if(sha(await fs.readFile(path.join(source,input.path)))!==input.sha256)throw Error('FROZEN_SOURCE_MUTATED');
for(const asset of record.artifacts)if(sha(await fs.readFile(path.join(assets,asset.path)))!==asset.sha256)throw Error('FROZEN_ASSET_MUTATED');
async function run(command,args,options={}){const row={command:[command,...args],cwd:source,startedAt:new Date().toISOString()};commands.push(row);return new Promise((resolve,reject)=>{const child=spawn(command,args,{cwd:source,...options,stdio:['ignore','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',b=>{stdout+=b;});child.stderr.on('data',b=>{stderr+=b;});child.on('error',reject);child.on('close',exitCode=>{Object.assign(row,{stdout,stderr,exitCode});if(exitCode===0)resolve();else reject(Error(command+' exit '+exitCode));});});}
let failure;
try{
 await run('/usr/bin/xcrun',['swiftc','-parse-as-library','-application-extension','-typecheck','-target','arm64-apple-macosx13.0','-module-name','QuickFileQuickLook','-framework','AppKit','-framework','Quartz','-framework','WebKit','quicklook/PreviewViewController.swift']);
 const fileTest=path.join(temp,'m034-file-tests');await run('/usr/bin/xcrun',['swiftc','-parse-as-library','-O','-target','arm64-apple-macosx13.0','-framework','AppKit','-framework','Quartz','-framework','WebKit','quicklook/PreviewViewController.swift','tests/quicklook/FileTests.swift','-o',fileTest]);await run(fileTest,[]);
 for(const[name,probe,args]of[
  ['OriginalAndEnvironment','tests/m03-3/NativeProbe.swift',[path.join(source,'tests/fixtures/preview-regressions/chatkit-direct.md')]],
  ['ReentrantLifecycle','tests/m03-3/ReentrantLifecycleProbe.swift',[]],
 ]){
  const app=path.join(temp,name+'.app'),contents=path.join(app,'Contents'),binary=path.join(contents,'MacOS',name),result=path.join(temp,name+'-observed.json');await fs.mkdir(path.dirname(binary),{recursive:true});await fs.mkdir(path.join(contents,'Resources'),{recursive:true});await fs.cp(assets,path.join(contents,'Resources/Assets'),{recursive:true});
  await fs.writeFile(path.join(contents,'Info.plist'),`<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>dev.quickfile.tests.m034.${name.toLowerCase()}</string><key>CFBundleExecutable</key><string>${name}</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/></dict></plist>`);
  await run('/usr/bin/xcrun',['swiftc','-parse-as-library','-O','-target','arm64-apple-macosx13.0','-module-name','QuickFileQuickLook','-framework','AppKit','-framework','Quartz','-framework','WebKit','quicklook/PreviewViewController.swift',probe,'-o',binary]);
  await run('/usr/bin/codesign',['--force','--sign','-',app]);
  if(process.env.M034_NATIVE_DIRECT==='1')await run(binary,[...args,result]);else await run('/usr/bin/open',['-n','-W',app,'--args',...args,result]);
  const observed=JSON.parse(await fs.readFile(result,'utf8'));observations.push({name,observed,binarySha256:sha(await fs.readFile(binary))});if(observed.status!=='passed')throw Error(name+' failed');
 }
}catch(error){failure=error.stack??String(error);process.exitCode=1;}
const result={status:failure?'failed':'passed',failure,sourceFingerprint:record.sourceFingerprint,buildFingerprint:record.buildFingerprint,swiftSha256:sha(await fs.readFile(path.join(source,'quicklook/PreviewViewController.swift'))),commands,observations,scope:'same newly built production JS assets and unchanged production Swift, isolated ad-hoc signed standalone WK app; no installed Finder provider, sandbox identity, physical input or performance acceptance'};
await fs.writeFile(path.join(out,'result.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result,null,2));
