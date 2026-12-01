import { readFile, open, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditRelease } from '../audit-release.mjs';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export async function measureArtifact({ dist, app, installer, receipt, packageLock, cargoLock }) {
  if (receipt.buildMode !== 'release' || !Array.isArray(receipt.features) || receipt.features.some(feature => /native-test|wdio/i.test(feature))) throw new Error('FINAL_PRODUCTION_RELEASE_REQUIRED');
  for (const key of ['sourceFingerprint', 'buildLog', 'executableSha256', 'packageLockSha256', 'cargoLockSha256', 'frontendManifestSha256']) if (!receipt[key]) throw new Error(`MISSING_BUILD_RECEIPT:${key}`);
  const staticAudit = await auditRelease(dist, packageLock);
  if (hash(await readFile(packageLock)) !== receipt.packageLockSha256 || hash(await readFile(cargoLock)) !== receipt.cargoLockSha256) throw new Error('RECEIPT_LOCK_MISMATCH');
  const manifestBytes = await readFile(path.join(dist, 'offline-assets.json'));
  if (hash(manifestBytes) !== receipt.frontendManifestSha256) throw new Error('RECEIPT_MANIFEST_MISMATCH');
  const binary = await readFile(path.join(app, 'Contents/MacOS/fast-file'));
  if (hash(binary) !== receipt.executableSha256) throw new Error('RECEIPT_EXECUTABLE_MISMATCH');
  if (binary.readUInt32LE(0) !== 0xfeedfacf || binary.readUInt32LE(4) !== 0x0100000c) throw new Error('SINGLE_ARM64_MACHO_REQUIRED');
  if (!installer.endsWith('.dmg')) throw new Error('COMPRESSED_DMG_REQUIRED');
  const installerBytes = (await stat(installer)).size, handle = await open(installer, 'r');
  const installerSha256 = hash(await readFile(installer));
  if (receipt.installerSha256 && receipt.installerSha256 !== installerSha256) throw new Error('RECEIPT_INSTALLER_MISMATCH');
  try {
    const footer = Buffer.alloc(4); const read = await handle.read(footer, 0, 4, installerBytes - 512);
    if (read.bytesRead !== 4 || footer.toString() !== 'koly') throw new Error('INVALID_UDIF_DMG');
  } finally { await handle.close(); }
  const manifest = JSON.parse(manifestBytes), graph = JSON.parse(await readFile(path.join(dist, '.vite/manifest.json'), 'utf8'));
  const files = [];
  for (const entry of manifest.assets) { const bytes = await readFile(path.join(dist, entry.path)); files.push({ path: entry.path, bytes: bytes.length, gzipBytes: gzipSync(bytes, { level: 9 }).length }); }
  function visit(key, dynamic, found = new Set()) {
    const item = graph[key]; if (!item || found.has(item.file)) return found;
    found.add(item.file); for (const file of [...(item.assets ?? []), ...(item.css ?? [])]) found.add(file);
    for (const child of [...(item.imports ?? []), ...(dynamic ? item.dynamicImports ?? [] : [])]) visit(child, dynamic, found);
    return found;
  }
  const shell = visit('index.html', false), diagramPaths = new Set();
  for (const [key, item] of Object.entries(graph)) if ((item.src ?? key).includes('/diagrams/')) for (const file of visit(key, true)) diagramPaths.add(file);
  const diagramFiles = files.filter(row => diagramPaths.has(row.path) || row.path === 'runtime/diagram-runner.js' || /^assets\/dot\.worker.*\.(m?js|wasm)$/.test(row.path));
  if (!diagramFiles.some(row => row.path === 'runtime/diagram-runner.js') || !diagramFiles.some(row => /^assets\/dot\.worker/.test(row.path))) throw new Error('DIAGRAM_ATTRIBUTION_INCOMPLETE');
  const sum = rows => rows.reduce((value, row) => value + row.gzipBytes, 0), shellFiles = files.filter(row => shell.has(row.path) && /\.m?js$/.test(row.path));
  return { scope: 'fresh production release static distribution and actual DMG; not installed runtime validation', staticAudit,
    receipt, frontend: { files: files.length, bytes: files.reduce((n, row) => n + row.bytes, 0), gzipBytes: sum(files) },
    shell: { files: shellFiles, gzipBytes: sum(shellFiles), budgetBytes: 200 * 1024 },
    diagrams: { files: diagramFiles, gzipBytes: sum(diagramFiles), budgetBytes: 8 * 1024 * 1024, attribution: 'all diagram static/dynamic graph dependencies + complete runner + DOT worker embedded WASM; conservative shared chunks' },
    licenses: files.filter(row => /licen[cs]e|notice/i.test(row.path)),
    installer: { path: installer, bytes: installerBytes, sha256: installerSha256, containerCheck: 'UDIF koly footer; compression method/installed contents not established by this check', budgetBytes: 25 * 1024 * 1024, withinSizeBudget: installerBytes <= 25 * 1024 * 1024 },
    pending: ['verify this app matches installer contents', 'final binary plugin/commands/ports exclusion', 'installation/offline network/permissions', 'timing/RSS and all functional AC'], fullAcVerdict: 'pending' };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dist, app, installer, receiptFile, packageLock = 'package-lock.json', cargoLock = 'src-tauri/Cargo.lock'] = process.argv.slice(2);
  if (!receiptFile) throw new Error('Usage: artifact.mjs dist app.app installer.dmg build-receipt.json [package-lock.json] [Cargo.lock]');
  console.log(JSON.stringify(await measureArtifact({ dist, app, installer, receipt: JSON.parse(await readFile(receiptFile, 'utf8')), packageLock, cargoLock }), null, 2));
}
