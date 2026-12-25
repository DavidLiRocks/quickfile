import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

test('CI keeps the final failure in the GitHub annotation after a long build', () => {
  const result = spawnSync(process.execPath, [
    'scripts/ci-run.mjs', process.execPath, '-e',
    "console.error('编译'.repeat(12000)); console.error('assertion failed at 90%'); process.exitCode = 101",
  ], { encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: 'true' } });
  assert.equal(result.status, 101);
  const annotation = result.stderr.split('::error::').at(-1).trimEnd();
  assert.ok(Buffer.byteLength(annotation) <= 4096);
  assert.match(annotation, /failed \(101\)\.%0A/);
  assert.match(annotation, /%0Aassertion failed at 90%25$/);
});
