// Positive test-build control followed by product-runtime.mjs for default isolation.
import {spawn} from 'node:child_process';
import {copyFile, mkdir, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
const root=path.resolve(import.meta.dirname,'../..');
const target=process.env.QUICKFILE_PRODUCT_TARGET ?? '/tmp/quickfile-native02-target';
const evidence=path.join(root,'tests/native-02/product-evidence');
const env={...process.env,CARGO_TARGET_DIR:target,QUICKFILE_NATIVE02_TARGET:target,PATH:`${os.homedir()}/.cargo/bin:${process.env.PATH}`};
const logs=[];
await mkdir(evidence,{recursive:true});
async function run(command,args) {
  await new Promise((resolve,reject)=>{
    const child=spawn(command,args,{cwd:root,env,stdio:['ignore','pipe','pipe']});let output='';
    child.stdout.on('data',data=>output+=data);child.stderr.on('data',data=>output+=data);
    child.on('error',reject);child.on('exit',code=>{logs.push({command,args,code,output});if(code===0)resolve();else reject(new Error(`${command}: ${code}\n${output}`));});
  });
}
try {
  await run(path.join(root,'node_modules/.bin/tauri'),['build','--debug','--bundles','app','--features','native-02,native-test','--config','src-tauri/tauri.native-02.conf.json']);
  await run(process.execPath,['tests/native-02/desktop.spec.mjs']);
  await copyFile(path.join(root,'test-results/native-02/desktop.json'),path.join(evidence,'native-test-runtime.json'));
} finally {await writeFile(path.join(evidence,'native-test-runtime-build.json'),JSON.stringify(logs,null,2));}
