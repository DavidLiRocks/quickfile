import { appInventory, verifyUpdateArtifacts } from './update-artifact.mjs';
import { readFile, mkdtemp, mkdir, cp, writeFile } from 'node:fs/promises';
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
const temporary = await mkdtemp(path.join(tmpdir(), 'quickfile-install-'));
const mount = path.join(temporary, 'volume'), install = path.join(temporary, 'installed');
await mkdir(mount); await mkdir(install);
let mounted = false;
try {
  execFileSync('/usr/bin/hdiutil', ['attach', receipt.installer, '-readonly', '-nobrowse', '-mountpoint', mount], { stdio: 'pipe' });
  mounted = true;
  const appName = path.basename(receipt.app), mountedApp = path.join(mount, appName);
  const original = await appInventory(receipt.app), packaged = await appInventory(mountedApp);
  if (receipt.updater) await verifyUpdateArtifacts(receipt, path.dirname(path.resolve(receiptFile)), original);
  else if (Number(receipt.version.split('.')[0]) > 0 || Number(receipt.version.split('.')[1]) >= 4) throw new Error('Missing updater artifacts.');
  if (JSON.stringify(original) !== JSON.stringify(packaged)) throw new Error('DMG contents differ from the release app');
  const installedApp = path.join(install, appName);
  await cp(mountedApp, installedApp, { recursive: true, preserveTimestamps: true });
  if (JSON.stringify(await appInventory(installedApp)) !== JSON.stringify(original)) throw new Error('Installed app differs from package');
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
