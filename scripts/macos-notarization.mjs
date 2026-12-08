import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const codesign = '/usr/bin/codesign';
const xcrun = '/usr/bin/xcrun';
const sha256 = async file => createHash('sha256').update(await readFile(file)).digest('hex');

export function useKeychainSigningIdentity(env, signingIdentity) {
  env.APPLE_SIGNING_IDENTITY = signingIdentity;
  for (const key of ['APPLE_CERTIFICATE', 'APPLE_CERTIFICATE_PASSWORD', 'APPLE_ID', 'APPLE_PASSWORD', 'APPLE_TEAM_ID',
    'APPLE_API_KEY', 'APPLE_API_ISSUER', 'APPLE_API_KEY_PATH']) delete env[key];
}

export async function prepareMacOSNotarization(env, run) {
  const requestedIdentity = env.APPLE_SIGNING_IDENTITY?.trim();
  if (!requestedIdentity || requestedIdentity === '-') {
    throw new Error('--notarize requires QUICKFILE_APPLE_SIGNING_IDENTITY set to a Developer ID Application identity in the keychain.');
  }
  const listing = await run('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], 'capture');
  const matches = new Map();
  for (const [, fingerprint, name] of listing.matchAll(/^\s*\d+\)\s+([a-fA-F0-9]{40})\s+"(Developer ID Application: .+)"\s*$/gm)) {
    const hash = fingerprint.toUpperCase();
    if (hash === requestedIdentity.toUpperCase() || name === requestedIdentity) matches.set(hash, name);
  }
  if (matches.size !== 1) {
    throw new Error('Select one valid Developer ID Application identity from security find-identity -v -p codesigning. Use its SHA-1 fingerprint when names are shared.');
  }
  const [[signingIdentity, name]] = matches;
  const profile = env.QUICKFILE_NOTARY_PROFILE?.trim() || 'quickfile-notary';
  try {
    await run(xcrun, ['notarytool', 'history', '--keychain-profile', profile, '--output-format', 'json'], 'ignore');
  } catch (error) {
    throw new Error(`Apple notarization credentials for profile ${JSON.stringify(profile)} failed validation. Configure them with xcrun notarytool store-credentials.`, { cause: error });
  }

  // Sign with the local identity and submit the final DMG through its Keychain profile.
  // Tauri would otherwise import a separate certificate or independently notarize the app.
  useKeychainSigningIdentity(env, signingIdentity);
  return { signingIdentity, name, profile };
}

export async function notarizeMacOSDmg({ app, installer, signing, run }) {
  const verify = ['--verify', '--strict', '-R', `=certificate leaf = H"${signing.signingIdentity}"`];
  await run(codesign, [...verify, '--deep', app]);
  await run(codesign, [...verify, path.join(app, 'Contents/PlugIns/QuickFileQuickLook.appex')]);
  await run(codesign, [...verify, installer]);

  const originalSha256 = await sha256(installer);
  const auth = ['--keychain-profile', signing.profile, '--output-format', 'json'];
  const submission = JSON.parse(await run(xcrun, ['notarytool', 'submit', installer, ...auth], 'capture'));
  const id = submission?.id;
  if (typeof id !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) {
    throw new Error('Apple notarytool did not return a valid submission ID.');
  }
  console.log(`Waiting for Apple notarization ${id}`);
  const result = JSON.parse(await run(xcrun, ['notarytool', 'wait', id, ...auth], 'capture'));
  if (result?.id !== id || result.status !== 'Accepted') {
    throw new Error(`Apple notarization ${id} returned ${result?.status ?? 'an unknown status'}. See xcrun notarytool log ${id} with the release Keychain profile.`);
  }
  if (await sha256(installer) !== originalSha256) throw new Error('The DMG changed while Apple was processing it.');

  await run(xcrun, ['stapler', 'staple', installer]);
  await run(xcrun, ['stapler', 'validate', installer]);
  await run(codesign, [...verify, installer]);
  await run('/usr/sbin/spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', '--verbose=4', installer]);
  return {
    submissionId: id,
    status: result.status,
    signingIdentity: signing.signingIdentity,
    certificateName: signing.name,
    installerSha256: await sha256(installer),
  };
}
