import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { attachmentSource, checkProbeLock, checkTestRun, probeManifest } from './native-probe.mjs';

test('the bulk probe compiles the production attachment code without loading Tauri preferences', async () => {
  const bytes = await readFile(new URL('../../src-tauri/src/share/adapter.rs', import.meta.url));
  const attachment = attachmentSource(bytes);
  assert.deepEqual(attachment, bytes.subarray(0, attachment.length));
  assert.match(attachment.toString(), /impl MessageAttachment/);
  assert.doesNotMatch(attachment.toString(), /tauri::/);
  assert.throws(() => attachmentSource(Buffer.from('incompatible adapter')), /boundary/);
  const manifest = probeManifest(true, true);
  assert.match(manifest, /uuid = .*"v4", "serde"/);
  assert.match(manifest, /tempfile = /);
  assert.match(manifest, /snapshot-sha2 = /);
  assert.doesNotMatch(probeManifest(false, false), /tempfile|snapshot-sha2/);
});

test('pruning the product lock cannot introduce or replace registry packages', async () => {
  const lock = await readFile(new URL('../../src-tauri/Cargo.lock', import.meta.url), 'utf8');
  const serde = lock.split('[[package]]').find(item => item.startsWith('\nname = "serde"\n'));
  const subset = 'version = 4\n\n[[package]]' + serde;
  checkProbeLock(lock, subset);
  assert.throws(() => checkProbeLock(lock, subset.replace('checksum = "', 'checksum = "0')), /not in/);
  assert.throws(() => checkProbeLock(lock, subset.replace('name = "serde"', 'name = "other"')), /not in/);
  assert.throws(() => checkProbeLock(lock, 'version = 4'), /empty/);
});

test('a successful cargo exit without the requested native tests cannot certify a run', () => {
  assert.throws(() => checkTestRun('test result: ok. 0 passed; 0 failed; 0 ignored', false), /No native tests/);
  const single = 'test bulk_native_tests::cancel ... ok\n\ntest result: ok. 1 passed; 0 failed; 0 ignored';
  assert.equal(checkTestRun(single, false), 1);
  assert.throws(() => checkTestRun(single.replace('1 passed', '32 passed') + ';', true), /Missing bulk regression/);
});

test('a default run must include the complete bulk and session suite with no ignored tests', () => {
  const names = ['thousand_distinct_real_files_', 'cancel_during_real_stage_', 'session_cancel_keeps_full_metadata_'];
  const results = names.map(name => 'test bulk_native_tests::' + name + 'case ... ok').join('\n');
  const summary = results + '\ntest result: ok. 32 passed; 0 failed; 0 ignored;';
  assert.equal(checkTestRun(summary, true), 32);
  assert.throws(() => checkTestRun(summary.replace('32 passed', '3 passed'), true), /Incomplete/);
  assert.throws(() => checkTestRun(summary.replace('0 ignored', '1 ignored'), true), /Incomplete/);
});

test('frozen evidence with a missing or altered product lock fails before Cargo', async t => {
  for (const sealed of [true, false]) {
    const root = await mkdtemp(path.join(tmpdir(), 'bulk-frozen-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const runner = path.join(root, 'tests/m03-5');
    await mkdir(runner, { recursive: true });
    for (const name of ['run-native.mjs', 'native-probe.mjs', 'evidence.mjs']) {
      await copyFile(new URL(name, import.meta.url), path.join(runner, name));
    }
    if (sealed) {
      await mkdir(path.join(root, 'production-inputs'));
      await writeFile(path.join(root, 'production-inputs/source-inputs.json'), '{"files":[]}');
    } else {
      const file = 'src-tauri/Cargo.lock';
      await mkdir(path.join(root, 'source-snapshot/src-tauri'), { recursive: true });
      await writeFile(path.join(root, 'source-snapshot', file), 'x');
      await writeFile(path.join(root, 'snapshot.json'), JSON.stringify({
        inputs: [{ path: file, bytes: 1, sha256: '0'.repeat(64) }],
      }));
    }
    const child = spawnSync(process.execPath, ['tests/m03-5/run-native.mjs',
      sealed ? '--production-seal' : '--shared-snapshot', root], { cwd: root, env: { ...process.env, TMPDIR: root } });
    assert.equal(child.status, 1);
    const output = path.join(root, 'docs/0.3/implementation/m03-5-attachments');
    const [folder] = await readdir(output);
    assert.deepEqual(await readdir(path.join(output, folder)), ['failure.json']);
    const failure = JSON.parse(await readFile(path.join(output, folder, 'failure.json'), 'utf8'));
    assert.match(failure.message, sealed ? /Frozen production input missing/ : /shared snapshot altered/);
    assert.deepEqual(failure.results, []);
  }
});
