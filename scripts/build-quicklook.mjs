import { build } from 'vite';
import { mkdir, readFile, writeFile, cp, readdir, stat, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { nativePDFLabels } from './quicklook-labels.mjs';

if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('Quick Look currently targets macOS arm64.');
const out = path.resolve('dist-quicklook');
const app = path.join(out, 'QuickFileQuickLook.appex');
const contents = path.join(app, 'Contents'), assets = path.join(contents, 'Resources/Assets');
await rm(out, { recursive: true, force: true }); await mkdir(assets, { recursive: true });
await build({ configFile: false, publicDir: false, build: {
  outDir: assets, emptyOutDir: false, target: 'safari16', minify: true,
  lib: { entry: 'src/quicklook/main.ts', name: 'QuickFileQuickLook', formats: ['es'], fileName: () => 'preview.js', cssFileName: 'preview' },
}, worker: { format: 'iife' } });
await build({ configFile: false, publicDir: false, build: {
  outDir: path.join(assets, 'runtime'), target: 'safari16', minify: true,
  lib: { entry: 'src/renderers/diagrams/runner.ts', name: 'QuickFileDiagramRunner', formats: ['iife'], fileName: () => 'diagram-runner.js' },
} });
const html = (await readFile('src/quicklook/index.html', 'utf8')).replace('<title>', '<link rel="stylesheet" href="./preview.css"><title>')
  .replace('<script type="module" src="./main.ts"></script>', '<script type="module" src="./preview.js"></script>');
await writeFile(path.join(assets, 'index.html'), html);
await cp('public/third-party-notices.json', path.join(contents, 'Resources/third-party-notices.json'));
await cp('src-tauri/icons/icon.icns', path.join(contents, 'Resources/QuickFile.icns'));
// Native PDF controls consume the same catalogs as Markdown/main, without app settings.
await writeFile(path.join(contents, 'Resources/pdf-labels.json'), JSON.stringify(await nativePDFLabels()) + '\n');
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const info = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', 'quicklook/Info.plist'], { encoding: 'utf8' }));
info.CFBundleShortVersionString = pkg.version;
info.CFBundleVersion = pkg.version;
await writeFile(path.join(contents, 'Info.plist'), JSON.stringify(info));
execFileSync('/usr/bin/plutil', ['-convert', 'xml1', path.join(contents, 'Info.plist')]);
const assetRows = [];
async function collectAssets(dir = assets) {
  for (const name of (await readdir(dir)).sort()) {
    const file = path.join(dir, name);
    if ((await stat(file)).isDirectory()) await collectAssets(file);
    else { const bytes = await readFile(file); assetRows.push({ path: path.relative(assets, file), bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }); }
  }
}
await collectAssets();
await writeFile(path.join(contents, 'Resources/assets-manifest.json'), JSON.stringify({ schemaVersion: 1, files: assetRows }, null, 2) + '\n');
await mkdir(path.join(contents, 'MacOS'), { recursive: true });
execFileSync('/usr/bin/xcrun', ['swiftc', '-parse-as-library', '-application-extension', '-O', '-target', 'arm64-apple-macosx13.0',
  '-module-name', 'QuickFileQuickLook', '-framework', 'AppKit', '-framework', 'Quartz', '-framework', 'WebKit', '-framework', 'PDFKit',
  '-Xlinker', '-e', '-Xlinker', '_NSExtensionMain', 'quicklook/PreviewViewController.swift', '-o', path.join(contents, 'MacOS/QuickFileQuickLook')], { stdio: 'inherit' });
// launchd pins ad-hoc helpers by code hash. Build a deterministic launcher
// whose signed bytes stay stable when the main QuickFile executable changes.
const htmlLauncher = path.join(out, 'QuickFileHtmlLauncher');
execFileSync('/usr/bin/xcrun', ['clang', '-target', 'arm64-apple-macosx13.0', '-Os', '-Wl,-no_uuid',
  'src-tauri/macos/QuickFileHtmlLauncher.c', '-o', htmlLauncher], { stdio: 'inherit' });
const config = JSON.parse(await readFile('src-tauri/tauri.conf.json', 'utf8'));
const identity = process.env.APPLE_SIGNING_IDENTITY ?? config.bundle.macOS.signingIdentity ?? '-';
execFileSync('/usr/bin/codesign', ['--force', '--sign', identity, '--options', 'runtime',
  ...(identity === '-' ? [] : ['--timestamp']), htmlLauncher], { stdio: 'inherit' });
execFileSync('/usr/bin/codesign', ['--verify', '--strict', htmlLauncher], { stdio: 'inherit' });
execFileSync('/usr/bin/codesign', ['--force', '--sign', identity, '--options', 'runtime', ...(identity === '-' ? [] : ['--timestamp']),
  '--entitlements', 'quicklook/QuickLook.entitlements', app], { stdio: 'inherit' });
execFileSync('/usr/bin/codesign', ['--verify', '--strict', '--verbose=2', app], { stdio: 'inherit' });
async function inventory(root, dir = root) {
  const rows = [];
  for (const name of (await readdir(dir)).sort()) {
    const file = path.join(dir, name);
    if ((await stat(file)).isDirectory()) rows.push(...await inventory(root, file));
    else { const bytes = await readFile(file); rows.push({ path: path.relative(root, file), bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }); }
  } return rows;
}
await writeFile(path.join(out, 'build-receipt.json'), JSON.stringify({ version: pkg.version, target: 'arm64-apple-macosx13.0',
  extension: app, signingIdentity: identity, builtAt: new Date().toISOString(), files: await inventory(app),
  validation: 'Build/signature only; Finder selection and actual system-hosted preview require separate evidence.',
}, null, 2) + '\n');
console.log(`Built ${app}`);
