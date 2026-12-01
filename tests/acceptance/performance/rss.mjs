import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { appendFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseProcessTable, attributeRss } from './model.mjs';
const execute = promisify(execFile);
export async function collectRss(ownership, metadata) {
  const { stdout } = await execute('/bin/ps', ['-axo', 'pid=,ppid=,rss=,lstart=,comm='], { maxBuffer: 8 * 1024 * 1024 });
  return { ...metadata, rootPid: ownership.rootPid, rootStartNs: ownership.rootStartNs ?? null,
    resourceCoalition: ownership.resourceCoalition ?? null, processEpoch: ownership.rootStartNs ? `${ownership.rootPid}:${ownership.rootStartNs}` : null,
    at: new Date().toISOString(), monotonicNs: process.hrtime.bigint().toString(), ...attributeRss(parseProcessTable(stdout), ownership) };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [ownershipFile, metadataFile, output, countString = '20'] = process.argv.slice(2);
  if (!output) throw new Error('Usage: node tests/acceptance/performance/rss.mjs ownership.json phase-metadata.json output.jsonl [count]');
  const ownership = JSON.parse(await readFile(ownershipFile, 'utf8')), metadata = JSON.parse(await readFile(metadataFile, 'utf8'));
  const count = Number(countString); if (!Number.isInteger(count) || count < 1 || count > 2400) throw new Error('count must be 1..2400');
  const start = process.hrtime.bigint();
  await new Promise(resolve => setTimeout(resolve, 5000));
  for (let i = 0; i < count; i++) {
    const settledMs = Number(process.hrtime.bigint() - start) / 1e6;
    await appendFile(output, JSON.stringify(await collectRss(ownership, { ...metadata, settledMs })) + '\n');
    if (i + 1 < count) await new Promise(resolve => setTimeout(resolve, 250));
  }
  console.log(`Appended ${count} RSS observations; no application launched or terminated.`);
}
