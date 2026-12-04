import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const sourceLock = JSON.parse(await readFile(path.join(repo, 'package-lock.json'), 'utf8'));
const platformPackages = ['@napi-rs/canvas-linux-x64-gnu', '@napi-rs/canvas-darwin-x64'];

async function fixture(t, name) {
  const root = await mkdtemp(path.join(tmpdir(), 'quickfile-license-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const name of ['scripts/licenses.mjs', 'scripts/license-fallbacks', 'src/vendor/sequence-diagram.js',
    'src/vendor/sequence-diagram.LICENSE', 'src/formatters/licenses']) {
    const destination = path.join(root, name);
    await mkdir(path.dirname(destination), { recursive: true });
    await cp(path.join(repo, name), destination, { recursive: true });
  }
  const metadata = sourceLock.packages[`node_modules/${name}`];
  const directory = path.join(root, 'node_modules', name);
  await mkdir(directory, { recursive: true });
  // Platform binaries are unnecessary: the published package metadata has no
  // license file, which is the exact input that failed on Linux and Intel Mac.
  await writeFile(path.join(directory, 'package.json'), JSON.stringify({ name, version: metadata.version, license: 'MIT' }));
  await writeFile(path.join(root, 'package-lock.json'), JSON.stringify({ packages: {
    [`node_modules/${name}`]: metadata,
    'node_modules/@wasm-fmt/gofmt': sourceLock.packages['node_modules/@wasm-fmt/gofmt'],
  } }));
  return root;
}

function generate(root) {
  return spawnSync(process.execPath, ['scripts/licenses.mjs', '--frontend-only'], { cwd: root, encoding: 'utf8' });
}

for (const name of platformPackages) {
  test(`license generation includes the verified upstream text for ${name}`, async t => {
    const root = await fixture(t, name), result = generate(root);
    assert.equal(result.status, 0, result.stderr);
    const notices = JSON.parse(await readFile(path.join(root, 'public/third-party-notices.json'), 'utf8'));
    const notice = notices.find(item => item.package === name);
    assert.ok(notice, 'the installed platform package must have a notice');
    assert.equal(notice.version, sourceLock.packages[`node_modules/${name}`].version);
    assert.equal(notice.licenses[0].text, await readFile(path.join(repo, 'scripts/license-fallbacks/npm/canvas/LICENSE'), 'utf8'));
    assert.equal(notice.licenses[0].sourceCommit, '040880ce4d72e7353319657d816536878fd478f8');
  });
}

test('platform license generation rejects a changed archive integrity', async t => {
  const root = await fixture(t, platformPackages[0]);
  const file = path.join(root, 'package-lock.json'), lock = JSON.parse(await readFile(file, 'utf8'));
  lock.packages[`node_modules/${platformPackages[0]}`].integrity = 'sha512-untrusted';
  await writeFile(file, JSON.stringify(lock));
  const result = generate(root);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /LICENSE_PACKAGE_INTEGRITY_MISMATCH/);
});

test('platform license generation rejects a changed upstream license', async t => {
  const root = await fixture(t, platformPackages[0]);
  await writeFile(path.join(root, 'scripts/license-fallbacks/npm/canvas/LICENSE'), 'altered license');
  const result = generate(root);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /LICENSE_HASH_MISMATCH/);
});

test('platform license generation still rejects missing license bindings', async t => {
  const root = await fixture(t, platformPackages[0]);
  const file = path.join(root, 'scripts/license-fallbacks/npm/manifest.json'), manifest = JSON.parse(await readFile(file, 'utf8'));
  manifest.notices = manifest.notices.filter(item => item.package !== platformPackages[0]);
  await writeFile(file, JSON.stringify(manifest));
  const result = generate(root);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /MISSING_LICENSE_TEXT/);
});
