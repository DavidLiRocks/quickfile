import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('installed search observer requires current query and fresh endpoint evidence', { skip: process.platform !== 'darwin' }, async () => {
  const temporary = await mkdtemp(path.join(tmpdir(), 'qf040-search-observer-test-'));
  try {
    const observer = path.join(temporary, 'search-observer');
    execFileSync('/usr/bin/xcrun', ['swiftc', '-O', path.join(import.meta.dirname, 'SearchObserver.swift'), '-o', observer]);
    const output = execFileSync(observer, ['self-test'], { encoding: 'utf8' });
    assert.equal(output.trim(), 'Search endpoint transition checks passed');
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
