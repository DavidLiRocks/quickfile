// Offline mutation of this dedicated test application's session only. Never production data.
import { readFile, writeFile, mkdir, access } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import path from 'node:path';
const [operation, caseName, results] = process.argv.slice(2);
if (!results || !['prepare', 'restore'].includes(operation)) throw new Error('Usage: session-state.mjs prepare|restore damaged|unknown-schema|half-write results-dir');
const cases = { damaged: '{ definitely invalid JSON', 'unknown-schema': '{"schemaVersion":999}', 'half-write': '{"schemaVersion":1,"revision":' };
if (!(caseName in cases)) throw new Error('Unknown boundary case');
const table = await promisify(execFile)('/bin/ps', ['-axo', 'comm=']);
if (table.stdout.split('\n').some(line => line.includes('/QuickFile Acceptance.app/Contents/MacOS/quickfile'))) throw new Error('Stop the dedicated acceptance app before modifying its session');
const session = path.join(homedir(), 'Library/Application Support/dev.quickfile.acceptance/session-v1.json');
await mkdir(results, { recursive: true });
const backup = path.join(results, 'original-session.backup');
if (operation === 'restore') { await writeFile(session, await readFile(backup)); }
else {
  try { await access(backup); } catch { await writeFile(backup, await readFile(session)); }
  const bytes = Buffer.from(cases[caseName]); await writeFile(session, bytes);
  await writeFile(path.join(results, 'session-boundary-expected.json'), JSON.stringify({
    caseName, session, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), operation: 'prepared-only-no-product-result',
  }, null, 2));
}
console.log(`Dedicated acceptance session ${operation}; application was not launched.`);
