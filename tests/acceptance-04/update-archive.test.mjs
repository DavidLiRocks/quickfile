import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { takeUpdaterSigningEnv } from '../../scripts/update-artifact.mjs';
import { packageAppDirectory, verifyUpdateArchive } from '../../scripts/verify-update-archive.mjs';

const archiveTools = { skip: process.platform === 'win32' && 'requires POSIX update archive tools' };
const appName = 'QuickFile.app';
const version = '0.4.0';
const minimumSystemVersion = '13.0';
const assetUrl = 'https://github.com/DavidLiRocks/quickfile/releases/download/v0.4.0/QuickFile.app.tar.gz';

test('QuickFile updater credentials are kept together and removed from the build environment', () => {
  const env = {
    QUICKFILE_UPDATE_PUBLIC_KEY: 'public key',
    QUICKFILE_UPDATE_PRIVATE_KEY_PATH: 'quickfile.key',
    TAURI_SIGNING_PRIVATE_KEY: 'other project key',
    TAURI_SIGNING_PRIVATE_KEY_PATH: 'other-project.key',
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: 'other project password',
  };
  assert.deepEqual(takeUpdaterSigningEnv(env), { TAURI_SIGNING_PRIVATE_KEY_PATH: 'quickfile.key' });
  assert.deepEqual(env, { QUICKFILE_UPDATE_PUBLIC_KEY: 'public key' });
});

test('the updater signer gets the password from the namespace of its key', () => {
  assert.deepEqual(takeUpdaterSigningEnv({
    QUICKFILE_UPDATE_PRIVATE_KEY: 'quickfile key',
    QUICKFILE_UPDATE_PRIVATE_KEY_PASSWORD: 'quickfile password',
    TAURI_SIGNING_PRIVATE_KEY_PATH: 'other-project.key',
  }), {
    TAURI_SIGNING_PRIVATE_KEY: 'quickfile key',
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: 'quickfile password',
  });
  assert.deepEqual(takeUpdaterSigningEnv({
    TAURI_SIGNING_PRIVATE_KEY_PATH: 'existing.key',
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '',
  }), {
    TAURI_SIGNING_PRIVATE_KEY_PATH: 'existing.key',
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '',
  });
  assert.throws(() => takeUpdaterSigningEnv({
    QUICKFILE_UPDATE_PRIVATE_KEY_PASSWORD: 'quickfile password',
    TAURI_SIGNING_PRIVATE_KEY: 'other project key',
  }), /Set QUICKFILE_UPDATE_PRIVATE_KEY_PATH or QUICKFILE_UPDATE_PRIVATE_KEY/);
});

async function fixture(t, { pubDate = '2026-12-07T01:00:00Z', extraFile = false, dotPrefix = false } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'quickfile-archive-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  const archiveRoot = path.join(root, 'unpacked');
  const archivePath = path.join(root, 'signed.tar.gz');
  const keyPath = path.join(root, 'key.pub');
  const signaturePath = path.join(root, 'signed.tar.gz.sig');
  const manifestPath = path.join(root, 'latest.json');
  await mkdir(path.join(source, appName), { recursive: true });
  await mkdir(archiveRoot);
  await writeFile(path.join(source, appName, 'fixture.txt'), 'signed update fixture');
  const entries = [dotPrefix ? `./${appName}` : appName];
  if (extraFile) {
    await writeFile(path.join(source, 'ReleaseNotes.txt'), 'independent top-level entry');
    entries.push('ReleaseNotes.txt');
  }
  execFileSync('/usr/bin/tar', ['-czf', archivePath, '-C', source, ...entries]);
  const archive = await readFile(archivePath);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const keyId = Buffer.from('0102030405060708', 'hex');
  const key = Buffer.concat([Buffer.from('Ed'), keyId, publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)]);
  const artifact = sign(null, createHash('blake2b512').update(archive).digest(), privateKey);
  const trusted = `version:${version}`;
  const comment = sign(null, Buffer.concat([artifact, Buffer.from(trusted)]), privateKey);
  const signature = Buffer.from([
    'untrusted comment: ephemeral fixture',
    Buffer.concat([Buffer.from('ED'), keyId, artifact]).toString('base64'),
    `trusted comment: ${trusted}`,
    comment.toString('base64'),
  ].join('\n')).toString('base64');
  await writeFile(keyPath, Buffer.from(`untrusted comment: ephemeral fixture\n${key.toString('base64')}`).toString('base64'));
  await writeFile(signaturePath, signature);
  await writeFile(manifestPath, JSON.stringify({
    version, minimum_system_version: minimumSystemVersion, pub_date: pubDate,
    notes: 'Example text: {"pub_date": "not-a-date"}',
    platforms: { 'darwin-aarch64': { url: assetUrl, signature } },
  }));
  const validate = () => verifyUpdateArchive({
    'updater-archive': archivePath, 'updater-manifest': manifestPath, 'updater-signature': signaturePath,
    'updater-public-key': keyPath, 'updater-asset-url': assetUrl,
  }, { version, minimumSystemVersion, archiveRoot, appName });
  return { root, archivePath, archiveRoot, manifestPath, validate };
}

test('the signed candidate has one real app root', archiveTools, async t => {
  const { archiveRoot, validate } = await fixture(t);
  const result = await validate();
  assert.equal(result.assetUrl, assetUrl);
  assert.deepEqual(await readdir(archiveRoot), [appName]);
});

test('invalid manifest dates fail before extraction', archiveTools, async t => {
  for (const pubDate of ['not-an-RFC3339-date', '2026-02-30T01:00:00Z']) {
    const { archiveRoot, validate } = await fixture(t, { pubDate });
    await assert.rejects(validate, /manifest does not match/);
    assert.deepEqual(await readdir(archiveRoot), []);
  }
});

test('a signed archive with a second top-level entry fails before extraction', archiveTools, async t => {
  const { archiveRoot, validate } = await fixture(t, { extraFile: true });
  await assert.rejects(validate, /single app bundle/);
  assert.deepEqual(await readdir(archiveRoot), []);
});

test('prefixed archive paths fail before extraction', archiveTools, async t => {
  const { archiveRoot, validate } = await fixture(t, { dotPrefix: true });
  await assert.rejects(validate, /single app bundle/);
  assert.deepEqual(await readdir(archiveRoot), []);
});

test('duplicate manifest fields with the same decoded key fail before extraction', archiveTools, async t => {
  const { archiveRoot, manifestPath, validate } = await fixture(t);
  const valid = await readFile(manifestPath, 'utf8');
  await writeFile(manifestPath, '{"\\u0070ub_date":"not-a-date",' + valid.slice(1));
  await assert.rejects(validate, /Duplicate field/);
  assert.deepEqual(await readdir(archiveRoot), []);
});

test('a package app root cannot resolve outside its containing directory', archiveTools, async t => {
  const { root, archiveRoot } = await fixture(t);
  await symlink(path.join(root, 'source', appName), path.join(archiveRoot, appName));
  await assert.rejects(packageAppDirectory(archiveRoot, appName), /inside the package/);
});

test('archive size limits apply before reading the signed package', archiveTools, async t => {
  const { archivePath, archiveRoot, validate } = await fixture(t);
  await truncate(archivePath, 64 * 1024 * 1024 + 1);
  await assert.rejects(validate, /Invalid updater asset file or size/);
  assert.deepEqual(await readdir(archiveRoot), []);
});
