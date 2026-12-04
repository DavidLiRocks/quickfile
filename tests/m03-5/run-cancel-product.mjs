import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,readFile,writeFile,realpath} from 'node:fs/promises';
import path from 'node:path';import {tmpdir, homedir } from 'node:os';import {sha256} from './evidence.mjs';
const root=path.resolve(import.meta.dirname,'../..'),temporary=await mkdtemp(path.join(tmpdir(),'quickfile-m03-5-cancel-'));
const target='/private/tmp/quickfile-m03-5-cancel-target',frontend=path.join(temporary,'dist'),appName='QuickFile M03-5 Cancel Probe';
const evidence=path.join(root,'docs/0.3/implementation/m03-5-attachments',`${new Date().toISOString().replaceAll(/[:.]/g,'-')}-cancel-product`);await mkdir(evidence,{recursive:true});
const env={...process.env,PATH:`${path.join(homedir(), '.cargo', 'bin')}${path.delimiter}${process.env.PATH ?? ''}`,CARGO_TARGET_DIR:target,QF_M03_5_CACHE:path.join(temporary,'vite-cache')};const logs=[];
async function command(binary,args,{record=true,timeout}={}){return new Promise((resolve,reject)=>{const startedAt=new Date().toISOString(),child=spawn(binary,args,{cwd:root,env,timeout,stdio:['ignore','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',data=>{stdout+=data;});child.stderr.on('data',data=>{stderr+=data;});child.on('error',reject);child.on('close',code=>{if(record)logs.push({command:[binary,...args],startedAt,finishedAt:new Date().toISOString(),code,stdout,stderr});if(code===0)resolve(stdout);else reject(Error(`${binary} exit=${code}: ${stderr.slice(-8000)}`));});});}
async function until(read,timeout=90000){const start=Date.now();let last;while(Date.now()-start<timeout){try{const result=await read();if(result)return result;}catch(error){if(error.productFailed)throw error;last=error;}await new Promise(resolve=>setTimeout(resolve,100));}throw Error(`Native product timeout: ${last??'no response'}`);}
const bundleId=`dev.quickfile.m03-5-cancel.p${Date.now()}`,installed=path.join(temporary,`${appName}.app`),report=path.join(temporary,'probe-result.json');
let pid,executable;
const result={layer:'isolated-installed-debug-WK-and-actual-production-bulk-path',startedAt:new Date().toISOString(),temporary,evidence,bundleId,status:'running',unverified:['Final release/install candidate, exact 1000 mixed standard fixture performance and all P95/RSS','Physical picker/drop/IME; UI cancel here uses actual component programmatic click','All 66AC, long stress, 30min, signatures/distribution trust']};
console.log(JSON.stringify({temporary,evidence}));
try{
  await command(path.join(root,'node_modules/.bin/vite'),['build','--config','tests/m03-5/cancel-web/vite.config.ts','--outDir',frontend]);
  const config=path.join(temporary,'tauri.conf.json');await writeFile(config,JSON.stringify({productName:appName,identifier:bundleId,build:{beforeBuildCommand:'',frontendDist:frontend},bundle:{targets:['app']}}));
  await command(path.join(root,'node_modules/.bin/tauri'),['build','--debug','--bundles','app','--config',config]);
  await command('/usr/bin/ditto',[path.join(target,'debug/bundle/macos',`${appName}.app`),installed]);
  executable=await realpath(path.join(installed,'Contents/MacOS/quickfile'));result.executableSha256=sha256(await readFile(executable));
  await command('/usr/bin/codesign',['--verify','--deep','--strict',installed]);
  const paths=[];await writeFile(report,'{}');
  for(let index=0;index<1000;index++){const file=path.join(temporary,`sample-${String(index).padStart(4,'0')}.md`);await writeFile(file,`# Bulk source ${index}\n\nActual temporary Markdown input.\n`);paths.push(file);}
  const cold=[report,...paths];await writeFile(path.join(evidence,'fixture-manifest.json'),JSON.stringify(await Promise.all(cold.map(async file=>({path:file,sha256:sha256(await readFile(file)),bytes:(await readFile(file)).length})))),{flag:'wx'});
  await command('/usr/bin/open',['-n','--stderr',path.join(evidence,'stderr.log'),'-a',installed,...cold]);
  pid=await until(async()=>{const table=await command('/bin/ps',['-axo','pid=,comm='],{record:false});return Number(table.split('\n').map(line=>line.trim().match(/^(\d+)\s+(.+)$/)).find(row=>row?.[2]===executable)?.[1])||false;});
  async function phase(stage){return until(async()=>{const data=JSON.parse(await readFile(report,'utf8'));if(data.stage==='failed'){const error=Error(JSON.stringify(data));error.productFailed=true;throw error;}return(data.stage===stage||data.timeline?.some(item=>item.stage===stage))&&data;});}
  result.runtime=await phase('cancel-passed');await writeFile(path.join(evidence,'runtime.json'),JSON.stringify(result.runtime,null,2)+'\n',{flag:'wx'});
  const session=JSON.parse(await readFile(path.join((await import('node:os')).homedir(),'Library/Application Support',bundleId,'session-v2.json'),'utf8'));if(session.documents.length!==256||!session.activeDocumentId)throw Error('Actual native session did not persist legal256');result.persistedSession={documents:session.documents.length,activeDocumentId:session.activeDocumentId};
  if((await command('/bin/ps',['-p',String(pid),'-o','comm='],{record:false})).trim()!==executable)throw Error('Owned app identity changed');
  process.kill(pid,'SIGTERM');
  await until(async()=>!(await command('/bin/ps',['-axo','pid=,comm='],{record:false})).split('\n').some(line=>line.trim().match(/^(\d+)\s+(.+)$/)?.[2]===executable));
  pid=undefined;await command('/usr/bin/open',['-n','--stderr',path.join(evidence,'restart-stderr.log'),'-a',installed]);
  pid=await until(async()=>{const table=await command('/bin/ps',['-axo','pid=,comm='],{record:false});return Number(table.split('\n').map(line=>line.trim().match(/^(\d+)\s+(.+)$/)).find(row=>row?.[2]===executable)?.[1])||false;});
  result.sessionRuntime=await phase('session-passed');await writeFile(path.join(evidence,'session-runtime.json'),JSON.stringify(result.sessionRuntime,null,2)+'\n',{flag:'wx'});result.status='passed';
}catch(error){result.status='failed';result.error=String(error);process.exitCode=1;try{result.lastRuntime=JSON.parse(await readFile(report,'utf8'));}catch{/* Native bootstrap may not yet have report ownership. */}}
finally{
  if(pid&&executable)try{if((await command('/bin/ps',['-p',String(pid),'-o','comm='],{record:false})).trim()===executable)process.kill(pid,'SIGTERM');}catch{/* Only this exact temporary process is eligible for termination. */}
  await writeFile(path.join(evidence,'commands.json'),JSON.stringify(logs,null,2)+'\n',{flag:'wx'});await writeFile(path.join(evidence,'result.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({evidence,status:result.status,error:result.error}));
}
