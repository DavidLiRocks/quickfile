// One existing ordinary MD80 run or fixed R30 branch, total bound300s. No app build.
import { spawn, execFileSync } from 'node:child_process';
import { readFile, writeFile, mkdir, access } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const [receipt, prepared, helper, helperSha] = process.argv.slice(2);
const pairedHeapMode = helper === 'r30-heap', r30 = helper === 'r30' || pairedHeapMode;
if (!receipt || !prepared || !helper || (!r30 && !/^[a-f0-9]{64}$/.test(helperSha ?? ''))) throw Error('run-idle-evidence CANDIDATE PREPARED_SESSION r30|r30-heap | HELPER HELPER_SHA');
const candidate = JSON.parse(await readFile(receipt)), hash = bytes => createHash('sha256').update(bytes).digest('hex');
assert.equal(candidate.sourceFingerprint, r30 ? '8b5def538308029dce26820130b8f5800e8fff7bb05a8155f86247ce43a52836' : '04eb9bd727d515cb68e9712806366004c73333e512721ffbe7a88e6b4cf899fa');
assert.equal(candidate.executableSha256, r30 ? 'ddc4516f82c97b82ef9db6de830390463223751c5a88bd9fabfafc2ff03a5d10' : 'f5a0fd5373c36bd46c1461820b97768ba3ca8b9a02b368c74b548443c8ad63b9');
if (!r30) assert.equal(hash(await readFile(helper)), helperSha);
const app = candidate.installedApp, exe = path.join(app, 'Contents/MacOS/quickfile'), opener = '/private/tmp/quickfile-m03-5-os-open';
assert.equal(hash(await readFile(exe)), candidate.executableSha256);
const state = () => JSON.parse(execFileSync(opener, [app, '--state'], { encoding: 'utf8', timeout: 2000 }));
const initial = state(); assert.notEqual(initial.frontmostBundleIdentifier, 'com.apple.loginwindow'); assert.equal(initial.ownedApplications.length, 0);
const lock = path.join(homedir(), 'Library/Application Support', candidate.identifier, '.m03-5-driver.lock');
try { await access(lock); throw Error('Existing candidate lock; no start'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
const out = path.resolve('docs/0.3/implementation/m03-5-attachments', new Date().toISOString().replaceAll(/[:.]/g, '-') + '-idle-evidence-wrapper');
await mkdir(out); const save = (name, value) => writeFile(path.join(out, name), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
const startedAt = new Date().toISOString(), deadline = Date.now() + 300000;
let child, guard, watchdog, soft, hard, stdout = '', stderr = '', code, error, result, stopRequested = false;
const groupStop = signal => { if (child && child.exitCode === null && child.signalCode === null) { try { process.kill(-child.pid, signal); } catch (cause) { if (cause.code !== 'ESRCH') throw cause; } } };
const signal = () => { stopRequested = true; child?.kill('SIGTERM'); };
process.once('SIGTERM', signal); process.once('SIGINT', signal);
try {
  guard = spawn('/usr/bin/caffeinate', ['-d', '-i', '-u', '-t', '300', '-w', String(process.pid)], { stdio: 'ignore' });
  const env = { ...process.env, QF_M03_5_USER_ACTIVE: '0' };
  if (r30) { delete env.QF_M03_5_NATIVE_EVIDENCE; delete env.QF_M03_5_IDLE_60; }
  else Object.assign(env, { QF_M03_5_NATIVE_EVIDENCE: '1', QF_M03_5_EVIDENCE_HELPER: path.resolve(helper), QF_M03_5_EVIDENCE_HELPER_SHA256: helperSha, QF_M03_5_IDLE_60: '1' });
  delete env.QF_M03_5_TEST_IDENTITY_FROM;
  child = spawn(process.execPath, ['tests/m03-5/ordinary-memory-control.mjs', receipt, prepared, r30 ? 'md-r30' : 'md-return', ...(pairedHeapMode ? ['paired-heap'] : [])], { detached: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const settled = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  const watchdogCode = `const{execFileSync}=require('node:child_process'),fs=require('node:fs');setTimeout(()=>{if(process.ppid!==Number(process.argv[1]))return;const errors=[];try{const row=execFileSync('/bin/ps',['-p',process.argv[2],'-o','pgid=,comm='],{encoding:'utf8',timeout:1000}).trim();if(row.startsWith(process.argv[2]+' ')&&row.endsWith(process.execPath))process.kill(-Number(process.argv[2]),'SIGKILL')}catch(e){errors.push(String(e))}try{const rows=execFileSync('/bin/ps',['-axo','pid=,comm='],{encoding:'utf8',timeout:1000}).split('\\n').map(x=>x.trim().match(/^(\\d+)\\s+(.+)$/)).filter(x=>x&&x[2]===process.argv[4]);for(const row of rows)process.kill(Number(row[1]),'SIGTERM')}catch(e){errors.push(String(e))}try{process.kill(Number(process.argv[3]),'SIGTERM')}catch(e){errors.push(String(e))}try{fs.writeFileSync(process.argv[5],JSON.stringify({at:new Date().toISOString(),reason:'300s hard deadline',errors}),{flag:'wx'})}catch{};try{process.kill(Number(process.argv[1]),'SIGKILL')}catch{}},Number(process.argv[6]));`;
  watchdog = spawn(process.execPath, ['-e', watchdogCode, String(process.pid), String(child.pid), String(guard.pid), exe, path.join(out, 'watchdog-fired.json'), String(deadline - Date.now())], { stdio: 'ignore' });
  child.stdout.on('data', bytes => stdout += bytes); child.stderr.on('data', bytes => stderr += bytes);
  soft = setTimeout(() => { stopRequested = true; child.kill('SIGTERM'); }, Math.max(1, deadline - Date.now() - 30000));
  hard = setTimeout(() => { stopRequested = true; groupStop('SIGKILL'); }, Math.max(1, deadline - Date.now() - 15000));
  await save('started.json', { startedAt, deadline: new Date(deadline).toISOString(), wrapperPid: process.pid, driverPid: child.pid, guardPid: guard.pid, watchdogPid: watchdog.pid, initial, receipt, prepared, helperSha, mode: r30 ? 'md-r30' : 'md-return', pairedHeapMode, scope: 'one diagnostic only;no fullPERF/peak acceptance', assertions: execFileSync('/usr/bin/pmset', ['-g', 'assertions'], { encoding: 'utf8', timeout: 2000 }) });
  code = await settled;
  assert.equal(code, 0); assert.equal(stopRequested, false);
  const summary = JSON.parse(stdout.trim().split('\n').at(-1));
  result = JSON.parse(await readFile(path.join(summary.out, 'result.json')));
  assert.deepEqual(result.errors, []); assert.equal(result.attempts.length, 80); assert.ok(result.attempts.every(a => a.status === 'complete'));
  const evidence = JSON.parse(await readFile(path.join(summary.out, r30 ? 'r30-result.json' : 'idle-evidence-result.json'))); if (!r30) assert.equal(evidence.bundles, 2);
  await save('result.json', { status: 'complete-diagnostic;nativepermissiongaps-retained', finishedAt: new Date().toISOString(), rawDirectory: summary.out, evidence, source: candidate.sourceFingerprint, executable: candidate.executableSha256 });
} catch (cause) { error = String(cause.stack ?? cause); process.exitCode = 1; await save('failed.json', { at: new Date().toISOString(), error, code, stopRequested }); }
finally {
  clearTimeout(soft); clearTimeout(hard); groupStop('SIGTERM');
  const cleanupErrors = [];
  try { const current = state(); if (current.ownedApplications.length === 1) { const pid = current.ownedApplications[0].pid; const command = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8', timeout: 2000 }).trim(); if (command === exe) process.kill(pid, 'SIGTERM'); else cleanupErrors.push('Owned executable mismatch'); } else if (current.ownedApplications.length > 1) cleanupErrors.push('Multiple owned apps;no blind signal'); } catch (cause) { cleanupErrors.push(String(cause)); }
  guard?.kill('SIGTERM'); watchdog?.kill('SIGTERM');
  await new Promise(resolve => setTimeout(resolve, 300));
  const power = execFileSync('/usr/bin/pmset', ['-g', 'assertions'], { encoding: 'utf8', timeout: 2000 });
  let lockRemaining = true; try { await access(lock); } catch (cause) { if (cause.code === 'ENOENT') lockRemaining = false; else cleanupErrors.push(String(cause)); }
  const actual = state();
  await writeFile(path.join(out, 'stdout.txt'), stdout, { flag: 'wx' }); await writeFile(path.join(out, 'stderr.txt'), stderr, { flag: 'wx' });
  await save('cleanup.json', { at: new Date().toISOString(), cleanupErrors, state: actual, lockRemaining, guardStillListed: guard ? power.includes(`pid ${guard.pid}(`) : false, watchdogPid: watchdog?.pid, power, note: 'Never unlink an unconfirmed stale lock after forced termination;report cleanupfailure.' });
  if (cleanupErrors.length || lockRemaining || actual.ownedApplications.length || (guard && power.includes(`pid ${guard.pid}(`))) process.exitCode = 1;
  console.log(JSON.stringify({ out, code, error, lockRemaining }));
}
