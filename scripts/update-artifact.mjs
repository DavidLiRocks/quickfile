import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdtemp, readFile, readlink, readdir, rm, writeFile } from 'node:fs/promises';
import { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import path from 'node:path';

const asset = 'QuickFile_aarch64.app.tar.gz';
const releases = 'https://github.com/DavidLiRocks/quickfile/releases';
const limit = { compressed: 64 * 1024 * 1024, expanded: 256 * 1024 * 1024 };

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
  const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw.subarray(10)]);
  return { id: raw.subarray(2, 10), key: createPublicKey({ key: spki, format: 'der', type: 'spki' }) };
}

// Tauri signer output in minisign's prehashed format. The signed comment binds
// the release version in addition to the signature over the compressed bytes.
function verifyArchive(bytes, signature, publicKey, version) {
  const { id, key } = updatePublicKey(publicKey);
  const lines = Buffer.from(signature, 'base64').toString('utf8').trim().split(/\r?\n/);
  const packet = Buffer.from(lines[1] ?? '', 'base64');
  const comment = lines[2]?.slice('trusted comment: '.length);
  const global = Buffer.from(lines[3] ?? '', 'base64');
  if (lines.length !== 4 || packet.length !== 74 || packet.subarray(0, 2).toString() !== 'ED'
    || !packet.subarray(2, 10).equals(id) || global.length !== 64 || !lines[2].startsWith('trusted comment: ')) {
    throw new Error('Updater signature format or public key mismatch.');
  }
  const detached = packet.subarray(10);
  const hash = createHash('blake2b512').update(bytes).digest();
  const versions = comment.split('\t').filter(field => field.startsWith('version:'));
  if (versions.length !== 1 || versions[0] !== `version:${version}`
    || !verify(null, hash, key, detached) || !verify(null, Buffer.concat([detached, Buffer.from(comment)]), key, global)) {
    throw new Error('Updater archive signature or signed version did not verify.');
  }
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

export async function verifyUpdateArtifacts(receipt, parent, inventory) {
  const { version, app, updater } = receipt;
  const archive = path.join(parent, asset);
  const signatureFile = await readFile(`${archive}.sig`);
  const signature = signatureFile.toString('utf8').trim();
  const manifestBytes = await readFile(path.join(parent, 'latest.json'));
  const manifest = JSON.parse(manifestBytes);
  const minimum = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :LSMinimumSystemVersion', path.join(app, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();
  const platform = manifest.platforms?.['darwin-aarch64'];
  const digest = bytes => createHash('sha256').update(bytes).digest('hex');
  if (manifestBytes.length > 128 * 1024 || manifest.version !== version || manifest.minimum_system_version !== minimum
    || platform?.url !== updateAssetUrl(version) || platform.signature !== signature
    || digest(manifestBytes) !== updater.manifestSha256 || digest(signatureFile) !== updater.signatureSha256) {
    throw new Error('Updater manifest differs from the signed release assets.');
  }
  if ((await lstat(archive)).size > limit.compressed) throw new Error('Updater archive exceeds the compressed size limit.');
  const bytes = await readFile(archive);
  if (digest(bytes) !== updater.archiveSha256) throw new Error('Updater archive hash mismatch.');
  verifyArchive(bytes, signature, updater.publicKey, version);
  let size = 0;
  await pipeline(createReadStream(archive), createGunzip(), new Writable({
    write(data, _encoding, next) {
      size += data.length;
      next(size > limit.expanded ? new Error('Updater archive exceeds the expanded size limit.') : undefined);
    },
  }));
  const destination = await mkdtemp(path.join(parent, '.check-update-'));
  try {
    execFileSync('/usr/bin/tar', ['--disable-copyfile', '-xzf', archive, '-C', destination]);
    const appName = path.basename(app);
    if (JSON.stringify(await readdir(destination)) !== JSON.stringify([appName])) throw new Error('Expected exactly one app in the updater archive.');
    const unpacked = path.join(destination, appName);
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', unpacked]);
    if (JSON.stringify(await appInventory(unpacked)) !== JSON.stringify(inventory ?? await appInventory(app))) {
      throw new Error('Updater archive differs from the release app.');
    }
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
