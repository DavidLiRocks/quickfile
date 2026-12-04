// Re-run a changed browser check against the identical immutable artifact.
import { readFile, writeFile, mkdtemp, symlink } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
const prior=JSON.parse(await readFile(process.argv[2])), temporary=prior.temporary, out=path.join(temporary,'built'), snapshot=path.join(temporary,'source');
const sha=value=>createHash('sha256').update(value).digest('hex');
for(const row of prior.inputs) if(sha(await readFile(path.join(snapshot,row.path)))!==row.sha256) throw Error('SOURCE_SNAPSHOT_MUTATED');
for(const row of prior.artifacts) if(sha(await readFile(path.join(temporary,row.path)))!==row.sha256) throw Error('ARTIFACT_MUTATED');
const probe=await mkdtemp(path.join(os.tmpdir(),'quickfile-m03-3-recheck-'));
const test=await readFile('tests/m03-3/browser.mjs');await writeFile(path.join(probe,'browser.mjs'),test);await symlink(path.resolve('node_modules'),path.join(probe,'node_modules'),'dir');
const report=path.join(probe,'browser.json'), browsers=process.argv[3]??'webkit';
const command=[process.execPath,path.join(probe,'browser.mjs')], env={QF_QL_OUT:out,QF_QL_REPORT:report,QF_QL_SNAPSHOT:snapshot,QF_QL_BROWSERS:browsers};
const run=spawnSync(command[0],command.slice(1),{encoding:'utf8',env:{...process.env,...env}});
const result={status:run.status===0?'passed':'failed',exitCode:run.status,command,env,testSha256:sha(test),testPath:path.join(probe,'browser.mjs'),sourceFingerprint:prior.sourceFingerprint,buildFingerprint:prior.buildFingerprint,priorReport:path.resolve(process.argv[2]),report,stdout:run.stdout,stderr:run.stderr,scope:'same exact prior built product; only browser instrumentation changed; no product rebuild or source mutation'};
await writeFile(path.join(probe,'result.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result,null,2));if(run.status!==0)process.exitCode=1;
