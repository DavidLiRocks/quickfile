import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('the documented AX plan requires current filtered rows, explicit completion and exact count', { skip: process.platform !== 'darwin' }, async () => {
  const temporary = await mkdtemp(path.join(tmpdir(), 'qf040-search-observer-test-'));
  try {
    const observer = path.join(temporary, 'search-observer');
    execFileSync('/usr/bin/xcrun', ['swiftc', '-O', path.join(import.meta.dirname, 'SearchObserver.swift'), '-o', observer]);
    const readme = await readFile(path.join(import.meta.dirname, 'README.md'), 'utf8');
    const example = readme.match(/^```json\n([\s\S]*?)\n```$/m);
    assert.ok(example, 'Expected the documented AX plan');
    const output = execFileSync(observer, ['self-test'], { encoding: 'utf8', input: example[1] });
    assert.equal(output.trim(), 'Search endpoint transition checks passed');
    const installed = execFileSync(observer, ['installed-self-test'], { encoding: 'utf8' });
    assert.equal(installed.trim(), 'Installed search AX checks passed');
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
