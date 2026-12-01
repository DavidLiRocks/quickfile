import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

const expected = { md:[1,2,3,4,5,6,7], formats:[8,9,10], diagrams:[12,13,14,15], limits:[27,28,29],
  boundaries:[16,17,18], theme:[19], appearance:[30], reading:[21,22], extensions:[23,24], 'recovery-create':[25], 'recovery-restore':[26], 'session-create':[11], 'session-restore':[11], 'session-corrupt':[20] };

/** WDIO's lifecycle hooks can log an error while reporting zero failing tests.
 * Require this invocation's independent environment witness and every planned case. */
export async function validateNativeEvidence({results, phase, runId, executableSha256}) {
  const witness = JSON.parse(await readFile(path.join(results, `webview-${phase}.json`), 'utf8'));
  assert.equal(witness.runId, runId, 'Missing/stale native environment witness');
  assert.equal(witness.executableSha256, executableSha256, 'Wrong native executable witness');
  assert.equal(witness.native, true); assert.equal(witness.preflight, false);
  assert.equal(witness.visibility, 'visible'); assert.equal(witness.focused, true);
  const url = new URL(witness.url);
  assert.equal(url.protocol, 'tauri:'); assert.equal(url.hostname, 'localhost');
  assert.ok(['/', '/index.html'].includes(url.pathname || '/'), 'Product entry required');
  const records = [];
  for (const name of await readdir(results)) {
    if (!name.endsWith('.json') || !(name.startsWith('N') || name.startsWith(`${phase}-N`))) continue;
    const item = JSON.parse(await readFile(path.join(results, name), 'utf8'));
    if (item.runId === runId && item.phase === phase) records.push(item);
  }
  assert.ok(expected[phase], 'Unknown native phase');
  assert.deepEqual(records.map(item => Number(/^N(\d+)/.exec(item.title)?.[1])).sort((a,b) => a-b), expected[phase], 'Incomplete native case evidence');
  for (const item of records) {
    assert.equal(item.executableSha256, executableSha256);
    assert.equal(item.result, 'case-pass', item.actual);
  }
  return {runId, phase, result:'phase-pass', cases:records.length, fullAcVerdict:'pending-all-required-subcases'};
}
