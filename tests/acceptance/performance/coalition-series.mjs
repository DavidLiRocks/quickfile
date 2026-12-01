import { spawn } from 'node:child_process';
import { appendFile, readFile } from 'node:fs/promises';
const args = process.argv.slice(2), continuous = args[0] === '--watch'; if (continuous) args.shift();
const [helper, pid, metadataFile, out, countString = continuous ? '2400' : '20'] = args;
if (!out) throw new Error('Usage: coalition-series.mjs coalition-helper app-pid metadata.json out.jsonl [count]');
let metadata = JSON.parse(await readFile(metadataFile, 'utf8')); const count = Number(countString);
if (!Number.isInteger(count) || count < 1 || count > 2400) throw new Error('Count must be 1..2400');
if (!['release', 'release-test-feature'].includes(metadata.buildMode)) throw new Error('Build mode required');
let phaseToken = '', phaseStart = process.hrtime.bigint();
if (!continuous) await new Promise(resolve => setTimeout(resolve, 5000));
for (let i = 0; i < count; i++) {
  if (continuous) {
    metadata = JSON.parse(await readFile(metadataFile, 'utf8'));
    if (!['action', 'settled'].includes(metadata.stage) || !metadata.phase || !metadata.changeId) throw new Error('Continuous metadata needs stage, phase and unique changeId');
    const token = JSON.stringify([metadata.scenario, metadata.phase, metadata.stage, metadata.changeId]);
    if (token !== phaseToken) { phaseToken = token; phaseStart = process.hrtime.bigint(); }
  }
  const observation = await new Promise((resolve, reject) => {
    const args = [pid]; if (metadata.coalitionMembershipReviewed === true) args.push('--confirm-coalition-isolation');
    const child = spawn(helper, args, { stdio: ['ignore', 'pipe', 'pipe'] }); let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject); child.on('exit', code => code === 0 ? resolve(JSON.parse(stdout)) : reject(new Error(stderr)));
  });
  const settledMs = continuous && metadata.stage !== 'settled' ? 0 : Number(process.hrtime.bigint() - phaseStart) / 1e6;
  await appendFile(out, JSON.stringify({ ...metadata, ...observation, processEpoch: `${observation.rootPid}:${observation.rootStartNs}`, at: new Date().toISOString(), settledMs,
    peakScope: continuous ? 'sampled across recorded action and settled windows; not an unsampled absolute peak' : 'post-settle observation window only' }) + '\n');
  if (i + 1 < count) await new Promise(resolve => setTimeout(resolve, 250));
}
