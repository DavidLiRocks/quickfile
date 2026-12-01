import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, mkdir, readFile, writeFile, copyFile, realpath} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {build} from 'esbuild';
import {createHash} from 'node:crypto';
const root=path.resolve(import.meta.dirname,'../..');
const temporary=await mkdtemp(path.join(os.tmpdir(),'fast-file-product-runtime-'));
const frontend=path.join(temporary,'web');
const target=process.env.FAST_FILE_PRODUCT_TARGET ?? '/tmp/fast-file-native02-target';
const evidence=path.join(root,'tests/native-02/product-evidence');
const appName='Fast File Product Probe';
const built=path.join(target,'debug/bundle/macos',`${appName}.app`);
const installed=path.join(temporary,`${appName}.app`);
const env={...process.env,CARGO_TARGET_DIR:target,PATH:`${os.homedir()}/.cargo/bin:${process.env.PATH}`};
await mkdir(frontend,{recursive:true});await mkdir(evidence,{recursive:true});
await copyFile(path.join(root,'tests/native-02/product-web/index.html'),path.join(frontend,'index.html'));
await build({entryPoints:[path.join(root,'tests/native-02/product-web/probe.mjs')],bundle:true,outfile:path.join(frontend,'probe.js'),format:'iife',platform:'browser'});
await build({entryPoints:[path.join(root,'tests/native-02/product-web/child.mjs')],bundle:true,outfile:path.join(frontend,'child.js'),format:'iife',platform:'browser'});
const config=path.join(temporary,'product-probe.conf.json');
await writeFile(config,JSON.stringify({productName:appName,identifier:'dev.fast-file.product-probe',build:{beforeBuildCommand:'',frontendDist:frontend},bundle:{targets:['app']}}));
const logs=[];
async function command(cmd,args,{record=false,timeout}={}) {
  return new Promise((resolve,reject)=>{
    const child=spawn(cmd,args,{cwd:root,env,timeout,stdio:['ignore','pipe','pipe']});let stdout='',stderr='';
    child.stdout.on('data',value=>stdout+=value);child.stderr.on('data',value=>stderr+=value);
    child.on('error',reject);child.on('exit',code=>{if(record)logs.push({cmd,args,code,stdout,stderr});if(code===0)resolve(stdout);else reject(new Error(`${cmd}: ${code} ${stderr}`));});
  });
}
async function poll(action,timeout=45000) {const start=Date.now();let cause;while(Date.now()-start<timeout){try{const value=await action();if(value)return value;}catch(error){cause=error;}await new Promise(resolve=>setTimeout(resolve,100));}throw new Error(`Poll timed out: ${cause??''}`);}
const result={temporary,target,features:'default only; no native-02/native-test',runtimeFrontend:'isolated IPC probe using unchanged default main capability and handler',unverified:['physical IME','Finder manual association','physical menu/keyboard','final product UI integration','final release performance'],startedAt:new Date().toISOString()};
let pid;
try {
  await command(path.join(root,'node_modules/.bin/tauri'),['build','--debug','--bundles','app','--config',config],{record:true});
  await command('/usr/bin/ditto',[built,installed]);
  const executable=await realpath(path.join(installed,'Contents/MacOS/fast-file'));
  result.executableSha256=createHash('sha256').update(await readFile(executable)).digest('hex');
  const plist=JSON.parse(await command('/usr/bin/plutil',['-convert','json','-o','-',path.join(installed,'Contents/Info.plist')]));
  result.associations=plist.CFBundleDocumentTypes;
  const manifest=JSON.parse(await readFile(path.join(root,'src/domain/file-types.json'),'utf8'));
  const extensions=new Set(result.associations.flatMap(item=>item.CFBundleTypeExtensions??[]));
  for(const entry of manifest)for(const extension of entry.extensions)assert.ok(extensions.has(extension),extension);
  for(const extension of ['gitignore','env'])assert.ok(extensions.has(extension));
  for(const type of result.associations)assert.equal(type.LSHandlerRank,'Alternate');
  result.associationPlistPassed=true;
  const source=path.join(temporary,'source.md'),reportPath=path.join(temporary,'report.json');
  await writeFile(source,'\ufefforiginal\r\n');await writeFile(reportPath,'{}');
  await writeFile(path.join(temporary,'image.png'),Buffer.from('89504e470d0a1a0a01020304','hex'));
  const driverPort=4497;
  await writeFile(path.join(evidence,'product-runtime-stderr.log'),'');
  await command('/usr/bin/open',['-n','--env',`TAURI_WEBDRIVER_PORT=${driverPort}`,'--stderr',path.join(evidence,'product-runtime-stderr.log'),'-a',installed,source,reportPath]);
  const processes=await poll(async()=>{
    const snapshot=await command('/bin/ps',['-axo','pid=,command=']);
    const matches=snapshot.split('\n').map(line=>line.trim().match(/^(\d+)\s+(.*)$/)).filter(match=>match && match[2]===executable);
    return matches.length?matches:null;
  });
  assert.equal(processes.length,1);pid=Number(processes[0][1]);
  async function phase(stage) {return poll(async()=>{const value=JSON.parse(await readFile(reportPath,'utf8'));if(value.stage==='failed')throw new Error(JSON.stringify(value));return value.stage===stage?value:null;});}
  await phase('ready-for-register');
  await command('/usr/bin/open',['-a',installed,source]);
  await phase('ready-after-commit');
  await command('/usr/bin/open',['-a',installed,source]);
  result.runtime=await phase('passed');
  assert.deepEqual(await readFile(source),Buffer.from('\ufeffruntime final\r\n\tline\rlast'));
  let driverListening=false;
  try {await fetch(`http://127.0.0.1:${driverPort}/status`,{signal:AbortSignal.timeout(1500)});driverListening=true;} catch { /* A default build must have no WebDriver listener. */ }
  assert.equal(driverListening,false);result.noWebDriverListener=true;
  try {
    try {await command('/usr/bin/osascript',['-e',`tell application "${installed}" to quit`],{timeout:10000});}
    catch(error) {result.quitAppleEvent=String(error);}
    result.runtime=await phase('close-cancelled');result.closeGateRuntime='passed';
    try {await command('/usr/bin/osascript',['-e',`tell application "${installed}" to quit`],{timeout:10000});}
    catch(error) {result.secondQuitAppleEvent=String(error);}
    result.runtime=await phase('exit-approved');
    await poll(()=>{try{process.kill(pid,0);return false;}catch{return true;}},10000);
    result.finishCloseExitRuntime='passed';pid=undefined;
  } catch(error) {result.closeGateRuntime=`unverified: ${error}`;}
  result.status='passed';
} catch(error) {result.status='failed';result.error=String(error);process.exitCode=1;}
finally {
  if(pid)try{process.kill(pid,'SIGTERM');}catch{ /* Only the isolated owned process is terminated. */ }
  await writeFile(path.join(evidence,'product-runtime-build.json'),JSON.stringify(logs,null,2));
  await writeFile(path.join(evidence,'product-runtime.json'),JSON.stringify(result,null,2));
  console.log(JSON.stringify(result,null,2));
}
