import { readFile, mkdir, cp, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
const result = JSON.parse(await readFile(process.argv[2]));
const temporary = result.temporary, source = path.join(temporary,'source'), app=path.join(temporary,'QuickFileM033Probe.app'), contents=path.join(app,'Contents');
await mkdir(path.join(contents,'MacOS'),{recursive:true});await mkdir(path.join(contents,'Resources'),{recursive:true});
await cp(path.join(temporary,'built'),path.join(contents,'Resources/Assets'),{recursive:true});
const commands=[];
function run(command,args,options={}) { const row={command:[command,...args],cwd:source};const p=spawnSync(command,args,{cwd:source,encoding:'utf8',...options});Object.assign(row,{exitCode:p.status,stdout:p.stdout,stderr:p.stderr});commands.push(row);return p; }
const compile=run('/usr/bin/xcrun',['swiftc','-parse-as-library','-O','-target','arm64-apple-macosx13.0','-module-name','QuickFileQuickLook','-framework','AppKit','-framework','Quartz','-framework','WebKit','quicklook/PreviewViewController.swift','tests/m03-3/NativeProbe.swift','-o',path.join(contents,'MacOS/QuickFileM033Probe')]);
let failure;
if(compile.status!==0) failure='NATIVE_PROBE_COMPILE';
else {
 await writeFile(path.join(contents,'Info.plist'),`<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>dev.quickfile.tests.m033</string><key>CFBundleExecutable</key><string>QuickFileM033Probe</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/></dict></plist>`);
 run('/usr/bin/codesign',['--force','--sign','-',app]);
 const fixture=path.join(source,'tests/fixtures/preview-regressions/chatkit-direct.md');
 if(createHash('sha256').update(await readFile(fixture)).digest('hex')!=='bdffb8f86841ac847c7b5a0eafcd5b3990c20fdf1589c65f134fcd3b23a50bc0') throw Error('ORIGINAL_CHANGED');
 const launch=run('/usr/bin/open',['-n','-W',app,'--args',fixture,path.join(temporary,'native-observed.json')],{timeout:120000});
 if(launch.status!==0) failure='NATIVE_PROBE_LAUNCH';
}
let observed;try{observed=JSON.parse(await readFile(path.join(temporary,'native-observed.json')));}catch{failure??='NO_OBSERVATION';}
const output={status:failure||observed?.status!=='passed'?'failed':'passed',failure,sourceFingerprint:result.sourceFingerprint,buildFingerprint:result.buildFingerprint,commands,observed,systemQuickLook:'unverified: no installed provider; no app installation or registration attempted'};
await writeFile(path.join(temporary,'native.json'),JSON.stringify(output,null,2)+'\n');console.log(JSON.stringify(output,null,2));if(output.status!=='passed')process.exitCode=1;
