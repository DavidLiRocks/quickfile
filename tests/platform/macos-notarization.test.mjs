import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { notarizeMacOSDmg, prepareMacOSNotarization } from '../../scripts/macos-notarization.mjs';

const identity = '1'.repeat(40);
const certificateName = 'Developer ID Application: Example Company (TESTTEAM01)';
const id = '12345678-1234-1234-1234-123456789abc';

test('notarization preflight selects the exact keychain identity and uses the selected profile', async () => {
  const env = {
    APPLE_SIGNING_IDENTITY: identity,
    APPLE_CERTIFICATE: 'unused fixture certificate',
    APPLE_PASSWORD: 'unused fixture password',
    APPLE_API_KEY: 'unused fixture API key',
    QUICKFILE_NOTARY_PROFILE: 'team-notary',
    QUICKFILE_UPDATE_PUBLIC_KEY: 'existing updater key',
  };
  const calls = [];
  const result = await prepareMacOSNotarization(env, async (...args) => {
    calls.push(args);
    return `  1) ${identity} "${certificateName}"\n  2) ${'2'.repeat(40)} "${certificateName}"\n     2 valid identities found\n`;
  });
  assert.deepEqual(calls, [
    ['/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], 'capture'],
    ['/usr/bin/xcrun', ['notarytool', 'history', '--keychain-profile', 'team-notary', '--output-format', 'json'], 'ignore'],
  ]);
  assert.deepEqual(result, { signingIdentity: identity, name: certificateName, profile: 'team-notary' });
  assert.deepEqual(env, {
    APPLE_SIGNING_IDENTITY: identity,
    QUICKFILE_NOTARY_PROFILE: 'team-notary',
    QUICKFILE_UPDATE_PUBLIC_KEY: 'existing updater key',
  });
});

test('ad-hoc or ambiguous signing stops before the notarization history check', async () => {
  await assert.rejects(prepareMacOSNotarization({ APPLE_SIGNING_IDENTITY: '-' }, assert.fail), /requires QUICKFILE_APPLE_SIGNING_IDENTITY/);
  const commands = [];
  await assert.rejects(prepareMacOSNotarization({ APPLE_SIGNING_IDENTITY: certificateName }, async command => {
    commands.push(command);
    return `  1) ${identity} "${certificateName}"\n  2) ${'2'.repeat(40)} "${certificateName}"\n`;
  }), /Use its SHA-1 fingerprint/);
  assert.deepEqual(commands, ['/usr/bin/security']);
});

async function notarizationFixture(t, { status = 'Accepted', changeWhileWaiting = false } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'quickfile-notarization-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const installer = path.join(root, 'QuickFile_0.4.0_aarch64.dmg');
  const app = path.join(root, 'QuickFile.app');
  await writeFile(installer, 'signed DMG');
  const calls = [];
  const notarize = () => notarizeMacOSDmg({
    installer,
    app,
    signing: { signingIdentity: identity, name: certificateName, profile: 'quickfile-notary' },
    async run(command, args, stdout) {
      calls.push([command, args, stdout]);
      if (args[0] === 'notarytool' && args[1] === 'submit') return JSON.stringify({ id });
      if (args[0] === 'notarytool' && args[1] === 'wait') {
        if (changeWhileWaiting) await appendFile(installer, ' changed');
        return JSON.stringify({ id, status });
      }
      if (args[0] === 'stapler' && args[1] === 'staple') await appendFile(installer, ' with a ticket');
    },
  });
  return { app, installer, calls, notarize };
}

test('the accepted DMG is stapled, validated, and hashed in that order', async t => {
  const { app, installer, calls, notarize } = await notarizationFixture(t);
  const receipt = await notarize();
  const requirement = ['--verify', '--strict', '-R', `=certificate leaf = H"${identity}"`];
  const auth = ['--keychain-profile', 'quickfile-notary', '--output-format', 'json'];
  assert.deepEqual(calls, [
    ['/usr/bin/codesign', [...requirement, '--deep', app], undefined],
    ['/usr/bin/codesign', [...requirement, path.join(app, 'Contents/PlugIns/QuickFileQuickLook.appex')], undefined],
    ['/usr/bin/codesign', [...requirement, installer], undefined],
    ['/usr/bin/xcrun', ['notarytool', 'submit', installer, ...auth], 'capture'],
    ['/usr/bin/xcrun', ['notarytool', 'wait', id, ...auth], 'capture'],
    ['/usr/bin/xcrun', ['stapler', 'staple', installer], undefined],
    ['/usr/bin/xcrun', ['stapler', 'validate', installer], undefined],
    ['/usr/bin/codesign', [...requirement, installer], undefined],
    ['/usr/sbin/spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', '--verbose=4', installer], undefined],
  ]);
  assert.deepEqual(receipt, {
    submissionId: id,
    status: 'Accepted',
    signingIdentity: identity,
    certificateName,
    installerSha256: createHash('sha256').update('signed DMG with a ticket').digest('hex'),
  });
});

test('a rejected or replaced DMG never reaches stapling', async t => {
  for (const [options, expectedError, contents] of [
    [{ status: 'Invalid' }, /returned Invalid/, 'signed DMG'],
    [{ changeWhileWaiting: true }, /DMG changed/, 'signed DMG changed'],
  ]) {
    const { installer, calls, notarize } = await notarizationFixture(t, options);
    await assert.rejects(notarize(), expectedError);
    assert.equal(calls.some(([, args]) => args[0] === 'stapler'), false);
    assert.equal(await readFile(installer, 'utf8'), contents);
  }
});
