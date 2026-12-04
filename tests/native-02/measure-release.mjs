// Two native release shells with identical test HTML assets; no editor/formatter payloads.
import {spawn} from 'node:child_process';
import {stat, readFile, readdir, mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
const root=path.resolve(import.meta.dirname,'../..');
const target=process.env.QUICKFILE_NATIVE02_TARGET??path.join(os.tmpdir(),'quickfile-native02-target');
const out=path.join(root,'test-results/native-02');await mkdir(out,{recursive:true});
const env={...process.env,CARGO_TARGET_DIR:target,PATH:`${os.homedir()}/.cargo/bin:${process.env.PATH}`};
async function run(cmd,args){await new Promise((resolve,reject)=>{const child=spawn(cmd,args,{cwd:root,env,stdio:'inherit'});child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(new Error(`${cmd} exited ${code}`)));});}
async function total(folder){let bytes=0;for(const entry of await readdir(folder,{withFileTypes:true})){const name=path.join(folder,entry.name);bytes+=entry.isDirectory()?await total(name):(await stat(name)).size;}return bytes;}
const variants=[{name:'baseline',product:'QuickFile Native 02 Baseline',config:'src-tauri/tauri.native-02-baseline.conf.json',features:[]},{name:'native02',product:'QuickFile Native 02',config:'src-tauri/tauri.native-02-release.conf.json',features:['native-02']}];
const results=[];
for(const variant of variants){
 await run(path.join(root,'node_modules/.bin/tauri'),['build','--bundles','app','--config',variant.config,...(variant.features.length?['--features',variant.features.join(',')]:[])]);
 const app=path.join(target,'release/bundle/macos',`${variant.product}.app`);
 const executable=path.join(app,'Contents/MacOS/quickfile');
 const zip=path.join(out,`${variant.name}-native-release.zip`);
 await run('/usr/bin/ditto',['-c','-k','--keepParent',app,zip]);
 results.push({...variant,app,binaryBytes:(await stat(executable)).size,appBytes:await total(app),zipBytes:(await stat(zip)).size,binarySha256:createHash('sha256').update(await readFile(executable)).digest('hex'),zipSha256:createHash('sha256').update(await readFile(zip)).digest('hex')});
}
await writeFile(path.join(out,'release-measure.json'),JSON.stringify({date:new Date().toISOString(),platform:os.platform(),arch:os.arch(),results,delta:{binaryBytes:results[1].binaryBytes-results[0].binaryBytes,appBytes:results[1].appBytes-results[0].appBytes,zipBytes:results[1].zipBytes-results[0].zipBytes},scope:'Native shell with identical preflight HTML only, native-test disabled. ZIP is not the final DMG; editor/language payloads absent; final 25 MiB budget unverified.'},null,2));
console.log(JSON.stringify(results,null,2));
