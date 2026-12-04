import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { sha256 } from './evidence.mjs';
import { fdProbeEntry, freezeFdProbeSources } from './fd-probe-sources.mjs';

test('FD probe declares native_fs only when present in the selected source set', async t => {
  const tmp = await mkdtemp(path.join(tmpdir(), 'quickfile-fd-probe-source-test-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, 'current');
  const snapshot = path.join(tmp, 'old');
  const archive = path.join(snapshot, 'source-snapshot');
  const broker = 'src-tauri/src/broker.rs';
  const nativeFs = 'src-tauri/src/native_fs.rs';
  const budget = 'src-tauri/src/fd_budget.rs';
  const legacyBroker = Buffer.from('pub fn archived() {}\n');
  const currentBroker = Buffer.from('use crate::native_fs;\n');
  await Promise.all([mkdir(path.dirname(path.join(root, broker)), { recursive: true }),
    mkdir(path.dirname(path.join(archive, broker)), { recursive: true })]);
  await Promise.all([
    writeFile(path.join(archive, broker), legacyBroker),
    writeFile(path.join(root, broker), currentBroker),
    writeFile(path.join(root, nativeFs), 'pub fn current() {}\n'),
    writeFile(path.join(root, budget), 'pub fn budget() {}\n'),
  ]);
  const inputs = [{ path: broker, bytes: legacyBroker.length, sha256: sha256(legacyBroker) }];

  const historical = await freezeFdProbeSources(root, snapshot, inputs, false);
  assert.deepEqual(historical.get(broker), legacyBroker);
  assert.equal(historical.has(budget), true);
  assert.equal(historical.has(nativeFs), false);
  assert.doesNotMatch(fdProbeEntry(archive, 'probe.rs', historical), /mod native_fs/);

  const current = await freezeFdProbeSources(root, snapshot, inputs, true);
  assert.deepEqual(current.get(broker), currentBroker);
  assert.equal(current.get(nativeFs).toString(), 'pub fn current() {}\n');
  assert.match(fdProbeEntry(root, 'probe.rs', current), /pub mod native_fs;/);
});
