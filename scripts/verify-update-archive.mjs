import { createHash, createPublicKey, verify } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

const compressedLimit = 64 * 1024 * 1024;
const expandedLimit = 256 * 1024 * 1024;
const manifestLimit = 128 * 1024;

async function boundedFile(name, limit, encoding) {
  const stat = await lstat(name);
  if (!stat.isFile() || stat.size > limit) throw new Error('Invalid updater asset file or size');
  const bytes = await readFile(name);
  if (bytes.length > limit) throw new Error('Invalid updater asset file or size');
  return encoding ? bytes.toString(encoding) : bytes;
}

// Tauri wraps the Minisign documents in Base64. Use Node's Ed25519 verifier
// for both the artifact signature and Minisign's signature on its trusted comment.
function decode(value) {
  if (typeof value !== 'string') throw new Error('Missing Tauri signature or key field');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) throw new Error('Malformed Tauri signature or key encoding');
  return bytes;
}

export function verifyTauriSignature(archive, signature, publicKey, version) {
  const keyRows = decode(publicKey).toString('utf8').trimEnd().split(/\r?\n/);
  if (keyRows.length > 2) throw new Error('Invalid Tauri updater public key');
  const encodedKey = keyRows.at(-1);
  const [, encodedSignature, comment, encodedCommentSignature] = decode(signature).toString('utf8').trimEnd().split(/\r?\n/);
  const key = decode(encodedKey), signed = decode(encodedSignature), commentSignature = decode(encodedCommentSignature);
  const prefix = 'trusted comment: ';
  if (key.length !== 42 || key.toString('ascii', 0, 2) !== 'Ed'
      || signed.length !== 74 || !signed.subarray(2, 10).equals(key.subarray(2, 10))
      || !comment?.startsWith(prefix) || commentSignature.length !== 64) throw new Error('Invalid Minisign signature or key');
  const algorithm = signed.toString('ascii', 0, 2);
  if (!['ED', 'Ed'].includes(algorithm)) throw new Error('Unsupported Minisign signature algorithm');
  const message = algorithm === 'ED' ? createHash('blake2b512').update(archive).digest() : archive;
  const verifier = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), key.subarray(10)]), format: 'der', type: 'spki' });
  const artifactSignature = signed.subarray(10), trustedComment = comment.slice(prefix.length);
  if (!verify(null, message, verifier, artifactSignature)
      || !verify(null, Buffer.concat([artifactSignature, Buffer.from(trustedComment)]), verifier, commentSignature)) {
    throw new Error('Tauri updater signature verification failed');
  }
  const versionTags = trustedComment.split('\t').filter(part => part.startsWith('version:'));
  if (versionTags.length !== 1 || versionTags[0] !== `version:${version}`) throw new Error('Updater signature must bind the candidate version');
}

function validPublishDate(value) {
  if (value == null) return true;
  const date = typeof value === 'string'
    && /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i.exec(value);
  if (!date || !Number.isFinite(Date.parse(value))) return false;
  const endOfMonth = new Date(0);
  endOfMonth.setUTCFullYear(Number(date[1]), Number(date[2]), 0);
  return Number(date[3]) <= endOfMonth.getUTCDate();
}

function parseManifest(bytes) {
  const source = bytes.toString('utf8');
  const manifest = JSON.parse(source);
  // JSON.parse keeps only the last occurrence of a key. Detect duplicates
  // before using the parsed manifest so the result agrees with Tauri's decoder.
  const scopes = [];
  for (const [, key, colon, boundary] of source.matchAll(/("(?:\\.|[^"\\])*")\s*(:)?|([{}\[\]])/g)) {
    if (boundary === '{') scopes.push(new Set());
    else if (boundary === '[') scopes.push(null);
    else if (boundary === '}' || boundary === ']') scopes.pop();
    else if (colon) {
      const keys = scopes.at(-1);
      const name = JSON.parse(key);
      if (keys.has(name)) throw new Error('Duplicate field in updater manifest');
      keys.add(name);
    }
  }
  return manifest;
}

export async function packageAppDirectory(parent, appName) {
  const app = path.join(parent, appName);
  if (!(await lstat(app)).isDirectory() || await realpath(app) !== path.join(await realpath(parent), appName)) {
    throw new Error('Expected a real app directory inside the package');
  }
  return app;
}

function validateArchivePaths(archive, appName) {
  const listing = execFileSync('/usr/bin/tar', ['-tzf', '-'], { encoding: 'utf8', input: archive, stdio: 'pipe' });
  const entries = new Set();
  for (const line of listing.replace(/\n$/, '').split('\n')) {
    const entry = line.replace(/\/$/, '');
    const parts = entry.split('/');
    if (parts[0] !== appName || parts.some(part => !part || part === '..' || part === '.') || entries.has(entry)) {
      throw new Error('Updater archive must contain a single app bundle');
    }
    entries.add(entry);
  }
}

export async function verifyUpdateArchive(options, { version, minimumSystemVersion, archiveRoot, appName, publicKey }) {
  const archiveName = path.resolve(options['updater-archive']);
  const [archive, signatureText, publicKeyText, manifestBytes] = await Promise.all([
    boundedFile(archiveName, compressedLimit),
    boundedFile(options['updater-signature'], 16 * 1024, 'utf8'),
    publicKey ?? boundedFile(options['updater-public-key'], 4096, 'utf8'),
    boundedFile(options['updater-manifest'], manifestLimit),
  ]);
  const manifest = parseManifest(manifestBytes), platform = manifest.platforms?.['darwin-aarch64'];
  const assetUrl = options['updater-asset-url'];
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) || manifest.version !== version
      || typeof minimumSystemVersion !== 'string' || manifest.minimum_system_version !== minimumSystemVersion
      || platform?.url !== assetUrl || platform?.signature !== signatureText.trim()
      || !validPublishDate(manifest.pub_date) || (manifest.notes != null && typeof manifest.notes !== 'string')
      || Object.values(manifest.platforms ?? {}).some(item => typeof item?.signature !== 'string'
        || typeof item?.url !== 'string' || !URL.canParse(item.url))
      || manifest.url !== undefined || manifest.signature !== undefined) throw new Error('Updater manifest does not match the candidate inputs');
  verifyTauriSignature(archive, signatureText.trim(), publicKeyText.trim(), version);
  let bytesDecoded = 0;
  await pipeline(Readable.from([archive]), createGunzip(), new Writable({
    write(bytes, _encoding, done) {
      bytesDecoded += bytes.length;
      done(bytesDecoded > expandedLimit ? new Error('Updater archive exceeds the expanded size limit') : undefined);
    },
  }));
  validateArchivePaths(archive, appName);
  execFileSync('/usr/bin/tar', ['-xzf', '-', '-C', archiveRoot], { input: archive, stdio: 'pipe' });
  const roots = await readdir(archiveRoot);
  if (roots.length !== 1 || roots[0] !== appName) throw new Error('Updater archive must contain a single app bundle');
  await packageAppDirectory(archiveRoot, appName);
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  return {
    assetUrl, archiveSha256: hash(archive), manifestSha256: hash(manifestBytes),
    signatureSha256: hash(signatureText.trim()), publicKeySha256: hash(publicKeyText.trim()),
    signature: 'verified against supplied public key; candidate version bound by signed comment',
  };
}
