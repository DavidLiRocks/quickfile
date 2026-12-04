import {spawn} from 'node:child_process';import {readFile,writeFile,mkdir,realpath} from 'node:fs/promises';import path from 'node:path';
const file=process.argv[2];if(!file)throw Error('profile-empty.mjs EARLY_RELEASE_PROBE_RESULT');const input=JSON.parse(await readFile(file,'utf8'));
const app=path.join(input.temporary,'QuickFile M03-5 Release Probe.app'),exe=await realpath(path.join(app,'Contents/MacOS/quickfile'));
if(!input.identifier?.startsWith('dev.quickfile.m03-5-release.'))throw Error('Only own isolated app');
const out=path.resolve('docs/0.3/implementation/m03-5-attachments',new Date().toISOString().replaceAll(/[:.]/g,'-')+'-empty-profile');await mkdir(out,{recursive:true});
const logs=[];async function run(binary,args){return new Promise(resolve=>{const child=spawn(binary,args,{stdio:['ignore','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',x=>{stdout+=x});child.stderr.on('data',x=>{stderr+=x});child.on('error',error=>{stderr+=error.message});child.on('close',code=>{const result={binary,args,code,stdout,stderr};logs.push(result);resolve(result)});});}
let pid;
try{await run('/usr/bin/open',['-n','-a',app]);for(let attempt=0;attempt<100;attempt++){const table=(await run('/bin/ps',['-axo','pid=,comm='])).stdout;pid=Number(table.split('\n').map(line=>line.trim().match(/^(\d+)\s+(.+)$/)).find(row=>row?.[2]===exe)?.[1]);if(pid)break;await new Promise(resolve=>setTimeout(resolve,100));}
 if(!pid)throw Error('Owned app PID unavailable');await new Promise(resolve=>setTimeout(resolve,6000));
 await run('/usr/bin/vmmap',['-summary',String(pid)]);await run('/usr/bin/footprint',['-p',String(pid)]);await run('/usr/sbin/lsof',['-nP','-p',String(pid)]);
}finally{if(pid&&(await run('/bin/ps',['-p',String(pid),'-o','comm='])).stdout.trim()===exe)process.kill(pid,'SIGTERM');await writeFile(path.join(out,'logs.json'),JSON.stringify(logs,null,2)+'\n',{flag:'wx'});console.log(out);}
