import { readFile, readdir, lstat, readlink, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { inspectQuickLook } from './quicklook-bundle.mjs';
import { packageAppDirectory, verifyUpdateArchive } from './verify-update-archive.mjs';
import { verifyUpdateArtifacts } from './update-artifact.mjs';

const { values: options, positionals } = parseArgs({ allowPositionals: true, options: {
  'published-dmg': { type: 'string' }, checksum: { type: 'string' }, version: { type: 'string' },
  output: { type: 'string' },
  'updater-archive': { type: 'string' }, 'updater-signature': { type: 'string' },
  'updater-manifest': { type: 'string' }, 'updater-public-key': { type: 'string' },
  'updater-asset-url': { type: 'string' },
} });
const publishedDmg = options['published-dmg'];
if (positionals.length !== (publishedDmg ? 0 : 1) ||
    Boolean(publishedDmg) !== Boolean(options.checksum && options.version) ||
    (!publishedDmg && (options.checksum || options.version))) {
  throw new Error('Usage: node scripts/verify-release-install.mjs RECEIPT | --published-dmg DMG --checksum SHA256_FILE --version VERSION');
}
const updateOptions = Object.entries(options).filter(([key]) => key.startsWith('updater-'));
if (updateOptions.length && updateOptions.length !== 5) {
  throw new Error('Provide all updater inputs: --updater-archive, --updater-signature, --updater-manifest, --updater-public-key, --updater-asset-url');
}
const receiptFile = positionals[0];
const receiptBytes = receiptFile ? await readFile(receiptFile) : null;
const receipt = receiptBytes ? JSON.parse(receiptBytes) : null;
if (receipt && (receipt.buildMode !== 'release' || !Array.isArray(receipt.features)
    || receipt.features.some(value => /test|wdio/.test(value)))) throw new Error('Production release required');

const hash = value => createHash('sha256').update(value).digest('hex');
const run = (tool, args) => execFileSync(tool, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const verifySignature = app => run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
const installer = path.resolve(publishedDmg ?? receipt.installer);
const version = options.version ?? receipt.version;
const appName = receipt ? path.basename(receipt.app) : 'QuickFile.app';
const installerSha256 = hash(await readFile(installer));
if (publishedDmg) {
  const checksum = (await readFile(options.checksum, 'utf8')).trim().match(/^([a-f0-9]{64}) [ *](.+)$/);
  if (checksum?.[1] !== installerSha256 || checksum[2] !== path.basename(installer)) throw new Error('Published DMG checksum mismatch');
} else if (installerSha256 !== receipt.installerSha256) throw new Error('Installer hash mismatch');

async function tree(root, relative = '') {
  const rows = [];
  for (const name of (await readdir(path.join(root, relative))).sort()) {
    const file = path.join(relative, name), full = path.join(root, file), stat = await lstat(full);
    if (stat.isDirectory()) rows.push(...await tree(root, file));
    else if (stat.isSymbolicLink()) rows.push({ path: file, link: await readlink(full) });
    else if (stat.isFile()) rows.push({ path: file, bytes: stat.size, executable: (stat.mode & 0o111) !== 0, sha256: hash(await readFile(full)) });
    else throw new Error(`Unsupported bundle entry: ${file}`);
  }
  return rows;
}
function compare(actual, expected, label) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${label} differs from the reference app`);
}

const temporary = await mkdtemp(path.join(tmpdir(), 'quickfile-install-'));
const mount = path.join(temporary, 'volume'), installedApp = path.join(temporary, 'installed', appName);
let keep = false, mounted = false;
try {
  await mkdir(mount);
  await mkdir(path.dirname(installedApp));
  run('/usr/bin/hdiutil', ['attach', installer, '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount]);
  mounted = true;
  let packaged;
  try {
    const mountedApp = await packageAppDirectory(mount, appName);
    verifySignature(mountedApp);
    packaged = await tree(mountedApp);
    run('/usr/bin/ditto', [mountedApp, installedApp]);
  } finally {
    run('/usr/bin/hdiutil', ['detach', mount]);
    mounted = false;
  }
  verifySignature(installedApp);
  const info = JSON.parse(run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(installedApp, 'Contents/Info.plist')]));
  const identifier = receipt?.identifier ?? 'dev.quickfile.reader';
  if (info.CFBundleIdentifier !== identifier || info.CFBundleShortVersionString !== version || info.CFBundleExecutable !== 'quickfile') {
    throw new Error('Installed bundle identifier, version or executable name mismatch');
  }
  const executable = path.join(installedApp, 'Contents/MacOS/quickfile');
  const architecture = run('/usr/bin/lipo', ['-archs', executable]);
  const executableSha256 = hash(await readFile(executable));
  if (architecture !== 'arm64' || (receipt && executableSha256 !== receipt.executableSha256)) throw new Error('Installed executable mismatch');
  const quickLook = await inspectQuickLook(installedApp, version);
  const installedTree = await tree(installedApp);
  compare(installedTree, packaged, 'Installed copy');
  if (receipt) {
    verifySignature(receipt.app);
    compare(installedTree, await tree(receipt.app), 'Installed DMG app');
  }
  let updater = null;
  if (updateOptions.length) {
    const archiveRoot = path.join(temporary, 'archive');
    await mkdir(archiveRoot);
    updater = await verifyUpdateArchive(options, { version, minimumSystemVersion: info.LSMinimumSystemVersion, archiveRoot, appName });
    const archivedApp = path.join(archiveRoot, appName);
    verifySignature(archivedApp);
    compare(await tree(archivedApp), installedTree, 'Signed updater archive app');
    await rm(archiveRoot, { recursive: true });
  }
  if (receipt?.updater) {
    const verified = await verifyUpdateArtifacts(receipt, path.dirname(path.resolve(receiptFile)));
    if (updater && updater.archiveSha256 !== verified.archiveSha256) throw new Error('Explicit updater archive differs from release receipt');
    updater = verified;
  } else if (receipt && /^(?:[1-9]\d*\.|0\.(?:[4-9]|\d{2,})\.)/.test(version)) {
    throw new Error('Missing updater artifacts for the release');
  }
  const signing = spawnSync('/usr/bin/codesign', ['-dvv', installedApp], { encoding: 'utf8' });
  if (signing.status !== 0) throw new Error('Signature display failed');
  const evidence = {
    recordedAt: new Date().toISOString(), ac: ['AC040-05', 'AC040-06', 'AC040-11'],
    layer: publishedDmg ? 'published-dmg-static-baseline' : 'release-package-static',
    buildReceipt: receiptFile ? path.resolve(receiptFile) : null,
    buildReceiptSha256: receiptBytes ? hash(receiptBytes) : null,
    sourceFingerprint: receipt?.sourceFingerprint ?? null,
    version, identifier, architecture, minimumSystemVersion: info.LSMinimumSystemVersion,
    executableSha256, installer, installerSha256, mountMode: 'readonly',
    comparedFiles: installedTree.map(({ executable, ...row }) => row),
    comparedExecutablePaths: installedTree.filter(row => row.executable).map(row => row.path),
    installedApp, quickLook, updater,
    signature: 'codesign --verify --deep --strict passed',
    signingDescription: signing.stderr.trim(),
    runtimeValidation: 'unverified',
  };
  const output = options.output ? path.resolve(options.output) : path.join(path.dirname(path.resolve(receiptFile ?? installer)), 'installation-evidence.json');
  await writeFile(output, JSON.stringify(evidence, null, 2) + '\n');
  keep = true;
  console.log(JSON.stringify({ output, installedApp, comparedFiles: installedTree.length, updater }));
} finally {
  if (!keep && !mounted) await rm(temporary, { recursive: true, force: true });
}
