import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile,stat,rename} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {acquireCandidateLock} from './candidate-lock.mjs';
const candidate={identifier:'dev.quickfile.m03-5-perf.test',executableSha256:'a'.repeat(64)};
async function fixture(run){const root=await mkdtemp(path.join(tmpdir(),'quickfile-driver-lock-'));try{await run(root);}finally{await rm(root,{recursive:true,force:true});}}
test('simultaneous drivers admit exactly one before any fixture mutation',()=>fixture(async root=>{
 const results=await Promise.allSettled([acquireCandidateLock(root,candidate),acquireCandidateLock(root,candidate)]);
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);const loser=results.find(x=>x.status==='rejected');assert.equal(loser.reason.code,'EEXIST');
 const winner=results.find(x=>x.status==='fulfilled').value;
 if (process.platform !== 'win32') assert.equal((await stat(winner.file)).mode&0o777,0o600);
 await winner.release();
 const next=await acquireCandidateLock(root,candidate);await next.release();assert.deepEqual(await next.release(),{alreadyReleased:true});
}));
test('stale or corrupt lock fails closed and does not erase evidence',()=>fixture(async root=>{
 const file=path.join(root,'.m03-5-driver.lock');await writeFile(file,'old/crashed-driver-evidence');await assert.rejects(acquireCandidateLock(root,candidate),{code:'EEXIST'});assert.equal(await readFile(file,'utf8'),'old/crashed-driver-evidence');
}));
test('owner release cannot unlink a replaced inode belonging to another driver',()=>fixture(async root=>{
 const lock=await acquireCandidateLock(root,candidate);await rename(lock.file,lock.file+'.old');await writeFile(lock.file,'{"owner":"another"}');
 await assert.rejects(lock.release(),/ownership changed/);assert.equal(await readFile(lock.file,'utf8'),'{"owner":"another"}');
}));
test('exception cleanup releases only its own lease so the next driver can run',()=>fixture(async root=>{
 const lock=await acquireCandidateLock(root,candidate);try{throw Error('simulated setup failure');}catch{/* Expected setup failure exercises lock release. */}finally{await lock.release();}
 const next=await acquireCandidateLock(root,candidate);await next.release();
}));
