// Read-only full-binary-path observer. No launches, focus changes or UI calls.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { appendFile, readFile, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const execute = promisify(execFile);
const [binaryArgument, helper, output, executionId, countString = '2400'] = process.argv.slice(2);
if (!executionId) throw new Error('Usage: process-watcher.mjs full-release-binary coalition-helper output.jsonl execution-id [poll-count]');
const binaryPath = await realpath(binaryArgument), executableSha256 = createHash('sha256').update(await readFile(binaryPath)).digest('hex');
const count = Number(countString); if (!Number.isInteger(count) || count < 1 || count > 24000) throw new Error('Poll count must be 1..24000');
const known = new Map(); let stopped = false;
process.on('SIGINT', () => { stopped = true; }); process.on('SIGTERM', () => { stopped = true; });
for (let poll = 0; poll < count && !stopped; poll++) {
  const table = await execute('/bin/ps', ['-ww', '-axo', 'pid=,comm=']);
  const matches = table.stdout.split('\n').map(line => line.match(/^\s*(\d+)\s+(.+)$/)).filter(row => row?.[2] === binaryPath);
  const live = new Set();
  for (const match of matches) {
    const pid = Number(match[1]), beforeMs = Date.now();
    try {
      const { stdout } = await execute(helper, [String(pid)], { maxBuffer: 8 * 1024 * 1024 });
      const afterMs = Date.now(), snapshot = JSON.parse(stdout), epoch = `${pid}:${snapshot.rootStartNs}`; live.add(epoch);
      if (!known.has(epoch)) {
        const ageMs = Number(BigInt(snapshot.observedAtNs) - BigInt(snapshot.rootStartNs)) / 1e6;
        const record = { type: poll === 0 ? 'baseline-existing' : 'fresh-process-seen', fresh: poll > 0, executionId, binaryPath, executableSha256,
          pid, processEpoch: epoch, kernelBirthNs: snapshot.rootStartNs, resourceCoalition: snapshot.resourceCoalition,
          firstSeenUTC: new Date(afterMs).toISOString(), queryBeforeUTC: new Date(beforeMs).toISOString(), queryAfterUTC: new Date(afterMs).toISOString(),
          birthUTCLowerMs: beforeMs - ageMs, birthUTCUpperMs: afterMs - ageMs, pidEvidenceClock: snapshot.clock,
          interpretation: 'UTC bracket is for identity association only; never subtracted from CUA monotonic duration' };
        known.set(epoch, record); await appendFile(output, JSON.stringify(record) + '\n');
      }
    } catch (cause) { await appendFile(output, JSON.stringify({ type: 'process-query-error', executionId, pid, at: new Date().toISOString(), cause: String(cause) }) + '\n'); }
  }
  for (const [epoch, record] of known) if (!record.exited && !live.has(epoch)) {
    record.exited = true; await appendFile(output, JSON.stringify({ type: 'process-exit-observed', executionId, processEpoch: epoch, at: new Date().toISOString() }) + '\n');
  }
  if (poll === 0) await appendFile(output, JSON.stringify({ type: 'watcher-ready', executionId, binaryPath, at: new Date().toISOString(), interpretation: 'Root CUA may begin fresh launches after this checkpoint' }) + '\n');
  if (!stopped && poll + 1 < count) await new Promise(resolve => setTimeout(resolve, 250));
}
