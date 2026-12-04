import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from './evidence.mjs';
const root=fileURLToPath(new URL('../../',import.meta.url));
const withBudget=process.argv.includes('--with-budget');
const argument=process.argv.slice(2).find(value=>value!=='--with-budget');
const snapshot=path.resolve(root,argument??'docs/0.3/implementation/m03-5-attachments/2026-12-02T08-15-42-329Z-bulk-native');
const manifest=JSON.parse(await readFile(path.join(snapshot,'snapshot.json'),'utf8'));
const temp=await mkdtemp(path.join(tmpdir(),'quickfile-m03-5-fd-child-'));
const out=path.join(root,'docs/0.3/implementation/m03-5-attachments',`${new Date().toISOString().replaceAll(/[:.]/g,'-')}-fd256`);
await mkdir(out,{recursive:true});const commands=[];
const target=path.join(tmpdir(),'quickfile-m03-5-native-target');
const save=(name,value)=>writeFile(path.join(out,name),JSON.stringify(value,null,2)+'\n',{flag:'wx'});
const limits=()=>{const result=spawnSync('launchctl',['limit','maxfiles'],{encoding:'utf8'});return {command:['launchctl','limit','maxfiles'],code:result.status,stdout:result.stdout,stderr:result.stderr};};
async function run(executable,args,label) {
  const start=new Date().toISOString();let stdout='',stderr='';
  const child=spawn(executable,args,{cwd:temp,env:{...process.env,...(withBudget?{QF_M03_FD_INITIALIZE:'1'}:{}),RUSTUP_TOOLCHAIN:'1.100.1',CARGO_TARGET_DIR:target,PATH:`${path.join(homedir(), '.cargo', 'bin')}${path.delimiter}${process.env.PATH ?? ''}`},stdio:['ignore','pipe','pipe']});
  child.stdout.on('data',data=>{stdout+=data;});child.stderr.on('data',data=>{stderr+=data;});child.on('error',error=>{stderr+=error.message;});
  const code=await new Promise(resolve=>child.on('close',resolve));
  await writeFile(path.join(out,`${label}.stdout.jsonl`),stdout,{flag:'wx'});await writeFile(path.join(out,`${label}.stderr.txt`),stderr,{flag:'wx'});
  commands.push({command:[executable,...args],cwd:temp,pid:child.pid,start,finish:new Date().toISOString(),code,stdout:`${label}.stdout.jsonl`,stderr:`${label}.stderr.txt`});
  assert.equal(code,0,`${label} tool execution failed; raw logs retained`);return stdout;
}
try {
  await save('global-limit-before.json',limits());
  const sources=new Map();const paths=manifest.inputs.map(input=>input.path);paths.push('src-tauri/src/fd_budget.rs');
  for(const file of paths) {
    const bytes=await readFile(withBudget || file.endsWith('/fd_budget.rs')?path.join(root,file):path.join(snapshot,'source-snapshot',file));
    if(!withBudget && !file.endsWith('/fd_budget.rs')) {const expected=manifest.inputs.find(input=>input.path===file);assert.equal(bytes.length,expected.bytes);assert.equal(sha256(bytes),expected.sha256);}
    sources.set(file,bytes);
    if(file.endsWith('.rs'))for(const match of [...bytes.toString().matchAll(/#\[path\s*=\s*"([^"\n]+)"\]/g),...bytes.toString().matchAll(/include_(?:str|bytes)!\(\s*"([^"\n]+)"\s*\)/g)]) {
      const reference=path.relative(root,path.resolve(root,path.dirname(file),match[1]));assert.ok(reference&&!reference.startsWith('..')&&!path.isAbsolute(reference));if(!paths.includes(reference))paths.push(reference);
    }
  }
  const inputs=[];
  for(const [file,bytes] of sources) {
    const destination=path.join(temp,'snapshot',file),archive=path.join(out,'source-snapshot',file);await mkdir(path.dirname(destination),{recursive:true});await mkdir(path.dirname(archive),{recursive:true});await writeFile(destination,bytes,{flag:'wx'});await writeFile(archive,bytes,{flag:'wx'});inputs.push({path:file,bytes:bytes.length,sha256:sha256(bytes)});
  }
  if(withBudget) for(const input of inputs)assert.equal(sha256(await readFile(path.join(root,input.path))),input.sha256,`source changed while freezing ${input.path}`);
  const probeFile=path.join(root,'tests/m03-5/bulk-open-fd-child.rs'),probe=await readFile(probeFile),runner=await readFile(fileURLToPath(import.meta.url));
  await writeFile(path.join(out,'bulk-open-fd-child.rs'),probe,{flag:'wx'});await writeFile(path.join(out,'run-fd-probe.mjs'),runner,{flag:'wx'});
  await save('source-inputs.json',{sharedSnapshot:withBudget?null:snapshot,inputFingerprint:sha256(JSON.stringify(inputs)),inputs,probeSha256:sha256(probe),runnerSha256:sha256(runner),scope:withBudget?'current production dependency snapshot; FD-only necessary replay':'exact preserved production snapshot; no latest shared-source reread or all-suite rerun'});
  const brokerFile=path.join(temp,'snapshot/src-tauri/src/broker.rs');await writeFile(brokerFile,(await readFile(brokerFile,'utf8'))+manifest.hook);
  await mkdir(path.join(temp,'src'));const modulePath=path.join(temp,'snapshot/tests/m03-5/bulk-open-fd-child.rs');await writeFile(modulePath,probe,{flag:'wx'});
  const modules=[['error','error.rs'],['contracts03','contracts03.rs'],['active_watch','active_watch.rs'],['immutable_snapshot','immutable_snapshot.rs'],['native_fs','native_fs.rs'],['probe_receipts','probe_receipts.rs'],['broker','broker.rs'],['fd_budget','fd_budget.rs']];
  await writeFile(path.join(temp,'src/main.rs'),'#![allow(dead_code)]\n'+modules.map(([name,file])=>`#[path=${JSON.stringify(path.join(temp,'snapshot/src-tauri/src',file))}] pub mod ${name};\n`).join('')+`#[path=${JSON.stringify(modulePath)}] mod fd_probe;\nfn main(){fd_probe::run();}\n`);
  const cargo=(await readFile(path.join(snapshot,'probe-Cargo.toml'),'utf8')).replace('name = "quickfile-m03-5-bulk-native-probe"','name = "quickfile-m03-5-fd-probe"');
  await writeFile(path.join(temp,'Cargo.toml'),cargo+'\n[[bin]]\nname="fd-probe"\npath="src/main.rs"\n');
  await run((process.env.CARGO ?? path.join(homedir(), '.cargo', 'bin', 'cargo')),['generate-lockfile','--offline'],'resolve');
  await run((process.env.CARGO ?? path.join(homedir(), '.cargo', 'bin', 'cargo')),['build','--offline','--locked','--bin','fd-probe'],'build');
  await writeFile(path.join(out,'probe-Cargo.lock'),await readFile(path.join(temp,'Cargo.lock')),{flag:'wx'});
  const binary=path.join(target,'debug/fd-probe');await save('binary.json',{path:binary,sha256:sha256(await readFile(binary)),toolOnly:true});
  const scenarios=[['raw','same',1000],['raw','multi',1000],['ack-all','same',1000],['ack-all','multi',1000],['cancel','same',1000],['ack-cancel','multi',1000],['ack-all','same',10000],['ack-all','multi',10000]];
  if(withBudget)scenarios.push(['low-hard','none',0]);
  const results=[];
  for(const [mode,layout,count] of scenarios) {
    const label=`${mode}-${layout}-${count}`,text=await run(binary,[mode,layout,String(count),path.join(temp,`fs-${label}`)],label);
    const events=text.trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)),environment=events.find(row=>row.event==='child-environment'),summary=events.find(row=>row.event==='summary');
    assert.equal(environment.soft,'256');assert.ok(summary);assert.equal(events.filter(row=>row.event==='summary').length,1);
    const snapshots=events.filter(row=>row.event==='fd-sample'),attempts=events.filter(row=>row.event==='attempt');
    const budget=events.find(row=>row.event==='production-fd-budget');
    if(withBudget){assert.ok(budget);assert.equal(budget.beforeSoft,'256');assert.equal(budget.beforeHard,budget.afterHard);assert.equal(summary.fdDelta,0);if(mode==='raw'||mode==='ack-all'){assert.equal(summary.registeredInputs,count);assert.deepEqual(summary.errors,{});}if(mode==='cancel'||mode==='ack-cancel')assert.equal(events.find(row=>row.event==='old-owner-after-cancel').saved,true);}
    results.push({...summary,pid:environment.pid,inheritedSoft:environment.beforeSoft,actualSoft:environment.soft,budget,attempts:attempts.length,fdSamples:snapshots.map(({phase,count})=>({phase,count})),capacityRetry:events.find(row=>row.event==='capacity-retry')??null,oldOwner:events.find(row=>row.event==='old-owner-after-cancel')??null,raw:`${label}.stdout.jsonl`});
    console.log(JSON.stringify({out,scenario:label,registered:summary.registeredInputs,errors:summary.errors,fdDelta:summary.fdDelta}));
  }
  const after=limits();await save('global-limit-after.json',after);
  const before=JSON.parse(await readFile(path.join(out,'global-limit-before.json'),'utf8'));assert.equal(before.stdout,after.stdout);assert.equal(before.code,after.code);
  await save('result.json',{status:'completed-dedicated-child-fd-validation',withProductionBudget:withBudget,sharedSnapshot:withBudget?null:snapshot,inputFingerprint:sha256(JSON.stringify(inputs)),commands,results,globalLimitBefore:before,globalLimitAfter:after,
    scope:'actual production Broker and real distinct tiny Markdown files; only child soft FD changed; sampled fd counts are not a whole-app leak or performance acceptance',productPerformanceVerdict:'unverified',tempCleanedAfterRun:true});
}catch(error){await save('failure.json',{message:error.message,stack:error.stack,commands});process.exitCode=1;}
finally{await rm(temp,{recursive:true,force:true});}
