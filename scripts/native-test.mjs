import { spawn } from 'node:child_process';
import { readFile, mkdir, copyFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
async function run(command,args) {
  await new Promise((resolve,reject)=>{const child=spawn(command,args,{stdio:'inherit',env:{...process.env,QUICKFILE_PREFLIGHT:'1',PATH:`${path.join(homedir(),'.cargo','bin')}${path.delimiter}${process.env.PATH}`}}); child.on('error',reject); child.on('exit',code=>code===0?resolve():reject(new Error(`${command} exited ${code}`)));});
}
// Never accept an arbitrary application path: only this feature-specific debug bundle.
const cargo=await readFile('src-tauri/Cargo.toml','utf8');
const main=await readFile('src-tauri/src/main.rs','utf8');
if(!/native-test\s*=/.test(cargo) || !/#\[cfg\(feature = "native-test"\)\]/.test(main)) throw new Error('NATIVE_TEST_FEATURE_REQUIRED');
await run('npm',['run','tauri','--','build','--debug','--bundles','app','--features','native-test','--config','src-tauri/tauri.native-test.conf.json']);
const resources=path.resolve('src-tauri/target/debug/bundle/macos/QuickFile.app/Contents/Resources/samples');
await mkdir(resources,{recursive:true});
for(const name of ['range.pdf','cjk.pdf']) await copyFile(`public/samples/${name}`,path.join(resources,name));
await copyFile('src-tauri/resources/binary.md',path.join(resources,'binary.md'));
await stat(path.resolve(resources,'../../MacOS/quickfile'));
await run('npx',['wdio','run','scripts/wdio.conf.mjs']);
