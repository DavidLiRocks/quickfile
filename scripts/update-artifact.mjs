import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdtemp, readFile, readlink, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { verifyUpdateArchive } from './verify-update-archive.mjs';

const asset = 'QuickFile_aarch64.app.tar.gz';
const releases = 'https://github.com/DavidLiRocks/quickfile/releases';

export function takeUpdaterSigningEnv(env) {
  const variables = [
    ['QUICKFILE_UPDATE_PRIVATE_KEY', 'TAURI_SIGNING_PRIVATE_KEY'],
    ['QUICKFILE_UPDATE_PRIVATE_KEY_PATH', 'TAURI_SIGNING_PRIVATE_KEY_PATH'],
    ['QUICKFILE_UPDATE_PRIVATE_KEY_PASSWORD', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD'],
  ];
  // Select the key and password from the same namespace and give them only to the signer.
  const useQuickFileVariables = variables.some(([name]) => env[name] !== undefined);
  const signerEnv = {};
  for (const [quickFileName, tauriName] of variables) {
    const value = env[useQuickFileVariables ? quickFileName : tauriName];
    if (value !== undefined) signerEnv[tauriName] = value;
    delete env[quickFileName];
    delete env[tauriName];
  }
  if (!signerEnv.TAURI_SIGNING_PRIVATE_KEY && !signerEnv.TAURI_SIGNING_PRIVATE_KEY_PATH) {
    throw new Error('Set QUICKFILE_UPDATE_PRIVATE_KEY_PATH or QUICKFILE_UPDATE_PRIVATE_KEY in the release environment.');
  }
  return signerEnv;
}

export function updatePublicKey(value) {
  if (typeof value !== 'string' || value.length > 4096) throw new Error('Set QUICKFILE_UPDATE_PUBLIC_KEY to the contents of the Tauri signer .pub file.');
  const encoded = value.trim();
  const decoded = Buffer.from(encoded, 'base64');
  if (decoded.toString('base64') !== encoded) throw new Error('Invalid Tauri updater public key encoding.');
  const lines = decoded.toString('utf8').trim().split(/\r?\n/);
  const raw = Buffer.from(lines.at(-1), 'base64');
  if (![1, 2].includes(lines.length) || raw.length !== 42 || raw.subarray(0, 2).toString() !== 'Ed') {
    throw new Error('Invalid Tauri updater public key.');
  }
  return encoded;
}

export function updateAssetUrl(version) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) throw new Error('Updater artifacts require a stable release version.');
  return `${releases}/download/v${version}/${asset}`;
}

export async function appInventory(root, relative = '') {
  const entries = [];
  for (const name of (await readdir(path.join(root, relative))).sort()) {
    const file = path.join(relative, name);
    const full = path.join(root, file);
    const stat = await lstat(full);
    if (stat.isDirectory()) entries.push({ path: file, kind: 'directory' }, ...await appInventory(root, file));
    else if (stat.isSymbolicLink()) entries.push({ path: file, kind: 'link', link: await readlink(full) });
    else if (stat.isFile()) entries.push({ path: file, kind: 'file', executable: Boolean(stat.mode & 0o111),
      bytes: stat.size, sha256: createHash('sha256').update(await readFile(full)).digest('hex') });
    else throw new Error('Unexpected app bundle entry.');
  }
  return entries;
}

export async function verifyUpdateArtifacts(receipt, parent) {
  const { version, app, updater } = receipt;
  const archive = path.join(parent, asset);
  const minimumSystemVersion = execFileSync('/usr/libexec/PlistBuddy',
    ['-c', 'Print :LSMinimumSystemVersion', path.join(app, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();
  const destination = await mkdtemp(path.join(parent, '.check-update-'));
  try {
    const appName = path.basename(app);
    const evidence = await verifyUpdateArchive({
      'updater-archive': archive, 'updater-signature': `${archive}.sig`,
      'updater-manifest': path.join(parent, 'latest.json'), 'updater-asset-url': updateAssetUrl(version),
    }, { version, minimumSystemVersion, appName, archiveRoot: destination, publicKey: updatePublicKey(updater.publicKey) });
    if (['archiveSha256', 'signatureSha256', 'manifestSha256'].some(key => evidence[key] !== updater[key])) {
      throw new Error('Updater files differ from the release receipt.');
    }
    const unpacked = path.join(destination, appName);
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', unpacked]);
    if (JSON.stringify(await appInventory(unpacked)) !== JSON.stringify(await appInventory(app))) {
      throw new Error('Updater archive differs from the release app.');
    }
    return evidence;
  } finally {
    await rm(destination, { recursive: true, force: true });
  }
}

export async function buildUpdateArtifacts({ app, version, notes, env, run }) {
  const parent = path.dirname(app);
  const publicKey = env.QUICKFILE_UPDATE_PUBLIC_KEY.trim();
  const minimum_system_version = execFileSync('/usr/libexec/PlistBuddy',
    ['-c', 'Print :LSMinimumSystemVersion', path.join(app, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();
  if (!/^\d+(\.\d+){0,2}$/.test(minimum_system_version)) throw new Error('Missing or invalid minimum macOS version.');
  const url = updateAssetUrl(version);
  const archive = path.join(parent, asset);
  await rm(`${archive}.sig`, { force: true });
  await run('/usr/bin/tar', ['--format', 'ustar', '--disable-copyfile', '-czf', archive, '-C', parent, path.basename(app)]);
  const signer = path.resolve('node_modules/.bin/tauri');
  // The signer redundantly prints a private key input on some invalid-input errors.
  // Capture its output and report only exit status, never write it to a build log.
  try {
    execFileSync(signer, ['signer', 'sign', '--app-version', version, archive], { env, stdio: 'pipe' });
  } catch (error) {
    throw new Error(`Tauri updater signer failed (status ${error.status ?? 'unknown'}).`);
  }
  const signatureFile = await readFile(`${archive}.sig`);
  const signature = signatureFile.toString('utf8').trim();
  const manifestBytes = Buffer.from(JSON.stringify({
    version, notes, minimum_system_version, platforms: { 'darwin-aarch64': { signature, url } },
  }, null, 2) + '\n');
  await writeFile(path.join(parent, 'latest.json'), manifestBytes);
  const digest = value => createHash('sha256').update(value).digest('hex');
  const updater = {
    archive: asset, archiveSha256: digest(await readFile(archive)),
    signature: `${asset}.sig`, signatureSha256: digest(signatureFile),
    manifest: 'latest.json', manifestSha256: digest(manifestBytes), publicKey,
  };
  await verifyUpdateArtifacts({ version, app, updater }, parent);
  return updater;
}
