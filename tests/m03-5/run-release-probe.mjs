import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,cp,readFile,writeFile,realpath,chmod,stat,readdir} from 'node:fs/promises';
import path from 'node:path';import {tmpdir, homedir } from 'node:os';import {createHash} from 'node:crypto';
const control=process.argv.includes('--platform-control');
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
const root=path.resolve(import.meta.dirname,'../..'),temporary=await realpath(await mkdtemp(path.join(tmpdir(),'quickfile-m03-5-release-probe-')));
const evidence=path.join(root,'docs/0.3/implementation/m03-5-attachments',new Date().toISOString().replaceAll(/[:.]/g,'-')+'-release-probe');await mkdir(evidence,{recursive:true});
const target='/private/tmp/quickfile-m03-5-release-target',frontend=path.join(temporary,'dist'),appName='QuickFile M03-5 Release Probe',identifier=`dev.quickfile.m03-5-release.p${Date.now()}`;
const env={...process.env,PATH:`${path.join(homedir(), '.cargo', 'bin')}${path.delimiter}${process.env.PATH ?? ''}`,CARGO_TARGET_DIR:target};const logs=[];
async function command(binary,args,{record=true}={}){return new Promise((resolve,reject)=>{const child=spawn(binary,args,{cwd:root,env,stdio:['ignore','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',x=>{stdout+=x});child.stderr.on('data',x=>{stderr+=x});child.on('error',reject);child.on('close',code=>{if(record)logs.push({binary,args,code,stdout,stderr});if(code===0)resolve(stdout);else reject(Error(`${binary} exit=${code}: ${stderr.slice(-5000)}`));});});}
async function until(read){const start=Date.now();while(Date.now()-start<60000){const value=await read();if(value)return value;await new Promise(resolve=>setTimeout(resolve,100));}throw Error('release probe timeout');}
const result={status:'running',layer:'isolated-release-early-budget-diagnostic-not-final-candidate',temporary,evidence,identifier,startedAt:new Date().toISOString(),differences:['unique bundle identifier/product name selects dedicated app data and prevents touching real session','frontend is an exact archived current dist; source may continue changing before final freeze','same release profile/default native features; no native-test or input driver','final candidate P95/RSS/AC66/long-stability pending']};let pid,executable;
console.log(JSON.stringify({temporary,evidence}));
try{
 if(control){await command(path.join(root,'node_modules/.bin/vite'),['build','--config','tests/m03-5/empty-control/vite.config.ts','--outDir',frontend]);result.layer='controlled-platform-WK-release-no-reader-not-acceptance';result.differences.push('minimal static control frontend omits all reader/editor/catalogs/assets; product performance cannot be inferred');}
 else {await command(process.execPath,['scripts/offline-assets.mjs','--verify']);await cp(path.join(root,'dist'),frontend,{recursive:true});result.frontendOfflineManifestSha256=sha256(await readFile(path.join(frontend,'offline-assets.json')));}
 const config=path.join(temporary,'tauri.conf.json');await writeFile(config,JSON.stringify({productName:appName,identifier,build:{beforeBuildCommand:'',frontendDist:frontend},bundle:{targets:['app','dmg']}}));
 await command(path.join(root,'node_modules/.bin/tauri'),['build','--bundles','app,dmg','--config',config]);
 const installed=path.join(temporary,appName+'.app');result.installedApp=installed;result.buildMode='release';await command('/usr/bin/ditto',[path.join(target,'release/bundle/macos',appName+'.app'),installed]);
 executable=await realpath(path.join(installed,'Contents/MacOS/quickfile'));result.executableSha256=sha256(await readFile(executable));result.executableBytes=(await stat(executable)).size;
 await command('/usr/bin/codesign',['--verify','--deep','--strict',installed]);
 const dmgs=(await readdir(path.join(target,'release/bundle/dmg'))).filter(name=>name.startsWith(appName)&&name.endsWith('.dmg'));
 result.installers=await Promise.all(dmgs.map(async name=>{const file=path.join(target,'release/bundle/dmg',name);return{path:file,bytes:(await stat(file)).size,sha256:sha256(await readFile(file))};}));
 const observer=path.join(temporary,'coalition');await command('/usr/bin/clang',['-O2','tests/acceptance/performance/coalition.c','-o',observer]);
 const observeRoot=await realpath(await mkdtemp(path.join(tmpdir(),'quickfile-m03-5-observe-')));await chmod(observeRoot,0o700);result.observeRoot=observeRoot;
 await command('/usr/bin/open',['-n','--stderr',path.join(evidence,'stderr.log'),'-a',installed,'--args','--quickfile-observe-root',observeRoot]);
 pid=await until(async()=>Number((await command('/bin/ps',['-axo','pid=,comm='],{record:false})).split('\n').map(line=>line.trim().match(/^(\d+)\s+(.+)$/)).find(row=>row?.[2]===executable)?.[1])||false);
 result.pid=pid;
 const trace=path.join(observeRoot,`trace-${pid}.jsonl`);await until(async()=>{try{return(await readFile(trace,'utf8')).includes('app-ready');}catch{return false;}});
 const samples=[];const started=Date.now();while(Date.now()-started<10000){samples.push(JSON.parse(await command(observer,[String(pid)],{record:false})));await new Promise(resolve=>setTimeout(resolve,1000));}
 result.emptySamples=samples;result.ownershipVerdict='requires complete member inventory review; no unconditional ownership confirmation';
 result.emptyMedianMiB=samples.map(s=>s.rssBytes/1048576).sort((a,b)=>a-b)[Math.floor(samples.length/2)];result.emptyBudgetMiB=120;result.emptyDiagnosticComparison=result.emptyMedianMiB<=120?'within-budget-numerically-requires-attribution':'over-budget-even-before-attribution-review';
 await writeFile(path.join(evidence,'trace.jsonl'),await readFile(trace),{flag:'wx'});await writeFile(path.join(evidence,'empty-samples.json'),JSON.stringify(samples,null,2)+'\n',{flag:'wx'});
 result.status='completed-diagnostic';
}catch(error){result.status='failed';result.error=String(error);process.exitCode=1;}
finally{if(pid&&executable)try{if((await command('/bin/ps',['-p',String(pid),'-o','comm='],{record:false})).trim()===executable)process.kill(pid,'SIGTERM');}catch{/* Exact owned app only. */}
 await writeFile(path.join(evidence,'commands.json'),JSON.stringify(logs,null,2)+'\n',{flag:'wx'});await writeFile(path.join(evidence,'result.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({evidence,status:result.status,error:result.error,emptyMedianMiB:result.emptyMedianMiB,installers:result.installers}));}
