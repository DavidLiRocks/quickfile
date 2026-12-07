import { readFile, readdir, lstat } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
function plist(file) { return JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' })); }
export async function inspectQuickLook(app, version) {
  const extension = path.join(app, 'Contents/PlugIns/QuickFileQuickLook.appex');
  const info = plist(path.join(extension, 'Contents/Info.plist'));
  const ns = info.NSExtension;
  if (info.CFBundleIdentifier !== 'dev.quickfile.reader.quicklook.markdown' || info.CFBundleShortVersionString !== version
    || info.CFBundleIconFile !== 'QuickFile.icns'
    || info.CFBundleVersion !== plist(path.join(app, 'Contents/Info.plist')).CFBundleVersion
    || ns?.NSExtensionPointIdentifier !== 'com.apple.quicklook.preview' || ns.NSExtensionPrincipalClass !== 'QuickFileQuickLook.PreviewViewController'
    || ns.NSExtensionAttributes?.QLIsDataBasedPreview !== false
    || JSON.stringify(ns.NSExtensionAttributes?.QLSupportedContentTypes) !== '["net.daringfireball.markdown","com.adobe.pdf","public.html"]') throw new Error('QUICKLOOK_BUNDLE_CONTRACT');
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', extension]);
  const entitlementsXml = execFileSync('/usr/bin/codesign', ['-d', '--entitlements', '-', '--xml', extension], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const rights = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], { input: entitlementsXml, encoding: 'utf8' }));
  const expected = ['com.apple.security.app-sandbox', 'com.apple.security.files.user-selected.read-only', 'com.apple.security.network.client'];
  if (JSON.stringify(Object.keys(rights).sort()) !== JSON.stringify(expected.sort()) || expected.some(key => rights[key] !== true)) throw new Error('QUICKLOOK_ENTITLEMENTS_CHANGED');
  const assets = path.join(extension, 'Contents/Resources/Assets');
  const manifestBytes = await readFile(path.join(extension, 'Contents/Resources/assets-manifest.json'));
  const manifest = JSON.parse(manifestBytes), found = [];
  async function walk(dir) {
    for (const name of (await readdir(dir)).sort()) {
      const file = path.join(dir, name), info = await lstat(file);
      if (info.isSymbolicLink()) throw new Error('QUICKLOOK_ASSET_SYMLINK');
      if (info.isDirectory()) await walk(file);
      else if (info.isFile()) found.push(path.relative(assets, file));
      else throw new Error('QUICKLOOK_ASSET_FILE_TYPE');
    }
  }
  await walk(assets);
  if (manifest.schemaVersion !== 1 || new Set(manifest.files.map(row => row.path)).size !== manifest.files.length
    || JSON.stringify(found.sort()) !== JSON.stringify(manifest.files.map(row => row.path).sort())) throw new Error('QUICKLOOK_ASSET_INVENTORY');
  for (const row of manifest.files) {
    if (!row.path || path.isAbsolute(row.path) || row.path.includes('\\') || row.path.split('/').includes('..')) throw new Error('QUICKLOOK_ASSET_PATH');
    const bytes = await readFile(path.join(assets, row.path));
    if (bytes.length !== row.bytes || sha256(bytes) !== row.sha256) throw new Error('QUICKLOOK_ASSET_HASH');
  }
  const binary = await readFile(path.join(extension, 'Contents/MacOS/QuickFileQuickLook'));
  if (binary.readUInt32LE(0) !== 0xfeedfacf || binary.readUInt32LE(4) !== 0x0100000c) throw new Error('QUICKLOOK_ARCHITECTURE');
  const icon = await readFile(path.join(extension, 'Contents/Resources/QuickFile.icns'));
  if (icon.length < 8 || icon.toString('ascii', 0, 4) !== 'icns' || icon.readUInt32BE(4) !== icon.length) throw new Error('QUICKLOOK_ICON');
  const notices = await readFile(path.join(extension, 'Contents/Resources/third-party-notices.json'));
  const pdfLabelBytes = await readFile(path.join(extension, 'Contents/Resources/pdf-labels.json'));
  const pdfLabels = JSON.parse(pdfLabelBytes);
  const locales = ['en', 'zh-Hans', 'zh-Hant', 'ja', 'ko', 'de', 'fr', 'es', 'pt-BR', 'it', 'ru', 'ar', 'hi', 'id'];
  if (JSON.stringify(Object.keys(pdfLabels.messages ?? {}).sort()) !== JSON.stringify(locales.sort())
    || Object.values(pdfLabels.messages).some(catalog => ['quicklook.outline', 'outline.title', 'outline.pdfEmpty', 'outline.untitled'].some(key => typeof catalog[key] !== 'string' || !catalog[key]))) throw new Error('QUICKLOOK_PDF_LABELS');
  return { identifier: info.CFBundleIdentifier, version, binarySha256: sha256(binary), assets: manifest.files.length,
    iconSha256: sha256(icon),
    assetsManifestSha256: sha256(manifestBytes), noticesSha256: sha256(notices), pdfLabelsSha256: sha256(pdfLabelBytes), supportedContentTypes: ns.NSExtensionAttributes.QLSupportedContentTypes,
    entitlements: Object.fromEntries(Object.entries(rights).sort(([a], [b]) => a.localeCompare(b))),
    scope: 'Actual embedded extension metadata, assets, arm64 and signature integrity; runtime/Finder evidence recorded separately.' };
}
