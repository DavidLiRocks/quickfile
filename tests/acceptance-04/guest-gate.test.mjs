import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('a strict shell stops before the next command when the guest check fails', {
  skip: process.platform === 'win32' && 'requires /bin/sh',
}, () => {
  const ordinary = spawnSync('/bin/sh', ['-c', 'false; printf "reached"'], { encoding: 'utf8' });
  const guarded = spawnSync('/bin/sh', ['-c', '(set -eu; false; printf "reached")'], { encoding: 'utf8' });
  assert.equal(ordinary.stdout, 'reached');
  assert.equal(guarded.status, 1);
  assert.equal(guarded.stdout, '');
});

test('the public open and Quick Look entry points refuse a physical macOS host before preparing output', async t => {
  if (process.platform !== 'darwin') return t.skip('macOS host check');
  const model = execFileSync('/usr/sbin/sysctl', ['-n', 'hw.model'], { encoding: 'utf8' });
  if (model.startsWith('VirtualMac')) return t.skip('this machine is a macOS guest');

  const guest = path.join(import.meta.dirname, 'guest.mjs');
  const temporary = await mkdtemp(path.join(tmpdir(), 'qf040-guest-test-'));
  try {
    const input = path.join(temporary, 'absent.json');
    for (const args of [['open', input], ['quicklook', input, path.join(temporary, 'output')]]) {
      const result = spawnSync(process.execPath, [guest, ...args], { encoding: 'utf8' });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /require a disposable Apple Virtualization macOS guest/);
      assert.deepEqual(await readdir(temporary), []);
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
