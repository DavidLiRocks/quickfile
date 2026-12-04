import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const temp = mkdtempSync(path.join(tmpdir(), 'quickfile-m03-native-preflight-'));
function run(file,args) { const r = spawnSync(file,args,{ cwd: process.cwd(),encoding:'utf8' }); console.log(JSON.stringify({ command:[file,...args],status:r.status,stdout:r.stdout,stderr:r.stderr,error:r.error?.message })); if(r.status!==0) throw new Error('PREFLIGHT_COMMAND_FAILED'); }
try {
  run('/Users/newmac/.cargo/bin/rustc',['--version','--verbose']); run('/Users/newmac/.cargo/bin/cargo',['--version']);
  const helper = path.join(temp,'coalition'); run('xcrun',['clang','-std=c11','-Wall','-Wextra','-Werror','tests/acceptance/performance/coalition.c','-o',helper]); run(helper,['--self']);
  const swift = path.join(temp,'swift-file-tests'); run('xcrun',['swiftc','-parse-as-library','quicklook/PreviewViewController.swift','tests/quicklook/FileTests.swift','-o',swift]); run(swift,[]);
} finally { rmSync(temp,{recursive:true,force:true}); }
