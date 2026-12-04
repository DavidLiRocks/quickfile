import { readFile, writeFile, mkdir, cp, mkdtemp } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
const root=process.cwd(), base=path.join(root,'docs/0.3/implementation'), prior=JSON.parse(await readFile(path.join(base,'m03-3-handoff.json')));
const temporary=await mkdtemp(path.join(os.tmpdir(),'quickfile-m03-3-fix-001-')), source=path.join(temporary,'source');
const sha=value=>createHash('sha256').update(value).digest('hex'), commands=[], inputs=[];
const sourceFiles=['quicklook/PreviewViewController.swift','quicklook/Info.plist','quicklook/QuickLook.entitlements','tests/m03-3/ReentrantLifecycleProbe.swift','tests/m03-3/fix-reentrant.mjs','docs/0.3/implementation/review-m03-3-attachments/ReentrantDisappearProbe.swift'];
for(const file of sourceFiles){const target=path.join(source,file);await mkdir(path.dirname(target),{recursive:true});await cp(path.join(root,file),target);inputs.push({path:file,sha256:sha(await readFile(target))});}
const assetsIndex=process.argv.indexOf('--assets-report'), browserCandidate=assetsIndex<0?undefined:JSON.parse(await readFile(process.argv[assetsIndex+1]));
if(browserCandidate && browserCandidate.status!=='passed')throw Error('BROWSER_CANDIDATE_FAILED');
const assetRoot=browserCandidate?.assets??prior.builtArtifacts;
const assetRows=(browserCandidate?.artifacts??JSON.parse(await readFile(path.join(base,'m03-3-attachments/attempt-9.json'))).artifacts).filter(row=>!row.path.startsWith('built/probe/'));
for(const row of assetRows){const file=path.join(assetRoot,row.path.slice('built/'.length));if(sha(await readFile(file))!==row.sha256)throw Error('SEALED_ASSET_CHANGED');}
async function run(command,args,options={}) {
 const row={command:[command,...args],cwd:source,startedAt:new Date().toISOString()};commands.push(row);
 return await new Promise((resolve,reject)=>{
  const child=spawn(command,args,{cwd:source,stdio:['ignore','pipe','pipe'],...options});let stdout='',stderr='';
  child.stdout.on('data',bytes=>{stdout+=bytes;});child.stderr.on('data',bytes=>{stderr+=bytes;});
  child.on('error',reject);child.on('close',exitCode=>{Object.assign(row,{exitCode,stdout,stderr,finishedAt:new Date().toISOString()});resolve(row);});
 });
}
let failure;const observations={};
try{
 const typecheck=await run('/usr/bin/xcrun',['swiftc','-parse-as-library','-application-extension','-typecheck','-target','arm64-apple-macosx13.0','-module-name','QuickFileQuickLook','-framework','AppKit','-framework','Quartz','-framework','WebKit',path.join(source,'quicklook/PreviewViewController.swift')]);
 if(typecheck.exitCode!==0)throw Error('SWIFT_TYPECHECK_FAILED');
 const apps=[];
 for(const [name,probe] of [['ExactReviewer','docs/0.3/implementation/review-m03-3-attachments/ReentrantDisappearProbe.swift'],['Lifecycle','tests/m03-3/ReentrantLifecycleProbe.swift']]){
  const app=path.join(temporary,name+'.app'), contents=path.join(app,'Contents'), assets=path.join(contents,'Resources/Assets');
  await mkdir(path.join(contents,'MacOS'),{recursive:true});await mkdir(assets,{recursive:true});
  for(const file of ['preview.js','preview.css','index.html','runtime'])await cp(path.join(assetRoot,file),path.join(assets,file),{recursive:true});
  const binary=path.join(contents,'MacOS',name), output=path.join(temporary,name+'.json');
  const compiled=await run('/usr/bin/xcrun',['swiftc','-parse-as-library','-O','-target','arm64-apple-macosx13.0','-module-name','QuickFileQuickLook','-framework','AppKit','-framework','Quartz','-framework','WebKit',path.join(source,'quicklook/PreviewViewController.swift'),path.join(source,probe),'-o',binary]);
  if(compiled.exitCode!==0)throw Error('COMPILE_FAILED_'+name);
  await writeFile(path.join(contents,'Info.plist'),`<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>dev.quickfile.tests.fix001.${name}</string><key>CFBundleExecutable</key><string>${name}</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/></dict></plist>`);
  const signed=await run('/usr/bin/codesign',['--force','--sign','-',app]);if(signed.exitCode!==0)throw Error('SIGN_FAILED_'+name);
  apps.push({name,binary,output,assets});
 }
 const results=await Promise.allSettled(apps.map(async item=>{
  const result=await run(item.binary,[item.output]);if(result.exitCode!==0)throw Error('RUN_FAILED_'+item.name);
  const observed=JSON.parse(await readFile(item.output));observations[item.name]=observed;if(observed.status!=='passed')throw Error('PROBE_FAILED_'+item.name);
  if(sha(await readFile(path.join(item.assets,'index.html')))!==assetRows.find(row=>row.path==='built/index.html').sha256)throw Error('TEST_INDEX_NOT_RESTORED');
 }));
 for(const result of results)if(result.status==='rejected')throw result.reason;
 for(const row of inputs)if(sha(await readFile(path.join(source,row.path)))!==row.sha256)throw Error('FROZEN_SOURCE_MUTATED');
}catch(error){failure=String(error);}
const result={schemaVersion:1,status:failure?'failed':'passed',failure,temporary,inputs,sourceFingerprint:sha(JSON.stringify(inputs)),swiftSha256:inputs.find(row=>row.path==='quicklook/PreviewViewController.swift').sha256,baselineSourceFingerprint:prior.sourceFingerprint,baselineBuildFingerprint:prior.buildFingerprint,unchangedBrowserAssets:assetRows,browserCandidateSourceFingerprint:browserCandidate?.sourceFingerprint,browserCandidateBuildFingerprint:browserCandidate?.buildFingerprint,commands,observations,scope:'Swift lifecycle repair; sealed production web assets identified by SHA (optional boundary-fix candidate); exact reviewer probe plus production WK lifecycle regression; no Finder/provider/installation/sandbox claim'};
const reportIndex=process.argv.indexOf('--report'), report=reportIndex<0?path.join(temporary,'result.json'):path.resolve(process.argv[reportIndex+1]);await writeFile(report,JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result,null,2));if(failure)process.exitCode=1;
