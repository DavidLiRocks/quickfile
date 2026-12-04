import {spawn} from 'node:child_process';
import {mkdir, writeFile, stat} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
const root = path.resolve(import.meta.dirname, '..');
const target = process.env.QUICKFILE_NATIVE02_TARGET ?? path.join(os.tmpdir(), 'quickfile-native02-target');
const env = {...process.env, CARGO_TARGET_DIR:target, PATH:`${os.homedir()}/.cargo/bin:${process.env.PATH}`, QUICKFILE_NATIVE02_TARGET:target};
async function run(command,args) {
  await new Promise((resolve,reject) => {const child=spawn(command,args,{cwd:root,env,stdio:'inherit'});child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(new Error(`${command} exited ${code}`)));});
}
await run(`${os.homedir()}/.cargo/bin/cargo`, ['test','--manifest-path','src-tauri/Cargo.toml','--locked','--features','native-02']);
if (process.argv.includes('--rust-only')) process.exit(0);
await run(path.join(root,'node_modules/.bin/tauri'), ['build','--debug','--bundles','app','--features','native-02,native-test','--config','src-tauri/tauri.native-02.conf.json']);
const app = path.join(target,'debug/bundle/macos/QuickFile Native 02.app');
await stat(path.join(app,'Contents/MacOS/quickfile'));
await mkdir(path.join(root,'test-results/native-02'), {recursive:true});
await writeFile(path.join(root,'test-results/native-02/build.json'),JSON.stringify({app,target,builtAt:new Date().toISOString(),platform:process.platform,arch:process.arch},null,2));
await run(process.execPath, ['tests/native-02/desktop.spec.mjs']);
