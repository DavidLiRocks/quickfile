import { readFile, readdir, lstat, readlink, mkdtemp, mkdir, cp, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';

const receiptFile = process.argv[2];
if (!receiptFile) throw new Error('Usage: node scripts/verify-release-install.mjs build-receipt.json');
const receipt = JSON.parse(await readFile(receiptFile, 'utf8'));
if (receipt.buildMode !== 'release' || receipt.features.some(value => /test|wdio/.test(value))) throw new Error('Production release required');
const hash = value => createHash('sha256').update(value).digest('hex');
if (hash(await readFile(receipt.installer)) !== receipt.installerSha256) throw new Error('Installer hash mismatch');
execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', receipt.app]);
async function tree(root, relative = '') {
  const rows = [];
  for (const name of (await readdir(path.join(root, relative))).sort()) {
    const file = path.join(relative, name), full = path.join(root, file), stat = await lstat(full);
    if (stat.isDirectory()) rows.push(...await tree(root, file));
    else if (stat.isSymbolicLink()) rows.push({ path: file, link: await readlink(full) });
    else rows.push({ path: file, bytes: stat.size, sha256: hash(await readFile(full)) });
  }
  return rows;
}
const temporary = await mkdtemp(path.join(tmpdir(), 'fast-file-install-'));
const mount = path.join(temporary, 'volume'), install = path.join(temporary, 'installed');
await mkdir(mount); await mkdir(install);
let mounted = false;
try {
  execFileSync('/usr/bin/hdiutil', ['attach', receipt.installer, '-readonly', '-nobrowse', '-mountpoint', mount], { stdio: 'pipe' });
  mounted = true;
  const appName = path.basename(receipt.app), mountedApp = path.join(mount, appName);
  const original = await tree(receipt.app), packaged = await tree(mountedApp);
  if (JSON.stringify(original) !== JSON.stringify(packaged)) throw new Error('DMG contents differ from the release app');
  const installedApp = path.join(install, appName);
  await cp(mountedApp, installedApp, { recursive: true, preserveTimestamps: true });
  if (JSON.stringify(await tree(installedApp)) !== JSON.stringify(original)) throw new Error('Installed app differs from package');
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', installedApp]);
  const evidence = { recordedAt: new Date().toISOString(), buildReceipt: path.resolve(receiptFile),
    executableSha256: receipt.executableSha256, installerSha256: receipt.installerSha256,
    mountMode: 'readonly', comparedFiles: original, installedApp, signature: 'codesign --verify --deep --strict passed',
    runtimeValidation: 'pending root CUA; this command only mounts, verifies and copies the actual DMG' };
  const output = path.join(path.dirname(path.resolve(receiptFile)), 'installation-evidence.json');
  await writeFile(output, JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify({ output, installedApp, comparedFiles: original.length }));
} finally {
  if (mounted) execFileSync('/usr/bin/hdiutil', ['detach', mount], { stdio: 'pipe' });
}
