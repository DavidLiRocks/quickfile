import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
export function associate(observations, records) {
  const fresh = records.filter(row => row.type === 'fresh-process-seen' && row.fresh).sort((a, b) => BigInt(a.kernelBirthNs) < BigInt(b.kernelBirthNs) ? -1 : 1);
  assert.equal(fresh.length, observations.length, 'Fresh process count must match the observed launch batch; never silently pair a subset');
  assert.equal(new Set(fresh.map(row => row.processEpoch)).size, fresh.length);
  return observations.map((row, i) => {
    const process = fresh[i];
    assert.equal(row.executionId, process.executionId); assert.equal(row.binaryPath, process.binaryPath);
    assert.ok(row.launchSequence === i + 1, 'CUA launch sequence must be continuous');
    const start = Date.parse(row.launchRequestedUTC), end = Date.parse(row.readyObservedUTC);
    assert.ok(Number.isFinite(start) && end >= start, 'CUA UTC association bracket required');
    assert.ok(process.birthUTCUpperMs >= start && process.birthUTCLowerMs <= end, 'Kernel birth bracket does not overlap the CUA launch observation');
    return { ...row, processEpoch: process.processEpoch,
      processAssociation: { mode: 'ordered-fresh-full-path-and-UTC-bracket', kernelBirthNs: process.kernelBirthNs, pid: process.pid,
        binaryPath: process.binaryPath, executableSha256: process.executableSha256, resourceCoalition: process.resourceCoalition,
        birthUTCLowerMs: process.birthUTCLowerMs, birthUTCUpperMs: process.birthUTCUpperMs } };
  });
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [observationsFile, watcherFile, output] = process.argv.slice(2);
  if (!output) throw new Error('Usage: associate.mjs CUA-batch.json watcher.jsonl associated.json');
  const observations = JSON.parse(await readFile(observationsFile, 'utf8'));
  const records = (await readFile(watcherFile, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
  await writeFile(output, JSON.stringify(associate(observations, records), null, 2) + '\n');
}
